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

/** 状态只在短临界区内修改，绝不在持锁期间等待网络或驱动操作。 */
#[derive(Default)]
pub(super) struct State {
    pub saved: Saved,
    pub guarded: bool,
    pub listening: bool,
    pub requests: BTreeMap<Ipv4Addr, Instant>,
    pub code: Option<(Ipv4Addr, String, Instant, u8)>,
    pending: BTreeMap<Key, (Access, Instant)>,
    once: BTreeMap<Key, Instant>,
    active: BTreeMap<String, Lease>,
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

    /** 等待审批最多两分钟，批准后仅有一分钟完成一次手动接入。 */
    pub fn expire(&mut self) {
        let now = Instant::now();
        self.requests.retain(|_, d| *d > now);
        self.pending.retain(|_, (_, d)| *d > now);
        self.once.retain(|_, d| *d > now);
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

    /** 同一物理设备独占，先核对权限再原子消费一次性许可和分配租约。 */
    pub fn claim(&mut self, item: &Access) -> Result<(u64, oneshot::Receiver<()>)> {
        self.expire();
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
        let key = (item.peer.clone(), item.id.clone());
        if permission != Policy::Always && self.once.remove(&key).is_none() {
            if self.pending.len() >= 128 && !self.pending.contains_key(&key) {
                return Err(full());
            }
            if let std::collections::btree_map::Entry::Vacant(slot) = self.pending.entry(key) {
                slot.insert((item.clone(), Instant::now() + Duration::from_secs(120)));
                self.record("申请接入", Some(item.host), &item.busid);
            }
            return Err(fail(
                "APPROVAL_REQUIRED",
                "已向共享电脑申请授权。同意后请再次点击接入。",
            ));
        }
        self.pending.remove(&key);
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
        Ok((self.seq, rx))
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
        self.expire();
        let ip = self.peer(peer)?.host;
        let key = (peer.to_owned(), id.to_owned());
        if policy == Policy::Once && !self.pending.contains_key(&key) {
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
        self.once.remove(&key);
        let request = self.pending.remove(&key);
        match policy {
            Policy::Once => {
                self.once
                    .insert(key, Instant::now() + Duration::from_secs(60));
            }
            Policy::Ask => {
                rules.remove(id);
            }
            _ => {
                rules.insert(id.into(), policy);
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
        self.record(
            action,
            Some(ip),
            request.as_ref().map_or("", |(i, _)| &i.busid),
        );
        Ok(())
    }

    /** 旧隧道释放只影响对应租约。 */
    pub fn finish(&mut self, item: &Access, seq: u64) {
        if self.active.get(&item.id).is_some_and(|a| a.seq == seq) {
            self.active.remove(&item.id);
            self.record("会话结束", Some(item.host), &item.busid);
        }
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
        self.once.retain(|(peer, _), _| peer != key);
        self.pending.retain(|(peer, _), _| peer != key);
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
        for (_, s) in std::mem::take(&mut self.active) {
            let _ = s.stop.send(());
        }
        self.pending.clear();
        self.once.clear();
        self.requests.clear();
        self.code = None;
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
        self.expire();
        let peers: Vec<_> = self
            .saved
            .peers
            .iter()
            .map(|(key, p)| {
                let mut policies = p.policies.clone();
                for (peer, id) in self.once.keys() {
                    if key == peer {
                        policies.insert(id.clone(), Policy::Once);
                    }
                }
                json!({"peer":key,"host":p.host,"policies":policies})
            })
            .collect();
        json!({"fingerprint":me,"guarded":self.guarded,"listening":self.listening,"paused":self.saved.paused,
            "codeHost":self.code.as_ref().filter(|v|v.3>0).map(|v|v.0),
            "autostart":autostart,"peers":peers,"pairing":self.requests.keys().collect::<Vec<_>>(),
            "pending":self.pending.values().map(|(a,_)|a).collect::<Vec<_>>(),
            "active":self.active.values().map(|a|&a.item).collect::<Vec<_>>(),"events":self.saved.events})
    }
}
