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
const VERSION_PREFIX: &[u8; 8] = b"PB-LAN2?";
const MAX_HOSTS: usize = 32;
static LISTENING: AtomicBool = AtomicBool::new(false);

/** 地址只从 UDP 数据报来源获取，名称由本地平台枚举生成。 */
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LanHost {
    pub(super) host: Ipv4Addr,
    name: &'static str,
    app_version: Option<String>,
    platform: &'static str,
    arch: Option<&'static str>,
    os_version: Option<String>,
    #[serde(skip)]
    generation: u8,
}

const PLATFORM_PREFIX: &[u8; 8] = b"PB-LAN3?";

/** 精确匹配版本和长度；只接受全零的应答槽，杜绝反射放大。 */
fn reply(packet: &[u8]) -> Option<Vec<u8>> {
    let start = match packet.len() {
        40 if &packet[..8] == PLATFORM_PREFIX && packet[24..] == [0; 16] => 24,
        24 if &packet[..8] == VERSION_PREFIX && packet[18..] == [0; 6] => 18,
        24 if &packet[..8] == PREFIX => 0,
        _ => return None,
    };
    let mut frame = packet.to_vec();
    frame[7] = if cfg!(windows) {
        b'W'
    } else if cfg!(target_os = "macos") {
        b'M'
    } else {
        b'L'
    };
    if start > 0 {
        for (slot, number) in frame[start..start + 6].chunks_exact_mut(2).zip([
            env!("CARGO_PKG_VERSION_MAJOR"),
            env!("CARGO_PKG_VERSION_MINOR"),
            env!("CARGO_PKG_VERSION_PATCH"),
        ]) {
            slot.copy_from_slice(&number.parse::<u16>().ok()?.to_be_bytes());
        }
    }
    if start == 24 {
        frame[30] = match std::env::consts::ARCH {
            "x86_64" => 1,
            "aarch64" => 2,
            _ => 0,
        };
        for (i, num) in super::platform::version()
            .split('.')
            .filter_map(|s| s.parse::<u16>().ok())
            .take(3)
            .enumerate()
        {
            frame[31] += 1;
            frame[32 + 2 * i..34 + 2 * i].copy_from_slice(&num.to_be_bytes());
        }
    }
    Some(frame)
}

/** 数字段按网络字节序解析。包内无地址字段，调用者只信任套接字来源。 */
fn numbers(bytes: &[u8]) -> String {
    bytes
        .chunks_exact(2)
        .map(|s| u16::from_be_bytes([s[0], s[1]]).to_string())
        .collect::<Vec<_>>()
        .join(".")
}

