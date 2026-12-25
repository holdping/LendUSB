/*! 有界、双出站中继。没有访问内网目标的拨号能力，每次匹配只消耗一个登记。 */
use super::wire::{invalid, nonce, proof};
use ring::hmac;
use std::{
    collections::HashMap,
    io,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::{oneshot, OwnedSemaphorePermit, Semaphore},
    time::{sleep, timeout, Instant},
};

/** 仅服务端编译验证入口，成功响应留到登记或匹配完成之后发送。 */
pub async fn accept(tcp: &mut TcpStream, key: &str) -> io::Result<(bool, [u8; 64], [u8; 32])> {
    tcp.set_nodelay(true)?;
    let challenge = nonce()?;
    tcp.write_all(&challenge).await?;
    let mut request = [0; 97];
    let mut mac = [0; 32];
    tcp.read_exact(&mut request).await?;
    tcp.read_exact(&mut mac).await?;
    let (k, input) = proof(key, 0, &challenge, &request);
    hmac::verify(&k, &input, &mac).map_err(|_| invalid())?;
    if request[0] > 1 {
        return Err(invalid());
    }
    let (k, input) = proof(key, 1, &challenge, &request);
    Ok((
        request[0] == 1,
        request[1..65].try_into().unwrap(),
        hmac::sign(&k, &input).as_ref().try_into().unwrap(),
    ))
}

/** 交接 TCP 时一并转移并发配额，避免已匹配的拨号者逃逸限制。 */
struct Guest(TcpStream, OwnedSemaphorePermit, [u8; 32]);
type Registry = Arc<Mutex<HashMap<[u8; 64], (u64, oneshot::Sender<Guest>)>>>;

/** 每个方向独立限速，写入成功后重置整个会话的空闲计时。 */
async fn copy(
    mut input: impl AsyncRead + Unpin,
    mut output: impl AsyncWrite + Unpin,
    rate: u64,
    activity: &Mutex<Instant>,
) -> io::Result<()> {
    let mut buf = [0; 16384];
    let chunk = if rate == 0 {
        buf.len()
    } else {
        (rate / 10).clamp(1, buf.len() as u64) as usize
    };
    loop {
        let n = input.read(&mut buf[..chunk]).await?;
        if n == 0 {
            return Ok(());
        }
        let start = Instant::now();
        output.write_all(&buf[..n]).await?;
        *activity.lock().unwrap() = Instant::now();
        if rate > 0 {
            tokio::time::sleep_until(start + Duration::from_secs_f64(n as f64 / rate as f64)).await;
        }
    }
}

/** 双向只传字节，任一端关闭、故障或两端均空闲超时就释放两份配额。 */
async fn forward(mut host: TcpStream, guest: Guest, rate: u64, idle: u64) -> io::Result<()> {
    let Guest(mut client, _permit, ack) = guest;
    timeout(Duration::from_secs(5), async {
        host.write_u8(1).await?;
        client.write_all(&ack).await
    })
    .await??;
    let activity = Mutex::new(Instant::now());
    let (hr, hw) = host.split();
    let (cr, cw) = client.split();
    let limit = Duration::from_secs(idle);
    tokio::select! {
        r=copy(hr,cw,rate,&activity)=>r,
        r=copy(cr,hw,rate,&activity)=>r,
        _=async{
            loop{
                let elapsed=activity.lock().unwrap().elapsed();
                if elapsed>=limit {break}
                sleep(limit-elapsed).await;
            }
        }=>Ok(())
    }
}

/** 等待期间不收取业务数据，断线立即清理，仅移除本登记，防止误删下一轮出站流。 */
async fn register(
    mut tcp: TcpStream,
    registry: Registry,
    route: [u8; 64],
    seq: u64,
    ack: [u8; 32],
    rate: u64,
    idle: u64,
) -> io::Result<()> {
    let (tx, rx) = oneshot::channel();
    {
        let mut map = registry.lock().unwrap();
        if map.contains_key(&route) {
            return Err(invalid());
        }
        map.insert(route, (seq, tx));
    }
    let result = async {
        timeout(Duration::from_secs(5), tcp.write_all(&ack)).await??;
        let mut byte = [0];
        tokio::select! {
            r=rx=>r.map(Some).map_err(|_|invalid()),
            _=tcp.peek(&mut byte)=>Err(invalid()),
            _=sleep(Duration::from_secs(60))=>Ok(None)
        }
    }
    .await;
    {
        let mut map = registry.lock().unwrap();
        if map.get(&route).is_some_and(|v| v.0 == seq) {
            map.remove(&route);
        }
    }
    /* 已撤销旧登记后发送续期通知，避免新出站连接与本次登记冲突。 */
    match result? {
        Some(guest) => forward(tcp, guest, rate, idle).await,
        None => tcp.write_u8(2).await,
    }
}

/** 只接受固定握手。拨号稍等共享端补充下一条出站登记，不缓存任何 USB 数据。 */
pub async fn listen(listener: TcpListener, key: String, limit: usize, rate: u64, idle: u64) {
    let slots = Arc::new(Semaphore::new(limit));
    let registry = Registry::default();
    let mut seq = 0u64;
    loop {
        let Ok((mut tcp, _)) = listener.accept().await else {
            sleep(Duration::from_millis(100)).await;
            continue;
        };
        let Ok(permit) = slots.clone().try_acquire_owned() else {
            continue;
        };
        let map = registry.clone();
        let secret = key.clone();
        seq = seq.wrapping_add(1);
        tokio::spawn(async move {
            let Ok(Ok((wait, route, ack))) =
                timeout(Duration::from_secs(5), accept(&mut tcp, &secret)).await
            else {
                return;
            };
            if wait {
                let _keep = permit;
                let _ = register(tcp, map, route, seq, ack, rate, idle).await;
            } else {
                for _ in 0..40 {
                    let entry = map.lock().unwrap().remove(&route);
                    if let Some((_, tx)) = entry {
                        let _ = tx.send(Guest(tcp, permit, ack));
                        break;
                    }
                    sleep(Duration::from_millis(25)).await;
                }
            }
        });
    }
}
