/*! 用户态 USB SDK。复用认证通道，单路会话不接管系统 USB 驱动。 */
use super::*;
use tokio::io::{AsyncRead, AsyncWrite};

/** 从端点地址提取方向，不允许调用方伪造 USB/IP 头。 */
struct Transfer {
    address: u8,
    interval: u16,
    setup: [u8; 8],
}

/** 参数错误在任何 USB 写入前返回。 */
fn invalid() -> crate::IpcErrorPayload {
    fail(
        "INVALID_ARGUMENT",
        "请核对私网地址、设备标识、端点和缓冲区。",
    )
}

/** 设备级错误或不完整响应使会话失效，不能自动重放写请求。 */
fn transfer_error() -> crate::IpcErrorPayload {
    fail(
        "TRANSFER_FAILED",
        "传输未确认，本次会话已关闭。请核对设备状态。",
    )
}

/** 单次非等时 URB。外层采用网络字节序，控制 setup 保留 USB 小端格式。 */
async fn exchange<S: AsyncRead + AsyncWrite + Unpin>(
    stream: &mut S,
    seq: u32,
    dev: u32,
    ep: Transfer,
    data: &mut [u8],
) -> Result<usize> {
    let input = ep.address & 0x80 != 0;
    let mut frame = [0; 48];
    let words = [
        1,
        seq,
        dev,
        u32::from(input),
        u32::from(ep.address & 15),
        0,
        data.len() as u32,
        0,
        0,
        u32::from(ep.interval),
    ];
    for (slot, word) in frame.chunks_exact_mut(4).zip(words) {
        slot.copy_from_slice(&word.to_be_bytes());
    }
    frame[40..].copy_from_slice(&ep.setup);
    stream
        .write_all(&frame)
        .await
        .map_err(|_| transfer_error())?;
    if !input {
        stream.write_all(data).await.map_err(|_| transfer_error())?;
    }
    stream.flush().await.map_err(|_| transfer_error())?;
    stream
        .read_exact(&mut frame)
        .await
        .map_err(|_| transfer_error())?;
    let word = |i: usize| u32::from_be_bytes(frame[i..i + 4].try_into().expect("固定字段"));
    let n = word(24) as usize;
    if word(0) != 3 || word(4) != seq || word(20) != 0 || n > data.len() || word(32) != 0 {
        return Err(transfer_error());
    }
    if input {
        stream
            .read_exact(&mut data[..n])
            .await
            .map_err(|_| transfer_error())?;
    }
    Ok(n)
}

/** 出站客户端与桌面互斥持有身份锁，不允许本地注入配对对象。 */
pub struct Client(Service);

/** 每次来自远端最新签名清单的设备摘要，id 包含对端身份范围。 */
#[derive(Debug)]
pub struct DeviceInfo {
    pub id: String,
    pub busid: String,
    pub vid_pid: String,
    pub name: String,
}

/** 独占的已批准 TLS 会话。可变借用保证同一时间只有一个未完成的请求。 */
pub struct Session<'a> {
    client: &'a Client,
    stream: Option<network::Tunnel>,
    dev: u32,
    seq: u32,
}

impl Client {
    /** 适用于普通同步线程。调用前须先退出持有此用户凭据的桌面常驻进程。 */
    pub fn new() -> Result<Self> {
        if tokio::runtime::Handle::try_current().is_ok() {
            return Err(invalid());
        }
        Service::build(false).map(Self).ok_or_else(unavailable)
    }

    /** 仅在已配对主机上枚举，绝不触发 USB 接入或审批。 */
    pub fn list(&self, host: Ipv4Addr) -> Result<Vec<DeviceInfo>> {
        if !host.is_private() {
            return Err(invalid());
        }
        Ok(self
            .0
            .runtime
            .block_on(network::list(&self.0.hub, host))?
            .into_iter()
            .map(|d| DeviceInfo {
                id: d.id,
                busid: d.busid,
                vid_pid: d.vid_pid,
                name: d.name,
            })
            .collect())
    }

