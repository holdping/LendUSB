/*!
 * 同一台机器只允许受保护的本地端点进入常驻 Agent。桌面和 CLI 使用相同的有界帧，
 * 服务控制由调用方执行，绝不让本地请求指定程序、命令行或服务名。
 */
use super::{discovery, fail, recovery, secure, transport, Result};
use serde_json::{json, Value};
use std::{
    io,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    time::timeout,
};

#[cfg_attr(unix, path = "service/unix.rs")]
#[cfg_attr(windows, path = "service/windows.rs")]
mod os;
#[cfg(windows)]
pub(crate) use os::dispatcher;

const LIMIT: usize = 1 << 20;
static SERVER: AtomicBool = AtomicBool::new(false);
const VERSION: &str = env!("CARGO_PKG_VERSION");

/** 仅由真正持有监听端点的进程启动自动任务。 */
pub(super) fn serving() -> bool {
    SERVER.load(Ordering::Acquire)
}

/** 服务不可用时保持原来的归属，禁止自动退回桌面身份重放命令。 */
fn offline() -> crate::IpcErrorPayload {
    fail(
        "SERVICE_UNAVAILABLE",
        if cfg!(windows) {
            "后台服务未响应。请检查版本，并以管理员身份核对服务状态。"
        } else {
            "后台服务未响应。请用启用服务的普通账户检查服务状态和版本。"
        },
    )
}

/** 不接受额外字段、路径，写操作必须显式选择目标。 */
pub(super) fn invalid() -> crate::IpcErrorPayload {
    fail(
        "INVALID_ARGUMENT",
        "请检查命令、参数和目标，使用 lendusb help 查看用法。",
    )
}

/** 限制单帧的内存和等待时间，长度不足时绝不执行部分内容。 */
async fn read(stream: &mut (impl AsyncRead + Unpin)) -> io::Result<Vec<u8>> {
    let n = stream.read_u32().await? as usize;
    if n == 0 || n > LIMIT {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut buf = vec![0; n];
    stream.read_exact(&mut buf).await?;
    Ok(buf)
}

/** 单请求单应答，客户端超时后不重试任何一次驱动写入。 */
async fn write(stream: &mut (impl AsyncWrite + Unpin), data: &[u8]) -> io::Result<()> {
    if data.is_empty() || data.len() > LIMIT {
        return Err(io::ErrorKind::InvalidData.into());
    }
    stream.write_u32(data.len() as u32).await?;
    stream.write_all(data).await?;
    stream.flush().await
}

/** 自有运行时只做本地通信，调用方不需要启动 WebView 和图形事件循环。 */
fn runtime() -> Result<tokio::runtime::Runtime> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| offline())
}

/** 版本字段在服务端同步核对，版本错配不会落到旧协议。 */
pub(super) fn rpc(command: &str, payload: Value) -> Result<Value> {
    let data = serde_json::to_vec(&json!({"version":VERSION,"command":command,"payload":payload}))
        .map_err(|_| invalid())?;
    if data.len() > LIMIT {
        return Err(invalid());
    }
    let secs = if command == "SERVICE_STATUS" { 16 } else { 125 };
    let response = runtime()?
        .block_on(async {
            timeout(Duration::from_secs(secs), async {
                let mut stream = os::connect().await?;
                write(&mut stream, &data).await?;
                read(&mut stream).await
            })
            .await
        })
        .map_err(|_| offline())?
        .map_err(|_| offline())?;
    serde_json::from_slice(&response).map_err(|_| offline())?
}

/** 单连接双向鉴别由平台层完成，服务不转发登录设置或桌面提权动作。 */
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Frame {
    version: String,
    command: String,
    payload: Value,
}

/** 仅允许已定义的固定协议。服务控制不能通过本地消息递归执行。 */
fn handle(bytes: &[u8]) -> Result<Value> {
    let Frame {
        version,
        command,
        payload,
    } = serde_json::from_slice(bytes).map_err(|_| invalid())?;
    if version != VERSION {
        return Err(fail(
            "VERSION_MISMATCH",
            "命令行、桌面与后台服务版本不同，请更新并重启服务。",
        ));
    }
    match command.as_str() {
        "SERVICE_STATUS" if payload == json!({}) => secure::unattended::snapshot(),
        "SERVICE_CONTROL" | "SET_AUTOSTART" | "CONFIGURE_ROLES" => Err(invalid()),
        "BACKUP" if payload == json!({}) => secure::unattended::backup(),
        "RESTORE" => secure::unattended::restore(payload),
        _ => {
            let mut response = transport::handle(
                &serde_json::to_vec(&json!({"command":command,"payload":payload}))
                    .map_err(|_| invalid())?,
            )?;
            /* UDP 监听只由服务进程持有，桌面的监听标志不代表后台状态。 */
            if command == "STATUS" {
                response["endpoint"] = json!(if cfg!(windows) {
                    "pipe://LendUSB.Agent.v1"
                } else {
                    "unix://service.sock"
                });
                response["note"] = json!("后台服务已响应。");
            }
            if command == "DIAGNOSE" {
                super::diagnostics::append_discovery(&mut response);
            }
            Ok(response)
        }
    }
}

