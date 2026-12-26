/*!
 * 本地 USB/IP Agent。网页只提交设备摘要标识，操作目标与工具参数由最新枚举重建。
 * 不保存租约或伪造驱动状态，每个写操作最多执行一次，成功必须有独立回读。
 */
pub(crate) mod cli;
pub(crate) mod diagnostics;
pub(crate) mod discovery;
mod guard;
mod identity;
pub(crate) mod service;
#[cfg(unix)]
pub(crate) use identity::desktop_dir;
#[cfg(all(unix, feature = "desktop"))]
pub(crate) use identity::desktop_lock;
mod inventory;
#[cfg(target_os = "linux")]
mod linux;
mod platform;
mod recovery;
mod secure;
pub use secure::sdk;
mod security;
#[cfg(test)]
mod tests;
mod transport;
#[cfg(windows)]
mod windows_tools;

use crate::IpcErrorPayload;
use inventory::{local, ports, Device, Port};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::net::Ipv4Addr;
use transport::Native;
#[cfg(feature = "desktop")]
pub(crate) use transport::{call, serve, shutdown, ENDPOINT};
/** 工具存在不代表驱动正常，实际端口另行枚举。 */
#[cfg(feature = "desktop")]
pub(crate) fn client_available() -> bool {
    Native::tool(false).is_some()
}
/** 发现应答和旧版加密探测只接受三段数字，桌面、服务及 CLI 保留完整候选版本。 */
const WIRE_VERSION: &str = concat!(
    env!("CARGO_PKG_VERSION_MAJOR"),
    ".",
    env!("CARGO_PKG_VERSION_MINOR"),
    ".",
    env!("CARGO_PKG_VERSION_PATCH")
);
type Result<T> = std::result::Result<T, IpcErrorPayload>;

/** 仅允许这些本地动作。额外字段和网页指定的程序名、原始参数一律拒绝。 */
#[derive(Deserialize)]
#[serde(
    tag = "command",
    content = "payload",
    rename_all = "SCREAMING_SNAKE_CASE",
    deny_unknown_fields
)]
enum Request {
    #[serde(skip)]
    Security(security::Action),
    Status {},
    SetUnattended {
        id: String,
        enabled: bool,
    },
    ConfigureRoles {
        share: bool,
        connect: bool,
    },
    PeerVersion {
        host: Ipv4Addr,
    },
    RecoveryList {},
    DismissRecovery {
        host: Ipv4Addr,
        busid: String,
        port: u16,
    },
    DiscoverHosts {},
    Diagnose {
        host: Option<Ipv4Addr>,
    },
    DeviceList {},
    RemoteList {
        host: Ipv4Addr,
    },
    PortList {},
    ExportDevice {
        id: String,
    },
    UnexportDevice {
        id: String,
    },
    Claim {
        host: Ipv4Addr,
        id: String,
    },
    Release {
        host: Ipv4Addr,
        busid: String,
        port: u16,
    },
}

/** 封装只读发现和固定工具调用，便于在无驱动机器上复现热插拔。 */
trait Backend {
    /** 正式桌面后端必须通过安全常驻进程，测试替身不改动用户环境。 */
    fn secured(&self) -> bool {
        false
    }
    /** 仅常驻会话记录确认过的端口，单次诊断不建立监控。 */
    fn tracker(&self) -> Option<&recovery::Tracker> {
        None
    }
    fn windows(&self) -> bool;
    /** 测试后端不读取运行机器的程序登记。 */
    fn has_host_tool(&self) -> bool {
        false
    }
    /** 测试后端默认使用独立网络，真实后端返回本机地址。 */
    fn addresses(&self) -> Vec<Ipv4Addr> {
        Vec::new()
    }
    fn run(&self, host: bool, args: &[&str]) -> Result<String>;
    fn discover(&self, host: Ipv4Addr) -> Result<Vec<Device>>;
}

