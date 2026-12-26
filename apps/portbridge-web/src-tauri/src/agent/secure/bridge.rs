/*!
 * 原生 USB/IP 边界。两个环回连接只传输本机驱动帧，托管设备的目标和导入请求均由共享端重建。
 */
use super::*;
use network::Tunnel;
use tokio::io::{AsyncRead, AsyncWrite};

/** 两端使用相同 USB/IP 帧。Linux 后端仅连接本机 Unix 套接字。 */
trait DriverStream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> DriverStream for T {}

/** 零只作为 Linux 隔离入口标记，不能从用户请求设置传输目标。 */
async fn driver_stream(port: u16) -> Result<Box<dyn DriverStream>> {
    #[cfg(target_os = "linux")]
    if port == 0 {
        let stream = tokio::net::UnixStream::connect(super::super::linux::IMPORT)
            .await
            .map_err(|_| offline())?;
        return Ok(Box::new(stream));
    }
    let stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
        .await
        .map_err(|_| offline())?;
    stream.set_nodelay(true).map_err(|_| offline())?;
    Ok(Box::new(stream))
}

/** USB/IP 1.1.1 OP_REQ_IMPORT 的 BUSID 为最多 31 个字符加零结尾。 */
fn import(bus: &str) -> Result<[u8; 40]> {
    if !inventory::valid_busid(bus) {
        return Err(gone());
    }
    let mut frame = [0; 40];
    frame[..8].copy_from_slice(&[1, 17, 128, 3, 0, 0, 0, 0]);
    frame[8..8 + bus.len()].copy_from_slice(bus.as_bytes());
    Ok(frame)
}

/** 拒绝错误状态、其他接口或被调换的型号，不能在失败回复之后发起 USB 请求。 */
pub(super) fn matches_import(response: &[u8; 320], bus: &str, product: &str) -> bool {
    let vid = &response[308..312];
    response[..8] == [1, 17, 0, 3, 0, 0, 0, 0]
        && response[264..296].split(|b| *b == 0).next() == Some(bus.as_bytes())
        && product.eq_ignore_ascii_case(&format!(
            "{:02x}{:02x}:{:02x}{:02x}",
            vid[0], vid[1], vid[2], vid[3]
        ))
}

/** 任一方向关闭立即结束两侧转发，避免半关闭连接持有独占授权。 */
async fn pump<U: AsyncRead + AsyncWrite + Unpin, S: AsyncRead + AsyncWrite + Unpin>(
    usb: &mut U,
    tls: &mut S,
    meter: Option<&meter::Meter>,
) -> bool {
    let (a, b) = tokio::io::split(usb);
    let (c, d) = tokio::io::split(tls);
    /* 每方向一个独立有界缓冲区。copy_buf 在读端等待时刷新写端，交互小包无需等到填满。 */
    let mut from_usb = tokio::io::BufReader::with_capacity(64 * 1024, a);
    let mut from_net = tokio::io::BufReader::with_capacity(64 * 1024, c);
    let mut to_net = meter::Count {
        writer: d,
        meter,
        outbound: true,
        failed: false,
    };
    let mut to_usb = meter::Count {
        writer: b,
        meter,
        outbound: false,
        failed: false,
    };
    /* 区分每个方向的读端与写端。网络收发失败可进入恢复候选，本机设备结束不恢复。 */
    tokio::select! {
        biased;
        _=tokio::io::copy_buf(&mut from_usb,&mut to_net)=>to_net.failed,
        result=tokio::io::copy_buf(&mut from_net,&mut to_usb)=>result.is_err() && !to_usb.failed,
    }
}

