/*!
 * 只为当前会话已确认的接入建立监视。丢失后每轮复查一个目标，不写驱动、不保存设备标识。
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
    /** 相同目标被重新确认时移除原提示。优先淘汰最早的断线记录。 */
    pub(super) fn watch(&self, host: Ipv4Addr, d: &Device, port: u16) {
        let mut watches = self.0.lock().unwrap();
        watches.retain(|w| w.host != host || w.busid != d.busid);
        if watches.len() >= 256 {
            let oldest = watches.iter().position(|w| w.state.is_some()).unwrap_or(0);
            watches.remove(oldest);
        }
        watches.push(Watch {
            host,
            busid: d.busid.clone(),
            port,
            id: d.id.clone(),
            state: None,
        });
    }

    /** 忽略操作只能删除失联提示，过期页面不能取消正在使用的连接监控。 */
    pub(super) fn forget(&self, host: Ipv4Addr, busid: &str, port: u16, lost_only: bool) {
        self.0.lock().unwrap().retain(|w| {
            w.host != host || w.busid != busid || w.port != port || (lost_only && w.state.is_none())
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
