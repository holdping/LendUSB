/*!
 * Windows SCM 适配。复用受安装器保护且已配置防火墙的桌面二进制，服务入口不创建窗口。
 * 服务身份独立于用户 DPAPI，只有本机提升后的管理员和 SYSTEM 能操作受管设备。
 */
use super::*;
use std::{
    os::windows::io::AsRawHandle,
    ptr::{null, null_mut},
    sync::atomic::AtomicPtr,
};
use tokio::net::windows::named_pipe::{
    ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions,
};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::{
        Authorization::ConvertStringSecurityDescriptorToSecurityDescriptorW, SECURITY_ATTRIBUTES,
    },
    Storage::FileSystem::SECURITY_IDENTIFICATION,
    System::{Pipes::GetNamedPipeServerProcessId, Services::*},
};
use winreg::{enums::HKEY_LOCAL_MACHINE, RegKey};

const NAME: &str = "LendUSB";
const PIPE: &str = r"\\.\pipe\LendUSB.Agent.v1";
static STOP: AtomicBool = AtomicBool::new(false);
static STATUS: AtomicPtr<std::ffi::c_void> = AtomicPtr::new(null_mut());

/** 固定系统名称转换为以零结尾的宽字符，绝不传入网页字符串。 */
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}
/** 读取机器级服务登记，与用户自启无关。 */
fn registration() -> io::Result<RegKey> {
    RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(r"SYSTEM\CurrentControlSet\Services\LendUSB")
}
/** 读不到已有配置也不能越过服务身份退回桌面。 */
pub(super) fn configured() -> bool {
    !matches!(registration(),Err(e) if e.kind()==io::ErrorKind::NotFound)
}
/** 仅 SCM 的自动类型计为开机启动。 */
pub(super) fn automatic() -> bool {
    registration()
        .and_then(|k| k.get_value::<u32, _>("Start"))
        .is_ok_and(|n| n == SERVICE_AUTO_START)
}
/** Windows 不信任没有 SCM 登记的同名管道。 */
pub(super) fn present() -> bool {
    false
}

/** 查询当前由 SCM 启动的独立服务进程，避免本地抢占管道伪造响应。 */
fn process(running: bool) -> Option<u32> {
    unsafe {
        let manager = OpenSCManagerW(null(), null(), SC_MANAGER_CONNECT);
        if manager.is_null() {
            return None;
        }
        let svc = OpenServiceW(manager, wide(NAME).as_ptr(), SERVICE_QUERY_STATUS);
        CloseServiceHandle(manager);
        if svc.is_null() {
            return None;
        }
        let mut info = SERVICE_STATUS_PROCESS::default();
        let mut needed = 0;
        let ok = QueryServiceStatusEx(
            svc,
            SC_STATUS_PROCESS_INFO,
            (&mut info as *mut SERVICE_STATUS_PROCESS).cast(),
            std::mem::size_of_val(&info) as u32,
            &mut needed,
        );
        CloseServiceHandle(svc);
        (ok != 0 && (!running || info.dwCurrentState == SERVICE_RUNNING) && info.dwProcessId != 0)
            .then_some(info.dwProcessId)
    }
}

/** 禁止服务模拟调用者，在任何载荷写入前核对内核报告的对端进程。 */
pub(super) async fn connect() -> io::Result<NamedPipeClient> {
    let client = ClientOptions::new()
        .security_qos_flags(SECURITY_IDENTIFICATION)
        .open(PIPE)?;
    let mut id = 0;
    if unsafe { GetNamedPipeServerProcessId(client.as_raw_handle(), &mut id) } == 0
        || process(true) != Some(id)
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(client)
}

/** 显式受保护 DACL，拒绝远程访问。系统复制描述符后立即释放临时内存。 */
fn pipe(first: bool) -> io::Result<NamedPipeServer> {
    unsafe {
        let mut descriptor = null_mut();
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            wide("D:P(A;;GA;;;SY)(A;;GA;;;BA)").as_ptr(),
            1,
            &mut descriptor,
            null_mut(),
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let mut attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor,
            bInheritHandle: 0,
        };
        let server = ServerOptions::new()
            .first_pipe_instance(first)
            .reject_remote_clients(true)
            .create_with_security_attributes_raw(
                PIPE,
                (&mut attributes as *mut SECURITY_ATTRIBUTES).cast(),
            );
        LocalFree(descriptor);
        server
    }
}
/** 抢占或配置冲突时拒绝启动。 */
pub(super) fn listen() -> io::Result<NamedPipeServer> {
    pipe(true)
}