/** 共享端不会把远端提供的原始 IMPORT 或 DEVLIST 传给系统。仅在本机客户端已就绪后导入。 */
pub(super) async fn serve(
    driver: &Driver,
    tls: &mut Tunnel,
    item: &Access,
    product: &str,
) -> Result<bool> {
    let mut usb = timeout(Duration::from_secs(18), async {
        network::send(tls, &network::Reply::Ready).await?;
        if tls.read_u8().await.ok() != Some(1) {
            return Err(offline());
        }
        let mut usb = driver_stream(driver.port).await?;
        usb.write_all(&import(&item.busid)?)
            .await
            .map_err(|_| offline())?;
        let mut reply = [0; 320];
        usb.read_exact(&mut reply).await.map_err(|_| offline())?;
        if !matches_import(&reply, &item.busid, product) {
            return Err(gone());
        }
        /* Windows 可在授权与导入之间热插拔，此时不能仅凭相同 VID/PID 或 BUSID 放行。 */
        let enumerate = driver.devices;
        let actual = tokio::task::spawn_blocking(move || enumerate(true))
            .await
            .map_err(|_| offline())??;
        if !actual
            .iter()
            .any(|d| d.id == item.id && d.busid == item.busid && d.state == "attached" && !d.forced)
        {
            return Err(gone());
        }
        tls.write_all(&reply).await.map_err(|_| offline())?;
        tls.flush().await.map_err(|_| offline())?;
        Ok(usb)
    })
    .await
    .map_err(|_| offline())??;
    Ok(pump(&mut usb, tls, None).await)
}

/** 接入端仅允许一次本机驱动请求，禁止把任意本地网络字节包装为远端管理命令。 */
pub(super) async fn proxy(
    #[cfg(target_os = "linux")] trusted: fn(u16, u16) -> bool,
    listener: TcpListener,
    mut tls: Tunnel,
    bus: String,
    product: String,
    meter: Arc<meter::Meter>,
) -> Result<()> {
    let mut usb = timeout(Duration::from_secs(12), async {
        let (mut usb, addr) = listener.accept().await.map_err(|_| offline())?;
        drop(listener);
        if !addr.ip().is_loopback() {
            return Err(offline());
        }
        /* Linux 只有受限服务以 root 创建客户端套接字，普通本地进程不能抢占会话。 */
        #[cfg(target_os = "linux")]
        if !trusted(addr.port(), usb.local_addr().map_err(|_| offline())?.port()) {
            return Err(offline());
        }
        usb.set_nodelay(true).map_err(|_| offline())?;
        let mut request = [0; 40];
        usb.read_exact(&mut request).await.map_err(|_| offline())?;
        if request != import(&bus)? {
            return Err(gone());
        }
        tls.write_u8(1).await.map_err(|_| offline())?;
        tls.flush().await.map_err(|_| offline())?;
        let mut reply = [0; 320];
        tls.read_exact(&mut reply).await.map_err(|_| offline())?;
        if !matches_import(&reply, &bus, &product) {
            return Err(gone());
        }
        usb.write_all(&reply).await.map_err(|_| offline())?;
        Ok(usb)
    })
    .await
    .map_err(|_| offline())??;
    let socket = socket2::SockRef::from(tls.get_ref().0).try_clone().ok();
    tokio::select! {
        lost=pump(&mut usb, &mut tls,Some(&meter))=>{
            meter.lost.store(lost,std::sync::atomic::Ordering::Release);
            if !lost {
                /* 主动 detach 必须与网络异常分开，让共享端直接释放原租约。 */
                let _=timeout(Duration::from_secs(1),tls.shutdown()).await;
            }
        },
        _=meter.sample(socket)=>{}
    }
    Ok(())
}

/** 只启动一次 usbip-win2，禁用驱动自动重试。端口回读必须匹配活跃隧道及原远端接口。 */
pub(in crate::agent) fn connect(host: Ipv4Addr, id: String, ticket: Option<&str>) -> Result<Value> {
    attach(host, id, ticket, None)
}

