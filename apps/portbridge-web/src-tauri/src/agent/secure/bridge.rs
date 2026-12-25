/*!
 * 原生 USB/IP 边界。两个环回连接只传输本机驱动帧，托管设备的目标和导入请求均由共享端重建。
 */
use super::*;
use network::Tunnel;
use tokio::io::{AsyncRead, AsyncWrite};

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
fn matches_import(response: &[u8; 320], bus: &str, product: &str) -> bool {
    let vid = &response[308..312];
    response[..8] == [1, 17, 0, 3, 0, 0, 0, 0]
        && response[264..296].split(|b| *b == 0).next() == Some(bus.as_bytes())
        && product.eq_ignore_ascii_case(&format!(
            "{:02x}{:02x}:{:02x}{:02x}",
            vid[0], vid[1], vid[2], vid[3]
        ))
}

/** 任一方向关闭立即结束两侧转发，避免半关闭连接持有独占授权。 */
async fn pump<S: AsyncRead + AsyncWrite + Unpin>(usb: &mut TcpStream, tls: &mut S) -> Result<()> {
    let (mut a, mut b) = usb.split();
    let (mut c, mut d) = tokio::io::split(tls);
    tokio::select! {
        r=tokio::io::copy(&mut a,&mut d)=>r,
        r=tokio::io::copy(&mut c,&mut b)=>r,
    }
    .map(|_| ())
    .map_err(|_| offline())
}

/** 共享端不会把远端提供的原始 IMPORT 或 DEVLIST 传给系统。仅在本机客户端已就绪后导入。 */
pub(super) async fn serve(
    driver: &Driver,
    tls: &mut Tunnel,
    item: &Access,
    product: &str,
) -> Result<()> {
    let mut usb = timeout(Duration::from_secs(18), async {
        network::send(tls, &network::Reply::Ready).await?;
        if tls.read_u8().await.ok() != Some(1) {
            return Err(offline());
        }
        let mut usb = TcpStream::connect((Ipv4Addr::LOCALHOST, driver.port))
            .await
            .map_err(|_| offline())?;
        usb.set_nodelay(true).map_err(|_| offline())?;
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
    pump(&mut usb, tls).await
}

/** 接入端仅允许一次本机驱动请求，禁止把任意本地网络字节包装为远端管理命令。 */
pub(super) async fn proxy(
    listener: TcpListener,
    mut tls: Tunnel,
    bus: String,
    product: String,
) -> Result<()> {
    let mut usb = timeout(Duration::from_secs(12), async {
        let (mut usb, addr) = listener.accept().await.map_err(|_| offline())?;
        drop(listener);
        if !addr.ip().is_loopback() {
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
    pump(&mut usb, &mut tls).await
}

/** 只启动一次 usbip-win2，禁用驱动自动重试。端口回读必须匹配活跃隧道及原远端接口。 */
pub(in crate::agent) fn connect(host: Ipv4Addr, id: String, ticket: Option<&str>) -> Result<Value> {
    let svc = service()?;
    if !digest(&id) {
        return Err(gone());
    }
    let before = ports(&Native)?;
    /* 待批准时立即归还常驻管道和硬件锁，不创建本地代理或启动接入工具。 */
    let (peer, tls, device) = match svc
        .runtime
        .block_on(network::request(&svc.hub, host, &id, &before, ticket))?
    {
        network::Import::Waiting(t) => return Ok(json!({"ticket":t})),
        network::Import::Ready(ready) => *ready,
    };
    let same = |p: &&inventory::Port| p.host == Some(host) && p.busid == device.busid;
    let listener = svc
        .runtime
        .block_on(TcpListener::bind((Ipv4Addr::LOCALHOST, 0)))
        .map_err(|_| offline())?;
    let tcp = listener.local_addr().map_err(|_| offline())?.port();
    {
        let mut routes = svc.hub.routes.lock().unwrap();
        routes.retain(|_, r| !r.abort.is_finished());
        if routes.len() >= 64 || routes.contains_key(&tcp) {
            return Err(full());
        }
        let task = svc.runtime.spawn(proxy(
            listener,
            tls,
            device.busid.clone(),
            device.vid_pid.clone(),
        ));
        routes.insert(
            tcp,
            Route {
                host,
                busid: device.busid.clone(),
                peer,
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
                    if let Some(tracker) = Native.tracker() {
                        tracker.watch(host, &device, port.port)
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