/** 工具调用可能耗时或进入安全通道的运行时，必须放到独立阻塞线程。 */
async fn accept(mut stream: impl AsyncRead + AsyncWrite + Unpin) {
    let Ok(Ok(frame)) = timeout(Duration::from_secs(4), read(&mut stream)).await else {
        return;
    };
    let Ok(result) = tokio::task::spawn_blocking(move || handle(&frame)).await else {
        return;
    };
    if let Ok(data) = serde_json::to_vec(&result) {
        let _ = timeout(Duration::from_secs(5), write(&mut stream, &data)).await;
        /* 命名管道在客户端读完前不能断开，等待一次性客户端关闭句柄。 */
        #[cfg(windows)]
        let _ = timeout(Duration::from_secs(3), stream.read_u8()).await;
    }
}

/** 启动失败不接受操作。授权库锁与桌面 0.8 共用，禁止多个进程并写。 */
pub(super) fn serve() -> Result<Value> {
    #[cfg(unix)]
    if !cfg!(target_os = "linux") || unsafe { libc::geteuid() } == 0 {
        return Err(invalid());
    }
    SERVER.store(true, Ordering::Release);
    recovery::start();
    secure::unattended::initialize()?;
    let rt = runtime()?;
    let listener = {
        let _guard = rt.enter();
        os::listen().map_err(|_| offline())?
    };
    discovery::start();
    secure::unattended::monitor();
    rt.block_on(os::run(listener)).map_err(|_| offline())?;
    Ok(json!(true))
}

/** 受管模式以系统注册和私有端点为准，不随服务异常退出切换身份。 */
#[cfg(feature = "desktop")]
pub(crate) fn managed() -> bool {
    os::configured() || os::present()
}

/** 即使服务停机也可进入管理页。状态只由实际握手和系统配置产生。 */
fn status() -> Value {
    let installed = os::configured();
    let managed = installed || os::present();
    let mut result = json!({"supported":cfg!(any(windows,target_os="linux")),"installed":installed,
        "managed":managed,"running":false,"autoStart":installed&&os::automatic(),"version":"",
        "reason":"未启用后台系统服务，使用桌面模式。","rules":[],"candidates":[]});
    if managed {
        match rpc("SERVICE_STATUS", json!({})) {
            Ok(v) => {
                result["running"] = json!(true);
                result["version"] = json!(VERSION);
                for k in ["rules", "candidates", "reason"] {
                    result[k] = v[k].clone();
                }
            }
            Err(e) => result["reason"] = json!(e.message),
        }
    }
    result
}

/** 只有命令行能执行安装或移除，系统管理器负责授权，命令成功后重新探测。 */
pub(super) fn control(action: &str) -> Result<Value> {
    if action == "status" {
        return Ok(status());
    }
    if !matches!(action, "install" | "remove" | "start" | "stop" | "restart") {
        return Err(invalid());
    }
    /* 仅在启用前确认旧实例已经退出，随后释放探测锁交给系统服务。 */
    if action == "install" {
        let _exclusive = super::identity::lock_session()
            .map_err(|_| fail("DRIVER_BUSY", "请先从托盘完全退出 LendUSB 或停止前台服务。"))?;
    }
    os::control(action)?;
    let expect = matches!(action, "install" | "start" | "restart");
    for _ in 0..80 {
        let result = status();
        if result["running"] == expect && result["installed"] == (action != "remove") {
            return Ok(result);
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    Err(offline())
}

/** 主窗口只能对既有服务进行启停。服务停止仍保留状态页与只读桌面诊断。 */
#[cfg(any(feature = "desktop", test))]
pub(super) fn route(command: &str, payload: &Value) -> Option<Result<Value>> {
    match command {
        "SERVICE_STATUS" => Some(if *payload == json!({}) {
            Ok(status())
        } else {
            Err(invalid())
        }),
        "SERVICE_CONTROL" => Some(match payload.get("action").and_then(Value::as_str) {
            Some(a @ ("start" | "stop" | "restart"))
                if *payload == json!({"action":a}) && os::configured() =>
            {
                control(a)
            }
            _ => Err(invalid()),
        }),
        "SET_UNATTENDED" => Some(rpc(command, payload.clone()).map(|_| status())),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /** 服务入口不得接受跨版本帧或从客户端请求管理服务本身。 */
    #[test]
    fn rejects_bad_service_boundary() {
        for (version, command, expected) in [
            ("old", "STATUS", "VERSION_MISMATCH"),
            (VERSION, "SERVICE_CONTROL", "INVALID_ARGUMENT"),
            (VERSION, "SET_AUTOSTART", "INVALID_ARGUMENT"),
        ] {
            let data = json!({"command":command,"version":version,"payload":{}}).to_string();
            assert_eq!(handle(data.as_bytes()).unwrap_err().code, expected);
        }
        assert!(route("SERVICE_CONTROL", &json!({"action":"install"}))
            .unwrap()
            .is_err());
    }

    /** 畸形长度与截断帧无权触发驱动。 */
    #[tokio::test]
    async fn bounded_request() {
        for data in [&[0, 0, 0, 0][..], &[0, 16, 0, 1], &[0, 0, 0, 2, 1]] {
            assert!(read(&mut &data[..]).await.is_err());
        }
    }
}