/** 只向界面返回可操作的诊断，不透传命令行、远端报文或驱动日志。 */
pub(crate) fn fail(code: &str, message: &str) -> IpcErrorPayload {
    IpcErrorPayload {
        code: code.into(),
        message: message.into(),
        retryable: matches!(
            code,
            "TRANSPORT_UNAVAILABLE"
                | "DRIVER_BUSY"
                | "TRANSFER_FAILED"
                | "ALREADY_CLAIMED"
                | "RESOURCE_EXHAUSTED"
        ),
        detail_id: crate::make_detail_id("agent"),
    }
}

/** IPC 的统一校验入口，调用方和子进程均校验以确保独立运行时同样收窄权限。 */
fn parse(command: &str, payload: Value) -> Result<Request> {
    if let Some(action) = security::parse(command, &payload)? {
        return Ok(Request::Security(action));
    }
    if !matches!(
        command,
        "STATUS"
            | "SET_UNATTENDED"
            | "CONFIGURE_ROLES"
            | "PEER_VERSION"
            | "RECOVERY_LIST"
            | "DISMISS_RECOVERY"
            | "DIAGNOSE"
            | "DISCOVER_HOSTS"
            | "DEVICE_LIST"
            | "REMOTE_LIST"
            | "PORT_LIST"
            | "EXPORT_DEVICE"
            | "UNEXPORT_DEVICE"
            | "CLAIM"
            | "RELEASE"
    ) {
        return Err(fail("UNSUPPORTED", "不支持该操作。"));
    }
    let invalid = || fail("INVALID_ARGUMENT", "请检查设备选择和局域网 IPv4 地址。");
    /* 可选 host 仅在字段缺省时取本机诊断模式，避免显式 null 静默改变用户目标。 */
    if !payload.is_object() || payload.get("host").is_some_and(|host| !host.is_string()) {
        return Err(invalid());
    }
    let request: Request = serde_json::from_value(json!({"command":command,"payload":payload}))
        .map_err(|_| invalid())?;
    match &request {
        Request::SetUnattended { id, .. } if !security::digest(id) => return Err(invalid()),
        Request::ConfigureRoles {
            share: false,
            connect: false,
        } => return Err(invalid()),
        Request::Diagnose { host: Some(host) } | Request::PeerVersion { host }
            if !host.is_private() =>
        {
            return Err(invalid())
        }
        Request::DismissRecovery { host, .. }
        | Request::RemoteList { host }
        | Request::Claim { host, .. }
        | Request::Release { host, .. }
            if !security::target(*host) =>
        {
            return Err(invalid())
        }
        Request::Release { busid, .. } | Request::DismissRecovery { busid, .. }
            if !inventory::valid_busid(busid) =>
        {
            return Err(invalid())
        }
        _ => {}
    }
    Ok(request)
}

/** 将类型化结果序列化为 IPC 响应。 */
fn output(data: impl Serialize) -> Result<Value> {
    serde_json::to_value(data).map_err(|_| fail("INTERNAL", "设备结果无法编码。"))
}

/** 回读暂时不一致时只重试查询，避免重复绑定或接入。 */
fn verify<T>(
    mut read: impl FnMut() -> Result<Vec<T>>,
    matches: impl Fn(&[T]) -> bool,
) -> Result<Value>
where
    T: Serialize,
{
    for delay in [0, 200, 500, 1000] {
        if delay > 0 {
            std::thread::sleep(std::time::Duration::from_millis(delay));
        }
        let items = match read() {
            Ok(snapshot) => snapshot,
            /* 驱动枚举中可能出现暂时不完整的快照。不可重试的错误立即终止。 */
            Err(e) if e.retryable => continue,
            Err(_) => {
                return Err(fail(
                    "TRANSFER_FAILED",
                    "操作已提交，但无法读取最新状态。请先刷新核对。",
                ))
            }
        };
        if matches(&items) {
            return output(items);
        }
    }
    Err(fail(
        "TRANSFER_FAILED",
        "工具已执行，但系统状态尚未确认。请先刷新核对，勿重复操作。",
    ))
}

