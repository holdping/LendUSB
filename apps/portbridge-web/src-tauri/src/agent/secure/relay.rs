/*! 中继只负责交会。邀请验证使用独立口令，业务操作必须再次完成原有双向证书认证。 */
use super::super::{discovery, security};
use super::*;
use tokio::sync::Semaphore;

/** 密钥随原策略保存在受保护的状态文件中，禁止直接返回给界面。 */
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Config {
    endpoint: String,
    key: String,
}

/** 只在内存中保留当前邀请和本轮登记任务。每次改配递增代次，迟到的握手全部失效。 */
#[derive(Default)]
pub(super) struct Session {
    epoch: u64,
    task: Option<tokio::task::AbortHandle>,
    registered: bool,
    /** 短时保留已验证的本地候选，切换网络后按证书重新探测。 */
    pub hints: BTreeMap<String, (Instant, Option<Ipv4Addr>)>,
    pub invite: Option<(String, Instant, u8)>,
}
impl Session {
    /** 登记暂时中断时已匹配的会话可以继续，但配置不可跨代使用。 */
    pub fn current(&self, epoch: u64) -> bool {
        self.epoch == epoch && self.task.is_some()
    }
}

/** 同一证书在不同部署中使用不同的路由标识。 */
fn route(config: &Config, cert: &[u8]) -> String {
    let k = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, config.key.as_bytes());
    fingerprint(ring::hmac::sign(&k, cert).as_ref())
}

/** 内部引用不向操作系统拨号。发生碰撞时在同一表内顺延，存量局域网地址保持不变。 */
pub(super) fn reference(cert: &[u8]) -> Ipv4Addr {
    let digest = Sha256::digest(cert);
    Ipv4Addr::new(240, digest[0], digest[1], digest[2])
}

/** 复用证书而非 IP 绑定的授权；只在通过一次性配对后启用远程访问。 */
fn enroll(s: &mut State, cert: Vec<u8>, epoch: u64) -> Result<Value> {
    if !s.remote.current(epoch) {
        return Err(unavailable());
    }
    let mut host = reference(&cert);
    if let Some(existing) = s.saved.peers.get(&fingerprint(&cert)) {
        host = existing.host;
    } else {
        while s.saved.peers.values().any(|p| p.host == host) {
            host = Ipv4Addr::from(0xf0000000 | ((u32::from(host) + 1) & 0x00ffffff));
        }
    }
    let peer = s.enroll(host, cert)?;
    s.saved.peers.get_mut(&peer).ok_or_else(unpaired)?.relay = true;
    Ok(json!({"host":host,"peer":peer}))
}

/** 每次出站登记只服务一个流。匹配后立即补充登记，慢握手和数据流共享有界并发。 */
async fn register(hub: Arc<Hub>, config: Config, epoch: u64) {
    let label = route(&config, &hub.me.cert());
    let slots = Arc::new(Semaphore::new(24));
    let mut retry = 1;
    loop {
        let wait = wire::dial(&config.endpoint, &config.key, &label, true);
        let matched = if let Ok(Ok(mut tcp)) = timeout(Duration::from_secs(5), wait).await {
            {
                let mut state = hub.lock();
                if state.remote.epoch != epoch {
                    return;
                }
                state.remote.registered = true;
            }
            retry = 1;
            let started = Instant::now();
            match timeout(Duration::from_secs(65), tcp.read_u8()).await {
                Ok(Ok(1)) => Some(tcp),
                /* 新版显式续期。旧版在 60 秒关闭登记，也立即补位，避免人为断窗。 */
                Ok(Ok(2)) | Ok(Err(_)) if started.elapsed() >= Duration::from_secs(55) => continue,
                Ok(Ok(2)) => continue,
                _ => None,
            }
        } else {
            None
        };
        if let Some(tcp) = matched {
            if let Ok(permit) = slots.clone().try_acquire_owned() {
                let h = hub.clone();
                tokio::spawn(async move {
                    let _keep = permit;
                    let _ = network::incoming(&h, tcp, Ipv4Addr::UNSPECIFIED, Some(epoch)).await;
                });
            }
        } else {
            {
                let mut state = hub.lock();
                if state.remote.epoch != epoch {
                    return;
                }
                state.remote.registered = false;
            }
            tokio::time::sleep(Duration::from_secs(retry)).await;
            retry = (retry * 2).min(15);
        }
    }
}

/** 只从桌面常驻进程启动，禁用后取消旧登记和所有经中继接入的会话。 */
pub(super) fn start(hub: &Arc<Hub>) {
    let mut s = hub.lock();
    if let Some(handle) = s.remote.task.take() {
        handle.abort()
    }
    s.remote.epoch += 1;
    s.remote.registered = false;
    s.remote.invite = None;
    s.stop_remote();
    hub.routes.lock().unwrap().retain(|_, r| {
        if r.relayed {
            r.abort.abort();
        }
        !r.relayed
    });
    if let Some(config) = s.saved.relay.clone() {
        let handle = tokio::spawn(register(hub.clone(), config, s.remote.epoch));
        s.remote.task = Some(handle.abort_handle());
    }
}

