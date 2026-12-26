/*!
 * 单文件分发，主程序通过仅父子持有的匿名管道唤起同一可执行文件的 Agent 入口。
 * 不创建网络管理端口，不搜索工作目录，不运行 shell，也不请求提权。
 */
#[cfg(feature = "desktop")]
use super::parse;
use super::{dispatch, fail, inventory, Backend, Device, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    io::{Read, Write},
    net::{Ipv4Addr, SocketAddrV4, TcpStream},
    path::PathBuf,
    process::{Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};

/* 匿名管道仅服务于桌面与其子进程；后台服务直接收发有界控制帧。 */
#[cfg(feature = "desktop")]
use std::{
    io::{BufRead, BufReader},
    process::Child,
    sync::mpsc,
};

pub(crate) const ENDPOINT: &str = "stdio://usbbridge-agent";
const LIMIT: usize = 1 << 20;

/** 单次入口用 EOF 分帧，常驻入口按行拆分紧凑 JSON。 */
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    command: String,
    payload: Value,
}

/** 将网关输出限制在 1 MiB 内，不允许无界增长。 */
fn limited(input: impl Read) -> Result<Vec<u8>> {
    let mut buf = Vec::new();
    input
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut buf)
        .map_err(|_| failed())?;
    if buf.len() > LIMIT {
        return Err(too_large());
    }
    Ok(buf)
}

/** 统一管道中断的错误，防止用户盲目重试可能已经执行过的写操作。 */
fn failed() -> crate::IpcErrorPayload {
    fail(
        "TRANSPORT_UNAVAILABLE",
        "本地 Agent 或工具未正常返回，请先刷新设备状态。",
    )
}

/** 对异常请求和异常子进程输出使用同一上限。 */
fn too_large() -> crate::IpcErrorPayload {
    fail("RESOURCE_EXHAUSTED", "本地 IPC 数据超过 1 MiB。")
}

/** 后台并行收集输出，避免阻塞管道。超时时回收子进程，绝不自动重放。 */
pub(super) fn execute(mut cmd: Command, seconds: u64) -> Result<(bool, Vec<u8>, Vec<u8>)> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::PermissionDenied {
                permission()
            } else {
                failed()
            }
        })?;
    let out = child.stdout.take().ok_or_else(failed)?;
    let err = child.stderr.take().ok_or_else(failed)?;
    let stdout = std::thread::spawn(move || limited(out));
    let stderr = std::thread::spawn(move || limited(err));
    let deadline = Instant::now() + Duration::from_secs(seconds);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return Ok((
                    status.success(),
                    stdout.join().map_err(|_| failed())??,
                    stderr.join().map_err(|_| failed())??,
                ))
            }
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(fail(
                    "TRANSPORT_UNAVAILABLE",
                    "操作超时。请刷新确认实际状态后再继续。",
                ));
            }
        }
    }
}

/** 普通用户会收到明确提示，Agent 不自动切换身份。 */
fn permission() -> crate::IpcErrorPayload {
    fail(
        "PERMISSION_DENIED",
        if cfg!(windows) {
            "权限不足。请以管理员身份重新打开 LendUSB 后再操作。"
        } else {
            "权限不足，请检查 USB/IP 工具与内核模块的访问权限。"
        },
    )
}

/** 原生端只读系统登记，不从进程工作目录或 PATH 获取程序。 */
pub(super) struct Native;
impl Native {
    /** 自动发现两种角色的工具，平台不支持或没有程序时返回空。 */
    pub(super) fn tool(host: bool) -> Option<PathBuf> {
        #[cfg(windows)]
        {
            super::windows_tools::tool(host)
        }
        #[cfg(target_os = "linux")]
        {
            super::linux::enabled(host).then(|| PathBuf::from("/usr/lib/portbridge/driver.py"))
        }
        #[cfg(target_os = "macos")]
        {
            let _ = host;
            None
        }
    }
}

/** 将系统命令失败分类，驱动冲突只给提示，不自动采用 force。 */
impl Backend for Native {
    /** 单帧入口同样禁止回落至明文远端调用。 */
    fn secured(&self) -> bool {
        true
    }
    /** 只有常驻进程初始化会话，旧版 CLI 和网络预览不参与监控。 */
    fn tracker(&self) -> Option<&super::recovery::Tracker> {
        super::recovery::SESSION.get()
    }
    /** 检查本机是否存在共享工具，避免缺少角色时诊断无关的环回服务。 */
    fn has_host_tool(&self) -> bool {
        Self::tool(true).is_some()
    }

    fn windows(&self) -> bool {
        cfg!(windows)
    }
    fn addresses(&self) -> Vec<Ipv4Addr> {
        inventory::addresses()
    }