/** 共享和停止共享使用物理设备 ID，离线登记只允许通过保存的 GUID 撤销。 */
fn share(sys: &impl Backend, id: String, enable: bool) -> Result<Value> {
    if enable && sys.secured() {
        secure::preflight()?
    }
    let device = find(local(sys)?, &id)?;
    if device.state == "attached" {
        return Err(fail("DRIVER_BUSY", "设备正被使用，请先在接入端断开。"));
    }
    if enable && !device.allowed {
        return Err(fail(
            "PERMISSION_DENIED",
            "设备暂不可共享，请刷新并核对设备信息、驱动和共享状态。",
        ));
    }
    if device.forced
        || (enable && device.state != "available")
        || (!enable && !matches!(device.state, "shared" | "offline"))
    {
        return Err(fail(
            "DRIVER_BUSY",
            "共享状态已变化或驱动需要手动恢复，请刷新。",
        ));
    }
    if device.state == "offline" {
        let guid = device
            .guid
            .as_deref()
            .ok_or_else(|| fail("INVALID_ARGUMENT", "未找到有效的离线共享记录。"))?;
        sys.run(true, &["unbind", "--guid", guid])?;
        return verify(
            || local(sys),
            |items| !items.iter().any(|d| d.guid == device.guid),
        );
    }
    sys.run(
        true,
        &[
            if enable { "bind" } else { "unbind" },
            "--busid",
            &device.busid,
        ],
    )?;
    verify(
        || local(sys),
        |items| {
            items.iter().any(|d| {
                d.id == id
                    && if enable {
                        matches!(d.state, "shared" | "attached")
                    } else {
                        d.state == "available"
                    }
            })
        },
    )
}

/** 每次变更都重新查找唯一匹配的设备，禁止按列表位置或复用的 BUSID 写入。 */
fn find(devices: Vec<Device>, id: &str) -> Result<Device> {
    let mut matched = devices.into_iter().filter(|d| d.id == id);
    matched
        .next()
        .filter(|_| matched.next().is_none())
        .ok_or_else(|| {
            fail(
                "DEVICE_GONE",
                "所选设备已拔出或身份改变，请刷新后重新选择。",
            )
        })
}

/** 只接受同一地址和远程总线的端口，不能用本地虚拟总线代替。 */
fn connect(sys: &impl Backend, host: Ipv4Addr, id: String) -> Result<Value> {
    if sys.addresses().contains(&host) {
        return Err(fail("INVALID_ARGUMENT", "请填写另一台电脑的 IP 地址。"));
    }
    if sys.secured() {
        return secure::connect(host, id, None);
    }
    let d = find(sys.discover(host)?, &id)?;
    if !d.allowed {
        return Err(fail(
            "PERMISSION_DENIED",
            "共享电脑提供的设备接口信息不完整，请在共享端检查设备后刷新。",
        ));
    }
    let exists = |items: &[Port]| {
        items
            .iter()
            .any(|p| p.host == Some(host) && p.busid == d.busid)
    };
    if exists(&ports(sys)?) {
        return Err(fail("ALREADY_CLAIMED", "此设备已接入，请查看已连接设备。"));
    }
    sys.run(false, &["attach", "-r", &host.to_string(), "-b", &d.busid])?;
    verify(
        || ports(sys),
        |current| {
            let Some(port) = current
                .iter()
                .find(|p| p.host == Some(host) && p.busid == d.busid)
            else {
                return false;
            };
            if let Some(tracker) = sys.tracker() {
                tracker.watch(host, &d, port.port);
            }
            true
        },
    )
}

