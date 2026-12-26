/*!
 * TCP 43241 只允许配对请求、一次性口令握手和 TLS 1.3。授权管理永远留在本机管道。
 */
use super::*;
use std::collections::HashSet;
use tokio::sync::Semaphore;
use tokio_rustls::TlsStream;

pub(super) type Tunnel = TlsStream<TcpStream>;

/** 空闲设备不一定发送业务帧。由内核探测断网，不向 USB 流插入心跳字节。 */
fn setup_socket(tcp: &TcpStream) -> Result<()> {
    let keep = socket2::TcpKeepalive::new()
        .with_time(Duration::from_secs(20))
        .with_interval(Duration::from_secs(5));
    socket2::SockRef::from(tcp)
        .set_tcp_keepalive(&keep)
        .map_err(|_| offline())?;
    tcp.set_nodelay(true).map_err(|_| offline())
}

/** 一个认证连接最多执行一次只读枚举或一次导入。 */
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) enum Query {
    Info,
    List,
    /** 自动请求与手动申请分开。旧版无法识别时由客户端停止，不降级重试。 */
    Auto {
        id: String,
        busid: String,
        product: String,
    },
    Restore {
        id: String,
    },
    Import {
        id: String,
    },
    Begin {
        id: String,
        selection: String,
    },
    Check {
        selection: String,
        ticket: String,
    },
    Cancel {
        selection: String,
        ticket: String,
    },
    Resume {
        id: String,
        selection: String,
        ticket: String,
    },
}

/** 对端只获得设备摘要，实例路径、序列号与操作参数不转发。 */
#[derive(Serialize, Deserialize)]
pub(super) struct Summary {
    pub id: String,
    pub busid: String,
    pub product: String,
    pub name: String,
    /** 旧版摘要缺少该字段时保留手动授权路径，不能根据广播版本推断权限。 */
    #[serde(default)]
    pub approval: bool,
}

/** 不接收远程自由格式错误消息，避免伪造桌面操作指引。 */
#[derive(Serialize, Deserialize)]
pub(super) enum Reply {
    Info(String, String),
    Devices(Vec<Summary>),
    Ready,
    Waiting(String),
    Pending,
    Approved,
    Cancelled,
    Error(String),
}

/** 只映射已知的远端错误，不透传协议外的数据。 */
fn denied(code: &str) -> crate::IpcErrorPayload {
    match code {
        "APPROVAL_EXPIRED" => policy::expired(),
        "APPROVAL_REQUIRED" => fail(code, "已向共享电脑申请授权。同意后请再次点击接入。"),
        "ALREADY_CLAIMED" => fail(code, "该设备正在使用或已有待处理的接入申请。"),
        "PERMISSION_DENIED" => fail(code, "共享电脑已拒绝此设备的访问。"),
        "SHARING_PAUSED" => fail(code, "共享电脑已暂停共享，请在对方恢复后重试。"),
        "DEVICE_GONE" => gone(),
        "PAIR_REQUIRED" => unpaired(),
        "RESOURCE_EXHAUSTED" => full(),
        _ => unavailable(),
    }
}

/** 固定四字节大端长度，先校验再分配。控制帧结束后流仅用于单个已授权设备。 */
pub(super) async fn send<T: Serialize>(tls: &mut Tunnel, value: &T) -> Result<()> {
    let frame = serde_json::to_vec(value).map_err(|_| offline())?;
    if frame.len() > 262144 {
        return Err(full());
    }
    tls.write_u32(frame.len() as u32)
        .await
        .map_err(|_| offline())?;
    tls.write_all(&frame).await.map_err(|_| offline())?;
    tls.flush().await.map_err(|_| offline())
}

/** 未认证连接不会到达 JSON 解码器。 */
pub(super) async fn receive<T: serde::de::DeserializeOwned>(tls: &mut Tunnel) -> Result<T> {
    let size = tls.read_u32().await.map_err(|_| offline())? as usize;
    if size == 0 || size > 262144 {
        return Err(full());
    }
    let mut frame = vec![0; size];
    tls.read_exact(&mut frame).await.map_err(|_| offline())?;
    serde_json::from_slice(&frame).map_err(|_| offline())
}