/** 上报真实启动和停止状态，只有准备好监听的进程才能接受停止操作。 */
fn report(state: u32, error: u32) {
    let handle = STATUS.load(Ordering::Acquire);
    if !handle.is_null() {
        let ready = state == SERVICE_RUNNING;
        let status = SERVICE_STATUS {
            dwServiceType: SERVICE_WIN32_OWN_PROCESS,
            dwCurrentState: state,
            dwControlsAccepted: if ready {
                SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN
            } else {
                0
            },
            dwWin32ExitCode: error,
            dwWaitHint: if state == SERVICE_START_PENDING {
                30000
            } else {
                0
            },
            ..Default::default()
        };
        unsafe {
            SetServiceStatus(handle, &status);
        }
    }
}
/** 先创建下一实例再交出已有管道，限制并发并定期检查停机信号。 */
pub(super) async fn run(mut server: NamedPipeServer) -> io::Result<()> {
    report(SERVICE_RUNNING, 0);
    let slots = std::sync::Arc::new(tokio::sync::Semaphore::new(12));
    while !STOP.load(Ordering::Acquire) {
        let Ok(res) = timeout(Duration::from_millis(150), server.connect()).await else {
            continue;
        };
        res?;
        let stream = std::mem::replace(&mut server, pipe(false)?);
        if let Ok(permit) = slots.clone().try_acquire_owned() {
            tokio::spawn(async move {
                let _permit = permit;
                accept(stream).await;
            });
        }
    }
    Ok(())
}
/** 控制回调只记录信号，不等待异步任务。 */
unsafe extern "system" fn signal(code: u32) {
    if matches!(code, SERVICE_CONTROL_STOP | SERVICE_CONTROL_SHUTDOWN) {
        STOP.store(true, Ordering::Release);
        report(SERVICE_STOP_PENDING, 0);
    }
}
/** 服务入口只接受 SCM 分派，手工传入启动参数不能打开管理管道。 */
unsafe extern "system" fn main_service(_: u32, _: *mut *mut u16) {
    let handle = RegisterServiceCtrlHandlerW(wide(NAME).as_ptr(), Some(signal));
    if handle.is_null() {
        return;
    }
    STATUS.store(handle, Ordering::Release);
    report(SERVICE_START_PENDING, 0);
    let ok = std::panic::catch_unwind(serve).is_ok_and(|r| r.is_ok());
    report(SERVICE_STOPPED, if ok { 0 } else { 1067 });
}
/** 服务表和名称在阻塞分派返回前一直有效。 */
pub(crate) fn dispatcher() {
    let mut name = wide(NAME);
    let table = [
        SERVICE_TABLE_ENTRYW {
            lpServiceName: name.as_mut_ptr(),
            lpServiceProc: Some(main_service),
        },
        SERVICE_TABLE_ENTRYW::default(),
    ];
    unsafe {
        StartServiceCtrlDispatcherW(table.as_ptr());
    }
}

/** 只从系统目录启动 SCM 工具，不解释本地化文字。 */
fn sc(args: &[&str]) -> Result<()> {
    let mut cmd = std::process::Command::new(
        crate::agent::guard::system_directory()
            .ok_or_else(offline)?
            .join("sc.exe"),
    );
    cmd.args(args);
    if transport::execute(cmd, 20)?.0 {
        Ok(())
    } else {
        Err(fail(
            "PERMISSION_DENIED",
            "无法管理 LendUSB 服务，请在管理员终端核对服务状态。",
        ))
    }
}

/** 服务仅允许固定的 Program Files 安装位置，拒绝自定义的用户可写路径与目录联接。 */
fn image() -> Result<String> {
    use std::os::windows::fs::MetadataExt;
    let base: String = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey(r"SOFTWARE\Microsoft\Windows\CurrentVersion")
        .and_then(|k| k.get_value("ProgramFilesDir"))
        .map_err(|_| offline())?;
    let dir = std::path::Path::new(&base).join(NAME);
    let file = dir.join("portbridge.exe");
    if std::env::current_exe().ok().as_deref() != Some(&dir.join("lendusb.exe"))
        || [&dir, &file].iter().any(|path| {
            !std::fs::symlink_metadata(path).is_ok_and(|m| m.file_attributes() & 0x400 == 0)
        })
    {
        return Err(fail(
            "PERMISSION_DENIED",
            "系统服务仅支持从默认 Program Files 安装目录启用。",
        ));
    }
    Ok(format!("\"{}\" --lendusb-service", file.display()))
}

/** 安装失败回滚新登记。停止后等待 SCM 确认，绝不强杀旧进程。 */
pub(super) fn control(action: &str) -> Result<()> {
    if action == "install" {
        if configured() {
            return Err(invalid());
        }
        sc(&["create", NAME, "binPath=", &image()?, "start=", "auto"])?;
        /* 仅对异常退出执行退避重启；管理员主动停止时不重启。 */
        if let Err(e) = sc(&[
            "failure",
            NAME,
            "reset=",
            "86400",
            "actions=",
            "restart/10000/restart/30000/restart/120000",
        ])
        .and_then(|_| sc(&["start", NAME]))
        {
            let _ = sc(&["delete", NAME]);
            return Err(e);
        }
        return Ok(());
    }
    if !configured() {
        return Err(invalid());
    }
    if matches!(action, "restart" | "stop" | "remove") && process(true).is_some() {
        sc(&["stop", NAME])?;
        for _ in 0..80 {
            if !present_process() {
                break;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
        if present_process() {
            return Err(offline());
        }
    }
    match action {
        "start" | "restart" => sc(&["start", NAME]),
        "remove" => sc(&["delete", NAME]),
        "stop" => Ok(()),
        _ => Err(invalid()),
    }
}

/** 进入停止等待时进程仍存在，须区分彻底停止和已停止接收请求。 */
fn present_process() -> bool {
    process(false).is_some()
}