/** usbip-win2 的端口 0 有批量断开语义。Linux 的 0 则是正常虚拟端口。 */
fn release(sys: &impl Backend, target: Port) -> Result<Value> {
    if sys.windows() && target.port == 0 {
        return Err(fail("INVALID_ARGUMENT", "Windows 必须指定单个有效端口。"));
    }
    let before = ports(sys)?;
    if !before.contains(&target) {
        /* 网络先于用户点击断开时，仅撤销相同目标的监视，不能向已被复用的端口发送 detach。 */
        if let (Some(tracker), Some(host)) = (sys.tracker(), target.host) {
            tracker.forget(host, &target.busid, target.port, false);
        }
        return Err(fail("DEVICE_GONE", "端口归属已变化，请刷新后再断开。"));
    }
    /* 端口归属已核实。先撤销自动恢复，再提交主动断开，避免驱动报错或超时后反向重接。 */
    if let (Some(tracker), Some(host)) = (sys.tracker(), target.host) {
        tracker.forget(host, &target.busid, target.port, false);
    }
    sys.run(false, &["detach", "-p", &target.port.to_string()])?;
    verify(
        || ports(sys),
        |items| {
            !items.iter().any(|p| {
                p.port == target.port || (p.host == target.host && p.busid == target.busid)
            })
        },
    )
}

/** 命令边界负责数据校验和状态机调度，STATUS 只报告进程与本地工具探测结果。 */
fn dispatch(sys: &impl Backend, command: &str, payload: Value) -> Result<Value> {
    let request = parse(command, payload)?;
    if let Request::PeerVersion { host }
    | Request::RemoteList { host }
    | Request::Diagnose { host: Some(host) } = &request
    {
        if sys.addresses().contains(host) {
            return Err(fail("INVALID_ARGUMENT", "请填写另一台电脑的 IP 地址。"));
        }
    }
    match request {
        Request::Security(action) => secure::execute(action),
        Request::ConfigureRoles { share, connect } => platform::configure(share, connect),
        Request::DiscoverHosts {} => output(discovery::discover(None)?),
        Request::PeerVersion { host } => output(discovery::peer_version(host)?),
        Request::RecoveryList {} => Ok(recovery::list(sys)),
        Request::DismissRecovery { host, busid, port } => {
            if let Some(tracker) = sys.tracker() {
                tracker.forget(host, &busid, port, true);
            }
            Ok(recovery::list(sys))
        }
        Request::Diagnose { host } => output(diagnostics::checks(sys, host)),
        Request::Status {} => Ok(json!({
            "arch":std::env::consts::ARCH,"osVersion":platform::version(),"secureAgent":true,"sdkOnly":cfg!(target_os="macos"),"roleSetup":platform::can_configure(),
            "connected":true,"protocolVersion":1,"endpoint":transport::ENDPOINT,
            "appVersion":env!("CARGO_PKG_VERSION"),"resident":sys.tracker().is_some(),
            "platform":crate::contract_platform_name(),"addresses":sys.addresses(),
            "hostTool":Native::tool(true).is_some(),"clientTool":Native::tool(false).is_some(),
            "note":"本地 Agent 已响应。"
        })),
        Request::DeviceList {} => output(local(sys)?),
        Request::RemoteList { host } => output(sys.discover(host)?),
        Request::PortList {} => output(ports(sys)?),
        Request::ExportDevice { id } => share(sys, id, true),
        Request::UnexportDevice { id } => {
            if service::serving() {
                secure::unattended::forget(&id)?;
            }
            share(sys, id, false)
        }
        Request::SetUnattended { id, enabled } if service::serving() => {
            secure::unattended::set(&id, enabled)
        }
        Request::SetUnattended { .. } => Err(fail("SERVICE_UNAVAILABLE", "请先启用后台系统服务。")),
        Request::Claim { host, id } => connect(sys, host, id),
        Request::Release { host, busid, port } => release(
            sys,
            Port {
                host: Some(host),
                busid,
                port,
            },
        ),
    }
}
