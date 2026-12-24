/*!
 * 隔离内存策略回归，不读取用户密钥、不访问局域网、不提交驱动操作。
 */
use super::*;
use policy::{Access, State};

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
fn fixture(port: u16, usb: u16) -> Arc<Hub> {
    let mut state = State::default();
    state.listening = true;
    state.guarded = true;
    Arc::new(Hub {
        me: Identity::generate().unwrap(),
        state: Mutex::new(state),
        routes: Mutex::default(),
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
                d.state = if attached { "attached" } else { "shared" };
                Ok(vec![d])
            },
        },
    })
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
        let err = network::request(&client, ip, &id, &[]).await.err().unwrap();
        assert_eq!(err.code, "APPROVAL_REQUIRED");
        host.lock()
            .set(&peer, &"a".repeat(64), Policy::Once)
            .unwrap();
        let prior = inventory::Port {
            host: Some(ip),
            port: 1,
            busid: "7-2".into(),
        };
        let err = network::request(&client, ip, &id, &[prior])
            .await
            .err()
            .unwrap();
        assert_eq!(err.code, "ALREADY_CLAIMED");
        let (_, tls, d) = network::request(&client, ip, &id, &[]).await.unwrap();
        assert!(socket2::SockRef::from(tls.get_ref().0).keepalive().unwrap());
        let driver = TcpListener::bind((ip, 0)).await.unwrap();
        let mut usb = TcpStream::connect(driver.local_addr().unwrap())
            .await
            .unwrap();
        let proxy = tokio::spawn(bridge::proxy(driver, tls, d.busid, d.vid_pid));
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
        host.lock().revoke(&peer).unwrap();
        assert!(matches!(usb.read(&mut raw).await, Ok(0) | Err(_)));
        let _ = proxy.await.unwrap();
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
