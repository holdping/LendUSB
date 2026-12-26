/*!
 * 安全共享前必须独立核实 Windows 防火墙的活动策略。
 * 固定的只读脚本直接嵌入程序，防止从安装目录或网页载入可替换的检查命令。
 */

/** 仅安装并核验了隔离组件的 Linux 主机可作为共享端。 */
#[cfg(not(windows))]
pub(super) fn isolated() -> bool {
    #[cfg(target_os = "linux")]
    {
        super::linux::isolated()
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

/** 通过内核提供的系统目录定位 64 位系统工具，避免继承 PATH 或利用同名文件。 */
#[cfg(windows)]
pub(super) fn system_directory() -> Option<std::path::PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetSystemDirectoryW(buffer: *mut u16, size: u32) -> u32;
    }
    let mut path = [0u16; 512];
    /* 缓冲区在同步调用期间有效，返回值过长时绝不使用截断路径。 */
    let size = unsafe { GetSystemDirectoryW(path.as_mut_ptr(), path.len() as u32) } as usize;
    if size == 0 || size >= path.len() {
        return None;
    }
    Some(std::ffi::OsString::from_wide(&path[..size]).into())
}

/** 只在明确的成功分支返回约定退出码，策略限制、工具退出和超时均关闭共享入口。 */
#[cfg(windows)]
pub(super) fn isolated() -> bool {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    let Some(system) = system_directory() else {
        return false;
    };
    let home = system.join(r"WindowsPowerShell\v1.0");
    let check = include_str!("../../../../../packaging/windows/Guard.ps1");
    let command = format!(
        "$ErrorActionPreference='Stop'\n{}\nif (Test-PortBridgeIsolation) {{ exit 42 }}\nexit 1",
        check.trim_start_matches('\u{feff}')
    );
    let Ok(mut child) = Command::new(home.join("powershell.exe"))
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            &command,
        ])
        .current_dir(&system)
        .env("PSModulePath", home.join("Modules"))
        .env("PATH", &system)
        .creation_flags(0x0800_0000)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return false;
    };
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.code() == Some(42),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}
