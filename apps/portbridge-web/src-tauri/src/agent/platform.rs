/*!
 * 桌面能力由本机运行时定义，局域网报文只发布数字版本和架构枚举。
 * 管理入口只接受预定义角色，不允许指定路径、工具参数或任意系统服务。
 */
use super::{fail, Result, Value};

/** 只公布数字版本，禁止把内核自定义后缀、主机名或发行版描述放进发现报文。 */
pub(super) fn version() -> String {
    static VERSION: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    VERSION.get_or_init(read_version).clone()
}

/** 每个进程只查询一次，避免发现探测反复启动外部工具。 */
fn read_version() -> String {
    #[cfg(windows)]
    let raw = {
        use winreg::{enums::HKEY_LOCAL_MACHINE, RegKey};
        RegKey::predef(HKEY_LOCAL_MACHINE)
            .open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion")
            .and_then(|k| k.get_value::<String, _>("CurrentBuildNumber"))
            .map(|build| format!("10.0.{build}"))
            .unwrap_or_default()
    };
    #[cfg(target_os = "linux")]
    let raw = std::fs::read_to_string("/etc/os-release")
        .unwrap_or_default()
        .lines()
        .find_map(|s| s.strip_prefix("VERSION_ID="))
        .unwrap_or("")
        .trim_matches('"')
        .to_owned();
    #[cfg(target_os = "macos")]
    let raw = std::process::Command::new("/usr/bin/sw_vers")
        .arg("-productVersion")
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
        .unwrap_or_default();
    if raw.split('.').count() <= 3
        && raw.split('.').all(|v| {
            !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()) && v.parse::<u16>().is_ok()
        })
    {
        raw
    } else {
        String::new()
    }
}

/** 仅 Linux 安装版含固定角色授权入口。 */
pub(super) fn can_configure() -> bool {
    cfg!(target_os = "linux")
        && std::path::Path::new("/usr/lib/portbridge/configure").is_file()
        && std::path::Path::new("/usr/bin/pkexec").is_file()
}

/** 防止单帧子进程触发授权框。仅当前常驻用户可提交，角色参数不接受自由文本。 */
pub(super) fn configure(share: bool, connect: bool) -> Result<Value> {
    if !can_configure() || super::recovery::SESSION.get().is_none() {
        return Err(fail("UNSUPPORTED", "请从 Linux 安装版主窗口配置本机角色。"));
    }
    let role = match (share, connect) {
        (true, true) => "both",
        (true, false) => "share",
        (false, true) => "connect",
        _ => return Err(fail("INVALID_ARGUMENT", "请选择本机角色。")),
    };
    let mut cmd = std::process::Command::new("/usr/bin/pkexec");
    cmd.args(["/usr/lib/portbridge/configure", role]);
    let (ok, _, err) = super::transport::execute(cmd, 90)?;
    if !ok {
        return Err(
            if String::from_utf8_lossy(&err).contains("PB_SETUP_FAILED") {
                fail(
                    "SECURITY_UNAVAILABLE",
                    "配置失败，请检查 USB/IP 工具、内核模块、现有绑定和 systemd 服务。",
                )
            } else {
                fail("PERMISSION_DENIED", "系统未授权，已取消本次配置。")
            },
        );
    }
    #[cfg(target_os = "linux")]
    super::secure::refresh_guard();
    Ok(Value::Bool(true))
}

/** Linux 登录启动只写当前用户自己的 XDG 文件。程序路径来自安装包，不能由 IPC 指定。 */
#[cfg(unix)]
pub(super) fn startup(change: Option<bool>) -> Result<bool> {
    if !cfg!(target_os = "linux") {
        return if change.is_none() {
            Ok(false)
        } else {
            Err(fail("UNSUPPORTED", "此平台暂不支持登录启动。"))
        };
    }
    let denied = || fail("PERMISSION_DENIED", "请检查当前用户的登录启动设置。");
    let home = std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or_else(denied)?;
    let dir = std::env::var_os("XDG_CONFIG_HOME")
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| home.join(".config"))
        .join("autostart");
    let path = dir.join("portbridge.desktop");
    let data =
        "[Desktop Entry]\nType=Application\nName=PortBridge\nExec=/usr/bin/portbridge --tray\n";
    if let Some(enabled) = change {
        if enabled {
            use std::io::Write;
            std::fs::create_dir_all(&dir).map_err(|_| denied())?;
            if std::fs::read_to_string(&path).ok().as_deref() != Some(data) {
                let mut file = std::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&path)
                    .map_err(|_| denied())?;
                file.write_all(data.as_bytes()).map_err(|_| denied())?;
            }
        } else if std::fs::read_to_string(&path).ok().as_deref() == Some(data) {
            std::fs::remove_file(&path).map_err(|_| denied())?;
        }
    }
    Ok(std::fs::read_to_string(path).ok().as_deref() == Some(data))
}
