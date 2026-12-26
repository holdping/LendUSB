/*!
 * 每个收藏最多有一个当前任务，旧任务的网络结果不能提交到新的配置。
 */
use super::*;

/** 断开、取消、撤销和重新保存后，旧的异步定位结果都必须失效。 */
#[test]
fn automation_job_boundaries() {
    let hub = crate::agent::secure::tests::fixture(0, 0);
    let peer = hub.lock().enroll(Ipv4Addr::LOCALHOST, vec![9]).unwrap();
    let d = (hub.driver.devices)(false).unwrap().remove(0);
    let t = Target::from_device(&peer, &d);
    let key = t.key();
    hub.lock().saved.favorites.insert(key.clone(), t);
    configure(&hub, &key, true, false, true, false).unwrap();
    assert!(take_due(&hub).is_none());
    startup(&hub);
    let (_, target, job) = take_due(&hub).unwrap();
    assert!(!target.allow_relay);
    assert!(job.should_connect());
    assert_eq!(snapshot(&hub)["favorites"][0]["automation"], "checking");
    assert_eq!(
        cancel(&hub, &key).unwrap()["favorites"][0]["automation"],
        "stopped"
    );
    assert!(!current(&hub, &key, &job));
    configure(&hub, &key, true, true, false, true).unwrap();
    let (_, _, online) = take_due(&hub).unwrap();
    assert!(!online.should_connect());
    assert!(!current(&hub, &key, &job));
    stop_jobs(&hub, true);
    assert!(!current(&hub, &key, &online));
    assert!(hub.lock().saved.favorites[&key].on_startup);
    startup(&hub);
    let (_, _, job) = take_due(&hub).unwrap();
    revoke(&hub, &peer, None);
    assert!(!current(&hub, &key, &job));
    hub.lock().saved.favorites.get_mut(&key).unwrap().product = "1234:1234".into();
    assert_eq!(
        configure(&hub, &key, true, true, true, true)
            .unwrap_err()
            .code,
        "UNSUPPORTED"
    );
}

/** 上线需要离线基线，启动任务的探测只能重试有限次，权限拒绝不会不断申请。 */
#[test]
fn automation_transitions() {
    let mut job = Job::new("peer", false, true);
    assert!(!job.should_connect());
    job.observed();
    assert!(!job.should_connect());
    job.failed("ALREADY_CLAIMED");
    assert!(job.should_connect());
    job.failed("PERMISSION_DENIED");
    assert_eq!(job.phase, "manual");
    let mut once = Job::new("peer", true, false);
    for _ in 0..ATTEMPT_AT.len() {
        once.failed("TRANSPORT_UNAVAILABLE");
    }
    assert_eq!(once.phase, "manual");
}

/** 按收藏保存运行期代次。即使同一配置被重新启用，旧结果也不能越过取消边界。 */
#[derive(Clone)]
pub(super) struct Job {
    pub(super) peer: String,
    token: Arc<()>,
    startup: bool,
    online: bool,
    was_offline: bool,
    attempts: usize,
    due: Instant,
    phase: &'static str,
    reason: &'static str,
}

impl Job {
    /** 启动选项只在常驻进程开始时触发，设置界面保存的上线选项先采集基线。 */
    fn new(peer: &str, startup: bool, online: bool) -> Self {
        Self {
            peer: peer.into(),
            token: Arc::new(()),
            startup,
            online,
            was_offline: false,
            attempts: 0,
            due: Instant::now(),
            phase: "watching",
            reason: "",
        }
    }
    /** 没有观察到离线时，单独开启上线检测不得自动导入。 */
    fn should_connect(&self) -> bool {
        self.startup || self.online && self.was_offline
    }
    /** 记录在线基线，等待以后真正出现离线到在线的变化。 */
    fn observed(&mut self) {
        self.phase = "watching";
        self.reason = "设备已在线，等待下次上线。";
        self.due = Instant::now() + Duration::from_secs(5);
    }
    /** 仅对只读探测中的离线或占用进行退避。上线订阅保持低频观察，写入失败永不重放。 */
    fn failed(&mut self, code: &str) {
        if matches!(code, "ALREADY_CLAIMED" | "TRANSPORT_UNAVAILABLE") {
            self.was_offline = true;
            self.attempts = self.attempts.saturating_add(1);
            if self.online || self.attempts < ATTEMPT_AT.len() {
                self.phase = "waiting";
                self.reason = if code == "ALREADY_CLAIMED" {
                    "设备未共享或被占用，等待释放。"
                } else {
                    "共享电脑暂不可达，等待上线。"
                };
                let delay = if self.online {
                    5
                } else {
                    ATTEMPT_AT[self.attempts] - ATTEMPT_AT[self.attempts - 1]
                };
                self.due = Instant::now() + Duration::from_secs(delay);
                return;
            }
        }
        self.stop(
            "manual",
            match code {
                "PAIR_REQUIRED" | "DEVICE_GONE" => "设备或电脑身份变化，请手动核对。",
                "SHARING_PAUSED" => "对方已暂停共享，请手动接入。",
                "PERMISSION_DENIED" => "请在共享电脑上为此设备设置始终允许。",
                _ => "无法确认设备可用，请手动接入。",
            },
        );
    }
    /** 使所有未提交的旧工作失效，保留原因供窗口读取。 */
    fn stop(&mut self, phase: &'static str, reason: &'static str) {
        self.token = Arc::new(());
        self.phase = phase;
        self.reason = reason;
    }
}

