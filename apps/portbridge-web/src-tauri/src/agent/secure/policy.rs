/*!
 * 证书指纹决定电脑身份，设备摘要决定授权对象。持久化数据不包含配对码、一次许可、挂起申请或连接。
 */
use super::*;
use std::collections::{BTreeMap, VecDeque};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::oneshot;

/** 已验证的远端证书与地址。地址只供选择连接目标，不能单独赋予权限。 */
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Peer {
    pub host: Ipv4Addr,
    pub cert: Vec<u8>,
    /** 从 0.6 升级保留原授权，但不自动向中继开放旧电脑。 */
    #[serde(default)]
    pub relay: bool,
    #[serde(default)]
    pub alias: String,
    #[serde(default)]
    pub favorite: bool,
    pub policies: BTreeMap<String, Policy>,
}

/** 审计仅记录固定动作、地址、接口和时间，不记录原始 USB 数据和临时凭证。 */
#[derive(Clone, Serialize, Deserialize)]
struct Event {
    time: u64,
    action: String,
    host: String,
    busid: String,
}

/** 整体交给 DPAPI，只有显式的长期策略才能在重启后恢复。 */
#[derive(Default, Clone, Serialize, Deserialize)]
pub(super) struct Saved {
    /** 旧版状态不含收藏，默认空集合，受原有 DPAPI 保护。 */
    #[serde(default)]
    pub favorites: BTreeMap<String, center::Target>,
    /** 旧版身份库升级默认没有无人值守规则。 */
    #[serde(default)]
    pub unattended: BTreeMap<String, super::unattended::Rule>,
    #[serde(default)]
    pub relay: Option<relay::Config>,
    pub peers: BTreeMap<String, Peer>,
    pub paused: bool,
    events: VecDeque<Event>,
}

/** 设备申请与已建立连接使用同一身份摘要，禁止使用前端回传的名字决定授权。 */
#[derive(Clone, Serialize)]
pub(super) struct Access {
    pub peer: String,
    pub host: Ipv4Addr,
    pub id: String,
    pub busid: String,
    pub name: String,
}

/** 标识一次租约，异步关闭时须比较序号，以免旧的清理逻辑撤销新授权。 */
struct Lease {
    item: Access,
    seq: u64,
    stop: oneshot::Sender<()>,
}
type Key = (String, String);

/** 一次申请只存在内存中。旧客户端无等待票据，仍由用户手动再次接入。 */
struct Approval {
    item: Access,
    deadline: Instant,
    decision: Policy,
    tracking: Option<Tracking>,
}

/** 票据仅关联原接入选择，不能代替配对证书或保存到快照。 */
struct Tracking {
    selection: String,
    ticket: String,
}

/** 将本机单调时钟的截止点映射到同机 WebView 使用的 Unix 毫秒。
 * 每份快照只采样一次。此值仅用于显示，授权判断始终使用原始 Instant。
 */
pub(super) struct SnapshotClock {
    now: Instant,
    unix_ms: u64,
}

impl SnapshotClock {
    /** 跨越系统时间调整后，下一份快照会重新校准剩余时间。 */
    pub fn capture() -> Self {
        Self {
            now: Instant::now(),
            unix_ms: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
        }
    }

    /** 所有临时请求寿命至多两分钟，过期时不得因无符号下溢而延长。 */
    pub fn expires_at(&self, deadline: Instant) -> u64 {
        self.unix_ms + deadline.saturating_duration_since(self.now).as_millis() as u64
    }
}

/** 待审批行只扩充设备摘要的显示时间。主动连接、跟踪票据和审计记录不复用此结构。 */
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PendingAccess<'a> {
    #[serde(flatten)]
    item: &'a Access,
    expires_at_ms: u64,
}

/** 与当前申请不匹配的所有过期、撤销及已消费结果统一处理。 */
pub(super) fn expired() -> crate::IpcErrorPayload {
    fail("APPROVAL_EXPIRED", "这次接入申请已失效，请重新点击接入。")
}