/** 中继入口不接受局域网配对指令。口令的次数和时限只在主机验证，握手后再次核实。 */
pub(super) async fn accept_invite(hub: &Hub, mut tcp: TcpStream, epoch: u64) -> Result<()> {
    let (secret, deadline) = {
        let mut s = hub.lock();
        if !s.remote.current(epoch) || s.saved.paused {
            return Err(unpaired());
        }
        let (secret, end, left) = s
            .remote
            .invite
            .as_mut()
            .filter(|(_, end, n)| *end > Instant::now() && *n > 0)
            .ok_or_else(unpaired)?;
        *left -= 1;
        (secret.clone(), *end)
    };
    let cert = hub
        .me
        .pair(&mut tcp, &secret, true)
        .await
        .map_err(|_| unpaired())?;
    hub.edit(|s| {
        if s.saved.paused
            || deadline <= Instant::now()
            || !s
                .remote
                .invite
                .as_ref()
                .is_some_and(|(pin, end, _)| *pin == secret && *end == deadline)
        {
            return Err(unpaired());
        }
        s.remote.invite = None;
        enroll(s, cert, epoch)
    })?;
    tcp.write_u8(1).await.map_err(|_| offline())
}

/** 配对发起端只使用本机预先保存的中继地址，不信任邀请中的任何网络目标。 */
async fn join(hub: &Hub, invite: &str) -> Result<Value> {
    let (label, secret) = security::invitation(invite).ok_or_else(unpaired)?;
    let (config, epoch) = {
        let s = hub.lock();
        (
            s.saved.relay.clone().ok_or_else(unavailable)?,
            s.remote.epoch,
        )
    };
    if label == route(&config, &hub.me.cert()) {
        return Err(unpaired());
    }
    let mut tcp = wire::dial(&config.endpoint, &config.key, label, false)
        .await
        .map_err(|_| offline())?;
    tcp.write_all(b"PB7+").await.map_err(|_| offline())?;
    let cert = hub
        .me
        .pair(&mut tcp, secret, false)
        .await
        .map_err(|_| unpaired())?;
    if route(&config, &cert) != label || tcp.read_u8().await.ok() != Some(1) {
        return Err(unpaired());
    }
    hub.edit(|s| enroll(s, cert, epoch))
}

/** 旧的局域网配对不会因填写中继地址而自动向外开放。 */
pub(super) async fn dial(hub: &Hub, peer: &str) -> Result<(TcpStream, u64)> {
    let (config, label, epoch) = {
        let s = hub.lock();
        let p = s.peer(peer)?;
        let config = s
            .saved
            .relay
            .as_ref()
            .filter(|_| p.relay)
            .ok_or_else(offline)?;
        (config.clone(), route(config, &p.cert), s.remote.epoch)
    };
    let tcp = wire::dial(&config.endpoint, &config.key, &label, false)
        .await
        .map_err(|_| offline())?;
    Ok((tcp, epoch))
}

/** 优先使用已认证的局域网候选。仅在查找时尝试发现，审批轮询不广播。 */
pub(super) async fn nearby(
    hub: &Hub,
    peer: &str,
    cert: &[u8],
    search: bool,
) -> Option<network::Tunnel> {
    if !hub.persist {
        return None;
    }
    let prior = hub.lock().remote.hints.get(peer).copied();
    if let Some((_, Some(ip))) = prior {
        if let Ok(tls) = network::direct(hub, ip, cert).await {
            return Some(tls);
        }
    }
    if !search || prior.is_some_and(|(time, _)| time.elapsed() < Duration::from_secs(30)) {
        return None;
    }
    {
        let mut s = hub.lock();
        s.peer(peer).ok()?;
        s.remote.hints.insert(peer.into(), (Instant::now(), None));
    }
    let found = tokio::task::spawn_blocking(|| discovery::discover(None).unwrap_or_default())
        .await
        .ok()?;
    for item in found.into_iter().take(6) {
        if hub.lock().saved.peers.values().any(|p| p.host == item.host) {
            continue;
        }
        if let Ok(tls) = network::direct(hub, item.host, cert).await {
            let mut s = hub.lock();
            s.peer(peer).ok()?;
            s.remote
                .hints
                .insert(peer.into(), (Instant::now(), Some(item.host)));
            return Some(tls);
        }
    }
    None
}