    /** 每个工具调用只使用后端生成的参数；stderr 用于分类而不直接显示。 */
    fn run(&self, host: bool, args: &[&str]) -> Result<String> {
        #[cfg(target_os = "linux")]
        if self.secured() {
            return super::linux::run(host, args);
        }
        let path = Self::tool(host).ok_or_else(|| {
            fail(
                "UNSUPPORTED",
                match (cfg!(windows), host) {
                    (true, true) => "请先在本机安装 usbipd-win 并启动服务。",
                    (true, false) => "请安装 usbip-win2 和虚拟 USB 驱动，重启后刷新。",
                    _ => "请检查 usbip 工具与内核模块。此操作仅支持 Windows 和 Linux。",
                },
            )
        })?;
        #[cfg(windows)]
        if !host {
            super::windows_tools::check_client(&path)?;
        }
        let mut cmd = Command::new(&path);
        cmd.args(args);
        if let Some(parent) = path.parent() {
            cmd.current_dir(parent);
        }
        if !cfg!(windows) {
            cmd.env("LC_ALL", "C")
                .env("PATH", "/usr/sbin:/usr/bin:/sbin:/bin");
        }
        let (ok, out, err) = execute(cmd, 8)?;
        let text = String::from_utf8_lossy(&out).into_owned();
        if !ok {
            let detail = format!("{} {}", text, String::from_utf8_lossy(&err)).to_lowercase();
            if [
                "administrator",
                "access denied",
                "permission denied",
                "access is denied",
                "管理员",
                "拒绝访问",
                "operation not permitted",
            ]
            .iter()
            .any(|s| detail.contains(s))
            {
                return Err(permission());
            }
            if detail.contains("--force") {
                return Err(fail(
                    "DRIVER_BUSY",
                    "USB 驱动存在冲突，未强制绑定。请先处理过滤驱动冲突。",
                ));
            }
            if detail.contains("busy") || detail.contains("in use") {
                return Err(fail("DRIVER_BUSY", "设备正在使用，请先关闭占用它的程序。"));
            }
            return Err(fail(
                "TRANSFER_FAILED",
                if host {
                    "共享工具执行失败，请检查服务、权限和本机驱动后刷新。"
                } else {
                    "接入工具执行失败，请检查虚拟 USB 驱动、权限和网络后刷新。"
                },
            ));
        }
        Ok(text)
    }

    /** 发送一次只读 DEVLIST，数据面导入仍由系统工具持有，禁止连接任意端口。 */
    fn discover(&self, host: Ipv4Addr) -> Result<Vec<Device>> {
        if !host.is_loopback() {
            return super::secure::list(host);
        }
        let unavailable = |_| {
            fail(
                "TRANSPORT_UNAVAILABLE",
                "无法访问共享电脑。请检查地址、USB/IP 服务和 TCP 3240。",
            )
        };
        let timeout = Duration::from_secs(3);
        let mut socket = TcpStream::connect_timeout(&SocketAddrV4::new(host, 3240).into(), timeout)
            .map_err(unavailable)?;
        socket
            .set_read_timeout(Some(timeout))
            .map_err(unavailable)?;
        socket
            .set_write_timeout(Some(timeout))
            .map_err(unavailable)?;
        socket
            .write_all(&[1, 17, 128, 5, 0, 0, 0, 0])
            .map_err(unavailable)?;
        inventory::decode_list(host, DeadlineReader(socket, Instant::now() + timeout))
    }
}

/** 逐次收紧剩余超时，防止慢速分片让恢复线程永久等待。 */
struct DeadlineReader(TcpStream, Instant);
impl Read for DeadlineReader {
    /** TCP 读取共享单一截止时间，不为每条 USB 记录重新计时。 */
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let remaining = self.1.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(std::io::ErrorKind::TimedOut.into());
        }
        self.0.set_read_timeout(Some(remaining))?;
        self.0.read(buf)
    }
}

/** 限制单行大小，截断的最后一帧不能被当成完整写请求。 */
#[cfg(feature = "desktop")]
fn line(input: &mut impl BufRead) -> Result<Option<Vec<u8>>> {
    let mut bytes = Vec::new();
    let n = input
        .take((LIMIT + 2) as u64)
        .read_until(b'\n', &mut bytes)
        .map_err(|_| failed())?;
    if n == 0 {
        return Ok(None);
    }
    if n > LIMIT + 1 {
        return Err(too_large());
    }
    if bytes.pop() != Some(b'\n') {
        return Err(failed());
    }
    Ok(Some(bytes))
}

