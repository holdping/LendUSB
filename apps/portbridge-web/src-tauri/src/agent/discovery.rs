/*!
 * 局域网发现协议。固定长度请求和应答不含机器名、USB 身份、设备数量或操作参数。
 */
use super::{fail, Result};
use if_addrs::{IfAddr, Ifv4Addr};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    net::{Ipv4Addr, SocketAddr, UdpSocket},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

const PORT: u16 = 43240;
const PREFIX: &[u8; 8] = b"PB-LAN1?";
const MAX_HOSTS: usize = 32;
static LISTENING: AtomicBool = AtomicBool::new(false);

/** 地址只从 UDP 数据报来源获取，名称由本地平台枚举生成。 */
#[derive(Serialize)]
pub(super) struct LanHost {
    host: Ipv4Addr,
    name: &'static str,
}

/** 精确匹配版本和长度。固定回包大小，避免扩大流量；不接受任意查询字段。 */
fn reply(packet: &[u8]) -> Option<[u8; 24]> {
    let mut frame: [u8; 24] = packet.try_into().ok()?;
    if &frame[..8] != PREFIX {
        return None;
    }
    frame[7] = if cfg!(windows) { b'W' } else { b'L' };
    Some(frame)
}

/** 只解析当前查询的定长应答。随机数仅用于关联请求，不证明身份。 */
fn match_reply(packet: &[u8], nonce: &[u8; 16]) -> Option<&'static str> {
    if packet.len() != 24 || packet[..7] != PREFIX[..7] || packet[8..] != *nonce {
        return None;
    }
    match packet[7] {
        b'W' => Some("Windows 电脑"),
        b'L' => Some("Linux 电脑"),
        _ => None,
    }
}

/** 仅接受完整位于同一私网段内的广播域，忽略点对点接口及异常掩码。 */
fn broadcast(ip: Ipv4Addr, mask: Ipv4Addr) -> Option<Ipv4Addr> {
    let mask = u32::from(mask);
    let network = Ipv4Addr::from(u32::from(ip) & mask);
    let target = Ipv4Addr::from(u32::from(ip) | !mask);
    (mask.leading_ones() == mask.count_ones()
        && network.is_private()
        && target.is_private()
        && ip != network
        && ip != target)
        .then_some(target)
}

/** 本机、网络号、广播地址以及来自路由器另一侧的地址不能成为候选。 */
fn is_peer(ip: Ipv4Addr, mask: Ipv4Addr, other: Ipv4Addr) -> bool {
    ip != other
        && other.is_private()
        && broadcast(ip, mask).is_some_and(|target| broadcast(other, mask) == Some(target))
}

/** 从接口掩码计算定向广播，不做网段遍历。 */
fn interfaces() -> Vec<Ifv4Addr> {
    if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|iface| match iface.addr {
            IfAddr::V4(v) if broadcast(v.ip, v.netmask).is_some() => Some(v),
            _ => None,
        })
        .collect()
}

/** 发现服务只存在于有共享工具的桌面进程，不会由管道子进程或命令行诊断启动。 */
pub(crate) fn start() {
    if super::Native::tool(true).is_none() {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("portbridge-lan".into())
        .spawn(|| {
            let Ok(socket) = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, PORT)) else {
                return;
            };
            LISTENING.store(true, Ordering::Release);
            let mut nets = interfaces();
            let mut updated = Instant::now();
            let mut window = Instant::now();
            let mut count = 0;
            let mut buf = [0; 25];
            loop {
                let (n, peer) = match socket.recv_from(&mut buf) {
                    Ok((n, SocketAddr::V4(peer))) => (n, peer),
                    Ok(_) => continue,
                    /* Windows 对过长数据报报告错误。退避以免异常套接字占满处理器。 */
                    Err(_) => {
                        std::thread::sleep(Duration::from_millis(40));
                        continue;
                    }
                };
                let Some(response) = reply(&buf[..n]) else {
                    continue;
                };
                if window.elapsed() >= Duration::from_secs(1) {
                    window = Instant::now();
                    count = 0;
                }
                if count >= 16 || peer.port() < 1024 || peer.port() == PORT {
                    continue;
                }
                if updated.elapsed() >= Duration::from_secs(5) {
                    nets = interfaces();
                    updated = Instant::now();
                }
                if !nets.iter().any(|v| v.ip == *peer.ip())
                    && nets.iter().any(|v| is_peer(v.ip, v.netmask, *peer.ip()))
                {
                    count += 1;
                    let _ = socket.send_to(&response, peer);
                }
            }
        });
}

/** 桌面诊断在父进程补充实际绑定状态，管道子进程无法观测该状态。 */
pub(crate) fn listening() -> bool {
    LISTENING.load(Ordering::Acquire)
}