/** 不允许客户端查询其他电脑的配对状态。口令仅在本机打开，三次失败后须重新授权。 */
async fn incoming_pair(
    hub: &Hub,
    mut stream: TcpStream,
    ip: Ipv4Addr,
    request: bool,
) -> Result<()> {
    /* 申请仅返回有限状态，未认证对端不能获得主机信息或安全策略细节。 */
    if request {
        let status = {
            let mut s = hub.lock();
            s.expire();
            if s.saved.paused {
                2
            } else if s.requests.len() >= 16 && !s.requests.contains_key(&ip) {
                3
            } else {
                s.requests
                    .insert(ip, Instant::now() + Duration::from_secs(120));
                1
            }
        };
        return stream.write_u8(status).await.map_err(|_| offline());
    }
    let (code, deadline) = {
        let mut s = hub.lock();
        s.expire();
        if s.saved.paused {
            return Err(unavailable());
        }
        let (_, code, expiry, left) = s
            .code
            .as_mut()
            .filter(|(addr, _, _, n)| *addr == ip && *n > 0)
            .ok_or_else(unpaired)?;
        *left -= 1;
        (code.clone(), *expiry)
    };
    {
        let cert = hub
            .me
            .pair(&mut stream, &code, true)
            .await
            .map_err(|_| unpaired())?;
        hub.edit(|s| {
            s.expire();
            if !s
                .code
                .as_ref()
                .is_some_and(|v| v.0 == ip && v.1 == code && v.2 == deadline)
            {
                return Err(unpaired());
            }
            s.code = None;
            s.requests.remove(&ip);
            s.enroll(ip, cert).map(|_| ())
        })?;
    }
    stream.write_u8(1).await.map_err(|_| offline())
}

/** 限时发起配对。只有对方完成密钥确认并保存后，才在本机登记信任。 */
pub(super) async fn pair(hub: &Hub, host: Ipv4Addr, code: Option<String>) -> Result<()> {
    if inventory::addresses().contains(&host) {
        return Err(fail("INVALID_ARGUMENT", "请选择另一台电脑。"));
    }
    timeout(LIMIT, async {
        let mut sock = TcpStream::connect((host, hub.port))
            .await
            .map_err(|_| offline())?;
        sock.write_all(if code.is_some() { b"PB4+" } else { b"PB4?" })
            .await
            .map_err(|_| offline())?;
        let cert = if let Some(pin) = code {
            Some(hub.me.pair(&mut sock, &pin, false).await.map_err(|_| {
                fail(
                    "PAIR_REQUIRED",
                    "配对失败。请核对六位码，过期或三次失败后请重新申请。",
                )
            })?)
        } else {
            None
        };
        match sock.read_u8().await {
            Ok(1) => {}
            Ok(2) if cert.is_none() => return Err(denied("SHARING_PAUSED")),
            Ok(3) if cert.is_none() => return Err(full()),
            _ => {
                return Err(fail(
                    "PAIR_REQUIRED",
                    "配对未完成。请核对双方的信任记录，在共享电脑重新申请后再试。",
                ))
            }
        }
        if let Some(cert) = cert {
            hub.edit(|s| s.enroll(host, cert).map(|_| ()))?
        }
        Ok(())
    })
    .await
    .map_err(|_| offline())?
}

/** 仅向局域网地址尝试直连。虚拟引用必须进入中继选择，不能落到系统路由。 */
pub(super) async fn direct(hub: &Hub, host: Ipv4Addr, cert: &[u8]) -> Result<Tunnel> {
    if !(host.is_private() || (!hub.persist && host.is_loopback()))
        || inventory::addresses().contains(&host)
    {
        return Err(offline());
    }
    timeout(Duration::from_millis(1100), async {
        let sock = TcpStream::connect((host, hub.port))
            .await
            .map_err(|_| offline())?;
        authenticate(hub, sock, cert).await
    })
    .await
    .map_err(|_| offline())?
}