/** 读取旧版收藏时不推断自动接入意愿，也不为未启用的收藏产生网络流量。 */
pub(in crate::agent::secure) fn startup(hub: &Hub) {
    let s = hub.lock();
    if s.saved.paused {
        return;
    }
    let mut h = hub.history.lock().unwrap();
    for (key, t) in &s.saved.favorites {
        if (t.on_startup || t.on_online)
            && t.eligible()
            && t.key() == *key
            && s.saved.peers.contains_key(&t.peer)
        {
            h.1.insert(key.clone(), Job::new(&t.peer, t.on_startup, t.on_online));
        }
    }
}

/** 更新当前用户已经确认的收藏。保存不直接接入，也不会重启旧的断线恢复。 */
pub(in crate::agent::secure) fn configure(
    hub: &Hub,
    key: &str,
    on_startup: bool,
    on_online: bool,
    auto: bool,
    allow_relay: bool,
) -> Result<Value> {
    hub.edit(|s| {
        let t = s.saved.favorites.get_mut(key).ok_or_else(gone)?;
        if t.key() != key || !s.saved.peers.contains_key(&t.peer) {
            return Err(unpaired());
        }
        if !t.eligible() && (on_startup || on_online || auto || allow_relay) {
            return Err(fail("UNSUPPORTED", "此设备请手动接入。"));
        }
        t.on_startup = on_startup;
        t.on_online = on_online;
        t.auto = auto;
        t.allow_relay = allow_relay;
        Ok(())
    })?;
    {
        let s = hub.lock();
        let t = s.saved.favorites.get(key).ok_or_else(gone)?;
        let connected = hub
            .routes
            .lock()
            .unwrap()
            .values()
            .any(|r| r.port.is_some() && !r.abort.is_finished() && r.target.key() == key);
        let mut h = hub.history.lock().unwrap();
        h.1.remove(key);
        if let Some(w) = h.0.get_mut(key) {
            w.armed = connected && auto && w.lost_at.is_none();
            if !connected {
                w.lost_at = None;
            }
        }
        if on_online && !connected && !s.saved.paused {
            h.1.insert(key.into(), Job::new(&t.peer, false, true));
        }
    }
    Ok(snapshot(hub))
}

/** 只取消本轮。已建立连接与磁盘中的触发条件都保留。 */
pub(in crate::agent::secure) fn cancel(hub: &Hub, key: &str) -> Result<Value> {
    {
        let s = hub.lock();
        let t = s.saved.favorites.get(key).ok_or_else(gone)?;
        let mut h = hub.history.lock().unwrap();
        if let Some(w) = h.0.get_mut(key) {
            w.armed = false;
            w.lost_at = None;
        }
        h.1.entry(key.into())
            .or_insert_with(|| Job::new(&t.peer, false, false))
            .stop("stopped", "本轮已取消。");
    }
    Ok(snapshot(hub))
}

/** 暂停时停止本轮。重新配置中继时只停止允许走中继的任务。 */
pub(in crate::agent::secure) fn stop_jobs(hub: &Hub, relay_only: bool) {
    let s = hub.lock();
    let mut h = hub.history.lock().unwrap();
    for (key, t) in &s.saved.favorites {
        if relay_only && !t.allow_relay {
            continue;
        }
        if let Some(job) = h.1.get_mut(key) {
            job.stop("stopped", "共享或中继配置已变化，本轮已停止。");
        }
        if let Some(w) = h.0.get_mut(key) {
            w.armed = false;
        }
    }
}

