/*!
 * 无人值守只负责本地重新共享，绝不生成配对、批准或隧道。
 * 规则绑定接口、设备型号及可信序列的摘要，原有访问控制保持独立。
 */
use super::*;
use crate::agent::{service as daemon, share};

/** 打开身份库并持有独占锁，避免桌面与服务同时接管共享。 */
pub(in crate::agent) fn initialize() -> Result<()> {
    if !service()?.hub.lock().listening {
        return Err(fail(
            "DRIVER_BUSY",
            "安全端口 43241 已被占用，请完全退出其他桌面或服务实例。",
        ));
    }
    Ok(())
}

/** 持久记录不包含设备序列号、密钥、地址或远端授权。 */
#[derive(Clone, Serialize, Deserialize)]
pub(in crate::agent) struct Rule {
    busid: String,
    product: String,
    name: String,
}

/** 缺少可靠序号、型号重复、强制绑定及不支持类别都不得自动接管。 */
fn eligible(d: &Device, devices: &[Device]) -> bool {
    d.identifiable
        && digest(&d.physical)
        && center::eligible(&d.vid_pid)
        && !d.forced
        && ((d.state == "available" && d.allowed) || matches!(d.state, "shared" | "attached"))
        && inventory::valid_busid(&d.busid)
        && devices
            .iter()
            .filter(|v| v.state != "offline" && v.vid_pid == d.vid_pid)
            .count()
            == 1
}

/** 选择规则时重新枚举，物理摘要和位置必须同时匹配。 */
fn locate<'a>(devices: &'a [Device], key: &str, rule: &Rule) -> Option<&'a Device> {
    devices.iter().find(|d| {
        d.physical == key
            && d.busid == rule.busid
            && d.vid_pid == rule.product
            && eligible(d, devices)
    })
}

/** 单独展示未匹配的离线规则，避免用户因拔出设备而无法关闭开关。 */
pub(in crate::agent) fn snapshot() -> Result<Value> {
    let hub = &service()?.hub;
    let local = local(&Native);
    let mut reason = if local.is_err() {
        "无法读取共享设备，请检查主机角色和驱动。"
    } else {
        ""
    };
    let devices = local.unwrap_or_default();
    let s = hub.lock();
    let blocked = s.ready().is_err() || !s.listening;
    if blocked {
        reason = if s.saved.paused {
            "共享已暂停。"
        } else {
            "安全监听或端口隔离尚未就绪。"
        }
    }
    let rules:Vec<_>=s.saved.unattended.iter().map(|(key,r)|{
        let (state,note)=if s.saved.paused{("paused",reason)}else if blocked{("blocked",reason)}
        else if let Some(d)=locate(&devices,key,r){(d.state,"")}
        else if devices.iter().any(|d|d.busid==r.busid){("blocked","设备身份变化或存在同型号设备。")}
        else{("offline","等待原设备回到原接口。")};
        json!({"id":key,"busid":r.busid,"vidPid":r.product,"name":r.name,"state":state,"reason":note})
    }).collect();
    let candidates:Vec<_>=devices.iter().filter(|d|!blocked&&eligible(d,&devices)&&!s.saved.unattended.contains_key(&d.physical))
        .map(|d|json!({"id":d.physical,"busid":d.busid,"vidPid":d.vid_pid,"name":d.name,"state":d.state,"reason":""})).collect();
    Ok(json!({"rules":rules,"candidates":candidates,"reason":reason}))
}

/** 在已有驱动锁中更改规则，关闭规则不打断已经建立的共享。 */
pub(in crate::agent) fn set(key: &str, enabled: bool) -> Result<Value> {
    let hub = &service()?.hub;
    if !enabled {
        hub.edit(|s| {
            let rule = s.saved.unattended.remove(key).ok_or_else(gone)?;
            s.record("auto_share_off", None, &rule.busid);
            Ok(())
        })?;
    } else {
        preflight()?;
        let devices = local(&Native)?;
        let d = devices
            .iter()
            .find(|d| d.physical == key && eligible(d, &devices))
            .ok_or_else(gone)?;
        hub.edit(|s| {
            s.ready()?;
            if s.saved.unattended.len() >= 64 {
                return Err(full());
            }
            s.saved.unattended.insert(
                key.into(),
                Rule {
                    busid: d.busid.clone(),
                    product: d.vid_pid.clone(),
                    name: d.name.clone(),
                },
            );
            s.record("auto_share_on", None, &d.busid);
            Ok(())
        })?;
    }
    Ok(json!(true))
}