/** 两种传输使用完全相同的双向 TLS 校验。 */
async fn authenticate(hub: &Hub, mut sock: TcpStream, cert: &[u8]) -> Result<Tunnel> {
    setup_socket(&sock)?;
    sock.write_all(b"PB4T").await.map_err(|_| offline())?;
    hub.me.connect(sock, cert).await.map_err(|_| unpaired())
}

/** 旧版不支持 Info 时只读枚举验证可达性，不伪造系统或版本。 */
pub(super) async fn info(hub: &Hub, host: Ipv4Addr, expected: &str) -> Result<Value> {
    let (peer, _, reply, epoch, elapsed) = match query(hub, host, Query::Info).await {
        Ok(r) => r,
        Err(e) if e.code == "TRANSPORT_UNAVAILABLE" => query(hub, host, Query::List).await?,
        Err(e) => return Err(e),
    };
    if peer != expected {
        return Err(unpaired());
    }
    let (os, app) = match reply {
        Reply::Info(os, app)
            if matches!(os.as_str(), "LINUX" | "WINDOWS" | "MACOS")
                && app.len() <= 32
                && app.bytes().all(|c| c.is_ascii_digit() || c == b'.') =>
        {
            (Some(os), Some(app))
        }
        Reply::Devices(_) => (None, None),
        _ => return Err(offline()),
    };
    Ok(
        json!({"host":host,"path":if epoch.is_some(){"relay"}else{"direct"},"platform":os,"appVersion":app,"latencyMs":elapsed.as_millis() as u64}),
    )
}

/** 锁定目标证书，控制指令和 USB 数据共用同一个新建的加密连接。 */
async fn query(
    hub: &Hub,
    host: Ipv4Addr,
    req: Query,
) -> Result<(String, Tunnel, Reply, Option<u64>, Duration)> {
    let (peer, cert) = hub.target(host)?;
    verified_query(hub, host, peer, cert, req, true).await
}

/** 发现结果仅用于提供候选地址，必须仍用原配对证书完成握手。 */
async fn verified_query(
    hub: &Hub,
    host: Ipv4Addr,
    peer: String,
    cert: Vec<u8>,
    req: Query,
    allow_relay: bool,
) -> Result<(String, Tunnel, Reply, Option<u64>, Duration)> {
    timeout(Duration::from_secs(22), async {
        /* 只在发送请求之前选择路径。审批、导入和 USB 操作绝不跨路径重放。 */
        let (mut tls, epoch) = match direct(hub, host, &cert).await {
            Ok(tls) => (tls, None),
            Err(e) => {
                /* 收藏恢复会逐个验证广播候选，不能把中继成功误判成对任意候选的地址证明。 */
                {
                    let s = hub.lock();
                    let p = s.peer(&peer)?;
                    if !p.relay || p.host != host {
                        return Err(e);
                    }
                }
                if let Some(tls) =
                    relay::nearby(hub, &peer, &cert, matches!(req, Query::List)).await
                {
                    (tls, None)
                } else {
                    if !allow_relay {
                        return Err(e);
                    }
                    let (sock, generation) = relay::dial(hub, &peer).await?;
                    (authenticate(hub, sock, &cert).await?, Some(generation))
                }
            }
        };
        {
            let s = hub.lock();
            if s.peer(&peer)?.cert != cert || epoch.is_some_and(|n| !s.remote.current(n)) {
                return Err(unpaired());
            }
        }
        /* 查询耗时从已认证隧道发出请求时开始，排除发现、重试和握手。 */
        let started = Instant::now();
        send(&mut tls, &req).await?;
        match receive(&mut tls).await? {
            Reply::Error(code) => Err(denied(&code)),
            reply => Ok((peer, tls, reply, epoch, started.elapsed())),
        }
    })
    .await
    .map_err(|_| offline())?
}

/** 地址、指纹和设备一起决定选择，阻止地址复用后将旧设备选择映射到另一台主机。 */
pub(super) fn remote_id(ip: Ipv4Addr, peer: &str, id: &str) -> String {
    let mut data = ip.octets().to_vec();
    data.extend_from_slice(peer.as_bytes());
    data.extend_from_slice(id.as_bytes());
    fingerprint(&data)
}