/** 每个可用接口发送一次。所有接口共享等待上限，忽略无关流量、重复和过期回复。 */
pub(super) fn discover() -> Result<Vec<LanHost>> {
    let nets = interfaces();
    let unavailable = || {
        fail(
            "TRANSPORT_UNAVAILABLE",
            "无法发送局域网发现请求，请检查私网连接或手动输入地址。",
        )
    };
    let mut nonce = [0; 16];
    getrandom::fill(&mut nonce).map_err(|_| unavailable())?;
    let mut query = [0; 24];
    query[..8].copy_from_slice(PREFIX);
    query[8..].copy_from_slice(&nonce);
    let mut sockets = Vec::new();
    for net in nets.iter().take(32) {
        let Some(target) = broadcast(net.ip, net.netmask) else {
            continue;
        };
        let Ok(socket) = UdpSocket::bind((net.ip, 0)) else {
            continue;
        };
        if socket.set_broadcast(true).is_ok()
            && socket.set_nonblocking(true).is_ok()
            && socket.send_to(&query, (target, PORT)).is_ok()
        {
            sockets.push((net, socket));
        }
    }
    if sockets.is_empty() {
        return Err(unavailable());
    }
    let mut found = BTreeMap::new();
    let deadline = Instant::now() + Duration::from_millis(850);
    let mut buf = [0; 25];
    while Instant::now() < deadline && found.len() < MAX_HOSTS {
        for (net, socket) in &sockets {
            for _ in 0..MAX_HOSTS {
                let Ok((n, SocketAddr::V4(peer))) = socket.recv_from(&mut buf) else {
                    break;
                };
                if peer.port() != PORT
                    || !is_peer(net.ip, net.netmask, *peer.ip())
                    || nets.iter().any(|v| v.ip == *peer.ip())
                {
                    continue;
                }
                if let Some(name) = match_reply(&buf[..n], &nonce) {
                    found.insert(*peer.ip(), name);
                    if found.len() == MAX_HOSTS {
                        break;
                    }
                }
            }
            if found.len() == MAX_HOSTS {
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    Ok(found
        .into_iter()
        .map(|(host, name)| LanHost { host, name })
        .collect())
}

/** 用固定向量验证发现协议的边界，不访问物理网络。 */
#[cfg(test)]
mod tests {
    use super::*;

    /** 环回只验证真实 UDP 的双向报文收发。生产地址策略由私网边界测试单独校验。 */
    #[test]
    fn udp_roundtrip_requires_current_nonce() {
        let bind = || {
            let socket = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            socket
        };
        let server = bind();
        let client = bind();
        let mut request = [0; 24];
        request[..8].copy_from_slice(PREFIX);
        let mut nonce = [0; 16];
        getrandom::fill(&mut nonce).unwrap();
        request[8..].copy_from_slice(&nonce);
        client
            .send_to(&request, server.local_addr().unwrap())
            .unwrap();
        let mut buf = [0; 25];
        let (size, from) = server.recv_from(&mut buf).unwrap();
        assert_eq!(from, client.local_addr().unwrap());
        let answer = reply(&buf[..size]).unwrap();
        server.send_to(&answer, from).unwrap();
        let (size, from) = client.recv_from(&mut buf).unwrap();
        assert_eq!(from, server.local_addr().unwrap());
        assert!(match_reply(&buf[..size], &nonce).is_some());
        nonce[0] ^= 1;
        assert!(match_reply(&buf[..size], &nonce).is_none());
    }

    /** 不回显无关协议，不接受旧查询或错误类型的应答。 */
    #[test]
    fn binds_answer_to_query() {
        let mut query = *b"PB-LAN1?1234567890abcdef";
        let response = reply(&query).unwrap();
        assert_eq!(&response[..7], b"PB-LAN1");
        assert!(match_reply(&response, b"1234567890abcdef").is_some());
        assert!(match_reply(&response, &[0; 16]).is_none());
        assert!(match_reply(&query, b"1234567890abcdef").is_none());
        assert!(reply(&response).is_none());
        assert!(reply(&query[..23]).is_none());
        assert!(reply(&[query.as_slice(), b"x"].concat()).is_none());
        query[0] = 0;
        assert!(reply(&query).is_none());
    }

    /** 排除广播、网络号、自机、公网及非本子网的源地址。 */
    #[test]
    fn requires_direct_private_peer() {
        let me = Ipv4Addr::new(192, 168, 88, 21);
        let mask = Ipv4Addr::new(255, 255, 255, 128);
        assert!(is_peer(me, mask, Ipv4Addr::new(192, 168, 88, 12)));
        for other in [
            "192.168.88.21",
            "192.168.88.0",
            "192.168.88.127",
            "192.168.88.140",
            "10.0.0.2",
            "8.8.8.8",
        ] {
            assert!(!is_peer(me, mask, other.parse().unwrap()));
        }
        assert!(!is_peer(
            me,
            Ipv4Addr::UNSPECIFIED,
            Ipv4Addr::new(10, 0, 0, 2)
        ));
    }
}