/** 状态只在短临界区内修改，绝不在持锁期间等待网络或驱动操作。 */
#[derive(Default)]
pub(super) struct State {
    pub saved: Saved,
    pub remote: relay::Session,
    pub guarded: bool,
    pub listening: bool,
    pub requests: BTreeMap<Ipv4Addr, Instant>,
    pub code: Option<(Ipv4Addr, String, Instant, u8)>,
    approvals: BTreeMap<Key, Approval>,
    active: BTreeMap<String, Lease>,
    /** 只为已中断的长期授权连接保留短时间窗口。重启后不还原。 */
    interrupted: BTreeMap<Key, Instant>,
    seq: u64,
}

impl State {
    /** 只保留最近 100 条操作，不从网络接收自由格式日志。 */
    pub fn record(&mut self, action: &str, ip: Option<Ipv4Addr>, bus: &str) {
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        self.saved.events.push_front(Event {
            time,
            action: action.into(),
            host: ip.map(|i| i.to_string()).unwrap_or_default(),
            busid: bus.into(),
        });
        self.saved.events.truncate(100);
    }

    /** 配对只建立信任，不能将地址原主机的许可移交给新证书。 */
    pub fn enroll(&mut self, host: Ipv4Addr, cert: Vec<u8>) -> Result<String> {
        let key = fingerprint(&cert);
        if self
            .saved
            .peers
            .iter()
            .any(|(p, v)| v.host == host && *p != key)
        {
            return Err(fail(
                "PERMISSION_DENIED",
                "该地址已关联其他证书。请先核对并移除旧电脑。",
            ));
        }
        if self.saved.peers.len() >= 32 && !self.saved.peers.contains_key(&key) {
            return Err(full());
        }
        self.saved
            .peers
            .entry(key.clone())
            .or_insert_with(|| Peer {
                host,
                cert,
                relay: false,
                alias: String::new(),
                favorite: false,
                policies: BTreeMap::new(),
            })
            .host = host;
        self.record("已配对", Some(host), "");
        Ok(key)
    }

    /** 信任变动后所有旧连接都要再次检查，不能仅依赖 TLS 握手时的快照。 */
    pub fn peer(&self, key: &str) -> Result<&Peer> {
        self.saved.peers.get(key).ok_or_else(unpaired)
    }

    /** 等待审批最多两分钟，批准后仅有一分钟继续本次接入。 */
    pub fn expire(&mut self) {
        self.expire_at(Instant::now());
    }

    /** 同一份状态报告用同一个时点清理过期项与计算显示时间。 */
    fn expire_at(&mut self, now: Instant) {
        self.interrupted.retain(|_, deadline| *deadline > now);
        self.requests.retain(|_, d| *d > now);
        self.approvals.retain(|_, a| a.deadline > now);
        if self.code.as_ref().is_some_and(|(_, _, d, _)| *d <= now) {
            self.code = None
        }
    }

    /** 不存在默认永久授权，明确拒绝的设备也不向该电脑枚举。 */
    pub fn visible(&self, peer: &str, id: &str) -> bool {
        self.saved
            .peers
            .get(peer)
            .is_some_and(|p| p.policies.get(id) != Some(&Policy::Deny))
    }

    /** 旧版导入与新版首次接入都经过同一套授权检查。已签发的专用票据不会被普通导入消费。 */
    pub fn claim(&mut self, item: &Access) -> Result<(u64, oneshot::Receiver<()>)> {
        self.expire();
        let permission = self.preflight(item)?;
        let key = (item.peer.clone(), item.id.clone());
        let legacy_once = self.approvals.get(&key).is_some_and(|a| {
            a.tracking.is_none() && a.decision == Policy::Once && a.item.busid == item.busid
        });
        if permission == Policy::Always || legacy_once {
            return Ok(self.lease(item));
        }
        if self.approvals.len() >= 128 && !self.approvals.contains_key(&key) {
            return Err(full());
        }
        if let std::collections::btree_map::Entry::Vacant(slot) = self.approvals.entry(key) {
            slot.insert(Approval {
                item: item.clone(),
                deadline: Instant::now() + Duration::from_secs(120),
                decision: Policy::Ask,
                tracking: None,
            });
            self.record("申请接入", Some(item.host), &item.busid);
        }
        Err(fail(
            "APPROVAL_REQUIRED",
            "已向共享电脑申请授权。同意后请再次点击接入。",
        ))
    }

