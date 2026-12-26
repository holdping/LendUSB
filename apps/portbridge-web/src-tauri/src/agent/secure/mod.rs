/*!
 * 用户会话内的安全共享。只允许常驻 Agent 启动网络与管理身份，短命进程和旧版地址不提供原生回退。
 */
#[cfg(unix)]
use super::platform::startup;
use super::{
    fail, guard,
    identity::{self, Identity},
    inventory, local, ports, recovery,
    security::{digest, Action, Policy},
    verify, Backend, Device, Native, Result,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    net::Ipv4Addr,
    sync::{Arc, Mutex, MutexGuard, OnceLock},
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};
#[cfg(windows)]
use winreg::{enums::HKEY_CURRENT_USER, RegKey};
mod bridge;
mod center;
mod meter;
mod network;
mod policy;
mod relay;
pub mod sdk;
#[cfg(test)]
#[path = "../../../../../../relay/src/server.rs"]
mod server;
#[cfg(test)]
mod tests;
pub(in crate::agent) mod unattended;
#[path = "../../../../../../relay/src/wire.rs"]
mod wire;
use policy::{Access, State};

const PORT: u16 = 43241;
const LIMIT: Duration = Duration::from_secs(10);
#[cfg(windows)]
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
static SERVICE: OnceLock<Option<Service>> = OnceLock::new();

/** 隔离、密钥或运行时不可用均给出相同的保守提示，避免显示系统路径。 */
fn unavailable() -> crate::IpcErrorPayload {
    fail(
        "SECURITY_UNAVAILABLE",
        "安全共享未就绪。请检查本机角色配置、共享组件、端口隔离和当前用户的凭据权限。",
    )
}
/** 不把未配对、对端撤销或旧版本误报为没有设备。 */
fn unpaired() -> crate::IpcErrorPayload {
    fail(
        "PAIR_REQUIRED",
        "请先在可信电脑中配对，并确认两端已更新到 0.4.0 或更新版本。",
    )
}
/** 不泄露 TLS 或远端驱动原始报错。 */
fn offline() -> crate::IpcErrorPayload {
    fail(
        "TRANSPORT_UNAVAILABLE",
        "无法建立安全连接，请检查对端版本、配对状态及 TCP 43241。",
    )
}
/** 统一失效提示，禁止将过期的 UI 状态用作授权依据。 */
fn gone() -> crate::IpcErrorPayload {
    fail("DEVICE_GONE", "设备或申请已变化，请刷新后重试。")
}
/** 保持每个不可信输入集合有界。 */
fn full() -> crate::IpcErrorPayload {
    fail("RESOURCE_EXHAUSTED", "申请或连接已达上限，请稍后重试。")
}
/** 不使用截短指纹或网络地址表示授权主体。 */
fn fingerprint(cert: &[u8]) -> String {
    format!("{:x}", Sha256::digest(cert))
}

/** 驱动仅接入本机一次性端口。映射与加密流的寿命一致。 */
struct Route {
    host: Ipv4Addr,
    busid: String,
    peer: String,
    target: center::Target,
    port: Option<u16>,
    relayed: bool,
    meter: Arc<meter::Meter>,
    abort: tokio::task::AbortHandle,
}

/** 系统适配器只能由本机初始化；测试通过独立环回端口模拟驱动，不向生产入口开放配置。 */
struct Driver {
    port: u16,
    isolated: fn() -> bool,
    devices: fn(bool) -> Result<Vec<Device>>,
}

/** 一个常驻进程仅有一个身份。网络线程与设备工具隔离，不占用 Tauri 渲染线程。 */
struct Hub {
    driver: Driver,
    me: Identity,
    state: Mutex<State>,
    routes: Mutex<BTreeMap<u16, Route>>,
    history: Mutex<center::History>,
    port: u16,
    persist: bool,
}
/** 租约、身份文件写锁和运行时随本用户进程一起退出，避免第二个进程保留过期信任。 */
struct Service {
    _owner: std::fs::File,
    hub: Arc<Hub>,
    runtime: tokio::runtime::Runtime,
}