/** 以保存证书探测，发现应答只能产生候选。切换地址前复核用户是否撤销了原身份。 */
async fn probe(hub: &Hub, peer: &str) -> Result<Value> {
    let (prior, cert) = {
        let s = hub.lock();
        let p = s.peer(peer)?;
        (p.host, p.cert.clone())
    };
    let mut host = prior;
    if prior.octets()[0] == 240 || network::direct(hub, prior, &cert).await.is_err() {
        let found = tokio::task::spawn_blocking(|| discovery::discover(None).unwrap_or_default())
            .await
            .unwrap_or_default();
        let occupied: Vec<_> = hub.lock().saved.peers.values().map(|p| p.host).collect();
        for item in found
            .into_iter()
            .filter(|e| !occupied.contains(&e.host))
            .take(6)
        {
            if network::direct(hub, item.host, &cert).await.is_ok() {
                host = item.host;
                break;
            }
        }
    }
    if prior != host {
        hub.edit(|s| {
            if s.peer(peer)?.host != prior {
                return Err(unpaired());
            }
            s.enroll(host, cert.clone()).map(|_| ())
        })?;
    }
    network::info(hub, host, peer).await
}

/** 快照按白名单构建，不暴露临时口令、部署密钥或原始证书。 */
fn status(s: &mut State) -> Value {
    if s.remote
        .invite
        .as_ref()
        .is_some_and(|(_, end, n)| *end <= Instant::now() || *n == 0)
    {
        s.remote.invite = None
    }
    let end = s
        .remote
        .invite
        .as_ref()
        .map(|(_, end, _)| policy::SnapshotClock::capture().expires_at(*end));
    let computers=s.saved.peers.iter().map(|(peer,p)|json!({"peer":peer,"host":p.host,"alias":p.alias,"favorite":p.favorite,"relay":p.relay})).collect::<Vec<_>>();
    json!({"registered":s.remote.registered,"endpoint":s.saved.relay.as_ref().map(|c|&c.endpoint),"inviteExpiresAtMs":end,"computers":computers})
}

/** 本地命令在常驻运行时执行，临时邀请仅在创建响应中出现一次。 */
pub(super) fn run(hub: Arc<Hub>, action: Action) -> Result<Value> {
    match action {
        Action::RelayTest {} => {
            /* 临时随机路由验证配置及服务端应答，不影响正常等待中的登记。 */
            let (config, epoch) = {
                let s = hub.lock();
                (
                    s.saved.relay.clone().ok_or_else(unavailable)?,
                    s.remote.epoch,
                )
            };
            let started = Instant::now();
            let label = fingerprint(&wire::nonce().map_err(|_| unavailable())?);
            let stream = tokio::runtime::Handle::current()
                .block_on(async {
                    timeout(
                        Duration::from_secs(5),
                        wire::dial(&config.endpoint, &config.key, &label, true),
                    )
                    .await
                })
                .map_err(|_| offline())?
                .map_err(|_| offline())?;
            drop(stream);
            if !hub.lock().remote.current(epoch) {
                return Err(unavailable());
            }
            return Ok(json!({"latencyMs":started.elapsed().as_millis() as u64}));
        }
        Action::RelayStatus {} => return Ok(status(&mut hub.lock())),
        Action::RelayConfigure { endpoint, key } => {
            hub.edit(|s| {
                s.saved.relay = Some(Config { endpoint, key });
                Ok(())
            })?;
            center::stop_jobs(&hub, true);
            start(&hub);
        }
        Action::RelayDisable {} => {
            hub.edit(|s| {
                s.saved.relay = None;
                Ok(())
            })?;
            center::stop_jobs(&hub, true);
            start(&hub);
        }
        Action::RelayCancel {} => hub.lock().remote.invite = None,
        Action::RelayInvite {} => {
            let mut s = hub.lock();
            if !s.remote.registered || s.saved.paused {
                return Err(unavailable());
            }
            let label = route(
                s.saved.relay.as_ref().ok_or_else(unavailable)?,
                &hub.me.cert(),
            );
            let secret = fingerprint(&wire::nonce().map_err(|_| unavailable())?)[..32].to_string();
            let end = Instant::now() + Duration::from_secs(120);
            let invite = format!("LU7-{label}-{secret}");
            s.remote.invite = Some((secret, end, 3));
            return Ok(
                json!({"invite":invite,"expiresAtMs":policy::SnapshotClock::capture().expires_at(end)}),
            );
        }
        Action::RelayJoin { invite } => {
            return tokio::runtime::Handle::current().block_on(async {
                timeout(LIMIT, join(&hub, &invite))
                    .await
                    .map_err(|_| offline())?
            })
        }
        Action::PeerUpdate {
            peer,
            alias,
            favorite,
        } => hub.edit(|s| {
            let p = s.saved.peers.get_mut(&peer).ok_or_else(unpaired)?;
            p.alias = alias.trim().into();
            p.favorite = favorite;
            Ok(())
        })?,
        Action::PeerProbe { peer } => {
            return tokio::runtime::Handle::current().block_on(async {
                timeout(Duration::from_secs(12), probe(&hub, &peer))
                    .await
                    .map_err(|_| offline())?
            })
        }
        _ => return Err(unavailable()),
    }
    Ok(json!(true))
}