/** 同一时间只交换一个本地帧。信道断开或超时后销毁旧管道，避免错配迟到的响应。 */
#[cfg(feature = "desktop")]
struct Session {
    child: Child,
    requests: mpsc::Sender<Vec<u8>>,
    replies: mpsc::Receiver<Result<Vec<u8>>>,
}
#[cfg(feature = "desktop")]
static RESIDENT: Mutex<Option<Session>> = Mutex::new(None);

#[cfg(feature = "desktop")]
static EXITING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/** 调用方已排除设备写入。在退出前停止接受新请求，后台回收子进程后再退出桌面。 */
#[cfg(feature = "desktop")]
pub(crate) fn shutdown(app: tauri::AppHandle) {
    if !EXITING.swap(true, std::sync::atomic::Ordering::AcqRel) {
        std::thread::spawn(move || {
            if let Ok(mut slot) = RESIDENT.lock() {
                *slot = None;
            }
            app.exit(0);
        });
    }
}

#[cfg(feature = "desktop")]
impl Session {
    /** 只启动当前程序自身，匿名管道独占，无网络管理口或命令解释器。 */
    fn open() -> Result<Self> {
        let mut cmd = Command::new(std::env::current_exe().map_err(|_| failed())?);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let mut child = cmd
            .arg("--usbbridge-agent-resident")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| failed())?;
        let mut tx = child.stdin.take().ok_or_else(failed)?;
        let mut rx = BufReader::new(child.stdout.take().ok_or_else(failed)?);
        let (requests, inbox) = mpsc::channel::<Vec<u8>>();
        let (outbox, replies) = mpsc::channel();
        std::thread::spawn(move || {
            for bytes in inbox {
                if tx
                    .write_all(&bytes)
                    .and_then(|_| tx.write_all(b"\n"))
                    .and_then(|_| tx.flush())
                    .is_err()
                {
                    break;
                }
                match line(&mut rx) {
                    Ok(Some(raw)) => {
                        if outbox.send(Ok(raw)).is_err() {
                            break;
                        }
                    }
                    Err(e) => {
                        let _ = outbox.send(Err(e));
                        break;
                    }
                    Ok(None) => break,
                }
            }
        });
        Ok(Self {
            child,
            requests,
            replies,
        })
    }

    /** 外层错误代表管道失效，内层错误由 Agent 正常返回，不应清空监控状态。 */
    fn exchange(&self, bytes: Vec<u8>, seconds: u64) -> Result<Result<Value>> {
        self.requests.send(bytes).map_err(|_| failed())?;
        let raw = self
            .replies
            .recv_timeout(Duration::from_secs(seconds))
            .map_err(|_| failed())??;
        serde_json::from_slice(&raw).map_err(|_| failed())
    }
}

/** 管道中断或显式退出时回收子进程，桌面意外关闭时另由 stdin 的 EOF 结束。 */
#[cfg(feature = "desktop")]
impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/** 统一公开等待预算供路由和测试使用，独立执行的读取无需获取管道。 */
#[cfg(feature = "desktop")]
fn pipe_timeout(command: &str) -> Option<u64> {
    match command {
        "PEER_VERSION" | "DISCOVER_HOSTS" | "DEVICE_LIST" => None,
        "CLAIM" | "RESUME_CLAIM" | "CONFIGURE_ROLES" => Some(120),
        "STATUS" | "RECOVERY_LIST" | "DISMISS_RECOVERY" => Some(12),
        _ => Some(75),
    }
}

/** 慢诊断不得占用监控会话，写等待预算应覆盖后台端口检查和完整回读。 */
#[cfg(feature = "desktop")]
#[test]
fn independent_reads_and_write_deadline() {
    assert_eq!(pipe_timeout("DIAGNOSE"), Some(75));
    assert_eq!(pipe_timeout("DEVICE_LIST"), None);
    assert_eq!(pipe_timeout("PORT_LIST"), Some(75));
    assert_eq!(pipe_timeout("STATUS"), Some(12));
}

/** 后台检查八秒、网络三次三秒以及六次工具八秒，再加两秒回读间隔。 */
#[cfg(feature = "desktop")]
#[test]
fn write_covers_monitor_and_confirmation() {
    assert!(pipe_timeout("CLAIM").unwrap() > 8 + 9 + 6 * 8 + 2);
    assert_eq!(pipe_timeout("RESUME_CLAIM"), pipe_timeout("CLAIM"));
    /* 用户写操作不得阻塞等待数十秒的后台恢复，避免连带销毁整个管道。 */
    let lock = Mutex::new(());
    let guard = driver_slot(&lock).unwrap();
    assert_eq!(driver_slot(&lock).unwrap_err().code, "DRIVER_BUSY");
    drop(guard);
    assert!(driver_slot(&lock).is_ok());
}

