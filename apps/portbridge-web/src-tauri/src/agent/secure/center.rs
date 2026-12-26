/*!
 * 当前 Windows 用户的收藏、连接统计与有限恢复。持久化只存可信的设备摘要和显式偏好。
 * 内存锁顺序为授权、路由、监视；网络和驱动操作全部在释放这些锁后执行。
 */
use super::super::{diagnostics, discovery};
use super::*;
use std::sync::atomic::Ordering;
mod automation;
pub(in crate::agent) use automation::poll_automation;
pub(super) use automation::{cancel, configure, startup, stop_jobs};

/** 只允许联调过的串口及游戏手柄使用无人点击的导入路径。 */
pub(super) fn eligible(product: &str) -> bool {
    matches!(
        product,
        "1a86:55d3" | "1a86:7523" | "1a86:5523" | "10c4:ea60" | "0403:6001" | "045e:028e"
    )
}

/** 设备身份绑定到证书和共享端原生摘要。地址变化不产生新的授权。 */
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Target {
    pub peer: String,
    pub(super) id: String,
    pub(super) busid: String,
    pub(super) product: String,
    pub(super) name: String,
    auto: bool,
    #[serde(default)]
    on_startup: bool,
    #[serde(default)]
    on_online: bool,
    #[serde(default)]
    pub(super) allow_relay: bool,
}

impl Target {
    /** 备份只携带显式开关，不含对端的连接信息。 */
    pub(super) fn preferences(&self) -> [bool; 4] {
        [self.on_startup, self.on_online, self.auto, self.allow_relay]
    }

    /** 配置恢复与交互式设置复用相同的类型限制。 */
    pub(super) fn restore_preferences(&mut self, prefs: [bool; 4]) -> Result<()> {
        if !self.eligible() && prefs.iter().any(|v| *v) {
            return Err(fail("UNSUPPORTED", "此设备请手动接入。"));
        }
        [self.on_startup, self.on_online, self.auto, self.allow_relay] = prefs;
        Ok(())
    }
    /** 仅由认证和导入成功的原生条目构造，不接受前端提供的名字与硬件型号。 */
    pub fn from_device(peer: &str, d: &Device) -> Self {
        Self {
            peer: peer.into(),
            id: d.id.clone(),
            busid: d.busid.clone(),
            product: d.vid_pid.clone(),
            name: d.name.clone(),
            auto: false,
            on_startup: false,
            on_online: false,
            allow_relay: false,
        }
    }

    /** 两部分均为定长摘要，收藏键只用于定位记录，不能作通行证。 */
    fn key(&self) -> String {
        fingerprint(format!("pb5:{}:{}", self.peer, self.id).as_bytes())
    }

    /** 自动恢复只开放已明确识别的串口和手柄。其他类别仍可收藏、手工接入。 */
    fn eligible(&self) -> bool {
        eligible(&self.product)
    }

    /** 接入名称仅用于展示；重新定位必须比较原生摘要、接口及型号。 */
    fn matches(&self, d: &network::Summary) -> bool {
        self.id == d.id && self.busid == d.busid && self.product == d.product
    }
}

/** 活动端口与用户开关共同决定能否恢复。只记录本次运行发生过的中断。 */
struct Watch {
    peer: String,
    id: String,
    port: u16,
    meter: Arc<meter::Meter>,
    lost_at: Option<Instant>,
    attempts: u8,
    faults: u64,
    armed: bool,
}

/** 记录数不超过监控器的 256 项限制，不随多次重接无限增长。 */
#[derive(Default)]
pub(super) struct History(BTreeMap<String, Watch>, BTreeMap<String, automation::Job>);

/** 共享端可能仍等待旧 TCP 会话结束。四次只读定位按首次丢失后的时间分布，不叠加驱动重试。 */
const ATTEMPT_AT: [u64; 4] = [0, 15, 45, 90];

/** 每次撤销同时清理原会话历史，重新配对不能恢复旧网络断线。 */
pub(super) fn revoke(hub: &Hub, peer: &str, tracker: Option<&recovery::Tracker>) {
    if let Some(tracker) = tracker {
        tracker.forget_peer(peer);
    }
    let mut h = hub.history.lock().unwrap();
    h.0.retain(|_, w| w.peer != peer);
    h.1.retain(|_, job| job.peer != peer);
}

