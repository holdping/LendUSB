/*!
 * 隔离内存策略回归，不读取用户密钥、不访问局域网、不提交驱动操作。
 */
use super::*;
use policy::{Access, State};

/** 逐条校验小包往返和整块内容。输出应用层回环时间，不能将其标为真实的 USB 请求耗时。 */
async fn measure_stream(
    name: &str,
    mut usb: TcpStream,
    mut device: TcpStream,
) -> (TcpStream, TcpStream) {
    usb.set_nodelay(true).unwrap();
    device.set_nodelay(true).unwrap();
    let mut samples = Vec::with_capacity(1000);
    for seq in 0..1000u16 {
        let mut frame = [0x5a; 64];
        frame[..2].copy_from_slice(&seq.to_be_bytes());
        let mut received = [0; 64];
        let now = Instant::now();
        usb.write_all(&frame).await.unwrap();
        device.read_exact(&mut received).await.unwrap();
        assert_eq!(received, frame);
        received[2] = 1;
        device.write_all(&received).await.unwrap();
        usb.read_exact(&mut frame).await.unwrap();
        assert_eq!(received, frame);
        samples.push(now.elapsed().as_micros());
    }
    samples.sort_unstable();
    let payload = vec![0x37u8; 8 * 1024 * 1024];
    let mut received = vec![0; payload.len()];
    let start = Instant::now();
    let (sent, read) = tokio::join!(usb.write_all(&payload), device.read_exact(&mut received));
    let seconds = start.elapsed().as_secs_f64();
    sent.unwrap();
    assert_eq!(read.unwrap(), payload.len());
    assert_eq!(payload, received);
    println!(
        "{name}: 1000x64B p50={}us p95={}us, 8MiB up={:.2}MiB/s",
        samples[499],
        samples[949],
        8.0 / seconds
    );
    (usb, device)
}