impl Hub {
    /** 只持有内存状态锁，不允许越过 await。 */
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().expect("security state")
    }
    /** DPAPI 写入失败时回滚持久授权并停止全部会话，避免继续使用未经保存的权限。 */
    fn edit<T>(&self, change: impl FnOnce(&mut State) -> Result<T>) -> Result<T> {
        let mut s = self.lock();
        let before = s.saved.clone();
        let result = change(&mut s);
        if self.persist
            && serde_json::to_vec(&s.saved)
                .ok()
                .filter(|v| identity::write_state(v).is_ok())
                .is_none()
        {
            s.saved = before;
            s.pause(true);
            return Err(unavailable());
        }
        result
    }
    /** 到期或失去保护立即关闭出站共享链路。客户端接入不依赖本机安装共享驱动。 */
    fn set_guard(&self, value: bool) {
        let mut s = self.lock();
        if s.guarded && !value {
            s.stop();
            s.record("端口保护失效", None, "");
        }
        s.guarded = value;
    }
    /** 仅可信目标可建立 TLS，不查询原生 TCP 3240。 */
    fn target(&self, host: Ipv4Addr) -> Result<(String, Vec<u8>)> {
        self.lock()
            .saved
            .peers
            .iter()
            .find(|(_, v)| v.host == host)
            .map(|(p, v)| (p.clone(), v.cert.clone()))
            .ok_or_else(unpaired)
    }
}

impl Service {
    /** 已有凭证损坏必须停止。首个快照须反映首次绑定和隔离核验的实际结果。 */
    fn start() -> Option<Self> {
        Self::build(true)
    }

    /** SDK 仅使用可信设备库和出站连接，绝不打开服务端口或接管桌面身份锁。 */
    fn build(listen: bool) -> Option<Self> {
        let owner = identity::lock_session().ok()?;
        let me = Identity::load().ok()?;
        let mut state = State::default();
        if let Some(data) = identity::read_state().ok()? {
            state.saved = serde_json::from_slice(&data).ok()?;
            if state
                .saved
                .peers
                .iter()
                .any(|(key, p)| *key != fingerprint(&p.cert))
            {
                return None;
            }
        }
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .ok()?;
        let hub = Arc::new(Hub {
            driver: Driver {
                port: if cfg!(target_os = "linux") { 0 } else { 3240 },
                isolated: guard::isolated,
                devices: |_| local(&Native),
            },
            me,
            state: Mutex::new(state),
            routes: Mutex::default(),
            history: Mutex::default(),
            port: PORT,
            persist: true,
        });
        if !listen {
            return Some(Self {
                hub,
                runtime,
                _owner: owner,
            });
        }
        let mut first = runtime
            .block_on(TcpListener::bind((Ipv4Addr::UNSPECIFIED, PORT)))
            .ok();
        hub.lock().listening = first.is_some();
        /* 后台实例未取得独占监听前不能启动自动接入或中继任务。 */
        if first.is_some() || !super::service::serving() {
            let _entered = runtime.enter();
            relay::start(&hub);
            center::startup(&hub);
        }
        hub.set_guard(guard::isolated());
        let srv = hub.clone();
        runtime.spawn(async move {
            loop {
                if let Some(listener) = first.take() {
                    srv.lock().listening = true;
                    network::listen(srv.clone(), listener).await;
                    srv.lock().listening = false;
                }
                tokio::time::sleep(Duration::from_secs(5)).await;
                first = TcpListener::bind((Ipv4Addr::UNSPECIFIED, PORT)).await.ok();
            }
        });
        let monitor = hub.clone();
        runtime.spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(10)).await;
                let active = tokio::task::spawn_blocking(guard::isolated)
                    .await
                    .unwrap_or(false);
                monitor.set_guard(active);
            }
        });
        Some(Self {
            hub,
            runtime,
            _owner: owner,
        })
    }
}

/** 外部单帧工具无权开启独立监听或降级，避免多个进程管理同一授权库。 */
fn service() -> Result<&'static Service> {
    if recovery::SESSION.get().is_none() {
        return Err(unavailable());
    }
    SERVICE
        .get_or_init(Service::start)
        .as_ref()
        .ok_or_else(unavailable)
}