/** 网络设备要在本地重新校验后才能交给命令行。 */
async fn entries(hub: &Hub, host: Ipv4Addr) -> Result<(String, Vec<Summary>)> {
    let (peer, cert) = hub.target(host)?;
    Ok((peer.clone(), signed_list(hub, host, peer, cert).await?))
}

/** 校验候选设备列表。所有证书均来自已保存的本机记录。 */
pub(super) async fn signed_list(
    hub: &Hub,
    host: Ipv4Addr,
    peer: String,
    cert: Vec<u8>,
) -> Result<Vec<Summary>> {
    scoped_list(hub, host, peer, cert, true).await
}

/** 仅限局域网时，枚举和实际导入都不得经中继回退。 */
pub(super) async fn scoped_list(
    hub: &Hub,
    host: Ipv4Addr,
    peer: String,
    cert: Vec<u8>,
    allow_relay: bool,
) -> Result<Vec<Summary>> {
    let (_, _, Reply::Devices(items), _, _) =
        verified_query(hub, host, peer, cert, Query::List, allow_relay).await?
    else {
        return Err(offline());
    };
    let mut ids = HashSet::new();
    let mut buses = HashSet::new();
    if items.len() > 256
        || items.iter().any(|d| {
            !digest(&d.id)
                || !inventory::valid_busid(&d.busid)
                || !inventory::valid_product(&d.product)
                || d.name.chars().count() > 160
                || d.name.chars().any(char::is_control)
                || !ids.insert(&d.id)
                || !buses.insert(&d.busid)
        })
    {
        return Err(offline());
    }
    Ok(items)
}

/** 恢复检测和显式查找共用相同身份摘要。 */
pub(super) async fn list(hub: &Hub, host: Ipv4Addr) -> Result<Vec<Device>> {
    let (peer, items) = entries(hub, host).await?;
    Ok(items
        .into_iter()
        .map(|d| inventory::secured(remote_id(host, &peer, &d.id), d.busid, d.product, d.name))
        .collect())
}

/** 等待只返回票据，已批准才允许创建本地代理和调驱动。 */
pub(super) enum Import {
    Waiting(String),
    Ready(Box<(String, Tunnel, Device, Option<u64>)>),
}

/** 在已配对的加密连接上仅查询或取消原申请，不执行列表刷新、导入和驱动命令。 */
pub(super) async fn approval(
    hub: &Hub,
    host: Ipv4Addr,
    selection: String,
    ticket: String,
    cancel: bool,
) -> Result<Value> {
    let req = if cancel {
        Query::Cancel { selection, ticket }
    } else {
        Query::Check { selection, ticket }
    };
    match (cancel, query(hub, host, req).await?.2) {
        (true, Reply::Cancelled) => Ok(json!(true)),
        (false, Reply::Pending) => Ok(json!("waiting")),
        (false, Reply::Approved) => Ok(json!("approved")),
        _ => Err(offline()),
    }
}

/** 显式接入与批准后的续接都复核原设备，续接绝不降级为重新申请。 */
pub(super) async fn request(
    hub: &Hub,
    host: Ipv4Addr,
    id: &str,
    ports: &[inventory::Port],
    ticket: Option<&str>,
) -> Result<Import> {
    request_mode(hub, host, id, ports, ticket, false).await
}