    /** 首次提交才创建等待标识。重复申请不能换票、续期或接管已批准的申请。 */
    pub fn track(&mut self, item: &Access, selection: String) -> Result<String> {
        let key = (item.peer.clone(), item.id.clone());
        let a = self.approvals.get_mut(&key).ok_or_else(expired)?;
        if a.decision != Policy::Ask
            || a.tracking.is_some()
            || a.item.busid != item.busid
            || a.item.host != item.host
        {
            return Err(fail(
                "ALREADY_CLAIMED",
                "该设备已有接入申请，请先取消或等待申请过期。",
            ));
        }
        let mut random = [0u8; 32];
        getrandom::fill(&mut random).map_err(|_| unavailable())?;
        let ticket = fingerprint(&random);
        a.tracking = Some(Tracking {
            selection,
            ticket: ticket.clone(),
        });
        Ok(ticket)
    }

    /** 只读查询与取消仅能匹配提交者、原选择和有效票据，不触发枚举、申请或租约分配。 */
    pub fn decision(
        &mut self,
        peer: &str,
        selection: &str,
        ticket: &str,
        cancel: bool,
    ) -> Result<Policy> {
        self.expire();
        self.ready()?;
        self.peer(peer)?;
        let (key, a) = self
            .approvals
            .iter()
            .find(|((owner, _), a)| {
                owner == peer
                    && a.tracking
                        .as_ref()
                        .is_some_and(|t| t.selection == selection && t.ticket == ticket)
            })
            .ok_or_else(expired)?;
        let decision = a.decision;
        if cancel {
            self.approvals.remove(&key.clone());
        }
        Ok(decision)
    }

    /** 续接不走申请分支。批准、身份、接口与独占检查在同一个锁内完成，失败不生成新申请。 */
    pub fn resume(
        &mut self,
        item: &Access,
        selection: &str,
        ticket: &str,
    ) -> Result<(u64, oneshot::Receiver<()>)> {
        self.expire();
        let a = self
            .approvals
            .get(&(item.peer.clone(), item.id.clone()))
            .ok_or_else(expired)?;
        /* 仅对已邀请的同一证书允许一次直连与中继之间的路径变化，仍核验原选择、接口和票据。 */
        let peer = self.peer(&item.peer)?;
        let via = relay::reference(&peer.cert);
        let switched = peer.relay
            && ((a.item.host == via && item.host.is_private())
                || (a.item.host.is_private() && item.host == via));
        if a.item.busid != item.busid
            || (a.item.host != item.host && !switched)
            || !matches!(a.decision, Policy::Once | Policy::Always)
            || !a
                .tracking
                .as_ref()
                .is_some_and(|t| t.selection == selection && t.ticket == ticket)
        {
            return Err(expired());
        }
        self.preflight(item)?;
        Ok(self.lease(item))
    }

    /** 调用方已在当前临界区清理过期项。这里只读检查共享保护、信任和独占状态。 */
    fn preflight(&self, item: &Access) -> Result<Policy> {
        self.ready()?;
        let permission = self
            .peer(&item.peer)?
            .policies
            .get(&item.id)
            .copied()
            .unwrap_or(Policy::Ask);
        if permission == Policy::Deny {
            return Err(fail("PERMISSION_DENIED", "共享端拒绝了此设备的访问。"));
        }
        if self.active.contains_key(&item.id) {
            return Err(fail("ALREADY_CLAIMED", "该设备已有连接。"));
        }
        Ok(permission)
    }

    /** 自动接入只认当前持久授权，不创建审批，不消费手动请求的临时资格。 */
    pub fn automatic(&mut self, item: &Access) -> Result<(u64, oneshot::Receiver<()>)> {
        self.expire();
        if self.preflight(item)? != Policy::Always {
            return Err(fail(
                "PERMISSION_DENIED",
                "自动接入要求对该电脑和设备始终允许。",
            ));
        }
        Ok(self.lease(item))
    }

    /** 移除对应申请后分配独占序号。旧的关闭通知无法释放新租约。 */
    fn lease(&mut self, item: &Access) -> (u64, oneshot::Receiver<()>) {
        self.interrupted.retain(|(_, id), _| id != &item.id);
        self.approvals.remove(&(item.peer.clone(), item.id.clone()));
        self.seq += 1;
        let (stop, rx) = oneshot::channel();
        self.active.insert(
            item.id.clone(),
            Lease {
                item: item.clone(),
                seq: self.seq,
                stop,
            },
        );
        self.record("已批准接入", Some(item.host), &item.busid);
        (self.seq, rx)
    }