/** 启用登录启动只修改当前用户的固定值，不接收外部路径或附加参数。 */
#[cfg(windows)]
fn startup(change: Option<bool>) -> Result<bool> {
    let root = RegKey::predef(HKEY_CURRENT_USER);
    let path = std::env::current_exe().map_err(|_| unavailable())?;
    let expected = format!("\"{}\" --tray", path.display());
    let name = "PortBridge";
    if let Some(on) = change {
        let (k, _) = root.create_subkey(RUN_KEY).map_err(|_| unavailable())?;
        if on {
            k.set_value(name, &expected).map_err(|_| unavailable())?
        } else if let Err(e) = k.delete_value(name) {
            if e.kind() != std::io::ErrorKind::NotFound {
                return Err(unavailable());
            }
        }
    }
    Ok(root
        .open_subkey(RUN_KEY)
        .and_then(|k| k.get_value::<String, _>(name))
        .is_ok_and(|v| v == expected))
}

/** 生成固定六位码，采用拒绝采样去除取模偏差，单一窗口有时限及尝试次数。 */
fn open(s: &mut State, host: Ipv4Addr) -> Result<Value> {
    s.expire();
    /* 同一申请可显式刷新，第二台电脑不能作废第一台还在输入的配对码。 */
    let active = s.code.as_ref().filter(|v| v.3 > 0).map(|v| v.0);
    if active.is_some_and(|ip| ip != host) {
        return Err(fail(
            "DRIVER_BUSY",
            "已有其他电脑正在配对，请先完成或取消该申请。",
        ));
    }
    if !s.listening || s.saved.paused || (active != Some(host) && !s.requests.contains_key(&host)) {
        return Err(gone());
    }
    let number = loop {
        let n = getrandom::u32().map_err(|_| unavailable())?;
        if n < 4_294_000_000 {
            break n % 1_000_000;
        }
    };
    let code = format!("{number:06}");
    s.requests.remove(&host);
    /* 前端首次显示和后续快照共用同一截止点，管道排队时间不能延长配对码寿命。 */
    let ttl = Duration::from_secs(120);
    let deadline = Instant::now() + ttl;
    s.code = Some((host, code.clone(), deadline, 3));
    let expires_at_ms = policy::SnapshotClock::capture().expires_at(deadline);
    Ok(json!({"code":code,"expiresIn":ttl.as_secs(),"expiresAtMs":expires_at_ms}))
}

/** 共享前现场重新核对防火墙。检查只读，不修改系统或提权。 */
pub(super) fn preflight() -> Result<()> {
    let hub = &service()?.hub;
    hub.set_guard(guard::isolated());
    let s = hub.lock();
    if !s.listening {
        return Err(unavailable());
    }
    s.ready()
}

/** 配置完成后立即复查隔离状态，不让用户等待下一次定时检查。 */
#[cfg(target_os = "linux")]
pub(super) fn refresh_guard() {
    if let Some(Some(svc)) = SERVICE.get() {
        svc.hub.set_guard(guard::isolated());
    }
}