/** 恢复只允许专用控制帧。旧对端不认识时直接失败，不回退到可能触发审批的 Begin。 */
pub(super) async fn request_mode(
    hub: &Hub,
    host: Ipv4Addr,
    id: &str,
    ports: &[inventory::Port],
    ticket: Option<&str>,
    restore: bool,
) -> Result<Import> {
    let (peer, items) = entries(hub, host).await?;
    let item = items
        .into_iter()
        .find(|d| remote_id(host, &peer, &d.id) == id)
        .ok_or_else(gone)?;
    /* 本机已接入时不提交远程导入请求，避免消耗对端一次性授权。 */
    if ports
        .iter()
        .any(|p| p.busid == item.busid && (p.host == Some(host) || (restore && p.host.is_none())))
    {
        return Err(fail("ALREADY_CLAIMED", "此设备已接入。"));
    }
    let native_id = item.id.clone();
    let request = if restore {
        Query::Restore { id: item.id }
    } else {
        match (ticket, item.approval) {
            (Some(t), true) => Query::Resume {
                id: item.id,
                selection: id.into(),
                ticket: t.into(),
            },
            (Some(_), false) => return Err(policy::expired()),
            (None, true) => Query::Begin {
                id: item.id,
                selection: id.into(),
            },
            (None, false) => Query::Import { id: item.id },
        }
    };
    let (verified, tls, reply, epoch, _) = query(hub, host, request).await?;
    if verified != peer {
        return Err(unpaired());
    }
    match reply {
        Reply::Waiting(t) if !restore && item.approval && ticket.is_none() && digest(&t) => {
            Ok(Import::Waiting(t))
        }
        Reply::Ready => Ok(Import::Ready(Box::new((
            peer,
            tls,
            inventory::secured(native_id, item.busid, item.product, item.name),
            epoch,
        )))),
        _ => Err(offline()),
    }
}

/** 自动任务只使用已经定位的收藏。网络切换时再次核对证书和地址，拒绝模糊的本地端口。 */
pub(super) async fn automatic_request(
    hub: &Hub,
    host: Ipv4Addr,
    id: &str,
    ports: &[inventory::Port],
    t: &center::Target,
    restore: bool,
) -> Result<Import> {
    let (peer, cert) = hub.target(host)?;
    if peer != t.peer || remote_id(host, &peer, &t.id) != id || !center::eligible(&t.product) {
        return Err(unpaired());
    }
    if ports
        .iter()
        .any(|p| p.busid == t.busid && (p.host == Some(host) || p.host.is_none()))
    {
        return Err(fail("ALREADY_CLAIMED", "设备已接入或端口归属不明。"));
    }
    let request = if restore {
        Query::Restore { id: t.id.clone() }
    } else {
        Query::Auto {
            id: t.id.clone(),
            busid: t.busid.clone(),
            product: t.product.clone(),
        }
    };
    let (verified, tls, reply, epoch, _) =
        verified_query(hub, host, peer, cert, request, t.allow_relay).await?;
    if verified != t.peer || !matches!(reply, Reply::Ready) {
        return Err(offline());
    }
    let device = inventory::secured(
        t.id.clone(),
        t.busid.clone(),
        t.product.clone(),
        t.name.clone(),
    );
    Ok(Import::Ready(Box::new((verified, tls, device, epoch))))
}

/** 原生驱动状态是设备身份来源。禁止仅根据远端提供的 BUSID 选择设备。 */
async fn shared(hub: &Hub, peer: &str, automatic_id: Option<&str>) -> Result<Vec<Summary>> {
    {
        let s = hub.lock();
        s.ready()?;
        s.peer(peer)?;
    }
    let enumerate = hub.driver.devices;
    let items = tokio::task::spawn_blocking(move || enumerate(false))
        .await
        .map_err(|_| offline())??;
    /* 核对完整的本机清单，不能因另一台同型号设备未共享或不可见而误判为唯一。 */
    if let Some(id) = automatic_id {
        let target = items.iter().find(|d| d.id == id).ok_or_else(gone)?;
        if !target.identifiable
            || !center::eligible(&target.vid_pid)
            || items.iter().any(|other| {
                other.id != id && !other.busid.is_empty() && other.vid_pid == target.vid_pid
            })
        {
            return Err(gone());
        }
    }
    let s = hub.lock();
    s.ready()?;
    s.peer(peer)?;
    Ok(items
        .into_iter()
        .filter(|d| {
            d.state == "shared"
                && !d.forced
                && inventory::valid_product(&d.vid_pid)
                && s.visible(peer, &d.id)
        })
        .take(256)
        .map(|d| Summary {
            id: d.id,
            busid: d.busid,
            product: d.vid_pid,
            approval: true,
            name: d.name.chars().filter(|c| !c.is_control()).collect(),
        })
        .collect())
}