    /** 一次人工授权流程只申请一次。对方未回答时撤销该票据，不重复提交。 */
    pub fn open(&self, host: Ipv4Addr, id: &str) -> Result<Session<'_>> {
        if !host.is_private() || !digest(id) {
            return Err(invalid());
        }
        let (stream, dev) = self.0.runtime.block_on(acquire(&self.0.hub, host, id))?;
        Ok(Session {
            client: self,
            stream: Some(stream),
            dev,
            seq: 0,
        })
    }
}

/** 出站授权和导入独立于系统驱动。回环测试也使用该真实实现。 */
async fn acquire(hub: &Hub, host: Ipv4Addr, id: &str) -> Result<(network::Tunnel, u32)> {
    let mut grant = network::request(hub, host, id, &[], None).await?;
    if let network::Import::Waiting(ticket) = grant {
        let wait = async {
            loop {
                tokio::time::sleep(Duration::from_secs(1)).await;
                if network::approval(hub, host, id.into(), ticket.clone(), false).await?
                    == "approved"
                {
                    return Ok(());
                }
            }
        };
        if timeout(Duration::from_secs(60), wait)
            .await
            .unwrap_or_else(|_| Err(offline()))
            .is_err()
        {
            let _ = network::approval(hub, host, id.into(), ticket, true).await;
            return Err(fail("PERMISSION_DENIED", "未获得接入许可，申请已结束。"));
        }
        grant = network::request(hub, host, id, &[], Some(&ticket)).await?;
    }
    let network::Import::Ready(ready) = grant else {
        return Err(offline());
    };
    let (_, mut stream, d, _) = *ready;
    let mut response = [0; 320];
    timeout(LIMIT, async {
        stream.write_u8(1).await?;
        stream.flush().await?;
        stream.read_exact(&mut response).await
    })
    .await
    .map_err(|_| offline())?
    .map_err(|_| offline())?;
    if !bridge::matches_import(&response, &d.busid, &d.vid_pid) {
        return Err(gone());
    }
    let bus = u32::from_be_bytes(response[296..300].try_into().expect("固定总线号"));
    let num = u32::from_be_bytes(response[300..304].try_into().expect("固定设备号"));
    if bus > 65535 || num > 65535 {
        return Err(gone());
    }
    Ok((stream, (bus << 16) | num))
}

#[cfg(test)]
mod interop;

impl Session<'_> {
    /** 保留短传输实际长度；超过 64 KiB、无效端点或控制长度不一致时不发送。 */
    fn submit(&mut self, ep: Transfer, data: &mut [u8]) -> Result<usize> {
        if ep.address & 0x70 != 0 || data.len() > 65536 {
            return Err(invalid());
        }
        self.seq = self.seq.checked_add(1).ok_or_else(transfer_error)?;
        let mut stream = self.stream.take().ok_or_else(transfer_error)?;
        let count = self.client.0.runtime.block_on(async {
            timeout(LIMIT, exchange(&mut stream, self.seq, self.dev, ep, data))
                .await
                .map_err(|_| transfer_error())?
        })?;
        self.stream = Some(stream);
        Ok(count)
    }

    /** 读取标准设备描述符。只返回真实回读部分。 */
    pub fn descriptor(&mut self) -> Result<Vec<u8>> {
        let mut data = vec![0; 18];
        let n = self.control([128, 6, 0, 1, 0, 0, 18, 0], &mut data)?;
        data.truncate(n);
        Ok(data)
    }

    /** 端点零控制请求，wLength 必须等于缓冲区长度，方向由 bmRequestType 决定。 */
    pub fn control(&mut self, setup: [u8; 8], data: &mut [u8]) -> Result<usize> {
        if usize::from(u16::from_le_bytes([setup[6], setup[7]])) != data.len() {
            return Err(invalid());
        }
        self.submit(
            Transfer {
                address: setup[0] & 128,
                interval: 0,
                setup,
            },
            data,
        )
    }

    /** 批量传输使用含方向的非零端点地址。 */
    pub fn bulk(&mut self, address: u8, data: &mut [u8]) -> Result<usize> {
        if address & 15 == 0 {
            return Err(invalid());
        }
        self.submit(
            Transfer {
                address,
                interval: 0,
                setup: [0; 8],
            },
            data,
        )
    }

    /** 中断传输的轮询间隔使用目标驱动的帧或微帧单位。 */
    pub fn interrupt(&mut self, address: u8, interval: u16, data: &mut [u8]) -> Result<usize> {
        if address & 15 == 0 || interval == 0 {
            return Err(invalid());
        }
        self.submit(
            Transfer {
                address,
                interval,
                setup: [0; 8],
            },
            data,
        )
    }

    /** 发送 TLS 关闭通知以区分正常释放与网络异常，不重试写入。 */
    pub fn close(mut self) -> Result<()> {
        let mut stream = self.stream.take().ok_or_else(transfer_error)?;
        self.client.0.runtime.block_on(async {
            timeout(Duration::from_secs(1), stream.shutdown())
                .await
                .map_err(|_| offline())?
                .map_err(|_| offline())
        })
    }
}
/** 内存双工流验证实际发送字节和短读行为，不访问 USB 或真实局域网。 */
#[cfg(test)]
mod tests {
    use super::*;