/** 无会话状态的读取使用独立阻塞线程，保留网关读锁、参数白名单和工具超时。 */
#[cfg(feature = "desktop")]
pub(crate) fn call(command: String, payload: Value) -> Result<Value> {
    if let Some(result) = super::service::route(&command, &payload) {
        return result;
    }
    if super::service::managed() {
        parse(&command, payload.clone())?;
        if command == "CONFIGURE_ROLES" {
            return dispatch(&Native, &command, payload);
        }
        if command == "SET_AUTOSTART" {
            return super::secure::desktop_startup(payload["enabled"].as_bool());
        }
        let mut result = super::service::rpc(&command, payload)?;
        if command == "SECURITY_STATUS" {
            result["autostart"] = super::secure::desktop_startup(None).unwrap_or(false.into());
        }
        return Ok(result);
    }
    let frame = Envelope { command, payload };
    let bytes = serde_json::to_vec(&frame).map_err(|_| failed())?;
    if bytes.len() > LIMIT {
        return Err(too_large());
    }
    let Some(seconds) = pipe_timeout(&frame.command) else {
        return dispatch(&Native, &frame.command, frame.payload);
    };
    parse(&frame.command, frame.payload)?;
    let mut slot = RESIDENT.lock().map_err(|_| failed())?;
    if EXITING.load(std::sync::atomic::Ordering::Acquire) {
        return Err(failed());
    }
    if slot.is_none() {
        *slot = Some(Session::open()?);
    }
    let result = slot.as_ref().ok_or_else(failed)?.exchange(bytes, seconds);
    if result.is_err() {
        *slot = None;
    }
    result?
}

/** 等待短时端口枚举，若后台仍在进行驱动操作则明确返回忙碌，不阻塞至管道超时。 */
fn driver_slot(lock: &Mutex<()>) -> Result<std::sync::MutexGuard<'_, ()>> {
    let start = Instant::now();
    loop {
        match lock.try_lock() {
            Ok(guard) => return Ok(guard),
            Err(std::sync::TryLockError::WouldBlock)
                if start.elapsed() < Duration::from_millis(500) =>
            {
                std::thread::sleep(Duration::from_millis(20));
            }
            _ => return Err(fail("DRIVER_BUSY", "正在检查端口或恢复连接，请稍后重试。")),
        }
    }
}

/** 监控端口枚举与设备变更互斥，查询发现和渲染无需持有监控锁。 */
pub(super) fn handle(raw: &[u8]) -> Result<Value> {
    let req: Envelope = serde_json::from_slice(raw)
        .map_err(|_| fail("INVALID_ARGUMENT", "无法读取本地 IPC 请求。"))?;
    let _guard = if matches!(
        req.command.as_str(),
        "CLAIM"
            | "SET_UNATTENDED"
            | "CONFIGURE_ROLES"
            | "RESUME_CLAIM"
            | "RELEASE"
            | "EXPORT_DEVICE"
            | "UNEXPORT_DEVICE"
            | "FAVORITE_SET"
            | "FAVORITE_AUTOMATION"
            | "CANCEL_AUTOMATION"
            | "PAUSE_SHARING"
            | "RELAY_CONFIGURE"
            | "RELAY_DISABLE"
            | "FAVORITE_RESOLVE"
            | "DISMISS_RECOVERY"
            | "REVOKE_PEER"
    ) {
        Native.tracker().map(|t| driver_slot(&t.1)).transpose()?
    } else {
        None
    };
    dispatch(&Native, &req.command, req.payload)
}

/** 兼容旧版 EOF 单帧。常驻入口在请求之间保持监控，任意 EOF 都会退出。 */
#[cfg(feature = "desktop")]
pub(crate) fn serve(resident: bool) {
    let mut input = std::io::stdin().lock();
    let mut output = std::io::stdout().lock();
    if !resident {
        let result = limited(input).and_then(|raw| handle(&raw));
        let _ = serde_json::to_writer(output, &result);
        return;
    }
    super::recovery::start();
    loop {
        let raw = match line(&mut input) {
            Ok(Some(raw)) => raw,
            Ok(None) => break,
            Err(e) => {
                let _ = writeln!(output, "{}", serde_json::json!({"Err":e}));
                break;
            }
        };
        let Ok(mut bytes) = serde_json::to_vec(&handle(&raw)) else {
            break;
        };
        if bytes.len() > LIMIT {
            bytes = serde_json::json!({"Err":too_large()})
                .to_string()
                .into_bytes();
        }
        bytes.push(b'\n');
        if output
            .write_all(&bytes)
            .and_then(|_| output.flush())
            .is_err()
        {
            break;
        }
    }
}