/** 剩余时间基于单调时钟；用当前会话状态覆盖旧探测结果。 */
pub(super) fn display(
    h: &History,
    key: &str,
    t: &Target,
    mode: &str,
) -> (&'static str, &'static str, Option<u64>) {
    if mode == "connected" {
        return ("connected", "", None);
    }
    if let Some(w) = h.0.get(key) {
        if let Some(at) = w.lost_at {
            if w.armed {
                let index = usize::from(w.attempts);
                let delay = ATTEMPT_AT.get(index).map(|s| {
                    Duration::from_secs(*s)
                        .saturating_sub(at.elapsed())
                        .as_millis() as u64
                });
                return ("waiting", "连接已中断，等待原设备可用。", delay);
            }
            return ("manual", "恢复已停止，请核对设备并手动接入。", None);
        }
    }
    if let Some(job) = h.1.get(key) {
        let delay = (job.phase == "waiting").then(|| {
            job.due
                .saturating_duration_since(Instant::now())
                .as_millis() as u64
        });
        return (job.phase, job.reason, delay);
    }
    if t.on_startup {
        ("watching", "下次启动应用时尝试。", None)
    } else if t.auto {
        ("watching", "接入后监视意外断线。", None)
    } else {
        ("off", "", None)
    }
}

/** 每次只选择最早到期的任务；探测期间不持有授权锁、路由锁和驱动锁。 */
fn take_due(hub: &Hub) -> Option<(String, Target, Job)> {
    let state = hub.lock();
    if state.saved.paused {
        return None;
    }
    let mut h = hub.history.lock().unwrap();
    let now = Instant::now();
    let (key, job) =
        h.1.iter_mut()
            .filter(|(_, j)| matches!(j.phase, "watching" | "waiting") && j.due <= now)
            .min_by_key(|(_, j)| j.due)?;
    let t = state.saved.favorites.get(key)?;
    job.phase = "checking";
    Some((key.clone(), t.clone(), job.clone()))
}

/** 再次验证任务代次与证书，禁止已取消或已由用户手动完成的操作写入驱动。 */
fn current(hub: &Hub, key: &str, job: &Job) -> bool {
    let state = hub.lock();
    !state.saved.paused
        && state.saved.peers.contains_key(&job.peer)
        && state
            .saved
            .favorites
            .get(key)
            .is_some_and(|t| t.peer == job.peer && t.eligible() && t.key() == key)
        && hub
            .history
            .lock()
            .unwrap()
            .1
            .get(key)
            .is_some_and(|j| Arc::ptr_eq(&j.token, &job.token))
}

/** 仅在同一代次提交探测状态，绝不覆盖取消、新设置或成功连接。 */
fn update(hub: &Hub, key: &str, job: &Job, apply: impl FnOnce(&mut Job)) {
    if let Some(live) = hub
        .history
        .lock()
        .unwrap()
        .1
        .get_mut(key)
        .filter(|j| Arc::ptr_eq(&j.token, &job.token))
    {
        apply(live);
    }
}

/** 只在常驻 Agent 运行。检查后取得驱动事务锁，核对授权并至多执行一次导入。 */
pub(in crate::agent) fn poll_automation(tracker: &recovery::Tracker) {
    let Some(svc) = SERVICE.get().and_then(Option::as_ref) else {
        return;
    };
    let hub = &svc.hub;
    let Some((key, t, job)) = take_due(hub) else {
        return;
    };
    let (prior, host, device) = match locate(svc, &t, t.allow_relay) {
        Err(e) => {
            update(hub, &key, &job, |j| j.failed(&e.code));
            return;
        }
        Ok(_) if !job.should_connect() => {
            update(hub, &key, &job, Job::observed);
            return;
        }
        Ok(found) => found,
    };
    let Ok(_guard) = tracker.1.lock() else {
        return;
    };
    if !current(hub, &key, &job) {
        return;
    }
    let outcome = remember(hub, &t, prior, host)
        .and_then(|_| bridge::attach(host, device.id, None, Some((&t, false))));
    if let Err(e) = outcome {
        update(hub, &key, &job, |j| match e.code.as_str() {
            "PERMISSION_DENIED" | "PAIR_REQUIRED" | "DEVICE_GONE" => j.failed(&e.code),
            _ => j.stop(
                "manual",
                "接入未确认，请核对授权、驱动和对端版本后手动接入。",
            ),
        });
    }
}