/** 真实双向 TLS 和 USB/IP 导入帧，模拟物理设备和驱动。在原生套接字仍在线时中止代理。 */
async fn encrypted_stream(name: &str, manual: bool, automatic: bool) {
    let ip = Ipv4Addr::LOCALHOST;
    let native = TcpListener::bind((ip, 0)).await.unwrap();
    let server = TcpListener::bind((ip, 0)).await.unwrap();
    let port = server.local_addr().unwrap().port();
    let host = fixture(port, native.local_addr().unwrap().port());
    let client = fixture(port, 0);
    let peer = host.lock().enroll(ip, client.me.cert()).unwrap();
    client.lock().enroll(ip, host.me.cert()).unwrap();
    let listener = tokio::spawn(network::listen(host.clone(), server));
    host.lock()
        .set(&peer, &"a".repeat(64), Policy::Always)
        .unwrap();
    let selection = network::list(&client, ip).await.unwrap().remove(0).id;
    let target = center::Target::from_device(
        &fingerprint(&host.me.cert()),
        &(host.driver.devices)(false).unwrap()[0],
    );
    /* 复用相同 USB/IP 数据、计量和恢复断言，分别覆盖原来的手动入口及 0.8 自动入口。 */
    let request = |restore| {
        let (client, selection, target) = (&client, &selection, &target);
        async move {
            if automatic {
                network::automatic_request(client, ip, selection, &[], target, restore).await
            } else {
                network::request_mode(client, ip, selection, &[], None, restore).await
            }
        }
    };
    let network::Import::Ready(ready) = request(false).await.unwrap() else {
        panic!("已授权设备未就绪")
    };
    let (_, tls, d, _) = *ready;
    let driver = TcpListener::bind((ip, 0)).await.unwrap();
    let mut usb = TcpStream::connect(driver.local_addr().unwrap())
        .await
        .unwrap();
    let meter = Arc::new(meter::Meter::new());
    let proxy = tokio::spawn(bridge::proxy(
        #[cfg(target_os = "linux")]
        |_, _| true,
        driver,
        tls,
        d.busid,
        d.vid_pid,
        meter.clone(),
    ));
    let mut import = [0; 40];
    import[..11].copy_from_slice(&[1, 17, 128, 3, 0, 0, 0, 0, 55, 45, 50]);
    usb.write_all(&import).await.unwrap();
    let (mut device, _) = native.accept().await.unwrap();
    let mut req = [0; 40];
    device.read_exact(&mut req).await.unwrap();
    assert_eq!(req, import);
    let mut reply = [0; 320];
    reply[..4].copy_from_slice(&[1, 17, 0, 3]);
    reply[264..267].copy_from_slice(b"7-2");
    reply[308..312].copy_from_slice(&[0x1a, 0x86, 0x55, 0xd3]);
    device.write_all(&reply).await.unwrap();
    let mut returned = [0; 320];
    usb.read_exact(&mut returned).await.unwrap();
    assert_eq!(returned, reply);
    let (usb, _device) = measure_stream(name, usb, device).await;
    assert_eq!(meter.snapshot()["upBytes"], 8 * 1024 * 1024 + 64000);
    assert_eq!(meter.snapshot()["downBytes"], 64000);
    if manual {
        drop(usb);
    } else {
        proxy.abort();
    }
    let _ = proxy.await;
    while host.lock().snapshot("test", false)["active"] != json!([]) {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    if manual {
        assert_eq!(
            request(true).await.err().map(|e| e.code),
            Some("DEVICE_GONE".into())
        );
        listener.abort();
        return;
    }
    /* 仅允许一次原设备恢复，且不产生新的审批。未完成第二次原生导入时，不能再次恢复。 */
    let network::Import::Ready(resumed) = request(true).await.unwrap() else {
        panic!("原租约无法恢复")
    };
    drop(resumed);
    while host.lock().snapshot("test", false)["active"] != json!([]) {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(request(true).await.is_err());
    assert_eq!(host.lock().snapshot("test", false)["pending"], json!([]));
    listener.abort();
}

/** 用同一套负载分别测试本机直连和两条并发加密通道。仅断言完整性，性能数值留作人工对照。 */
#[tokio::test]
async fn parallel_transfer_and_restore() {
    timeout(Duration::from_secs(45), async {
        let driver = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let usb = TcpStream::connect(driver.local_addr().unwrap())
            .await
            .unwrap();
        let (device, _) = driver.accept().await.unwrap();
        drop(measure_stream("local TCP", usb, device).await);
        tokio::join!(
            encrypted_stream("TLS A", true, false),
            encrypted_stream("TLS B", false, false)
        );
    })
    .await
    .unwrap();
}

/** 自动接入完成原生导入后发生异常断线，凭原授权恢复一次，不申请、不重放导入。 */
#[tokio::test]
async fn automation_stream_and_restore() {
    timeout(
        Duration::from_secs(25),
        encrypted_stream("TLS Auto", false, true),
    )
    .await
    .unwrap();
}

/** 不依赖 WebView 的定时器，登录托盘和首个状态查询均须启动安全服务。 */
#[test]
fn startup_precedes_window_visibility() {
    let desktop = include_str!("../../lib.rs");
    let setup = desktop
        .split(".setup(move |app|")
        .nth(1)
        .unwrap()
        .split("if let Some(window)")
        .next()
        .unwrap();
    assert!(setup.contains("SECURITY_STATUS"));
    assert!(!desktop
        .replace("\r\n", "\n")
        .contains("#[cfg(windows)]\n    let activation = tray::activate();"));
    assert!(desktop.contains("tray::listen(app.handle().clone(), activation)"));
}

/** 满额时允许原地址续期，但不为新来源增加记录。 */
#[tokio::test]
async fn renew_request_at_capacity() {
    let ip = Ipv4Addr::LOCALHOST;
    let listener = TcpListener::bind((ip, 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let host = fixture(port, 0);
    let client = fixture(port, 0);
    let deadline = Instant::now() + Duration::from_secs(10);
    {
        let mut s = host.lock();
        for n in 1..=15 {
            s.requests.insert(Ipv4Addr::new(192, 168, 1, n), deadline);
        }
        s.requests.insert(ip, deadline);
    }
    let worker = tokio::spawn(network::listen(host.clone(), listener));
    network::pair(&client, ip, None).await.unwrap();
    assert!(host.lock().requests[&ip] > deadline);
    host.lock().pause(true);
    assert_eq!(
        network::pair(&client, ip, None).await.unwrap_err().code,
        "SHARING_PAUSED"
    );
    worker.abort();
}

/** 重新生成仅作用于原申请；不可无提示地替换另一台电脑正在使用的配对码。 */
#[test]
fn regenerate_only_for_live_request() {
    let mut s = State::default();
    s.listening = true;
    let a = Ipv4Addr::new(192, 168, 1, 2);
    let b = Ipv4Addr::new(192, 168, 1, 3);
    for host in [a, b] {
        s.requests
            .insert(host, Instant::now() + Duration::from_secs(120));
    }
    let _ = open(&mut s, a).unwrap();
    assert!(open(&mut s, b).is_err());
    assert!(open(&mut s, a).is_ok());
    let snapshot = s.snapshot("test", false);
    assert_eq!(snapshot["codeHost"], a.to_string());
    assert!(!snapshot.to_string().contains(&s.code.as_ref().unwrap().1));
    s.code.as_mut().unwrap().2 = Instant::now();
    assert!(open(&mut s, a).is_err());
    assert!(open(&mut s, b).is_ok());
}

/** 持久化只保留长期许可和暂停状态。一次授权用完或重启时不得自动续签。 */
#[test]
fn saved_rules_do_not_include_temporary_approval() {
    let mut s = State::default();
    s.guarded = true;
    let host = Ipv4Addr::new(192, 168, 1, 2);
    let peer = s.enroll(host, vec![5]).unwrap();
    let a = Access {
        peer: peer.clone(),
        host,
        id: "a".repeat(64),
        busid: "7-2".into(),
        name: "串口".into(),
    };
    let b = Access {
        id: "b".repeat(64),
        ..a.clone()
    };
    s.set(&peer, &b.id, Policy::Always).unwrap();
    assert!(s.claim(&a).is_err());
    s.set(&peer, &a.id, Policy::Once).unwrap();
    let mut restarted = State::default();
    restarted.saved = serde_json::from_slice(&serde_json::to_vec(&s.saved).unwrap()).unwrap();
    restarted.guarded = true;
    assert_eq!(restarted.claim(&a).unwrap_err().code, "APPROVAL_REQUIRED");
    assert!(restarted.claim(&b).is_ok());
}

/** 测试替身只替换本机驱动和隔离探针。网络仍用真实 TCP、口令握手、证书校验和 TLS。 */
pub(super) fn fixture(port: u16, usb: u16) -> Arc<Hub> {
    let mut state = State::default();
    state.listening = true;
    state.guarded = true;
    Arc::new(Hub {
        me: Identity::generate().unwrap(),
        state: Mutex::new(state),
        routes: Mutex::default(),
        history: Mutex::default(),
        port,
        persist: false,
        driver: Driver {
            port: usb,
            isolated: || true,
            devices: |attached| {
                let mut d = inventory::secured(
                    "a".repeat(64),
                    "7-2".into(),
                    "1a86:55d3".into(),
                    "串口".into(),
                );
                d.identifiable = true;
                d.state = if attached { "attached" } else { "shared" };
                Ok(vec![d])
            },
        },
    })
}

/** 模拟已核实的虚拟端口。收藏不保存临时票据，脱敏报告不能输出端点或设备身份。 */
#[tokio::test]
async fn favorite_persistence_and_redaction() {
    let hub = fixture(0, 0);
    let host = Ipv4Addr::new(192, 168, 88, 21);
    let peer = hub.lock().enroll(host, vec![3]).unwrap();
    let d = (hub.driver.devices)(false).unwrap().remove(0);
    let pending = tokio::spawn(std::future::pending::<()>());
    let route = Route {
        relayed: false,
        host,
        busid: d.busid.clone(),
        peer: peer.clone(),
        target: center::Target::from_device(&peer, &d),
        port: Some(8),
        meter: Arc::new(meter::Meter::new()),
        abort: pending.abort_handle(),
    };
    hub.routes.lock().unwrap().insert(9988, route);
    let initial = center::snapshot(&hub);
    let key = initial["sessions"][0]["key"]
        .as_str()
        .expect("已接入设备应提供收藏键");
    assert!(center::save(&hub, &"f".repeat(64), true, false).is_err());
    assert_eq!(
        center::save(&hub, key, true, false).unwrap()["favorites"][0]["autoRecover"],
        false
    );
    center::save(&hub, key, true, true).unwrap();
    let saved = serde_json::to_vec(&hub.lock().saved).unwrap();
    let restored = fixture(0, 0);
    restored.lock().saved = serde_json::from_slice(&saved).unwrap();
    let fresh = center::snapshot(&restored);
    assert_eq!(fresh["sessions"], json!([]));
    assert_eq!(fresh["favorites"][0]["key"], key);
    assert_eq!(fresh["favorites"][0]["state"], "saved");
    assert_eq!(fresh["favorites"][0]["autoRecover"], true);
    /* 既有收藏不能隐式获得应用启动或上线接入权限。 */
    assert_eq!(fresh["favorites"][0]["onStartup"], false);
    assert_eq!(fresh["favorites"][0]["onOnline"], false);
    assert_eq!(fresh["favorites"][0]["allowRelay"], false);
    /* 还原旧版磁盘结构，确保不是仅验证新版写回的默认值。 */
    let mut previous: Value = serde_json::from_slice(&saved).unwrap();
    for field in ["on_startup", "on_online", "allow_relay"] {
        assert!(previous["favorites"][key]
            .as_object_mut()
            .unwrap()
            .remove(field)
            .is_some());
    }
    restored.lock().saved = serde_json::from_value(previous).unwrap();
    center::startup(&restored);
    assert_eq!(fresh, center::snapshot(&restored));
    let report = center::report(&hub);
    assert_eq!(report["platform"], crate::contract_platform_name());
    assert_eq!(report["sessionCount"], 1);
    for private in [
        host.to_string(),
        peer.clone(),
        key.to_owned(),
        d.name,
        d.id,
        d.vid_pid,
        d.busid,
    ] {
        assert!(!report.to_string().contains(&private));
    }
    restored.lock().revoke(&peer).unwrap();
    assert_eq!(center::snapshot(&restored)["favorites"], json!([]));
    assert_eq!(
        center::save(&hub, key, false, false).unwrap()["favorites"],
        json!([])
    );
    pending.abort();
}

/** 以真实双向认证发送单个控制帧，避免依赖新客户端与服务端共享的枚举声明。 */
async fn control(client: &Hub, frame: Value) -> Value {
    let ip = Ipv4Addr::LOCALHOST;
    let (_, cert) = client.target(ip).unwrap();
    let mut tcp = TcpStream::connect((ip, client.port)).await.unwrap();
    tcp.write_all(b"PB4T").await.unwrap();
    let mut tls = client.me.connect(tcp, &cert).await.unwrap();
    network::send(&mut tls, &frame).await.unwrap();
    network::receive(&mut tls).await.unwrap()
}

/** 扫描无审批，接入只申请一次。读取状态不消耗许可，取消后旧票据不能借下一次审批接入。 */
#[tokio::test]
async fn approval_waits_for_one_selected_device() {
    let ip = Ipv4Addr::LOCALHOST;
    let server = TcpListener::bind((ip, 0)).await.unwrap();
    let port = server.local_addr().unwrap().port();
    let host = fixture(port, 0);
    let client = fixture(port, 0);
    let peer = host.lock().enroll(ip, client.me.cert()).unwrap();
    client.lock().enroll(ip, host.me.cert()).unwrap();
    let listener = tokio::spawn(network::listen(host.clone(), server));
    let id = "a".repeat(64);
    let selection = network::list(&client, ip).await.unwrap().remove(0).id;
    for _ in 0..3 {
        let list = control(&client, json!("List")).await;
        assert_eq!(list["Devices"][0]["approval"], true);
        assert_eq!(host.lock().snapshot("test", false)["pending"], json!([]));
    }
    let begin = json!({"Begin":{"id":id,"selection":selection}});
    let waiting = control(&client, begin.clone()).await;
    let ticket = waiting["Waiting"].as_str().unwrap();
    assert!(digest(ticket));
    let early = json!({"Resume":{"id":id,"selection":selection,"ticket":ticket}});
    assert_eq!(
        control(&client, early).await,
        json!({"Error":"APPROVAL_EXPIRED"})
    );
    assert_eq!(
        control(&client, begin.clone()).await,
        json!({"Error":"ALREADY_CLAIMED"})
    );
    let status = json!({"Check":{"selection":selection,"ticket":ticket}});
    for _ in 0..3 {
        assert_eq!(control(&client, status.clone()).await, json!("Pending"));
    }
    let snapshot = host.lock().snapshot("test", false);
    assert_eq!(snapshot["pending"].as_array().unwrap().len(), 1);
    assert_eq!(snapshot["active"], json!([]));
    assert!(!snapshot.to_string().contains(ticket));
    assert_eq!(
        control(
            &client,
            json!({"Cancel":{"selection":selection,"ticket":ticket}})
        )
        .await,
        json!("Cancelled")
    );
    assert_eq!(host.lock().snapshot("test", false)["pending"], json!([]));
    let next = control(&client, begin).await;
    let fresh = next["Waiting"].as_str().unwrap();
    assert_ne!(ticket, fresh);
    host.lock().set(&peer, &id, Policy::Once).unwrap();
    /* 旧客户端不能取走绑定新版申请的单次许可，换选择也不能取消它。 */
    assert_eq!(
        control(&client, json!({"Import":{"id":id}})).await,
        json!({"Error":"APPROVAL_REQUIRED"})
    );
    assert_eq!(
        control(
            &client,
            json!({"Cancel":{"selection":"f".repeat(64),"ticket":fresh}})
        )
        .await,
        json!({"Error":"APPROVAL_EXPIRED"})
    );
    assert_eq!(
        control(&client, status).await,
        json!({"Error":"APPROVAL_EXPIRED"})
    );
    let stale = json!({"Resume":{"id":id,"selection":selection,"ticket":ticket}});
    assert_eq!(
        control(&client, stale).await,
        json!({"Error":"APPROVAL_EXPIRED"})
    );
    for _ in 0..2 {
        let check = json!({"Check":{"selection":selection,"ticket":fresh}});
        assert_eq!(control(&client, check).await, json!("Approved"));
    }
    let resume = json!({"Resume":{"id":id,"selection":selection,"ticket":fresh}});
    assert_eq!(control(&client, resume.clone()).await, json!("Ready"));
    assert_eq!(
        control(&client, resume).await,
        json!({"Error":"APPROVAL_EXPIRED"})
    );
    assert_eq!(host.lock().snapshot("test", false)["pending"], json!([]));
    listener.abort();
}

/** 验证旧版缺省能力、旧版手动批准和新版拒绝。取消已批准的申请也要收回一次性许可。 */
#[tokio::test]
async fn approval_deny_cancel_and_legacy_import() {
    let ip = Ipv4Addr::LOCALHOST;
    let server = TcpListener::bind((ip, 0)).await.unwrap();
    let port = server.local_addr().unwrap().port();
    let host = fixture(port, 0);
    let client = fixture(port, 0);
    let peer = host.lock().enroll(ip, client.me.cert()).unwrap();
    client.lock().enroll(ip, host.me.cert()).unwrap();
    let listener = tokio::spawn(network::listen(host.clone(), server));
    let id = "a".repeat(64);
    let old: network::Summary =
        serde_json::from_value(json!({"id":id,"busid":"7-2","product":"1a86:55d3","name":"串口"}))
            .unwrap();
    assert!(!old.approval);
    let selection = network::list(&client, ip).await.unwrap().remove(0).id;
    for policy in [Policy::Deny, Policy::Once] {
        let network::Import::Waiting(ticket) = network::request(&client, ip, &selection, &[], None)
            .await
            .unwrap()
        else {
            panic!("不能跳过设备批准");
        };
        host.lock().set(&peer, &id, policy).unwrap();
        if policy == Policy::Deny {
            let err = network::approval(&client, ip, selection.clone(), ticket, false)
                .await
                .unwrap_err();
            assert_eq!(err.code, "PERMISSION_DENIED");
            assert!(network::list(&client, ip).await.unwrap().is_empty());
            host.lock().set(&peer, &id, Policy::Ask).unwrap();
        } else {
            assert_eq!(
                network::approval(&client, ip, selection.clone(), ticket.clone(), true)
                    .await
                    .unwrap(),
                json!(true)
            );
            assert_eq!(
                network::request(&client, ip, &selection, &[], Some(&ticket))
                    .await
                    .err()
                    .unwrap()
                    .code,
                "APPROVAL_EXPIRED"
            );
        }
    }
    let legacy = json!({"Import":{"id":id}});
    assert_eq!(
        control(&client, legacy.clone()).await,
        json!({"Error":"APPROVAL_REQUIRED"})
    );
    host.lock().set(&peer, &id, Policy::Once).unwrap();
    assert_eq!(control(&client, legacy).await, json!("Ready"));
    listener.abort();
}

/** 拒绝跨证书、换接口和撤销后的续接。永久许可独立于本次票据，暂停后仍须手动发起新操作。 */
#[test]
fn approval_is_scoped_to_peer_device_and_session() {
    let mut s = State::default();
    s.guarded = true;
    let host = Ipv4Addr::new(192, 168, 88, 12);
    let peer = s.enroll(host, vec![1]).unwrap();
    let other = s.enroll(Ipv4Addr::new(192, 168, 88, 15), vec![2]).unwrap();
    let item = Access {
        peer: peer.clone(),
        host,
        id: "a".repeat(64),
        busid: "7-2".into(),
        name: "串口".into(),
    };
    let selection = "b".repeat(64);
    for decision in [Policy::Always, Policy::Once] {
        assert_eq!(s.claim(&item).unwrap_err().code, "APPROVAL_REQUIRED");
        let ticket = s.track(&item, selection.clone()).unwrap();
        s.set(&peer, &item.id, decision).unwrap();
        assert!(s.decision(&other, &selection, &ticket, true).is_err());
        /* 隔离未就绪时不能查询或消费批准。暂停则直接丢弃尚未使用的票据。 */
        s.guarded = false;
        for cancel in [false, true] {
            assert_eq!(
                s.decision(&peer, &selection, &ticket, cancel)
                    .unwrap_err()
                    .code,
                "SECURITY_UNAVAILABLE"
            );
        }
        assert!(s.resume(&item, &selection, &ticket).is_err());
        s.guarded = true;
        let wrong = Access {
            busid: "7-3".into(),
            ..item.clone()
        };
        assert!(s.resume(&wrong, &selection, &ticket).is_err());
        assert_eq!(
            s.decision(&peer, &selection, &ticket, false).unwrap(),
            decision
        );
        if decision == Policy::Always {
            s.pause(true);
            assert_eq!(
                s.decision(&peer, &selection, &ticket, false)
                    .unwrap_err()
                    .code,
                "SHARING_PAUSED"
            );
            s.pause(false);
            assert!(s.resume(&item, &selection, &ticket).is_err());
            let (seq, _) = s.claim(&item).unwrap();
            s.finish(&item, seq);
            s.set(&peer, &item.id, Policy::Ask).unwrap();
        } else {
            s.revoke(&peer).unwrap();
            s.enroll(host, vec![1]).unwrap();
            assert!(s.resume(&item, &selection, &ticket).is_err());
        }
    }
}

/** IPC 只允许完整的原选择和临时票据，不接收驱动参数、篡改摘要或外网目标。 */
#[test]
fn approval_ipc_is_narrow() {
    let payload = json!({"host":"192.168.88.21","id":"a".repeat(64),"ticket":"b".repeat(64)});
    for command in ["CHECK_APPROVAL", "CANCEL_CLAIM", "RESUME_CLAIM"] {
        assert!(
            super::super::parse(command, payload.clone()).is_ok(),
            "{command}"
        );
        for (field, value) in [
            ("ticket", ""),
            ("host", "8.8.8.8"),
            ("id", "7-2"),
            ("args", "--force"),
        ] {
            let mut bad = payload.clone();
            bad[field] = json!(value);
            assert!(super::super::parse(command, bad).is_err());
        }
    }
}

/** 用户断开后可用原选择发起新接入。经真实 TLS 验证当前策略，不沿用上次票据或权限。 */
#[tokio::test]
async fn reconnect_rechecks_original_selection_and_current_policy() {
    timeout(Duration::from_secs(10), async {
        let ip = Ipv4Addr::LOCALHOST;
        let server = TcpListener::bind((ip, 0)).await.unwrap();
        let port = server.local_addr().unwrap().port();
        let host = fixture(port, 0);
        let client = fixture(port, 0);
        let peer = host.lock().enroll(ip, client.me.cert()).unwrap();
        client.lock().enroll(ip, host.me.cert()).unwrap();
        let listener = tokio::spawn(network::listen(host.clone(), server));
        let id = "a".repeat(64);
        let selection = network::list(&client, ip).await.unwrap().remove(0).id;
        let request = |ticket| network::request(&client, ip, &selection, &[], ticket);
        /* 驱动还留着原隔离端口但归属暂不可读时，后台不能再次导入。 */
        let orphan = inventory::Port {
            host: None,
            busid: "7-2".into(),
            port: 9,
        };
        assert_eq!(
            network::request_mode(&client, ip, &selection, &[orphan], None, true)
                .await
                .err()
                .unwrap()
                .code,
            "ALREADY_CLAIMED"
        );
        let network::Import::Waiting(first) = request(None).await.unwrap() else {
            panic!("首次接入应等待授权");
        };
        host.lock().set(&peer, &id, Policy::Always).unwrap();

        /* 首次续接使用票据，下一次点击仅使用原选择。关闭流并等待服务端释放后再操作。 */
        for ticket in [Some(first.as_str()), None] {
            let network::Import::Ready(stream) = request(ticket).await.unwrap() else {
                panic!("始终允许时不应重复申请");
            };
            assert_eq!(host.lock().snapshot("test", false)["pending"], json!([]));
            drop(stream);
            while host.lock().snapshot("test", false)["active"] != json!([]) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }

        /* 同一来源的失效选择不能匹配其他设备，也不能产生审批。 */
        let stale = network::request(&client, ip, &"f".repeat(64), &[], None)
            .await
            .err()
            .unwrap();
        assert_eq!(stale.code, "DEVICE_GONE");
        host.lock().set(&peer, &id, Policy::Ask).unwrap();
        let network::Import::Waiting(next) = request(None).await.unwrap() else {
            panic!("改为每次询问后必须重新审批");
        };
        assert_ne!(first, next);
        listener.abort();
    })
    .await
    .unwrap();
}

/** 从配对到撤销穿过完整网络栈和两端环回接口。超时必须失败，避免将链路卡住误判为无数据。 */
#[tokio::test]
async fn encrypted_loopback() {
    timeout(Duration::from_secs(15), async {
        let ip = Ipv4Addr::LOCALHOST;
        let server = TcpListener::bind((ip, 0)).await.unwrap();
        let native = TcpListener::bind((ip, 0)).await.unwrap();
        let port = server.local_addr().unwrap().port();
        let host = fixture(port, native.local_addr().unwrap().port());
        let client = fixture(port, 0);
        let listener = tokio::spawn(network::listen(host.clone(), server));
        assert!(network::list(&client, ip).await.is_err());
        network::pair(&client, ip, None).await.unwrap();
        let code = open(&mut host.lock(), ip).unwrap()["code"]
            .as_str()
            .unwrap()
            .to_owned();
        assert_eq!(code.len(), 6);
        let wrong = if code == "000000" { "000001" } else { "000000" };
        assert!(network::pair(&client, ip, Some(wrong.into()))
            .await
            .is_err());
        assert!(host.lock().saved.peers.is_empty());
        network::pair(&client, ip, Some(code.clone()))
            .await
            .unwrap();
        assert!(network::pair(&client, ip, Some(code)).await.is_err());
        let peer = fingerprint(&client.me.cert());
        host.lock().pause(true);
        assert_eq!(
            network::list(&client, ip).await.err().unwrap().code,
            "SHARING_PAUSED"
        );
        host.lock().pause(false);
        let id = network::list(&client, ip).await.unwrap().remove(0).id;
        let network::Import::Waiting(ticket) =
            network::request(&client, ip, &id, &[], None).await.unwrap()
        else {
            panic!("未批准前不能建立数据流");
        };
        assert_eq!(
            network::approval(&client, ip, id.clone(), ticket.clone(), false)
                .await
                .unwrap(),
            json!("waiting")
        );
        host.lock()
            .set(&peer, &"a".repeat(64), Policy::Once)
            .unwrap();
        let prior = inventory::Port {
            host: Some(ip),
            port: 1,
            busid: "7-2".into(),
        };
        let err = network::request(&client, ip, &id, &[prior], Some(&ticket))
            .await
            .err()
            .unwrap();
        assert_eq!(err.code, "ALREADY_CLAIMED");
        assert_eq!(
            network::approval(&client, ip, id.clone(), ticket.clone(), false)
                .await
                .unwrap(),
            json!("approved")
        );
        let network::Import::Ready(ready) = network::request(&client, ip, &id, &[], Some(&ticket))
            .await
            .unwrap()
        else {
            panic!("续接不应重复申请");
        };
        let (_, tls, d, _) = *ready;
        assert!(socket2::SockRef::from(tls.get_ref().0).keepalive().unwrap());
        let driver = TcpListener::bind((ip, 0)).await.unwrap();
        let mut usb = TcpStream::connect(driver.local_addr().unwrap())
            .await
            .unwrap();
        let meter = Arc::new(meter::Meter::new());
        let proxy = tokio::spawn(bridge::proxy(
            #[cfg(target_os = "linux")]
            |_, _| true,
            driver,
            tls,
            d.busid,
            d.vid_pid,
            meter.clone(),
        ));
        let mut import = [0; 40];
        import[..11].copy_from_slice(&[1, 17, 128, 3, 0, 0, 0, 0, 55, 45, 50]);
        usb.write_all(&import).await.unwrap();
        let (mut device, _) = native.accept().await.unwrap();
        let mut req = [0; 40];
        device.read_exact(&mut req).await.unwrap();
        assert_eq!(req, import);
        let mut reply = [0; 320];
        reply[..4].copy_from_slice(&[1, 17, 0, 3]);
        reply[264..267].copy_from_slice(b"7-2");
        reply[308..312].copy_from_slice(&[0x1a, 0x86, 0x55, 0xd3]);
        device.write_all(&reply).await.unwrap();
        let mut returned = [0; 320];
        usb.read_exact(&mut returned).await.unwrap();
        assert_eq!(returned, reply);
        let mut raw = [0; 5];
        usb.write_all(b"hello").await.unwrap();
        device.read_exact(&mut raw).await.unwrap();
        assert_eq!(&raw, b"hello");
        device.write_all(b"world").await.unwrap();
        usb.read_exact(&mut raw).await.unwrap();
        assert_eq!(&raw, b"world");
        /* 计数从原生导入成功后开始，不能把握手、TLS 封装或对向流量重复相加。 */
        assert_eq!(meter.snapshot()["upBytes"], 5);
        assert_eq!(meter.snapshot()["downBytes"], 5);
        host.lock().revoke(&peer).unwrap();
        assert!(matches!(usb.read(&mut raw).await, Ok(0) | Err(_)));
        let _ = proxy.await.unwrap();
        /* 共享端撤销必须显式结束 TLS，不能让接入端误以为网络断了并重新探测。 */
        assert!(!meter.lost.load(std::sync::atomic::Ordering::Acquire));
        assert!(network::list(&client, ip).await.is_err());
        listener.abort();
    })
    .await
    .unwrap()
}

/** 同一设备仅允许一次接入，旧会话结束时不可清除新一轮占用。 */
#[test]
fn approval_is_bound_and_consumed() {
    let mut s = State::default();
    let ip = Ipv4Addr::new(192, 168, 1, 2);
    let key = s.enroll(ip, vec![1]).unwrap();
    let item = Access {
        peer: key.clone(),
        host: ip,
        id: "a".repeat(64),
        busid: "7-2".into(),
        name: "串口".into(),
    };
    s.guarded = true;
    assert_eq!(s.claim(&item).unwrap_err().code, "APPROVAL_REQUIRED");
    assert!(s.set(&key, &"b".repeat(64), Policy::Once).is_err());
    s.set(&key, &item.id, Policy::Once).unwrap();
    let (first, mut rx) = s.claim(&item).unwrap();
    assert_eq!(s.claim(&item).unwrap_err().code, "ALREADY_CLAIMED");
    s.end(&key, &item.id).unwrap();
    assert!(rx.try_recv().is_ok());
    assert_eq!(s.claim(&item).unwrap_err().code, "APPROVAL_REQUIRED");
    s.set(&key, &item.id, Policy::Always).unwrap();
    let (next, mut other) = s.claim(&item).unwrap();
    assert_ne!(first, next);
    s.finish(&item, first);
    assert_eq!(s.claim(&item).unwrap_err().code, "ALREADY_CLAIMED");
    s.revoke(&key).unwrap();
    assert!(other.try_recv().is_ok());
    assert!(s.claim(&item).is_err());
}

/** 断网恢复必须有刚丢失的长期授权会话。主动结束、策略变化和重复使用均不能导入。 */
#[test]
fn restore_requires_unexpected_loss_and_live_grant() {
    let mut s = State::default();
    s.guarded = true;
    let host = Ipv4Addr::new(192, 168, 88, 12);
    let peer = s.enroll(host, vec![1]).unwrap();
    let item = Access {
        peer: peer.clone(),
        host,
        id: "a".repeat(64),
        busid: "7-2".into(),
        name: "串口".into(),
    };
    s.set(&peer, &item.id, Policy::Always).unwrap();
    assert!(s.restore(&item).is_err());
    let (seq, _) = s.claim(&item).unwrap();
    s.end(&peer, &item.id).unwrap();
    s.interrupted(&item, seq);
    assert!(s.restore(&item).is_err());
    let (seq, _) = s.claim(&item).unwrap();
    s.interrupted(&item, seq);
    let (next, _) = s.restore(&item).unwrap();
    s.finish(&item, next);
    assert!(s.restore(&item).is_err());
    let (seq, _) = s.claim(&item).unwrap();
    s.interrupted(&item, seq);
    s.set(&peer, &item.id, Policy::Ask).unwrap();
    assert!(s.restore(&item).is_err());
    assert_eq!(s.snapshot("test", false)["pending"], json!([]));
    s.set(&peer, &item.id, Policy::Always).unwrap();
    assert!(s.restore(&item).is_err());
}

/** 即使已有长效许可，也不能在端口保护丢失、主动暂停或拒绝时继续。 */
#[test]
fn fail_closed_and_revoke_during_session() {
    let mut s = State::default();
    let ip = Ipv4Addr::new(192, 168, 1, 2);
    let peer = s.enroll(ip, vec![3]).unwrap();
    let a = Access {
        peer,
        host: ip,
        id: "b".repeat(64),
        busid: "7-2".into(),
        name: "串口".into(),
    };
    s.set(&a.peer, &a.id, Policy::Always).unwrap();
    assert!(s.claim(&a).is_err());
    s.guarded = true;
    let (_, mut rx) = s.claim(&a).unwrap();
    s.pause(true);
    assert!(rx.try_recv().is_ok());
    assert!(s.claim(&a).is_err());
    s.pause(false);
    let (_, mut rx) = s.claim(&a).unwrap();
    s.set(&a.peer, &a.id, Policy::Deny).unwrap();
    assert!(rx.try_recv().is_ok());
    assert_eq!(s.claim(&a).unwrap_err().code, "PERMISSION_DENIED");
}

/** 两个临时身份和中继均通过真实 TCP 建连。未审批不可触发驱动，重复邀请和撤销后重连必须失败。 */
#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn relay_pair_approve_import_revoke() {
    timeout(Duration::from_secs(20), async {
        let srv = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = srv.local_addr().unwrap().to_string();
        let key = "1a".repeat(32);
        let task = tokio::spawn(server::listen(srv, key.clone(), 32, 0, 30));
        let driver = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let host = fixture(0, driver.local_addr().unwrap().port());
        let guest = fixture(0, 0);
        for agent in [&host, &guest] {
            relay::run(
                agent.clone(),
                Action::RelayConfigure {
                    endpoint: endpoint.clone(),
                    key: key.clone(),
                },
            )
            .unwrap();
        }
        let status = || relay::run(host.clone(), Action::RelayStatus {}).unwrap();
        while status()["registered"] != true {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        /* 诊断只登记随机路由，不消耗原邀请或改变正常登记。 */
        let probe = host.clone();
        let result = tokio::task::spawn_blocking(move || relay::run(probe, Action::RelayTest {}))
            .await
            .unwrap()
            .unwrap();
        assert!(result["latencyMs"].is_u64());
        assert_eq!(status()["registered"], true);
        let invite = || {
            relay::run(host.clone(), Action::RelayInvite {}).unwrap()["invite"]
                .as_str()
                .unwrap()
                .to_owned()
        };
        let join = |code: String| {
            let g = guest.clone();
            tokio::task::spawn_blocking(move || relay::run(g, Action::RelayJoin { invite: code }))
        };
        let expired = invite();
        host.lock().remote.invite.as_mut().unwrap().1 = Instant::now();
        assert!(join(expired).await.unwrap().is_err());
        let revoked = invite();
        relay::run(host.clone(), Action::RelayCancel {}).unwrap();
        assert!(join(revoked).await.unwrap().is_err());
        let code = invite();
        assert!(!status().to_string().contains(&code));
        assert!(!status().to_string().contains(&key));
        let joined = join(code.clone()).await.unwrap().unwrap();
        let ip: Ipv4Addr = joined["host"].as_str().unwrap().parse().unwrap();
        assert_eq!(ip.octets()[0], 240);
        assert!(join(code).await.unwrap().is_err());
        /* 枚举其它候选地址失败时不可借中继成功伪造该候选的直连证明。 */
        let other = Ipv4Addr::from(u32::from(ip) ^ 1);
        let (owner, cert) = guest.target(ip).unwrap();
        /* 仅限局域网时即使中继可用，也不能用它获取设备清单。 */
        assert!(
            network::scoped_list(&guest, ip, owner.clone(), cert.clone(), false)
                .await
                .is_err()
        );
        assert!(
            network::signed_list(&guest, other, owner, cert)
                .await
                .is_err(),
            "未核验的候选地址不能走中继"
        );
        let id = network::list(&guest, ip).await.unwrap()[0].id.clone();
        let peer = fingerprint(&guest.me.cert());
        let mut old = serde_json::to_value(&guest.lock().saved).unwrap();
        old.as_object_mut().unwrap().remove("relay");
        for p in old["peers"].as_object_mut().unwrap().values_mut() {
            for field in ["relay", "alias", "favorite"] {
                p.as_object_mut().unwrap().remove(field);
            }
        }
        let old: policy::Saved = serde_json::from_value(old).unwrap();
        assert!(!old.peers[&fingerprint(&host.me.cert())].relay);
        let network::Import::Waiting(ticket) =
            network::request(&guest, ip, &id, &[], None).await.unwrap()
        else {
            panic!("必须审批")
        };
        assert!(timeout(Duration::from_millis(40), driver.accept())
            .await
            .is_err());
        host.lock()
            .set(&peer, &"a".repeat(64), Policy::Once)
            .unwrap();
        let network::Import::Ready(ready) = network::request(&guest, ip, &id, &[], Some(&ticket))
            .await
            .unwrap()
        else {
            panic!("审批后应可导入")
        };
        let mut stream = ready.1;
        stream.write_u8(1).await.unwrap();
        stream.flush().await.unwrap();
        let (mut usb, _) = driver.accept().await.unwrap();
        let mut req = [0; 40];
        usb.read_exact(&mut req).await.unwrap();
        assert_eq!(&req[8..11], b"7-2");
        let mut response = [0; 320];
        response[..4].copy_from_slice(&[1, 17, 0, 3]);
        response[264..267].copy_from_slice(b"7-2");
        response[308..312].copy_from_slice(&[26, 134, 85, 211]);
        usb.write_all(&response).await.unwrap();
        let mut received = [0; 320];
        stream.read_exact(&mut received).await.unwrap();
        assert_eq!(response, received);
        stream.write_all(b"LendUSB").await.unwrap();
        stream.flush().await.unwrap();
        let mut buf = [0; 7];
        usb.read_exact(&mut buf).await.unwrap();
        assert_eq!(&buf, b"LendUSB");
        usb.write_all(b"usb-ack").await.unwrap();
        stream.read_exact(&mut buf).await.unwrap();
        assert_eq!(&buf, b"usb-ack");
        host.lock().revoke(&peer).unwrap();
        assert_eq!(usb.read(&mut buf).await.unwrap(), 0);
        assert!(network::list(&guest, ip).await.is_err());
        task.abort();
    })
    .await
    .unwrap();
}

/** 正常续期通知应立即重新登记，服务端模拟响应 2 后验证下一次连接。 */
#[tokio::test]
async fn relay_regression_renewal() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = listener.local_addr().unwrap().to_string();
    let hub = fixture(0, 0);
    let key = "21".repeat(32);
    relay::run(
        hub.clone(),
        Action::RelayConfigure {
            endpoint,
            key: key.clone(),
        },
    )
    .unwrap();
    let (mut tcp, _) = listener.accept().await.unwrap();
    let (_, _, ack) = server::accept(&mut tcp, &key).await.unwrap();
    tcp.write_all(&ack).await.unwrap();
    tcp.write_u8(2).await.unwrap();
    let _ = timeout(Duration::from_millis(750), listener.accept())
        .await
        .expect("续期不得在拨号窗口内退避")
        .unwrap();
    assert_eq!(
        relay::run(hub, Action::RelayStatus {}).unwrap()["registered"],
        true
    );
}

/** 模拟慢握手，Info 只统计认证后的单次请求耗时。 */
#[tokio::test]
async fn relay_regression_query_timer() {
    let ip = Ipv4Addr::LOCALHOST;
    let listener = TcpListener::bind((ip, 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let a = fixture(port, 0);
    let b = fixture(port, 0);
    let peer = b.lock().enroll(ip, a.me.cert()).unwrap();
    a.lock().enroll(ip, b.me.cert()).unwrap();
    tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.unwrap();
        tokio::time::sleep(Duration::from_millis(450)).await;
        network::incoming(&a, tcp, ip, None).await.unwrap();
    });
    let result = network::info(&b, ip, &peer).await.unwrap();
    assert_eq!(result["path"], "direct");
    assert!(result["latencyMs"].as_u64().unwrap() < 350);
}

/** 已经远程配对的同一身份可以在等待审批时切换传输，票据仍限原选择与单次使用。 */
#[test]
fn relay_regression_switch_during_approval() {
    let mut s = State::default();
    s.guarded = true;
    let host = Ipv4Addr::new(192, 168, 1, 9);
    let peer = s.enroll(host, vec![3]).unwrap();
    let mut item = Access {
        peer: peer.clone(),
        host,
        id: "a".repeat(64),
        busid: "7-2".into(),
        name: "串口".into(),
    };
    assert!(s.claim(&item).is_err());
    let id = "b".repeat(64);
    let ticket = s.track(&item, id.clone()).unwrap();
    s.set(&peer, &item.id, Policy::Once).unwrap();
    item.host = relay::reference(&[3]);
    assert!(s.resume(&item, &id, &ticket).is_err());
    s.saved.peers.get_mut(&peer).unwrap().relay = true;
    assert!(s.resume(&item, &id, &"a".repeat(64)).is_err());
    assert!(s.resume(&item, &id, &ticket).is_ok());
    assert!(s.resume(&item, &id, &ticket).is_err());
}

/** 真实 TLS 下，自动请求不产生审批、不借用单次许可，也不能用错误的设备信息接入。 */
#[tokio::test]
async fn automation_tls_requires_explicit_always() {
    let ip = Ipv4Addr::LOCALHOST;
    let server = TcpListener::bind((ip, 0)).await.unwrap();
    let port = server.local_addr().unwrap().port();
    let host = fixture(port, 0);
    let client = fixture(port, 0);
    let peer = host.lock().enroll(ip, client.me.cert()).unwrap();
    client.lock().enroll(ip, host.me.cert()).unwrap();
    let listener = tokio::spawn(network::listen(host.clone(), server));
    let id = "a".repeat(64);
    let ask = |bus: &'static str| {
        let (client, host, id) = (&client, &host, &id);
        async move {
            let mut link = network::direct(client, ip, &host.me.cert()).await.unwrap();
            network::send(
                &mut link,
                &json!({"Auto":{"id":id,"busid":bus,"product":"1a86:55d3"}}),
            )
            .await
            .unwrap();
            network::receive::<network::Reply>(&mut link).await.unwrap()
        }
    };
    assert!(matches!(ask("7-2").await, network::Reply::Error(code) if code=="PERMISSION_DENIED"));
    assert_eq!(host.lock().snapshot("a", false)["pending"], json!([]));
    let item = Access {
        peer: peer.clone(),
        host: ip,
        id: id.clone(),
        busid: "7-2".into(),
        name: "串口".into(),
    };
    assert!(host.lock().claim(&item).is_err());
    host.lock().set(&peer, &id, Policy::Once).unwrap();
    assert!(matches!(ask("7-2").await,network::Reply::Error(code) if code=="PERMISSION_DENIED"));
    assert_eq!(
        host.lock().snapshot("a", false)["peers"][0]["policies"][&id],
        "once"
    );
    host.lock().set(&peer, &id, Policy::Always).unwrap();
    assert!(matches!(ask("7-4").await, network::Reply::Error(_)));
    assert!(matches!(ask("7-2").await, network::Reply::Ready));
    listener.abort();
}

/** 同型号多台设备不能借另一台的授权自动导入，手动选择仍需能看到明确的接口。 */
#[tokio::test]
async fn automation_refuses_ambiguous_model() {
    let ip = Ipv4Addr::LOCALHOST;
    let server = TcpListener::bind((ip, 0)).await.unwrap();
    let port = server.local_addr().unwrap().port();
    let mut host = fixture(port, 0);
    Arc::get_mut(&mut host).unwrap().driver.devices = |_| {
        let mut a = inventory::secured(
            "a".repeat(64),
            "7-2".into(),
            "1a86:55d3".into(),
            "串口".into(),
        );
        let mut b = inventory::secured(
            "b".repeat(64),
            "7-3".into(),
            "1a86:55d3".into(),
            "串口".into(),
        );
        a.identifiable = true;
        a.state = "shared";
        b.state = "available";
        Ok(vec![a, b])
    };
    let guest = fixture(port, 0);
    let peer = host.lock().enroll(ip, guest.me.cert()).unwrap();
    let owner = guest.lock().enroll(ip, host.me.cert()).unwrap();
    host.lock()
        .set(&peer, &"a".repeat(64), Policy::Always)
        .unwrap();
    let task = tokio::spawn(network::listen(host.clone(), server));
    let id = network::list(&guest, ip).await.unwrap().remove(0).id;
    let target = center::Target::from_device(&owner, &(host.driver.devices)(false).unwrap()[0]);
    let result = network::automatic_request(&guest, ip, &id, &[], &target, false).await;
    assert!(matches!(result,Err(e) if e.code=="DEVICE_GONE"));
    assert_eq!(host.lock().snapshot("test", false)["active"], json!([]));
    task.abort();
}
