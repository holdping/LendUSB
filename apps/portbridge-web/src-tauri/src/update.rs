/*! 系统下载目录的离线更新检查。 */
#[test]
fn update_only_newer_valid_files() {
    use std::fs;
    let dir = std::env::temp_dir().join(format!("lendusb-check-{:x}", getrandom::u64().unwrap()));
    fs::create_dir(&dir).unwrap();
    for invalid in [
        "0.7.0-x64.exe",
        "0.8.0-x64.exe",
        "0.9.0-x64.exe.cmd",
        "3.0.0-2-amd64.run",
        "4.0.0-extra-x64.exe",
        "2.03.4-x64.exe",
    ] {
        fs::write(dir.join(format!("LendUSB-Setup-{invalid}")), b"abc").unwrap();
    }
    assert!(scan(&dir, "windows", "x86_64", "0.8.0").unwrap().is_null());
    let name = "LendUSB-Setup-0.10.0-x64-Offline.exe";
    fs::write(dir.join(name), b"abc").unwrap();
    fs::write(dir.join("LendUSB-Setup-0.9.1-x64.exe"), b"abc").unwrap();
    assert_eq!(
        scan(&dir, "windows", "x86_64", "0.8.0").unwrap()["verified"],
        false
    );
    let hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    let sidecar = dir.join(format!("{name}.sha256"));
    fs::write(&sidecar, format!("{hash}  wrong.exe")).unwrap();
    assert_eq!(
        scan(&dir, "windows", "x86_64", "0.8.0").unwrap()["verified"],
        false
    );
    fs::write(&sidecar, format!("{hash}  {name}\n")).unwrap();
    fs::write(dir.join(format!("{name}.notes.txt")), "新版说明").unwrap();
    let result = scan(&dir, "windows", "x86_64", "0.8.0").unwrap();
    assert_eq!(
        result,
        serde_json::json!({"filename":name,"version":"0.10.0","verified":true,"notes":"","signature":"missing"})
    );
    fs::write(dir.join(name), b"xyz").unwrap();
    assert_eq!(
        scan(&dir, "windows", "x86_64", "0.8.0").unwrap()["verified"],
        false
    );
    assert_eq!(
        scan(&dir, "linux", "x86_64", "0.8.0").unwrap()["version"],
        "3.0.0"
    );
    fs::remove_dir_all(&dir).unwrap();
}

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read},
    path::Path,
};

/** 只识别正式三段版本，按数值排序，排除预发布、前导零和嵌入路径的名字。 */
fn version(s: &str) -> Option<[u32; 3]> {
    let mut parts = s.split('.');
    let mut out = [0; 3];
    for part in &mut out {
        let raw = parts.next()?;
        *part = raw.parse().ok()?;
        if part.to_string() != raw {
            return None;
        }
    }
    parts.next().is_none().then_some(out)
}

/** 限定到本机安装器文件名。未知架构不提示跨架构替换。 */
fn candidate(name: &str, os: &str, arch: &str) -> Option<[u32; 3]> {
    let text = name.strip_prefix("LendUSB-Setup-")?;
    version(match (os, arch) {
        ("windows", "x86_64") => text
            .strip_suffix("-x64.exe")
            .or_else(|| text.strip_suffix("-x64-Offline.exe"))?,
        ("linux", "x86_64") => text.strip_suffix("-2-amd64.run")?,
        ("linux", "aarch64") => text.strip_suffix("-2-arm64.run")?,
        _ => return None,
    })
}

/** 只打开普通文件，拒绝重解析点及符号链接；写入中的大文件也受读取上限约束。 */
fn regular(path: &Path, max: u64) -> Option<fs::File> {
    let info = path.symlink_metadata().ok()?;
    if !info.is_file() || info.len() == 0 || info.len() > max {
        return None;
    }
    let mut opts = fs::OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        if info.file_attributes() & 0x400 != 0 {
            return None;
        }
        opts.custom_flags(0x00200000);
    }
    let file = opts.open(path).ok()?;
    let after = file.metadata().ok()?;
    (after.is_file() && after.len() == info.len()).then_some(file)
}