    /** 控制描述符的 setup 字段必须是小端，USB/IP 外层则用大端。 */
    #[tokio::test]
    async fn sdk_descriptor() {
        let (mut client, mut host) = tokio::io::duplex(1024);
        let setup = [128, 6, 0, 1, 0, 0, 18, 0];
        let device = tokio::spawn(async move {
            let mut frame = [0; 48];
            host.read_exact(&mut frame).await.unwrap();
            assert_eq!(
                &frame[..20],
                &[0, 0, 0, 1, 0, 0, 0, 9, 0, 7, 0, 2, 0, 0, 0, 1, 0, 0, 0, 0]
            );
            assert_eq!(&frame[40..], &setup);
            let mut reply = [0; 48];
            reply[3] = 3;
            reply[7] = 9;
            reply[27] = 2;
            host.write_all(&reply).await.unwrap();
            host.write_all(&[18, 1]).await.unwrap();
        });
        let mut data = [0; 18];
        let ep = Transfer {
            address: 128,
            interval: 0,
            setup,
        };
        assert_eq!(
            exchange(&mut client, 9, 0x70002, ep, &mut data)
                .await
                .unwrap(),
            2
        );
        assert_eq!(data[..2], [18, 1]);
        device.await.unwrap();
    }

    /** 验证 OUT 负载、轮询间隔以及响应错序时拒绝读取后续帧。 */
    #[tokio::test]
    async fn sdk_interrupt_and_bad_sequence() {
        let (mut client, mut host) = tokio::io::duplex(256);
        let mut reply = [0; 48];
        reply[3] = 3;
        reply[7] = 10;
        host.write_all(&reply).await.unwrap();
        let ep = Transfer {
            address: 2,
            interval: 8,
            setup: [0; 8],
        };
        assert!(exchange(&mut client, 9, 0x70002, ep, &mut [1, 2, 3])
            .await
            .is_err());
        let mut frame = [0; 51];
        host.read_exact(&mut frame).await.unwrap();
        assert_eq!(frame[19], 2);
        assert_eq!(frame[39], 8);
        assert_eq!(&frame[48..], &[1, 2, 3]);
    }

    /** 对端声明的长度不能突破发起方缓冲区。 */
    #[tokio::test]
    async fn sdk_bulk_bounds() {
        let (mut client, mut host) = tokio::io::duplex(256);
        let mut reply = [0; 48];
        reply[3] = 3;
        reply[7] = 1;
        reply[27] = 3;
        host.write_all(&reply).await.unwrap();
        let ep = Transfer {
            address: 129,
            interval: 0,
            setup: [0; 8],
        };
        assert!(exchange(&mut client, 1, 0x70002, ep, &mut [0; 2])
            .await
            .is_err());
    }
}