    /** 暂停或隔离失效时连枚举都拒绝。 */
    pub fn ready(&self) -> Result<()> {
        if self.saved.paused {
            Err(fail(
                "SHARING_PAUSED",
                "共享已暂停，请在共享电脑上恢复后重试。",
            ))
        } else if !self.guarded {
            Err(unavailable())
        } else {
            Ok(())
        }
    }

    /** 一次许可只能授予当前申请；收紧策略立即关闭存量连接。 */
    pub fn set(&mut self, peer: &str, id: &str, policy: Policy) -> Result<()> {
        self.interrupted.remove(&(peer.to_owned(), id.to_owned()));
        self.expire();
        let ip = self.peer(peer)?.host;
        let key = (peer.to_owned(), id.to_owned());
        if policy == Policy::Once
            && !self
                .approvals
                .get(&key)
                .is_some_and(|a| a.decision == Policy::Ask)
        {
            return Err(gone());
        }
        let rules = &mut self
            .saved
            .peers
            .get_mut(peer)
            .ok_or_else(unpaired)?
            .policies;
        if matches!(policy, Policy::Deny | Policy::Always)
            && rules.len() >= 256
            && !rules.contains_key(id)
        {
            return Err(full());
        }
        let request = self.approvals.remove(&key);
        match policy {
            Policy::Once => {}
            Policy::Ask => {
                rules.remove(id);
            }
            _ => {
                rules.insert(id.into(), policy);
            }
        }
        let busid = request
            .as_ref()
            .map(|a| a.item.busid.clone())
            .unwrap_or_default();
        /* 只允许待批项进入可续接状态。策略改动不得让旧票据重新生效。 */
        if let Some(mut a) = request.filter(|a| a.decision == Policy::Ask) {
            if policy == Policy::Once || (a.tracking.is_some() && policy != Policy::Ask) {
                a.decision = policy;
                a.deadline = Instant::now() + Duration::from_secs(60);
                self.approvals.insert(key, a);
            }
        }
        if matches!(policy, Policy::Deny | Policy::Ask) {
            let _ = self.end(peer, id);
        }
        let action = match policy {
            Policy::Once => "仅允许本次",
            Policy::Ask => "每次询问",
            Policy::Always => "始终允许",
            Policy::Deny => "拒绝访问",
        };
        self.record(action, Some(ip), &busid);
        Ok(())
    }

    /** 旧隧道释放只影响对应租约。 */
    pub fn finish(&mut self, item: &Access, seq: u64) {
        if self.active.get(&item.id).is_some_and(|a| a.seq == seq) {
            self.active.remove(&item.id);
            self.record("会话结束", Some(item.host), &item.busid);
        }
    }

    /** 只给仍持有原租约且始终允许的对端一次恢复机会。主动结束的租约已经被删除。 */
    pub fn interrupted(&mut self, item: &Access, seq: u64) {
        if self
            .active
            .get(&item.id)
            .is_some_and(|lease| lease.seq == seq && lease.item.peer == item.peer)
        {
            self.finish(item, seq);
            self.expire();
            if self.preflight(item).ok() == Some(Policy::Always) && self.interrupted.len() < 128 {
                self.interrupted.insert(
                    (item.peer.clone(), item.id.clone()),
                    Instant::now() + Duration::from_secs(180),
                );
            }
        }
    }
    /** 恢复绝不借用一次许可，也不能创建待审批项。检查和消费同处一个事务。 */
    pub fn restore(&mut self, item: &Access) -> Result<(u64, oneshot::Receiver<()>)> {
        self.expire();
        if self.preflight(item)? != Policy::Always
            || self
                .interrupted
                .remove(&(item.peer.clone(), item.id.clone()))
                .is_none()
        {
            return Err(gone());
        }
        Ok(self.lease(item))
    }