/** 读取有界旁路文件。说明仅以纯文本显示，不解释 HTML 或链接。 */
fn sidecar(path: &Path) -> Option<String> {
    let mut out = String::new();
    regular(path, 8192)?
        .take(8193)
        .read_to_string(&mut out)
        .ok()?;
    (out.len() <= 8192).then_some(out)
}

/** 只接受绑定当前文件名的校验清单。摘要匹配证明内容一致，不能代替发布者签名。 */
fn verified_digest(file: fs::File, dir: &Path, name: &str) -> Option<String> {
    let data = sidecar(&dir.join(format!("{name}.sha256")))?;
    let mut fields = data.split_whitespace();
    let expected = fields.next()?;
    if expected.len() != 64 || fields.next()? != name || fields.next().is_some() {
        return None;
    }
    let size = file.metadata().ok()?.len();
    let mut hash = Sha256::new();
    if io::copy(&mut file.take(size + 1), &mut hash).ok()? != size {
        return None;
    }
    let digest = format!("{:x}", hash.finalize());
    digest.eq_ignore_ascii_case(expected).then_some(digest)
}

/** 公钥只随构建注入，不从更新目录、旁置清单或 IPC 读取。 */
pub(crate) const PUBLISHER: Option<&str> = option_env!("LENDUSB_UPDATE_PUBLIC_KEY");

/** 用固定长度的公钥验证签名，文件名绑定平台与版本，摘要绑定实际读取的包和说明原文。 */
fn publisher_status(
    dir: &Path,
    name: &str,
    digest: Option<&str>,
    notes: Option<&str>,
    key: Option<&str>,
) -> &'static str {
    let path = dir.join(format!("{name}.sig"));
    if matches!(path.symlink_metadata(),Err(e) if e.kind()==io::ErrorKind::NotFound) {
        return "missing";
    }
    let mut signature = Vec::new();
    if regular(&path, 64).and_then(|f| f.take(65).read_to_end(&mut signature).ok()) != Some(64) {
        return "invalid";
    }
    let (Some(digest), Some(notes)) = (digest, notes) else {
        return "invalid";
    };
    let Some(hex) = key else {
        return "unconfigured";
    };
    if hex.len() != 64 || !hex.is_ascii() {
        return "invalid";
    }
    let mut bytes = [0u8; 32];
    for (i, slot) in bytes.iter_mut().enumerate() {
        let Ok(value) = u8::from_str_radix(&hex[2 * i..2 * i + 2], 16) else {
            return "invalid";
        };
        *slot = value;
    }
    let message = format!(
        "LendUSB-Update-v1\n{name}\n{digest}\n{:x}\n",
        Sha256::digest(notes.as_bytes())
    );
    let verifier = ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, bytes);
    if verifier.verify(message.as_bytes(), &signature).is_ok() {
        "valid"
    } else {
        "invalid"
    }
}

/** 选最新适配版本，同版本优先标准包；无候选时不读取下载目录中的其他文件内容。 */
pub(super) fn scan(dir: &Path, os: &str, arch: &str, base: &str) -> io::Result<Value> {
    /* 发布候选可以升级到同号正式版。下载目录仍只识别正式版命名。 */
    let (numeric, rc) = match base.split_once("-rc.") {
        Some((core, n)) if n.parse::<u32>().is_ok_and(|v| v > 0 && v.to_string() == n) => {
            (core, true)
        }
        _ => (base, false),
    };
    let Some(current) = version(numeric) else {
        return Ok(Value::Null);
    };
    let entries = match fs::read_dir(dir) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Value::Null),
        result => result?,
    };
    let newest = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let ver = candidate(&name, os, arch)?;
            if ver < current || (ver == current && !rc) {
                return None;
            }
            let file = regular(&entry.path(), 1024 * 1024 * 1024)?;
            Some((ver, name, file))
        })
        .max_by_key(|(v, n, _)| (*v, !n.ends_with("-Offline.exe")));
    let Some(([major, minor, patch], name, file)) = newest else {
        return Ok(Value::Null);
    };
    let notes = sidecar(&dir.join(format!("{name}.notes.txt")));
    let digest = verified_digest(file, dir, &name);
    let signature = publisher_status(dir, &name, digest.as_deref(), notes.as_deref(), PUBLISHER);
    /* 未签名的说明不能作为可信升级指引显示给用户。 */
    let notes = notes.filter(|_| signature == "valid").unwrap_or_default();
    let verified = digest.is_some();
    Ok(
        json!({"filename":name,"version":format!("{major}.{minor}.{patch}"),"verified":verified,"notes":notes,"signature":signature}),
    )
}