/** 断线候选必须与原接口和型号匹配，取消偏好、资格耗尽或本机关闭后都不能继续。 */
#[test]
fn bounded_loss_and_identity() {
    let hub = super::tests::fixture(0, 0);
    let peer = hub.lock().enroll(Ipv4Addr::LOCALHOST, vec![9]).unwrap();
    let d = (hub.driver.devices)(false).unwrap().remove(0);
    let mut t = Target::from_device(&peer, &d);
    let key = t.key();
    let mut item = network::Summary {
        id: d.id.clone(),
        busid: d.busid.clone(),
        product: d.vid_pid.clone(),
        name: String::new(),
        approval: true,
    };
    assert!(t.matches(&item));
    item.id = "b".repeat(64);
    assert!(!t.matches(&item));
    item.id = d.id.clone();
    item.busid = "7-3".into();
    assert!(!t.matches(&item));
    t.product = "1234:9999".into();
    assert!(!t.eligible());
    t.product = d.vid_pid.clone();
    t.auto = true;
    hub.lock().saved.favorites.insert(key.clone(), t);
    let reset = |network| {
        let meter = Arc::new(meter::Meter::new());
        meter.lost.store(network, Ordering::Release);
        hub.history.lock().unwrap().0.insert(
            key.clone(),
            Watch {
                peer: peer.clone(),
                id: d.id.clone(),
                port: 2,
                meter,
                lost_at: None,
                attempts: 0,
                faults: 0,
                armed: true,
            },
        );
    };
    reset(false);
    assert!(lost(&hub, &d.id, 2).is_none());
    reset(true);
    for seconds in [0, 15, 45, 90] {
        if seconds != 0 {
            assert!(lost(&hub, &d.id, 2).is_none());
            hub.history.lock().unwrap().0.get_mut(&key).unwrap().lost_at =
                Some(Instant::now() - Duration::from_secs(seconds));
        }
        assert!(lost(&hub, &d.id, 2).is_some());
    }
    assert!(lost(&hub, &d.id, 2).is_none());
    assert_eq!(snapshot(&hub)["favorites"][0]["state"], "manual");
    /* 取消必须跨过后续的端口轮询，不能重新显示等待或将用户取消误报为恢复失败。 */
    reset(true);
    assert!(lost(&hub, &d.id, 2).is_some());
    cancel(&hub, &key).unwrap();
    assert!(lost(&hub, &d.id, 2).is_none());
    assert_eq!(snapshot(&hub)["favorites"][0]["automation"], "stopped");
    hub.history.lock().unwrap().1.remove(&key);
    reset(true);
    hub.lock().saved.favorites.get_mut(&key).unwrap().auto = false;
    assert!(lost(&hub, &d.id, 2).is_none());
    assert_eq!(snapshot(&hub)["favorites"][0]["state"], "manual");
    revoke(&hub, &peer, None);
    assert!(hub.history.lock().unwrap().0.is_empty());
}

/** 已失联和活跃监视都必须随证书撤销，不能在重新配对同一地址时复活。 */
#[test]
fn revoke_clears_session_watch() {
    let hub = super::tests::fixture(0, 0);
    let tracker = recovery::Tracker::default();
    let addr = Ipv4Addr::LOCALHOST;
    let peer = hub.lock().enroll(addr, vec![9]).unwrap();
    let mut d = (hub.driver.devices)(false).unwrap().remove(0);
    let first = d.id.clone();
    tracker.watch_for(addr, &d, 3, Some(peer.clone()));
    tracker.simulate_loss();
    assert!(tracker.pending(&first, 3));
    d.busid = "7-4".into();
    d.id = "b".repeat(64);
    tracker.watch_for(addr, &d, 4, Some(peer.clone()));
    tracker.watch_for(Ipv4Addr::new(192, 168, 1, 3), &d, 5, Some("c".repeat(64)));
    revoke(&hub, &peer, Some(&tracker));
    tracker.simulate_loss();
    assert!(!tracker.pending(&first, 3));
    assert!(!tracker.pending(&d.id, 4));
    assert!(tracker.pending(&d.id, 5));
}

/** 回读成功后才允许显示、收藏或监视该路由。 */
pub(super) fn confirm(hub: &Hub, tcp: u16, port: u16, id: &str) -> bool {
    let state = hub.lock();
    let mut routes = hub.routes.lock().unwrap();
    let Some(route) = routes.get_mut(&tcp).filter(|r| !r.abort.is_finished()) else {
        return false;
    };
    let key = route.target.key();
    let mut history = hub.history.lock().unwrap();
    if history.0.len() >= 256 && !history.0.contains_key(&key) {
        if let Some(old) = history
            .0
            .iter()
            .find(|(_, w)| w.lost_at.is_some() || !w.armed)
            .map(|(k, _)| k.clone())
        {
            history.0.remove(&old);
        } else {
            return false;
        }
    }
    let faults = history.0.get(&key).map_or(0, |w| w.faults);
    route.port = Some(port);
    history.1.remove(&key);
    let armed = state
        .saved
        .favorites
        .get(&key)
        .is_some_and(|f| f.auto && f.eligible());
    history.0.insert(
        key,
        Watch {
            peer: route.peer.clone(),
            id: id.into(),
            port,
            meter: route.meter.clone(),
            lost_at: None,
            attempts: 0,
            faults,
            armed,
        },
    );
    true
}