    /** 对指定电脑和指定设备双重匹配，禁止按地址批量操作。 */
    pub fn end(&mut self, peer: &str, id: &str) -> Result<()> {
        if !self.active.get(id).is_some_and(|a| a.item.peer == peer) {
            return Err(gone());
        }
        if let Some(session) = self.active.remove(id) {
            let _ = session.stop.send(());
            self.record("主动断开", Some(session.item.host), &session.item.busid);
        }
        Ok(())
    }

    /** 撤销同时使挂起申请、一次许可和该电脑的租约失效。 */
    pub fn revoke(&mut self, key: &str) -> Result<()> {
        let old = self.saved.peers.remove(key).ok_or_else(unpaired)?;
        self.remote.hints.remove(key);
        self.saved.favorites.retain(|_, f| f.peer != key);
        self.interrupted.retain(|(peer, _), _| peer != key);
        self.approvals.retain(|(peer, _), _| peer != key);
        let ids = self
            .active
            .iter()
            .filter(|(_, lease)| lease.item.peer == key)
            .map(|(id, _)| id.clone())
            .collect::<Vec<_>>();
        for id in ids {
            self.end(key, &id)?;
        }
        self.requests.remove(&old.host);
        if self.code.as_ref().is_some_and(|v| v.0 == old.host) {
            self.code = None
        }
        self.record("已撤销信任", Some(old.host), "");
        Ok(())
    }

    /** 停止时通知全部转发任务，清空短期凭证。永久授权随显式恢复重新启用。 */
    pub fn stop(&mut self) {
        self.interrupted.clear();
        for (_, s) in std::mem::take(&mut self.active) {
            let _ = s.stop.send(());
        }
        self.remote.invite = None;
        self.approvals.clear();
        self.requests.clear();
        self.code = None;
    }

    /** 改配时只清理中继发起的审批和租约，保留所有局域网会话。 */
    pub fn stop_remote(&mut self) {
        self.approvals.retain(|_, a| a.item.host.octets()[0] != 240);
        self.active
            .retain(|_, lease| lease.item.host.octets()[0] != 240);
    }

    /** 暂停不改动第三方软件管理的原生设备绑定。 */
    pub fn pause(&mut self, paused: bool) {
        if paused {
            self.stop()
        }
        self.saved.paused = paused;
        self.record(
            if paused {
                "已暂停共享"
            } else {
                "已恢复共享"
            },
            None,
            "",
        );
    }

    /** 白名单返回，不向 WebView 序列化证书和口令。 */
    pub fn snapshot(&mut self, me: &str, autostart: bool) -> Value {
        let clock = SnapshotClock::capture();
        self.expire_at(clock.now);
        let code = self.code.as_ref().filter(|v| v.3 > 0);
        let pairing_deadlines: BTreeMap<_, _> = self
            .requests
            .iter()
            .map(|(host, deadline)| (*host, clock.expires_at(*deadline)))
            .collect();
        let pending: Vec<_> = self
            .approvals
            .values()
            .filter(|a| a.decision == Policy::Ask)
            .map(|a| PendingAccess {
                item: &a.item,
                expires_at_ms: clock.expires_at(a.deadline),
            })
            .collect();
        let peers: Vec<_> = self
            .saved
            .peers
            .iter()
            .map(|(key, p)| {
                let mut policies = p.policies.clone();
                let mut once_deadlines = BTreeMap::new();
                for ((peer, id), a) in &self.approvals {
                    if key == peer && a.decision == Policy::Once {
                        policies.insert(id.clone(), Policy::Once);
                        once_deadlines.insert(id, clock.expires_at(a.deadline));
                    }
                }
                json!({"peer":key,"host":p.host,"policies":policies,"onceExpiresAtMs":once_deadlines})
            })
            .collect();
        json!({"fingerprint":me,"guarded":self.guarded,"listening":self.listening,"paused":self.saved.paused,
            "codeHost":code.map(|v|v.0),
            "codeExpiresAtMs":code.map(|v|clock.expires_at(v.2)),
            "autostart":autostart,"peers":peers,"pairing":self.requests.keys().collect::<Vec<_>>(),
            "pairingExpiresAtMs":pairing_deadlines,"pending":pending,
            "active":self.active.values().map(|a|&a.item).collect::<Vec<_>>(),"events":self.saved.events})
    }
}