/** 候选版应能升级到同号正式版，缺少签名的文件不能被误标为可信。 */
#[test]
fn candidate_recognizes_stable_without_trusting_digest() {
    let dir = std::env::temp_dir().join(format!("lendusb-upgrade-{:x}", getrandom::u64().unwrap()));
    fs::create_dir(&dir).unwrap();
    let name = "LendUSB-Setup-1.0.0-x64.exe";
    fs::write(dir.join(name), b"abc").unwrap();
    fs::write(
        dir.join(format!("{name}.sha256")),
        format!("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  {name}"),
    )
    .unwrap();
    let info = scan(&dir, "windows", "x86_64", "1.0.0-rc.1").unwrap();
    let same = scan(&dir, "windows", "x86_64", "1.0.0").unwrap();
    fs::remove_dir_all(&dir).unwrap();
    assert_eq!(info["version"], "1.0.0");
    assert_eq!(info["verified"], true);
    assert_eq!(info["signature"], "missing");
    assert!(same.is_null());
}

/** 即使包与旁置摘要同时被替换，也必须独立验证发布者对文件名、包和说明的签名。 */
#[test]
fn update_requires_authentic_signature() {
    let dir =
        std::env::temp_dir().join(format!("lendusb-signature-{:x}", getrandom::u64().unwrap()));
    fs::create_dir(&dir).unwrap();
    let name = "LendUSB-Setup-1.0.0-x64.exe";
    fs::write(dir.join(name), b"abc").unwrap();
    fs::write(
        dir.join(format!("{name}.sha256")),
        format!("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  {name}"),
    )
    .unwrap();
    fs::write(dir.join(format!("{name}.notes.txt")), b"untrusted").unwrap();
    fs::write(dir.join(format!("{name}.sig")), b"bad").unwrap();
    let info = scan(&dir, "windows", "x86_64", "0.9.0").unwrap();
    fs::remove_dir_all(&dir).unwrap();
    assert_eq!(info["verified"], true);
    assert_eq!(info["signature"], "invalid");
    assert_eq!(info["notes"], "");
}

/** 与 Python 发布工具的一次性签名向量互操作，仓库中只记录公钥与签名，不记录签名私钥。 */
#[test]
fn python_signature_binds_package_and_notes() {
    let dir = std::env::temp_dir().join(format!("lendusb-vector-{:x}", getrandom::u64().unwrap()));
    fs::create_dir(&dir).unwrap();
    let name = "LendUSB-Setup-1.0.0-x64.exe";
    let digest = Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    let key = Some("c717af8f8fbe6ceb0fa49e260f98f228ab95d74a9c45f006f124acc154cb876c");
    let signature = [
        250, 186, 34, 1, 222, 80, 147, 205, 198, 104, 242, 176, 5, 15, 132, 58, 246, 81, 114, 177,
        97, 89, 83, 64, 125, 82, 90, 57, 95, 217, 97, 155, 53, 174, 4, 114, 15, 241, 115, 12, 108,
        108, 184, 24, 148, 46, 239, 169, 59, 108, 172, 247, 79, 229, 203, 25, 49, 39, 78, 17, 144,
        139, 216, 11,
    ];
    let notes = Some("v1\r\n");
    fs::write(dir.join(format!("{name}.sig")), signature).unwrap();
    assert_eq!(publisher_status(&dir, name, digest, notes, key), "valid");
    assert_eq!(
        publisher_status(&dir, name, digest, notes, None),
        "unconfigured"
    );
    assert_eq!(
        publisher_status(&dir, name, digest, Some("v1\n"), key),
        "invalid"
    );
    assert_eq!(
        publisher_status(&dir, name, Some(&"0".repeat(64)), notes, key),
        "invalid"
    );
    let other = "LendUSB-Setup-1.0.1-x64.exe";
    fs::write(dir.join(format!("{other}.sig")), signature).unwrap();
    assert_eq!(publisher_status(&dir, other, digest, notes, key), "invalid");
    fs::remove_dir_all(&dir).unwrap();
}