/** 随机数只用于关联请求，元数据不赋予任何信任或设备权限。 */
fn match_reply(packet: &[u8], nonce: &[u8; 16]) -> Option<LanHost> {
    let (name, platform) = match packet.get(7)? {
        b'W' => ("Windows 电脑", "WINDOWS"),
        b'L' => ("Linux 电脑", "LINUX"),
        b'M' => ("Mac 电脑", "MACOS"),
        _ => return None,
    };
    let mut entry = LanHost {
        host: Ipv4Addr::UNSPECIFIED,
        name,
        platform,
        app_version: None,
        arch: None,
        os_version: None,
        generation: packet[6],
    };
    if packet.len() == 40
        && packet[..7] == PLATFORM_PREFIX[..7]
        && packet[8..24] == *nonce
        && packet[31] <= 3
    {
        let end = 32 + 2 * usize::from(packet[31]);
        if packet[end..].iter().any(|&b| b != 0) {
            return None;
        }
        entry.app_version = Some(numbers(&packet[24..30]));
        entry.arch = match packet[30] {
            0 => None,
            1 => Some("x86_64"),
            2 => Some("aarch64"),
            _ => return None,
        };
        entry.os_version = (end > 32).then(|| numbers(&packet[32..end]));
    } else if packet.len() == 24
        && packet[..7] == VERSION_PREFIX[..7]
        && packet[8..18] == nonce[..10]
    {
        entry.app_version = Some(numbers(&packet[18..]));
    } else if packet.len() != 24 || packet[..7] != PREFIX[..7] || packet[8..] != *nonce {
        return None;
    }
    Some(entry)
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
    if cfg!(windows) && super::Native::tool(true).is_none() {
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
            let mut buf = [0; 41];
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
pub(super) fn discover(target_host: Option<Ipv4Addr>) -> Result<Vec<LanHost>> {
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
    let mut modern = [0; 40];
    modern[..8].copy_from_slice(PLATFORM_PREFIX);
    modern[8..24].copy_from_slice(&nonce);
    let mut versioned = [0; 24];
    versioned[..8].copy_from_slice(VERSION_PREFIX);
    versioned[8..18].copy_from_slice(&nonce[..10]);
    let mut sockets = Vec::new();
    for net in nets.iter().take(32) {
        let Some(mut target) = broadcast(net.ip, net.netmask) else {
            continue;
        };
        if let Some(peer) = target_host {
            if !is_peer(net.ip, net.netmask, peer) {
                continue;
            }
            target = peer;
        }
        let Ok(socket) = UdpSocket::bind((net.ip, 0)) else {
            continue;
        };
        if socket.set_broadcast(target_host.is_none()).is_err()
            || socket.set_nonblocking(true).is_err()
        {
            continue;
        }
        let extended = socket.send_to(&modern, (target, PORT)).is_ok();
        let sent = socket.send_to(&versioned, (target, PORT)).is_ok();
        let legacy = target_host.is_none() && socket.send_to(&query, (target, PORT)).is_ok();
        if extended || sent || legacy {
            sockets.push((net, socket));
            if target_host.is_some() {
                break;
            }
        }
    }
    if sockets.is_empty() {
        if target_host.is_some() {
            return Ok(vec![]);
        }
        return Err(unavailable());
    }
    let mut found = BTreeMap::new();
    let deadline =
        Instant::now() + Duration::from_millis(if target_host.is_some() { 300 } else { 850 });
    let mut buf = [0; 41];
    while Instant::now() < deadline && found.len() < MAX_HOSTS {
        for (net, socket) in &sockets {
            for _ in 0..MAX_HOSTS {
                let Ok((n, SocketAddr::V4(peer))) = socket.recv_from(&mut buf) else {
                    break;
                };
                if peer.port() != PORT
                    || target_host.is_some_and(|ip| *peer.ip() != ip)
                    || !is_peer(net.ip, net.netmask, *peer.ip())
                    || nets.iter().any(|v| v.ip == *peer.ip())
                {
                    continue;
                }
                if let Some(mut entry) = match_reply(&buf[..n], &nonce) {
                    let host = *peer.ip();
                    entry.host = host;
                    if target_host.is_some() && entry.app_version.is_some() {
                        return Ok(vec![entry]);
                    }
                    /* 同时收到旧版探测的回包时，保留信息最完整的一份。 */
                    if !found
                        .get(&host)
                        .is_some_and(|old: &LanHost| old.generation >= entry.generation)
                    {
                        found.insert(host, entry);
                    }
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
    Ok(found.into_values().collect())
}

/** 定向探测无应答时版本未知，设备查找仍由 USB/IP 独立完成。 */
pub(super) fn peer_version(host: Ipv4Addr) -> Result<Option<String>> {
    Ok(discover(Some(host))?
        .into_iter()
        .next()
        .and_then(|v| v.app_version))
}

/** 用固定向量验证发现协议的边界，不访问物理网络。 */
#[cfg(test)]
mod tests {
    use super::*;

    /** 新版发现仅允许固定长度，扩展信息和响应均与本轮随机数绑定。 */
    #[test]
    fn platform_datagram() {
        let mut query = [0; 40];
        query[..8].copy_from_slice(b"PB-LAN3?");
        query[8..24].fill(7);
        let data = reply(&query).expect("应支持平台元数据请求");
        assert_eq!(data.len(), 40);
        assert!(match_reply(&data, &[7; 16]).is_some());
        assert!(match_reply(&data, &[8; 16]).is_none());
        query[39] = 1;
        assert!(reply(&query).is_none());
    }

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
        let mut buf = [0; 41];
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

    /** 第二版按三段大端整数附带实际版本，末尾非零的请求无效。 */
    #[test]
    fn versioned_reply() {
        let mut query = [0; 24];
        query[..18].copy_from_slice(b"PB-LAN2?1234567890");
        let answer = reply(&query).unwrap();
        assert_eq!(&answer[8..18], &query[8..18]);
        /* 将真实应答逆向解码并与发布清单比对，避免升级时继续宣告旧版本。 */
        let encoded = answer[18..]
            .chunks_exact(2)
            .map(|s| u16::from_be_bytes([s[0], s[1]]).to_string())
            .collect::<Vec<_>>()
            .join(".");
        assert_eq!(encoded, crate::agent::WIRE_VERSION);
        assert_eq!(
            encoded,
            env!("CARGO_PKG_VERSION").split('-').next().unwrap()
        );
        query[23] = 1;
        assert!(reply(&query).is_none());
    }
}