/** 执行接入前再次校验主机和设备。仅后台断线监控能选择恢复模式。 */
pub(super) fn attach(
    host: Ipv4Addr,
    id: String,
    ticket: Option<&str>,
    automatic: Option<(&center::Target, bool)>,
) -> Result<Value> {
    let svc = service()?;
    if !digest(&id) {
        return Err(gone());
    }
    let before = ports(&Native)?;
    /* 待批准时立即归还常驻管道和硬件锁，不创建本地代理或启动接入工具。 */
    let result = if let Some((target, restore)) = automatic {
        svc.runtime.block_on(network::automatic_request(
            &svc.hub, host, &id, &before, target, restore,
        ))
    } else {
        svc.runtime
            .block_on(network::request(&svc.hub, host, &id, &before, ticket))
    };
    let (peer, tls, mut device, epoch) = match result? {
        network::Import::Waiting(t) => return Ok(json!({"ticket":t})),
        network::Import::Ready(ready) => *ready,
    };
    let target = center::Target::from_device(&peer, &device);
    /* 常驻收藏保留共享端原摘要。窗口与恢复监控继续使用含当前地址的选择摘要。 */
    device.id = id;
    let same = |p: &&inventory::Port| p.host == Some(host) && p.busid == device.busid;
    let listener = svc
        .runtime
        .block_on(TcpListener::bind((Ipv4Addr::LOCALHOST, 0)))
        .map_err(|_| offline())?;
    let tcp = listener.local_addr().map_err(|_| offline())?.port();
    {
        let state = svc.hub.lock();
        state.peer(&peer)?;
        if epoch.is_some_and(|n| !state.remote.current(n)) {
            return Err(unavailable());
        }
        let mut routes = svc.hub.routes.lock().unwrap();
        routes.retain(|_, r| !r.abort.is_finished());
        if routes.len() >= 64 || routes.contains_key(&tcp) {
            return Err(full());
        }
        let meter = Arc::new(meter::Meter::new());
        let task = svc.runtime.spawn(proxy(
            #[cfg(target_os = "linux")]
            super::super::linux::trusted_driver,
            listener,
            tls,
            device.busid.clone(),
            device.vid_pid.clone(),
            meter.clone(),
        ));
        routes.insert(
            tcp,
            Route {
                host,
                target,
                relayed: epoch.is_some(),
                meter,
                port: None,
                busid: device.busid.clone(),
                peer: peer.clone(),
                abort: task.abort_handle(),
            },
        );
    }
    let result = Native
        .run(
            false,
            &[
                "--tcp-port",
                &tcp.to_string(),
                "attach",
                "--once",
                "-r",
                "127.0.0.1",
                "-b",
                &device.busid,
            ],
        )
        .and_then(|_| {
            verify(
                || ports(&Native),
                |current| {
                    let Some(port) = current.iter().find(same) else {
                        return false;
                    };
                    if !center::confirm(&svc.hub, tcp, port.port, &device.id) {
                        return false;
                    }
                    if let Some(tracker) = Native.tracker() {
                        tracker.watch_for(host, &device, port.port, Some(peer.clone()))
                    }
                    true
                },
            )
        });
    if result.is_err() {
        if let Some(r) = svc.hub.routes.lock().unwrap().remove(&tcp) {
            r.abort.abort()
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    /** 读端仍存在时，定向关闭写端模拟对端拒收。仅网络一侧写失败可以恢复。 */
    #[tokio::test]
    async fn classify_failed_writes() {
        for network_fault in [true, false] {
            let driver = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let mut device = TcpStream::connect(driver.local_addr().unwrap())
                .await
                .unwrap();
            let (mut usb, _) = driver.accept().await.unwrap();
            let (mut tls, mut peer) = tokio::io::duplex(64);
            if network_fault {
                tls.shutdown().await.unwrap();
                device.write_all(b"data").await.unwrap();
            } else {
                usb.shutdown().await.unwrap();
                peer.write_all(b"data").await.unwrap();
            }
            let lost = timeout(Duration::from_secs(2), pump(&mut usb, &mut tls, None))
                .await
                .unwrap();
            assert_eq!(lost, network_fault);
        }
    }

    /** 人工构造的成功帧必须匹配授权对象，其他管理操作、换接口及错误状态均要拒绝。 */
    #[test]
    fn import_scope() {
        let frame = import("7-2").unwrap();
        assert_eq!(&frame[..11], &[1, 17, 128, 3, 0, 0, 0, 0, 55, 45, 50]);
        assert!(import("--stop-all").is_err());
        let mut response = [0; 320];
        response[..4].copy_from_slice(&[1, 17, 0, 3]);
        response[264..267].copy_from_slice(b"7-2");
        response[308..312].copy_from_slice(&[0x1a, 0x86, 0x55, 0xd3]);
        assert!(matches_import(&response, "7-2", "1a86:55d3"));
        assert!(!matches_import(&response, "7-3", "1a86:55d3"));
        assert!(!matches_import(&response, "7-2", "1a86:55d4"));
        response[7] = 1;
        assert!(!matches_import(&response, "7-2", "1a86:55d3"));
    }
}