/** 只接受配对快照中的客户证书；握手完成后重新核对撤销状态。 */
async fn negotiate(
    hub: &Hub,
    mut tcp: TcpStream,
    ip: Ipv4Addr,
    epoch: Option<u64>,
) -> Result<Option<(Tunnel, String, Query)>> {
    setup_socket(&tcp)?;
    let mut magic = [0; 4];
    tcp.read_exact(&mut magic).await.map_err(|_| offline())?;
    match &magic {
        b"PB7+" if epoch.is_some() => {
            relay::accept_invite(hub, tcp, epoch.ok_or_else(unpaired)?).await?;
            return Ok(None);
        }
        b"PB4?" | b"PB4+" if epoch.is_none() => {
            incoming_pair(hub, tcp, ip, &magic == b"PB4?").await?;
            return Ok(None);
        }
        b"PB4T" => {}
        _ => return Err(offline()),
    }
    let certs: Vec<_> = hub
        .lock()
        .saved
        .peers
        .values()
        .filter(|p| epoch.is_none() || p.relay)
        .map(|p| p.cert.clone())
        .collect();
    if certs.is_empty() {
        return Err(unpaired());
    }
    let (mut tls, cert) = hub.me.accept(tcp, &certs).await.map_err(|_| unpaired())?;
    let key = fingerprint(&cert);
    {
        let state = hub.lock();
        let peer = state.peer(&key)?;
        if epoch.is_some_and(|n| !state.remote.current(n) || !peer.relay) {
            return Err(unpaired());
        }
    }
    let request = receive(&mut tls).await?;
    Ok(Some((tls, key, request)))
}

/** 返回普通控制帧或已占用的独占租约，两种后续处理互斥。 */
enum Setup {
    Control(Reply),
    Stream(Access, String, u64, tokio::sync::oneshot::Receiver<()>),
}