/** 会话快照只根据有主且仍运行的代理构建。不触碰驱动，避免统计轮询干扰接入与释放。 */
pub(super) fn snapshot(hub: &Hub) -> Value {
    let state = hub.lock();
    let routes = hub.routes.lock().unwrap();
    let history = hub.history.lock().unwrap();
    let mut sessions = Vec::new();
    for r in routes.values().filter(|r| !r.abort.is_finished()) {
        let Some(port) = r.port else { continue };
        let t = &r.target;
        let key = t.key();
        let faults = history.0.get(&key).map_or(0, |w| w.faults);
        let mut v = r.meter.snapshot();
        v["path"] = json!(if r.relayed { "relay" } else { "direct" });
        v.as_object_mut().unwrap().extend(
            json!({"key":key,"host":r.host,"port":port,"busid":t.busid,
            "name":t.name,"vidPid":t.product,"interruptions":faults,"autoEligible":t.eligible()})
            .as_object()
            .unwrap()
            .clone(),
        );
        sessions.push(v);
    }
    let mut favorites = Vec::new();
    for (key, t) in &state.saved.favorites {
        let Some(p) = state.saved.peers.get(&t.peer) else {
            continue;
        };
        let mode = if sessions.iter().any(|s| s["key"] == *key) {
            "connected"
        } else if let Some(w) = history.0.get(key).filter(|w| w.lost_at.is_some()) {
            if w.armed {
                "recovering"
            } else {
                "manual"
            }
        } else {
            "saved"
        };
        let (status, reason, retry) = automation::display(&history, key, t, mode);
        favorites.push(
            json!({"key":key,"host":p.host,"busid":t.busid,"vidPid":t.product,"name":t.name,
            "onStartup":t.on_startup,"onOnline":t.on_online,"allowRelay":t.allow_relay,
            "automation":status,"reason":reason,"retryInMs":retry,"autoRecover":t.auto,"autoEligible":t.eligible(),"state":mode}),
        );
    }
    json!({"sessions":sessions,"favorites":favorites})
}

/** 只从已确认的活动路由或原有收藏取目标。关闭恢复或移除收藏立即取消本次资格。 */
pub(super) fn save(hub: &Hub, key: &str, enabled: bool, auto: bool) -> Result<Value> {
    let active = hub
        .routes
        .lock()
        .unwrap()
        .values()
        .find(|r| r.port.is_some() && !r.abort.is_finished() && r.target.key() == key)
        .map(|r| r.target.clone());
    let connected = active.is_some();
    hub.edit(|state| {
        let favorites = &mut state.saved.favorites;
        if enabled {
            let mut target = favorites.get(key).cloned().or(active).ok_or_else(gone)?;
            if !state.saved.peers.contains_key(&target.peer) || target.key() != key {
                return Err(unpaired());
            }
            if favorites.len() >= 32 && !favorites.contains_key(key) {
                return Err(full());
            }
            if auto && !target.eligible() {
                return Err(fail("UNSUPPORTED", "此设备请手动接入。"));
            }
            target.auto = auto;
            favorites.insert(key.to_owned(), target);
        } else {
            favorites.remove(key).ok_or_else(gone)?;
        }
        Ok(())
    })?;
    if let Some(w) = hub.history.lock().unwrap().0.get_mut(key) {
        w.armed = connected && enabled && auto && w.lost_at.is_none();
    }
    if !enabled {
        hub.history.lock().unwrap().1.remove(key);
    }
    Ok(snapshot(hub))
}

