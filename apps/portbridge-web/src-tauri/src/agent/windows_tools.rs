/*!
 * Windows USB/IP 工具发现。先查指定产品的机器级登记，再检查系统默认位置。
 * 目录由安装程序登记，文件名固定；拒绝用户级卸载项、网络共享和命令字符串。
 */
use super::{fail, Result};
use std::{
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
};
use windows_sys::Win32::{
    Security::WinTrust::{
        WinVerifyTrust, WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_DATA, WINTRUST_DATA_0,
        WINTRUST_FILE_INFO, WTD_CACHE_ONLY_URL_RETRIEVAL, WTD_CHOICE_FILE, WTD_UI_NONE,
    },
    Storage::FileSystem::GetDriveTypeW,
    System::WindowsProgramming::DRIVE_FIXED,
};
use winreg::{
    enums::{HKEY_LOCAL_MACHINE, KEY_QUERY_VALUE, KEY_WOW64_32KEY, KEY_WOW64_64KEY},
    RegKey,
};

const CLIENT_KEY: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{199505b0-b93d-4521-a8c7-897818e0205a}_is1";
const PROGRAM_FILES_KEY: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion";

/** 只查询指定的字符串值。视图不存在时允许继续查询下一处。 */
fn machine_value(key: &str, name: &str, view: u32) -> Option<String> {
    RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(key, KEY_QUERY_VALUE | view)
        .ok()?
        .get_value(name)
        .ok()
}

/** 仅接受普通盘符下的绝对目录，不展开环境变量或解析可执行命令。 */
fn registered_dir(dir: &str) -> Option<PathBuf> {
    let dir = dir.trim_end_matches('\\');
    let bytes = dir.as_bytes();
    if bytes.len() < 4 || !bytes[0].is_ascii_alphabetic() || &bytes[1..3] != b":\\" {
        return None;
    }
    let invalid = dir[3..].split('\\').any(|part| {
        part.is_empty()
            || part.ends_with([' ', '.'])
            || part
                .chars()
                .any(|c| c.is_control() || r#"/:*?"<>|%"#.contains(c))
    });
    (!invalid).then(|| PathBuf::from(dir))
}

/** 优先选择有效的 64 位登记。登记过期时仍按顺序检查 32 位登记和默认目录。 */
fn client_path(
    default: PathBuf,
    locations: [Option<String>; 2],
    exists: impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    locations
        .into_iter()
        .flatten()
        .filter_map(|dir| registered_dir(&dir))
        .map(|dir| dir.join("usbip.exe"))
        .chain([default])
        .find(|p| p.is_absolute() && exists(p))
}

/** 先检查磁盘类型，避免对映射的网络驱动器执行文件探测。 */
fn local_file(path: &Path) -> bool {
    let root: Vec<u16> = path.as_os_str().encode_wide().take(3).chain([0]).collect();
    /* 根路径以 NUL 结尾，缓冲区在同步调用返回之前始终有效。 */
    let kind = unsafe { GetDriveTypeW(root.as_ptr()) };
    kind == DRIVE_FIXED && path.is_file()
}

/** 使用机器级 ProgramFilesDir，避免继承调用方设置的工具根目录。 */
fn program_files() -> Option<PathBuf> {
    let dir = machine_value(PROGRAM_FILES_KEY, "ProgramFilesDir", KEY_WOW64_64KEY)?;
    registered_dir(&dir)
}

/** 共享端仍使用固定的系统安装位置。接入端只接受原厂产品键登记的目录。 */
pub(super) fn tool(host: bool) -> Option<PathBuf> {
    let base = program_files()?;
    if host {
        let path = base.join(r"usbipd-win\usbipd.exe");
        return local_file(&path).then_some(path);
    }
    let locations = [KEY_WOW64_64KEY, KEY_WOW64_32KEY]
        .map(|view| machine_value(CLIENT_KEY, "InstallLocation", view));
    client_path(base.join(r"USBip\usbip.exe"), locations, local_file)
}

/** 对系统默认路径以外的工具，在实际调用前核对 Windows 信任状态，不弹窗或联网。 */
pub(super) fn check_client(path: &Path) -> Result<()> {
    if program_files().is_some_and(|base| base.join(r"USBip\usbip.exe") == path) || trusted(path) {
        return Ok(());
    }
    Err(fail(
        "PERMISSION_DENIED",
        "无法验证自定义目录中的 USBip 程序签名，请检查官方安装包。",
    ))
}

/** Authenticode 仅在 Windows 返回零时通过。所有指针只在此次同步校验期间使用。 */
fn trusted(path: &Path) -> bool {
    let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut file = WINTRUST_FILE_INFO {
        cbStruct: std::mem::size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: name.as_ptr(),
        ..Default::default()
    };
    let mut data = WINTRUST_DATA {
        cbStruct: std::mem::size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut file },
        dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL,
        ..Default::default()
    };
    let mut policy = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    /* 使用文件联合体并保持默认的忽略状态句柄模式，无需在调用后释放状态。 */
    unsafe {
        WinVerifyTrust(
            std::ptr::null_mut(),
            &mut policy,
            std::ptr::addr_of_mut!(data).cast(),
        ) == 0
    }
}