/** 主动停止共享先撤销对应规则；撤销失败时不允许后台马上再绑定。 */
pub(in crate::agent) fn forget(id: &str) -> Result<()> {
    let hub = &service()?.hub;
    if hub.lock().saved.unattended.is_empty() {
        return Ok(());
    }
    let devices = local(&Native)?;
    let d = devices.iter().find(|d| d.id == id).ok_or_else(gone)?;
    if d.forced || !matches!(d.state, "shared" | "offline") {
        return Err(fail("DRIVER_BUSY", "请先确认正在共享的设备没有被使用。"));
    }
    if d.state == "offline"
        && hub
            .lock()
            .saved
            .unattended
            .values()
            .any(|r| r.product == d.vid_pid)
    {
        return Err(fail(
            "DRIVER_BUSY",
            "请先在后台服务中移除该型号的离线自动共享规则。",
        ));
    }
    if hub.lock().saved.unattended.contains_key(&d.physical) {
        set(&d.physical, false)?;
    }
    Ok(())
}

/** 到期后只在新的设备快照上重试，故障按 10、30、120 秒退避，拔出后重新核对。 */
fn tick(tracker: &recovery::Tracker, retries: &mut BTreeMap<String, (Instant, u8)>) -> Result<()> {
    let hub = &service()?.hub;
    if hub.lock().saved.unattended.is_empty() {
        retries.clear();
        return Ok(());
    }
    let Ok(_slot) = tracker.1.try_lock() else {
        return Ok(());
    };
    let rules = {
        let s = hub.lock();
        if !s.listening || s.ready().is_err() {
            return Ok(());
        }
        s.saved.unattended.clone()
    };
    let devices = local(&Native)?;
    retries.retain(|k, _| rules.contains_key(k));
    for (key, r) in rules {
        let Some(d) = locate(&devices, &key, &r).filter(|d| d.state == "available") else {
            retries.remove(&key);
            continue;
        };
        if retries
            .get(&key)
            .is_some_and(|(due, _)| *due > Instant::now())
        {
            continue;
        }
        let success = share(&Native, d.id.clone(), true).is_ok();
        let attempts = retries.get(&key).map_or(0, |x| x.1);
        if success {
            retries.remove(&key);
        } else {
            let secs = [10, 30, 120][attempts.min(2) as usize];
            retries.insert(
                key,
                (
                    Instant::now() + Duration::from_secs(secs),
                    attempts.saturating_add(1),
                ),
            );
        }
        if success || attempts == 0 {
            hub.edit(|s| {
                s.record(
                    if success {
                        "auto_shared"
                    } else {
                        "auto_share_failed"
                    },
                    None,
                    &r.busid,
                );
                Ok(())
            })?;
        }
    }
    Ok(())
}

/** 与自动接入、手动解绑及规则写入共用驱动锁，不持有状态锁等待外部程序。 */
pub(in crate::agent) fn monitor() {
    if let Some(tracker) = recovery::SESSION.get() {
        std::thread::spawn(move || {
            let mut retries = BTreeMap::new();
            loop {
                let _ = tick(tracker, &mut retries);
                std::thread::sleep(Duration::from_secs(5));
            }
        });
    }
}

/** 仅导出匿名规则键与收藏触发偏好，不导出认证材料、地址、名称和事件。 */
pub(in crate::agent) fn backup() -> Result<Value> {
    let s = service()?.hub.lock();
    let rules = s.saved.unattended.keys().collect::<Vec<_>>();
    let favorites = s
        .saved
        .favorites
        .iter()
        .map(|(key, target)| (key.clone(), target.preferences()))
        .collect::<BTreeMap<_, _>>();
    Ok(json!({"format":1,"rules":rules,"favorites":favorites}))
}

