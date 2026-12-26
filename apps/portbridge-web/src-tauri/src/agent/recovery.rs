/*!
 * 每轮只复查一个已核实的会话。仅两端均满足恢复条件时允许一次受管重接。
 */
use super::{ports, Backend, Device, Native, Port};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    net::Ipv4Addr,
    sync::{Mutex, OnceLock},
    time::Duration,
};

/** 身份摘要只用于内部比对，界面只收到原地址、接口、端口和状态。 */
#[derive(Clone, Serialize)]
struct Watch {
    #[serde(skip)]
    peer: Option<String>,
    host: Ipv4Addr,
    busid: String,
    port: u16,
    #[serde(skip)]
    id: String,
    state: Option<&'static str>,
}

/** 有界会话集合，状态为空表示连接正常。 */
#[derive(Default)]
pub(super) struct Tracker(Mutex<Vec<Watch>>, pub(super) Mutex<()>);
pub(super) static SESSION: OnceLock<Tracker> = OnceLock::new();

/** 仅管道常驻入口生成后台线程，输入关闭时随父会话结束。 */
pub(super) fn start() {
    let tracker = SESSION.get_or_init(Tracker::default);
    /* 只读定位可能等待网络超时，不能拖慢已连接端口的独立监视。 */
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(1));
        super::secure::poll_automation(tracker);
    });
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(5));
        tracker.tick(&Native);
    });
}

/** 单次管道没有恢复历史，正常连接也不占用提示区域。 */
pub(super) fn list(sys: &impl Backend) -> Value {
    let Some(tracker) = sys.tracker() else {
        return json!([]);
    };
    let watches = tracker.0.lock().unwrap();
    let mut lost = watches
        .iter()
        .filter(|w| w.state.is_some())
        .collect::<Vec<_>>();
    /* 后台复查轮次不影响界面顺序，避免刷新时按钮移到另一台设备。 */
    lost.sort_by(|a, b| (a.host, &a.busid, a.port).cmp(&(b.host, &b.busid, b.port)));
    json!(lost)
}

impl Tracker {
    /** 写入前复查原监视记录。主动断开、忽略和重新接入都会使旧记录失效。 */
    pub(super) fn pending(&self, id: &str, port: u16) -> bool {
        self.0
            .lock()
            .unwrap()
            .iter()
            .any(|w| w.id == id && w.port == port && w.state.is_some())
    }
    /** 相同目标被重新确认时移除原提示。优先淘汰最早的断线记录。 */
    pub(super) fn watch(&self, host: Ipv4Addr, d: &Device, port: u16) {
        self.watch_for(host, d, port, None);
    }

    /** 记录端口的授权主体。同一电脑更换地址后仍使用证书指纹识别监控项。 */
    pub(super) fn watch_for(&self, host: Ipv4Addr, d: &Device, port: u16, peer: Option<String>) {
        let mut watches = self.0.lock().unwrap();
        watches.retain(|w| {
            w.busid != d.busid || (w.host != host && (peer.is_none() || w.peer != peer))
        });
        if watches.len() >= 256 {
            let oldest = watches.iter().position(|w| w.state.is_some()).unwrap_or(0);
            watches.remove(oldest);
        }
        watches.push(Watch {
            peer,
            host,
            busid: d.busid.clone(),
            port,
            id: d.id.clone(),
            state: None,
        });
    }

    /** 撤销时只按配对证书删除监视，包括已离线或已变更地址的条目。 */
    pub(super) fn forget_peer(&self, peer: &str) {
        self.0
            .lock()
            .unwrap()
            .retain(|w| w.peer.as_deref() != Some(peer));
    }

    /** 忽略操作只能删除失联提示，过期页面不能取消正在使用的连接监控。 */
    pub(super) fn forget(&self, host: Ipv4Addr, busid: &str, port: u16, lost_only: bool) {
        self.0.lock().unwrap().retain(|w| {
            let keep = w.host != host
                || w.busid != busid
                || w.port != port
                || (lost_only && w.state.is_none());

            if !keep {
                super::secure::cancel_recovery(&w.id, w.port);
            }
            keep
        });
    }

    /** 端口查询失败不改变判断。已由外部工具接回的端口不再建议重复接入。 */
    fn update(&self, current: &[Port]) -> Option<Watch> {
        let mut watches = self.0.lock().unwrap();
        for w in watches.iter_mut() {
            if let Some(p) = current
                .iter()
                .find(|p| p.host == Some(w.host) && p.busid == w.busid)
            {
                w.port = p.port;
                w.state = None;
            } else if w.state.is_none() {
                w.state = Some("checking");
            }
        }
        let i = watches.iter().position(|w| w.state.is_some())?;
        let next = watches.remove(i);
        watches.push(next.clone());
        Some(next)
    }

    /** 测试空端口快照，不访问生产驱动。 */
    #[cfg(test)]
    pub(super) fn simulate_loss(&self) {
        self.update(&[]);
    }

    /** 本地端口快照与写入互斥。网络查询在锁外完成，过期结果不得覆盖新接入。 */
    pub(super) fn tick(&self, sys: &impl Backend) {
        if self.0.lock().unwrap().is_empty() {
            return;
        }
        let target = {
            let Ok(_guard) = self.1.try_lock() else {
                return;
            };
            let Ok(snapshot) = ports(sys) else {
                return;
            };
            let Some(next) = self.update(&snapshot) else {
                return;
            };
            next
        };

        if sys.secured()
            && super::secure::recover(self, target.host, &target.busid, &target.id, target.port)
        {
            return;
        }
        let state = if sys.addresses().contains(&target.host) {
            "offline"
        } else {
            match sys.discover(target.host) {
                Err(_) => "offline",
                Ok(devices) => match devices.iter().find(|d| d.busid == target.busid) {
                    None => "missing",
                    Some(d) if d.id == target.id && d.allowed => "ready",
                    _ => "changed",
                },
            }
        };
        if let Some(w) = self
            .0
            .lock()
            .unwrap()
            .iter_mut()
            .find(|w| w.id == target.id && w.port == target.port && w.state.is_some())
        {
            w.state = Some(state);
        }
    }
}
