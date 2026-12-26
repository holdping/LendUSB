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
        serde_json::json!({"filename":name,"version":"0.10.0","verified":true,"notes":"新版说明"})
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
fn verified(file: fs::File, dir: &Path, name: &str) -> Option<bool> {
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
    Some(format!("{:x}", hash.finalize()).eq_ignore_ascii_case(expected))
}

/** 选最新适配版本，同版本优先标准包；无候选时不读取下载目录中的其他文件内容。 */
pub(super) fn scan(dir: &Path, os: &str, arch: &str, base: &str) -> io::Result<Value> {
    let Some(current) = version(base) else {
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
            if ver <= current {
                return None;
            }
            let file = regular(&entry.path(), 1024 * 1024 * 1024)?;
            Some((ver, name, file))
        })
        .max_by_key(|(v, n, _)| (*v, !n.ends_with("-Offline.exe")));
    let Some(([major, minor, patch], name, file)) = newest else {
        return Ok(Value::Null);
    };
    let notes = sidecar(&dir.join(format!("{name}.notes.txt"))).unwrap_or_default();
    let verified = verified(file, dir, &name).unwrap_or(false);
    Ok(
        json!({"filename":name,"version":format!("{major}.{minor}.{patch}"),"verified":verified,"notes":notes}),
    )
}