/** 限制恢复范围，不能用备份新增信任或跨机器复制身份。 */
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Backup {
    format: u8,
    rules: Vec<String>,
    favorites: BTreeMap<String, [bool; 4]>,
}

/** 只恢复本机能重新识别的规则和已有收藏；授权、暂停状态和未列出的项目保持原样。 */
pub(in crate::agent) fn restore(payload: Value) -> Result<Value> {
    let b: Backup = serde_json::from_value(payload).map_err(|_| daemon::invalid())?;
    if b.format != 1
        || b.rules.len() > 64
        || b.favorites.len() > 256
        || !b.rules.iter().chain(b.favorites.keys()).all(|s| digest(s))
    {
        return Err(daemon::invalid());
    }
    let tracker = recovery::SESSION.get().ok_or_else(unavailable)?;
    let _slot = tracker
        .1
        .try_lock()
        .map_err(|_| fail("DRIVER_BUSY", "请等待设备操作完成。"))?;
    let hub = &service()?.hub;
    let mut rules = BTreeMap::new();
    if !b.rules.is_empty() {
        preflight()?;
        let devices = local(&Native)?;
        for key in b.rules {
            let d = devices
                .iter()
                .find(|d| d.physical == key && eligible(d, &devices))
                .ok_or_else(gone)?;
            rules.insert(
                key,
                Rule {
                    busid: d.busid.clone(),
                    product: d.vid_pid.clone(),
                    name: d.name.clone(),
                },
            );
        }
    }
    let changed = b.favorites.keys().cloned().collect::<Vec<_>>();
    hub.edit(|s| {
        let mut updated = s.saved.clone();
        if !rules.is_empty() {
            s.ready()?;
        }
        updated.unattended.extend(rules);
        if updated.unattended.len() > 64 {
            return Err(full());
        }
        for (key, prefs) in b.favorites {
            updated
                .favorites
                .get_mut(&key)
                .ok_or_else(gone)?
                .restore_preferences(prefs)?;
        }
        s.saved = updated;
        s.record("preferences_restored", None, "");
        Ok(json!(true))
    })?;
    /* 只取消被替换偏好的旧任务，恢复备份本身不启动新连接。 */
    for key in changed {
        let _ = center::cancel(hub, &key);
    }
    Ok(json!(true))
}

#[cfg(test)]
mod tests {
    use super::*;

    /** 旧版授权库反序列化不能产生任何隐式的自动共享。 */
    #[test]
    fn upgrade_keeps_manual_only() {
        let saved: policy::Saved =
            serde_json::from_value(json!({"peers":{},"paused":true,"events":[]})).unwrap();
        assert!(saved.unattended.is_empty() && saved.paused);
        assert!(serde_json::from_value::<Backup>(
            json!({"format":1,"rules":[],"favorites":{},"peers":{}})
        )
        .is_err());
    }

    /** 原设备换口、同型号替换、无序列号或型号歧义都不得命中已有规则。 */
    #[test]
    fn only_exact_device_matches() {
        let key = "a".repeat(64);
        let rule = Rule {
            busid: "7-2".into(),
            product: "1a86:55d3".into(),
            name: "test".into(),
        };
        let make = || {
            let mut d = inventory::secured(
                "b".repeat(64),
                rule.busid.clone(),
                rule.product.clone(),
                rule.name.clone(),
            );
            d.state = "available";
            d.identifiable = true;
            d.physical = key.clone();
            d
        };
        let mut devices = vec![make()];
        assert!(locate(&devices, &key, &rule).is_some());
        devices.push(make());
        assert!(locate(&devices, &key, &rule).is_none());
        devices.pop();
        devices[0].identifiable = false;
        assert!(locate(&devices, &key, &rule).is_none());
        devices[0].identifiable = true;
        devices[0].physical = "c".repeat(64);
        assert!(locate(&devices, &key, &rule).is_none());
        devices[0] = make();
        devices[0].busid = "7-3".into();
        assert!(locate(&devices, &key, &rule).is_none());
        devices[0] = make();
        devices[0].forced = true;
        assert!(locate(&devices, &key, &rule).is_none());
    }
}