/** 只提供虚拟的文件存在性查询，不触碰系统注册表及驱动。 */
#[cfg(all(test, windows))]
mod path_tests {
    use super::*;
    use std::path::Path;

    /** 在 Windows 上真实读取机器级根目录、检查本地盘并拒绝无签名文件。
     * 打包回归额外传入已验证的官方发行物做正向测试，不运行传入的文件。
     */
    #[test]
    fn machine_registry_and_local_trust() {
        assert!(program_files().unwrap().is_absolute());
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
        assert!(!trusted(&manifest));
        assert_eq!(
            check_client(&manifest).unwrap_err().code,
            "PERMISSION_DENIED"
        );
        if let Some(sample) = std::env::var_os("PORTBRIDGE_TEST_SIGNED_PE") {
            let path = Path::new(&sample);
            assert!(local_file(path) && trusted(path));
        }
    }

    /** B 机安装在 D 盘，系统默认位置不存在，两个注册表视图都应能发现。 */
    #[test]
    fn registered_client_on_another_drive() {
        let default = PathBuf::from(r"C:\Program Files\USBip\usbip.exe");
        let installed = Path::new(r"D:\ExampleApps\USBip\usbip.exe");
        for locations in [
            [Some(r"D:\ExampleApps\USBip\".into()), None],
            [None, Some(r"D:\ExampleApps\USBip".into())],
        ] {
            let found = client_path(default.clone(), locations, |candidate| {
                candidate == installed
            });
            assert_eq!(found.as_deref(), Some(installed));
        }
    }

    /** 程序不存在不能算作就绪。保持无登记的默认安装兼容。 */
    #[test]
    fn default_installation_and_missing_file() {
        let default = PathBuf::from(r"C:\Program Files\USBip\usbip.exe");
        assert_eq!(
            client_path(default.clone(), [None, None], |p| p == default),
            Some(default.clone())
        );
        assert!(client_path(
            default,
            [Some(r"D:\ExampleApps\USBip".into()), None],
            |_| false
        )
        .is_none());
    }

    /** 64 位登记过期时尝试另一个机器级视图，其次才是默认目录。 */
    #[test]
    fn stale_registration_does_not_shadow_a_valid_client() {
        let default = PathBuf::from(r"C:\Program Files\USBip\usbip.exe");
        let valid = PathBuf::from(r"D:\USBip\usbip.exe");
        let locations = [Some(r"D:\old".into()), Some(r"D:\USBip".into())];
        assert_eq!(
            client_path(default.clone(), locations.clone(), |p| p == valid),
            Some(valid)
        );
        assert_eq!(
            client_path(default.clone(), locations, |p| p == default),
            Some(default)
        );
    }

    /** 优先复用登记路径，不允许网页、用户 PATH、网络路径或带参数的命令提供候选。 */
    #[test]
    fn prefer_registered_tool_reject_untrusted_locations() {
        let default = PathBuf::from(r"C:\Program Files\USBip\usbip.exe");
        let path = client_path(
            default.clone(),
            [Some(r"D:\Apps 2\USBip".into()), None],
            |_| true,
        );
        assert_eq!(
            path.as_deref(),
            Some(Path::new(r"D:\Apps 2\USBip\usbip.exe"))
        );
        for invalid in [
            r"\\server\share",
            r"USBip",
            r"D:USBip",
            r"D:\Apps\..\Somewhere",
            r"D:\",
            r"D:\apps\command:stream",
            r#"D:\Apps" -x"#,
            r"D:\Apps.\USBip",
        ] {
            let path = client_path(default.clone(), [Some(invalid.into()), None], |candidate| {
                assert_eq!(candidate, default);
                false
            });
            assert!(path.is_none());
        }
    }
}