/** 模拟打开安全管理时已等待一段时间。快照必须按真实截止时间计时，不能从打开页面重新起算。 */
#[test]
fn snapshot_countdown_uses_each_live_deadline() {
    let mut s = State {
        guarded: true,
        listening: true,
        ..State::default()
    };
    let host = Ipv4Addr::new(192, 168, 88, 12);
    let peer = s.enroll(host, vec![1]).unwrap();
    let item = Access {
        peer: peer.clone(),
        host,
        id: "a".repeat(64),
        busid: "7-2".into(),
        name: "串口".into(),
    };
    let key = (peer.clone(), item.id.clone());
    let pair = Ipv4Addr::new(192, 168, 88, 15);
    let addr = pair.to_string();
    assert_eq!(s.claim(&item).unwrap_err().code, "APPROVAL_REQUIRED");
    let ticket = s.track(&item, "b".repeat(64)).unwrap();
    let now = Instant::now();
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    s.requests.insert(pair, now + Duration::from_secs(19));
    s.approvals.get_mut(&key).unwrap().deadline = now + Duration::from_secs(73);
    let check = |value: &Value, seconds: u64| {
        let target = ms + seconds * 1000;
        assert!(
            value.as_u64().is_some_and(|t| t.abs_diff(target) < 500),
            "截止时间应接近 {target}，收到 {value}"
        );
    };
    for _ in 0..2 {
        let snap = s.snapshot("test", false);
        check(&snap["pending"][0]["expiresAtMs"], 73);
        check(&snap["pairingExpiresAtMs"][&addr], 19);
        assert!(snap["codeExpiresAtMs"].is_null());
        assert!(!snap.to_string().contains(&ticket));
    }
    let opened = open(&mut s, pair).unwrap();
    check(&opened["expiresAtMs"], 120);
    assert_eq!(opened["expiresIn"], 120);
    s.code.as_mut().unwrap().2 = now + Duration::from_secs(34);
    s.set(&peer, &item.id, Policy::Once).unwrap();
    let snap = s.snapshot("test", false);
    assert_eq!(snap["pairingExpiresAtMs"], json!({}));
    assert_eq!(snap["pending"], json!([]));
    check(&snap["codeExpiresAtMs"], 34);
    check(&snap["peers"][0]["onceExpiresAtMs"][&item.id], 60);
    assert!(snap.get("code").is_none());
    s.code.as_mut().unwrap().3 = 0;
    s.approvals.get_mut(&key).unwrap().deadline = now;
    let snap = s.snapshot("test", false);
    assert!(snap["codeHost"].is_null() && snap["codeExpiresAtMs"].is_null());
    assert_eq!(snap["peers"][0]["onceExpiresAtMs"], json!({}));
}

/** 直接移动内存截止时间，不依赖真实睡眠。两种阶段的到期都不允许续接或自动重新申请。 */
#[test]
fn approval_deadlines_are_not_refreshed_by_checks() {
    let mut s = State {
        guarded: true,
        ..State::default()
    };
    let host = Ipv4Addr::new(192, 168, 88, 12);
    let peer = s.enroll(host, vec![1]).unwrap();
    let item = Access {
        peer: peer.clone(),
        host,
        id: "a".repeat(64),
        busid: "7-2".into(),
        name: "串口".into(),
    };
    let selection = "b".repeat(64);
    let key = (peer.clone(), item.id.clone());
    for decision in [Policy::Ask, Policy::Once] {
        assert_eq!(s.claim(&item).unwrap_err().code, "APPROVAL_REQUIRED");
        let ticket = s.track(&item, selection.clone()).unwrap();
        if decision == Policy::Once {
            s.set(&peer, &item.id, decision).unwrap();
        }
        let deadline = s.approvals[&key].deadline;
        assert_eq!(
            s.decision(&peer, &selection, &ticket, false).unwrap(),
            decision
        );
        assert_eq!(s.approvals[&key].deadline, deadline);
        s.approvals.get_mut(&key).unwrap().deadline = Instant::now();
        assert_eq!(
            s.resume(&item, &selection, &ticket).unwrap_err().code,
            "APPROVAL_EXPIRED"
        );
        assert!(s.approvals.is_empty());
        assert!(s.active.is_empty());
    }
}