/** 导出白名单聚合数据。排除 IP、端口、设备名、标识、诊断详情、文件路径、凭证和 USB 数据。 */
pub(super) fn report(hub: &Hub) -> Value {
    let checks = if hub.persist {
        diagnostics::checks(&Native, None)
    } else {
        Vec::new()
    };
    let checks: Vec<_> = checks
        .iter()
        .map(|v| json!({"check":v["id"],"state":v["state"]}))
        .collect();
    let view = snapshot(hub);
    let sessions = view["sessions"].as_array().unwrap();
    let mut streams = Vec::new();
    for s in sessions {
        streams.push(
            json!({"elapsedMs":s["elapsedMs"],"upBytes":s["upBytes"],"downBytes":s["downBytes"],
            "interruptions":s["interruptions"],"rttUs":s["rttUs"]}),
        );
    }
    let s = hub.lock();
    json!({"appVersion":env!("CARGO_PKG_VERSION"),"platform":crate::contract_platform_name(),"sessionCount":sessions.len(),
        "streams":streams,"checks":checks,"guarded":s.guarded,"listening":s.listening,
        "paused":s.saved.paused})
}

/** 对一个候选只读核验配对证书和原设备，未命中不能回退到同端口的其他设备。 */
async fn probe(
    hub: &Hub,
    host: Ipv4Addr,
    t: &Target,
    cert: &[u8],
    allow_relay: bool,
) -> Result<network::Summary> {
    let entries = timeout(
        Duration::from_secs(4),
        network::scoped_list(hub, host, t.peer.clone(), cert.to_vec(), allow_relay),
    )
    .await
    .map_err(|_| offline())??;
    /* 远端旧驱动仍占用时枚举会暂缺原接口。同接口换机则立即停止，绝不尝试接入。 */
    match entries.into_iter().find(|d| d.busid == t.busid) {
        Some(d) if t.matches(&d) => Ok(d),
        Some(_) => Err(gone()),
        None => Err(fail(
            "ALREADY_CLAIMED",
            "设备暂未共享或仍被占用，请稍后再试。",
        )),
    }
}

/** 先核验上次地址。不可达才考虑本地发现的候选，跳过本机和已关联其他电脑的地址。 */
fn locate(svc: &Service, t: &Target, allow_relay: bool) -> Result<(Ipv4Addr, Ipv4Addr, Device)> {
    let hub = &svc.hub;
    let (prior, cert, claimed) = {
        let s = hub.lock();
        let p = s.peer(&t.peer)?;
        (
            p.host,
            p.cert.clone(),
            s.saved.peers.values().map(|p| p.host).collect::<Vec<_>>(),
        )
    };
    let local = inventory::addresses();
    let first = if super::super::security::target(prior) && !local.contains(&prior) {
        svc.runtime
            .block_on(probe(hub, prior, t, &cert, allow_relay))
    } else {
        Err(offline())
    };
    let (host, item) = match first {
        Ok(d) => (prior, d),
        Err(e) if e.code == "TRANSPORT_UNAVAILABLE" || e.code == "PAIR_REQUIRED" => {
            let candidates = discovery::discover(None).unwrap_or_default();
            let mut found = None;
            for c in candidates
                .into_iter()
                .filter(|c| {
                    c.host.is_private() && !local.contains(&c.host) && !claimed.contains(&c.host)
                })
                .take(6)
            {
                if let Ok(d) = svc
                    .runtime
                    .block_on(probe(hub, c.host, t, &cert, allow_relay))
                {
                    found = Some((c.host, d));
                    break;
                }
            }
            found.ok_or(e)?
        }
        Err(e) => return Err(e),
    };
    let id = network::remote_id(host, &t.peer, &item.id);
    Ok((
        prior,
        host,
        inventory::secured(id, item.busid, item.product, item.name),
    ))
}

/** 只读探测本身不修改配对信息。在监控写锁内重新校验原地址和收藏，防止取消后的过期响应写回。 */
fn remember(hub: &Hub, t: &Target, prior: Ipv4Addr, host: Ipv4Addr) -> Result<()> {
    if prior == host {
        return Ok(());
    }
    hub.edit(|s| {
        let p = s.peer(&t.peer)?;
        if p.host != prior
            || !s.saved.favorites.contains_key(&t.key())
            || s.saved.peers.values().any(|p| p.host == host)
        {
            return Err(unpaired());
        }
        s.enroll(host, p.cert.clone())?;
        Ok(())
    })
}

/** 点击收藏只解析一次当前目标，审批与接入仍走原有 CLAIM。 */
pub(super) fn resolve(svc: &Service, key: &str) -> Result<Value> {
    let target = svc
        .hub
        .lock()
        .saved
        .favorites
        .get(key)
        .cloned()
        .ok_or_else(gone)?;
    let (prior, host, device) = locate(svc, &target, true).map_err(|e| {
        if e.code == "ALREADY_CLAIMED" {
            gone()
        } else {
            e
        }
    })?;
    remember(&svc.hub, &target, prior, host)?;
    Ok(json!({"host":host,"device":device}))
}