/** 安全操作仅由管道发起，网络层没有对等的授权、暂停或启动设置指令。 */
pub(super) fn execute(action: Action) -> Result<Value> {
    let svc = service()?;
    let hub = &svc.hub;
    match action {
        Action::RelayTest {}
        | Action::RelayStatus {}
        | Action::RelayConfigure { .. }
        | Action::RelayDisable {}
        | Action::RelayInvite {}
        | Action::RelayCancel {}
        | Action::RelayJoin { .. }
        | Action::PeerProbe { .. }
        | Action::PeerUpdate { .. } => {
            let _entered = svc.runtime.enter();
            return relay::run(hub.clone(), action);
        }
        Action::FavoriteAutomation {
            key,
            on_startup,
            on_online,
            auto_recover,
            allow_relay,
        } => return center::configure(hub, &key, on_startup, on_online, auto_recover, allow_relay),
        Action::CancelAutomation { key } => return center::cancel(hub, &key),
        Action::DeviceCenter {} => return Ok(center::snapshot(hub)),
        Action::ExportDiagnostics {} => return Ok(center::report(hub)),
        Action::FavoriteSet {
            key,
            enabled,
            auto_recover,
        } => return center::save(hub, &key, enabled, auto_recover),
        Action::FavoriteResolve { key } => return center::resolve(svc, &key),
        Action::CheckApproval(a) | Action::CancelClaim(a) | Action::ResumeClaim(a)
            if inventory::addresses().contains(&a.host) =>
        {
            return Err(fail("INVALID_ARGUMENT", "请选择另一台电脑。"));
        }
        Action::CheckApproval(a) => {
            return svc
                .runtime
                .block_on(network::approval(hub, a.host, a.id, a.ticket, false));
        }
        Action::CancelClaim(a) => {
            return svc
                .runtime
                .block_on(network::approval(hub, a.host, a.id, a.ticket, true));
        }
        Action::ResumeClaim(a) => return connect(a.host, a.id, Some(&a.ticket)),
        Action::SecurityStatus {} => {
            return Ok(hub
                .lock()
                .snapshot(&fingerprint(&hub.me.cert()), startup(None).unwrap_or(false)))
        }
        Action::SetAutostart { enabled } => {
            if startup(Some(enabled))? != enabled {
                return Err(unavailable());
            }
        }
        Action::PairOpen { host } => return open(&mut hub.lock(), host),
        Action::PairCancel { host } => {
            let mut s = hub.lock();
            s.requests.remove(&host);
            if s.code.as_ref().is_some_and(|v| v.0 == host) {
                s.code = None
            }
        }
        Action::PairConnect { host, code } => {
            svc.runtime.block_on(network::pair(hub, host, Some(code)))?
        }
        Action::PairRequest { host } => svc.runtime.block_on(network::pair(hub, host, None))?,
        Action::PauseSharing { paused } => {
            hub.edit(|s| {
                s.pause(paused);
                Ok(())
            })?;
            if paused {
                center::stop_jobs(hub, false);
            }
        }
        Action::RevokePeer { peer } => {
            hub.edit(|s| s.revoke(&peer))?;
            let mut routes = hub.routes.lock().unwrap();
            for r in routes.values().filter(|r| r.peer == peer) {
                r.abort.abort()
            }
            routes.retain(|_, r| r.peer != peer);
            center::revoke(hub, &peer, Native.tracker());
        }
        Action::EndSession { peer, id } => hub.edit(|s| s.end(&peer, &id))?,
        Action::SetPolicy { peer, id, policy } => {
            if matches!(policy, Policy::Always | Policy::Once) {
                let d = super::find(local(&Native)?, &id)?;
                if !matches!(d.state, "shared" | "attached") || d.forced {
                    return Err(gone());
                }
            }
            hub.edit(|s| s.set(&peer, &id, policy))?;
        }
    }
    Ok(json!(true))
}

/** 端口匹配同时校验代理监听端口和远程总线，非本会话环回连接继续只读。 */
pub(super) fn owner(tcp: u16, bus: &str) -> Option<Ipv4Addr> {
    let svc = SERVICE.get()?.as_ref()?;
    let routes = svc.hub.routes.lock().ok()?;
    routes
        .get(&tcp)
        .filter(|r| r.busid == bus && !r.abort.is_finished())
        .map(|r| r.host)
}

/** 所有平台的远端枚举（含恢复检测）走同一双向认证路径。 */
pub(super) fn list(host: Ipv4Addr) -> Result<Vec<Device>> {
    let svc = service()?;
    svc.runtime.block_on(network::list(&svc.hub, host))
}
pub(super) use bridge::connect;
pub(super) use center::{cancel_recovery, poll_automation, recover};

/** 在受管模式也只操作当前桌面用户的自启动项，禁止写服务账户的登录配置。 */
#[cfg(feature = "desktop")]
pub(super) fn desktop_startup(change: Option<bool>) -> Result<Value> {
    let actual = startup(change)?;
    if change.is_some_and(|wanted| wanted != actual) {
        return Err(unavailable());
    }
    Ok(json!(actual))
}
