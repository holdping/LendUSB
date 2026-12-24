/*!
 * 单文件分发，主程序通过仅父子持有的匿名管道唤起同一可执行文件的 Agent 入口。
 * 不创建网络管理端口，不搜索工作目录，不运行 shell，也不请求提权。
 */
use super::{dispatch, fail, inventory, parse, Backend, Device, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    io::{Read, Write},
    net::{Ipv4Addr, SocketAddrV4, TcpStream},
    path::PathBuf,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

pub(crate) const ENDPOINT: &str = "stdio://usbbridge-agent";
const LIMIT: usize = 1 << 20;

/** 每次只收一个命令，EOF 表示帧结束。 */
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
fn execute(
    mut cmd: Command,
    input: Option<Vec<u8>>,
    seconds: u64,
) -> Result<(bool, Vec<u8>, Vec<u8>)> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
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
    if let (Some(data), Some(mut writer)) = (input, child.stdin.take()) {
        std::thread::spawn(move || {
            let _ = writer.write_all(&data);
        });
    }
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
            "权限不足。请以管理员身份重新打开 PortBridge 后再操作。"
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
        #[cfg(not(windows))]
        {
            let _ = host;
            if cfg!(target_os = "linux") {
                return ["/usr/sbin/usbip", "/usr/bin/usbip", "/sbin/usbip"]
                    .into_iter()
                    .map(PathBuf::from)
                    .find(|p| p.is_file());
            }
            None
        }
    }
}

/** 将系统命令失败分类，驱动冲突只给提示，不自动采用 force。 */
impl Backend for Native {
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
        let (ok, out, err) = execute(cmd, None, 8)?;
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
        inventory::decode_list(host, socket)
    }
}

/** 由桌面端调用，重新打开当前程序本身，不依赖开发目录或额外安装的解释器。 */
pub(crate) fn call(command: String, payload: Value) -> Result<Value> {
    let frame = Envelope { command, payload };
    let bytes = serde_json::to_vec(&frame).map_err(|_| failed())?;
    if bytes.len() > LIMIT {
        return Err(too_large());
    }
    parse(&frame.command, frame.payload)?;
    let mut cmd = Command::new(std::env::current_exe().map_err(|_| failed())?);
    cmd.arg("--usbbridge-agent");
    /* 最长接入路径包含网络发现、写前端口表、一次写命令和最多四次只读复核。 */
    let seconds = match frame.command.as_str() {
        "DISCOVER_HOSTS" => 5,
        "REMOTE_LIST" | "DEVICE_LIST" | "PORT_LIST" | "STATUS" => 12,
        "DIAGNOSE" => 35,
        _ => 60,
    };
    let (ok, out, _) = execute(cmd, Some(bytes), seconds)?;
    if !ok {
        return Err(failed());
    }
    serde_json::from_slice::<Result<Value>>(&out).map_err(|_| failed())?
}

/** 独立 Agent 进程的入口。结构化返回 Result，不启动 WebView，不持久化硬件信息。 */
pub(crate) fn serve() {
    let result = limited(std::io::stdin().lock()).and_then(|raw| {
        let req: Envelope = serde_json::from_slice(&raw)
            .map_err(|_| fail("INVALID_ARGUMENT", "无法读取本地 IPC 请求。"))?;
        dispatch(&Native, &req.command, req.payload)
    });
    let _ = serde_json::to_writer(std::io::stdout().lock(), &result);
}