/** 从最近一次受管端口丢失生成有限恢复机会。超时、驱动主动关闭或未显式启用均结束。 */
fn lost(hub: &Hub, id: &str, port: u16) -> Option<(String, Target)> {
    let s = hub.lock();
    let routes = hub.routes.lock().unwrap();
    let mut history = hub.history.lock().unwrap();
    let History(watches, jobs) = &mut *history;
    let (key, w) = watches
        .iter_mut()
        .find(|(_, w)| w.id == id && w.port == port)?;
    /* 已经取消或重新配置的收藏有独立的任务状态。旧端口监视不能覆盖新任务或重复计数。 */
    if !w.armed && jobs.contains_key(key) {
        return None;
    }
    /* 驱动回读有时早于代理收尾。任务完成后再读故障标志，不把尚未写入的默认值当成用户释放。 */
    if routes
        .values()
        .any(|r| Arc::ptr_eq(&r.meter, &w.meter) && !r.abort.is_finished())
    {
        return None;
    }
    let network_loss = w.meter.lost.load(Ordering::Acquire);
    if w.lost_at.is_none() {
        if network_loss {
            w.faults = w.faults.saturating_add(1);
        }
        w.lost_at = Some(Instant::now());
    }
    if !w.armed
        || !network_loss
        || usize::from(w.attempts) >= ATTEMPT_AT.len()
        || w.lost_at?.elapsed() > Duration::from_secs(120)
    {
        w.armed = false;
        return None;
    }
    let Some(t) = s
        .saved
        .favorites
        .get(key)
        .filter(|t| t.auto && t.eligible())
    else {
        w.armed = false;
        return None;
    };
    if w.lost_at?.elapsed().as_secs() < ATTEMPT_AT[usize::from(w.attempts)] {
        return None;
    }
    w.attempts += 1;
    Some((key.clone(), t.clone()))
}

/** 主动断开和忽略都终止原会话的恢复资格，保留收藏偏好供下次成功接入使用。 */
pub(in crate::agent) fn cancel_recovery(id: &str, port: u16) {
    let Some(svc) = SERVICE.get().and_then(Option::as_ref) else {
        return;
    };
    let mut history = svc.hub.history.lock().unwrap();
    if let Some(w) = history
        .0
        .values_mut()
        .find(|w| w.id == id && w.port == port)
    {
        w.armed = false;
        w.lost_at = None;
    }
}

/** 仅在监控器确认端口消失时检查。网络查询在锁外，进入驱动事务前复核用户意图及设备归属。 */
pub(in crate::agent) fn recover(
    tracker: &recovery::Tracker,
    host: Ipv4Addr,
    bus: &str,
    id: &str,
    port: u16,
) -> bool {
    let Some(svc) = SERVICE.get().and_then(Option::as_ref) else {
        return false;
    };
    let Some((key, t)) = lost(&svc.hub, id, port) else {
        /* 退避期间不再通过旧版断线检测重复扫描同一主机。 */
        return svc
            .hub
            .history
            .lock()
            .unwrap()
            .0
            .values()
            .any(|w| w.id == id && w.port == port && w.armed);
    };
    let location = locate(svc, &t, t.allow_relay);
    let Ok(_guard) = tracker.1.lock() else {
        return false;
    };
    if !tracker.pending(id, port) {
        return false;
    }
    let live = svc
        .hub
        .lock()
        .saved
        .favorites
        .get(&key)
        .is_some_and(|f| f.auto && f.eligible());
    {
        let mut history = svc.hub.history.lock().unwrap();
        let Some(w) = history
            .0
            .get_mut(&key)
            .filter(|w| w.armed && w.id == id && w.port == port)
        else {
            return false;
        };
        if !live
            || w.lost_at
                .map_or(true, |at| at.elapsed() > Duration::from_secs(120))
        {
            w.armed = false;
            return false;
        }
        if let Err(ref e) = location {
            /* 只对离线时的只读定位再次尝试。身份改变或权限拒绝不能轮询写入。 */
            if !matches!(e.code.as_str(), "TRANSPORT_UNAVAILABLE" | "ALREADY_CLAIMED")
                || usize::from(w.attempts) >= ATTEMPT_AT.len()
            {
                w.armed = false;
            }
            return true;
        }
        w.armed = false;
    }
    if let Ok((prior, addr, device)) = location {
        if remember(&svc.hub, &t, prior, addr).is_ok()
            && bridge::attach(addr, device.id, None, Some((&t, true))).is_ok()
            && addr != host
        {
            tracker.forget(host, bus, port, true);
        }
    }
    true
}
