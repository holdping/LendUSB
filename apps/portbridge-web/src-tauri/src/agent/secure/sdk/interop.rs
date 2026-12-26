/*!
 * 跨系统探针只在测试二进制存在。双方只使用环回地址、内存身份和虚拟 USB 设备。
 * 默认在同一进程完成，设置角色后可由 Windows 与 WSL 的独立二进制互测。
 */
use super::super::tests::fixture;
use super::*;
const IP: Ipv4Addr = Ipv4Addr::LOCALHOST;

/** 外部中继探针仅允许环回端口和独立测试密钥，不调用桌面身份或联网发现。 */
async fn configure(hub: &Arc<Hub>) -> bool {
    let Ok(port) = std::env::var("LENDUSB_TEST_RELAY") else {
        return false;
    };
    let port = port.parse::<u16>().unwrap();
    let key = std::env::var("LENDUSB_TEST_KEY").expect("需要临时测试密钥");
    relay::run(
        hub.clone(),
        Action::RelayConfigure {
            endpoint: format!("127.0.0.1:{port}"),
            key,
        },
    )
    .unwrap();
    while relay::run(hub.clone(), Action::RelayStatus {}).unwrap()["registered"] != true {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    true
}

/** 仅为临时测试身份开通内存配对，设备端严格验证 IMPORT 和描述符请求。 */
async fn host(server: TcpListener) {
    let native = TcpListener::bind((IP, 0)).await.unwrap();
    let hub = fixture(
        server.local_addr().unwrap().port(),
        native.local_addr().unwrap().port(),
    );
    let listen = if configure(&hub).await {
        /* 测试入口只交付一次性邀请。立即释放控制端口，所有 USB 请求只能走独立中继。 */
        let (mut handoff, _) = server.accept().await.unwrap();
        let token = relay::run(hub.clone(), Action::RelayInvite {}).unwrap();
        handoff
            .write_all(token["invite"].as_str().unwrap().as_bytes())
            .await
            .unwrap();
        drop(server);
        None
    } else {
        hub.lock().code = Some((
            IP,
            "123456".into(),
            Instant::now() + Duration::from_secs(30),
            1,
        ));
        Some(tokio::spawn(network::listen(hub.clone(), server)))
    };
    loop {
        let key = hub.lock().saved.peers.keys().next().cloned();
        if let Some(peer) = key {
            hub.lock()
                .set(&peer, &"a".repeat(64), Policy::Always)
                .unwrap();
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let (mut usb, _) = native.accept().await.unwrap();
    let mut header = [0; 40];
    usb.read_exact(&mut header).await.unwrap();
    assert_eq!(header[..11], [1, 17, 128, 3, 0, 0, 0, 0, 55, 45, 50]);
    let mut reply = [0; 320];
    reply[..4].copy_from_slice(&[1, 17, 0, 3]);
    reply[264..267].copy_from_slice(b"7-2");
    reply[299] = 7;
    reply[303] = 2;
    reply[308..312].copy_from_slice(&[26, 134, 85, 211]);
    usb.write_all(&reply).await.unwrap();
    let mut submit = [0; 48];
    usb.read_exact(&mut submit).await.unwrap();
    assert_eq!(&submit[8..12], &[0, 7, 0, 2]);
    assert_eq!(&submit[40..], &[128, 6, 0, 1, 0, 0, 18, 0]);
    let mut answer = [0; 66];
    answer[3] = 3;
    answer[7] = 1;
    answer[27] = 18;
    answer[48..50].copy_from_slice(&[18, 1]);
    answer[56..60].copy_from_slice(&[134, 26, 211, 85]);
    usb.write_all(&answer).await.unwrap();
    assert_eq!(usb.read(&mut [0]).await.unwrap(), 0);
    if let Some(task) = listen {
        task.abort();
    }
}

/** 验证配对前拒绝，配对后经过真实 TLS 通道读取模拟设备描述符并主动释放。 */
async fn client(port: u16) {
    let hub = fixture(port, 0);
    assert!(network::list(&hub, IP).await.is_err());
    let ip = if configure(&hub).await {
        let mut handoff = TcpStream::connect((IP, port)).await.unwrap();
        let mut invite = String::new();
        handoff.read_to_string(&mut invite).await.unwrap();
        let agent = hub.clone();
        let paired =
            tokio::task::spawn_blocking(move || relay::run(agent, Action::RelayJoin { invite }))
                .await
                .unwrap()
                .unwrap();
        let ip = paired["host"].as_str().unwrap().parse().unwrap();
        let info = network::info(&hub, ip, paired["peer"].as_str().unwrap())
            .await
            .unwrap();
        assert_eq!(info["path"], "relay");
        /* 跨版本测试由发起方显式提供对端版本，单版本回归仍逐字核对本版本的线上字段。 */
        let expected = std::env::var("LENDUSB_TEST_PEER_VERSION")
            .unwrap_or_else(|_| crate::agent::WIRE_VERSION.to_owned());
        assert_eq!(info["appVersion"], expected);
        ip
    } else {
        network::pair(&hub, IP, Some("123456".into()))
            .await
            .unwrap();
        IP
    };
    let item = network::list(&hub, ip).await.unwrap().remove(0);
    assert_eq!(item.vid_pid, "1a86:55d3");
    let (mut stream, id) = acquire(&hub, ip, &item.id).await.unwrap();
    let mut buf = [0; 18];
    let transfer = Transfer {
        address: 128,
        interval: 0,
        setup: [128, 6, 0, 1, 0, 0, 18, 0],
    };
    assert_eq!(
        exchange(&mut stream, 1, id, transfer, &mut buf)
            .await
            .unwrap(),
        18
    );
    assert_eq!(buf[..2], [18, 1]);
    assert_eq!(buf[8..12], [134, 26, 211, 85]);
    stream.shutdown().await.unwrap();
}

/** 通过临时端口在两个本机编译目标间执行相同的黑盒交互。 */
#[tokio::test]
async fn desktop_interop() {
    let role = std::env::var("PORTBRIDGE_TEST_ROLE").unwrap_or_default();
    timeout(Duration::from_secs(45), async {
        if let Some(port) = role.strip_prefix("client:") {
            client(port.parse().unwrap()).await;
        } else {
            let server = TcpListener::bind((IP, 0)).await.unwrap();
            let port = server.local_addr().unwrap().port();
            if role == "host" {
                println!("PB_TEST_READY={port}");
                host(server).await;
            } else {
                assert!(role.is_empty());
                tokio::join!(host(server), client(port));
            }
        }
    })
    .await
    .unwrap();
}