/** TLS 完成后才可枚举可见设备，只有确切的本地摘要通过审批才能切换数据转发。 */
pub(super) async fn incoming(
    hub: &Hub,
    tcp: TcpStream,
    ip: Ipv4Addr,
    epoch: Option<u64>,
) -> Result<()> {
    let Some((mut tls, peer, query)) = timeout(LIMIT, negotiate(hub, tcp, ip, epoch))
        .await
        .map_err(|_| offline())??
    else {
        return Ok(());
    };
    let ip = if epoch.is_some() {
        relay::reference(&hub.lock().peer(&peer)?.cert)
    } else {
        ip
    };
    let setup = async {
        /* 查询和取消只访问内存。审批通过也不会在查询时分配租约或触发驱动。 */
        let restoring = matches!(query, Query::Restore { .. });
        let mut automatic = None;
        let (id, selection, ticket) = match query {
            Query::Auto { id, busid, product } if digest(&id) => {
                automatic = Some((busid, product));
                (id, None, None)
            }
            Query::Restore { id } if digest(&id) => (id, None, None),
            Query::Info => {
                let s = hub.lock();
                s.peer(&peer)?;
                if s.saved.paused {
                    return Err(denied("SHARING_PAUSED"));
                }
                return Ok(Setup::Control(Reply::Info(
                    crate::contract_platform_name(),
                    crate::agent::WIRE_VERSION.into(),
                )));
            }
            Query::List => {
                return Ok::<_, crate::IpcErrorPayload>(Setup::Control(Reply::Devices(
                    shared(hub, &peer, None).await?,
                )))
            }
            Query::Check { selection, ticket } => {
                let decision = hub.lock().decision(&peer, &selection, &ticket, false)?;
                let reply = match decision {
                    Policy::Ask => Reply::Pending,
                    Policy::Always | Policy::Once => Reply::Approved,
                    Policy::Deny => Reply::Error("PERMISSION_DENIED".into()),
                };
                return Ok(Setup::Control(reply));
            }
            Query::Cancel { selection, ticket } => {
                hub.lock().decision(&peer, &selection, &ticket, true)?;
                return Ok(Setup::Control(Reply::Cancelled));
            }
            Query::Import { id } => (id, None, None),
            Query::Begin { id, selection } if digest(&selection) => (id, Some(selection), None),
            Query::Resume {
                id,
                selection,
                ticket,
            } if digest(&selection) && digest(&ticket) => (id, Some(selection), Some(ticket)),
            _ => return Err(policy::expired()),
        };
        let items = shared(
            hub,
            &peer,
            (automatic.is_some() || restoring).then_some(id.as_str()),
        )
        .await?;
        let d = items.into_iter().find(|d| d.id == id).ok_or_else(gone)?;
        /* 原生枚举是最终依据，自动请求不能靠伪造型号绕过设备范围。 */
        if let Some((bus, product)) = &automatic {
            if bus != &d.busid || product != &d.product || !center::eligible(product) {
                return Err(gone());
            }
        }
        let isolated = tokio::task::spawn_blocking(hub.driver.isolated)
            .await
            .unwrap_or(false);
        hub.set_guard(isolated);
        let item = Access {
            peer,
            host: ip,
            id,
            busid: d.busid,
            name: d.name,
        };
        /* 首次申请与签发票据必须原子完成，避免共享端先点同意造成状态丢失。 */
        hub.edit(|s| {
            if epoch.is_some_and(|n| !s.remote.current(n)) {
                return Err(unavailable());
            }
            let auth = match (selection, ticket) {
                (Some(key), Some(t)) => s.resume(&item, &key, &t)?,
                (Some(key), None) => match s.claim(&item) {
                    Err(e) if e.code == "APPROVAL_REQUIRED" => {
                        return Ok(Setup::Control(Reply::Waiting(s.track(&item, key)?)));
                    }
                    result => result?,
                },
                (None, None) if automatic.is_some() => s.automatic(&item)?,
                (None, None) if restoring => s.restore(&item)?,
                (None, None) => s.claim(&item)?,
                _ => return Err(policy::expired()),
            };
            Ok(Setup::Stream(item, d.product, auth.0, auth.1))
        })
    };
    let reply = match timeout(Duration::from_secs(18), setup)
        .await
        .map_err(|_| offline())?
    {
        Err(e) => Reply::Error(e.code),
        Ok(Setup::Control(reply)) => reply,
        Ok(Setup::Stream(item, product, seq, mut cancel)) => {
            let work = bridge::serve(&hub.driver, &mut tls, &item, &product);
            let result = tokio::select! {
                biased;
                _=&mut cancel=>Ok(false),
                r=work=>r,
            };
            if matches!(result, Ok(false)) {
                /* 取消、撤销和正常结束统一通知对端。发送发生在转发任务释放借用之后，且有独立时限。 */
                let _ = timeout(Duration::from_secs(1), tls.shutdown()).await;
            }
            hub.edit(|s| {
                if matches!(result, Ok(true)) {
                    s.interrupted(&item, seq)
                } else {
                    s.finish(&item, seq)
                }
                Ok(())
            })?;
            return result.map(|_| ());
        }
    };
    timeout(LIMIT, send(&mut tls, &reply))
        .await
        .map_err(|_| offline())?
}

/** 仅本机测试可使用环回监听。私网入口限制并发，握手超时与慢客户端不会无限占用资源。 */
pub(super) async fn listen(hub: Arc<Hub>, listener: TcpListener) {
    let slots = Arc::new(Semaphore::new(24));
    while let Ok((tcp, addr)) = listener.accept().await {
        let std::net::IpAddr::V4(ip) = addr.ip() else {
            continue;
        };
        if !ip.is_private() && !(!hub.persist && ip.is_loopback()) {
            continue;
        }
        let Ok(permit) = slots.clone().try_acquire_owned() else {
            continue;
        };
        let h = hub.clone();
        tokio::spawn(async move {
            let _keep = permit;
            let _ = incoming(&h, tcp, ip, None).await;
        });
    }
}
