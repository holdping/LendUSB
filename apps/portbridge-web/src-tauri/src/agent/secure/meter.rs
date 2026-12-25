/*!
 * 仅统计成功写入的 USB/IP 数据字节。采样不解析载荷，不持有设备锁，不产生额外流量。
 */
use super::*;
use std::io;
#[cfg(windows)]
use std::os::windows::io::AsRawSocket;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::Relaxed};
use std::task::{Context, Poll};
use tokio::io::AsyncWrite;
#[cfg(windows)]
use windows_sys::Win32::Networking::WinSock::{TCP_INFO_v0, WSAIoctl, SIO_TCP_INFO};

/** 按 USB/IP 的固定 48 字节头部划分流。只保留前 36 字节，不保存 setup、数据或描述符。 */
struct Cursor {
    head: [u8; 36],
    used: usize,
    skip: usize,
}

impl Default for Cursor {
    /** 每个方向从第一帧的头部开始读取。 */
    fn default() -> Self {
        Self {
            head: [0; 36],
            used: 0,
            skip: 0,
        }
    }
}

/** 有界关联 SUBMIT 与 RET_SUBMIT，从请求头发出计至响应头返回。 */
#[derive(Default)]
struct Latency {
    streams: [Cursor; 2],
    pending: BTreeMap<u32, (Instant, bool)>,
    unlinks: BTreeMap<u32, u32>,
    cancelled: std::collections::VecDeque<(u32, bool)>,
    samples: std::collections::VecDeque<u64>,
    disabled: bool,
}
impl Latency {
    /** 分片或合并写入均不改变边界，未知流丢弃统计而不干涉转发。 */
    fn accept(&mut self, out: bool, mut bytes: &[u8]) -> Option<()> {
        let c = &mut self.streams[usize::from(out)];
        while !bytes.is_empty() {
            if c.skip > 0 {
                let n = c.skip.min(bytes.len());
                c.skip -= n;
                bytes = &bytes[n..];
                continue;
            }
            let n = (c.head.len() - c.used).min(bytes.len());
            c.head[c.used..c.used + n].copy_from_slice(&bytes[..n]);
            c.used += n;
            bytes = &bytes[n..];
            if c.used < c.head.len() {
                continue;
            }
            c.used = 0;
            c.skip = 48 - c.head.len();
            let field = |i: usize| u32::from_be_bytes(c.head[i..i + 4].try_into().unwrap());
            let seq = field(4);
            let incoming = match (out, field(0)) {
                (true, 1) if self.pending.len() < 1024 && field(12) <= 1 => {
                    let read = field(12) == 1;
                    if self.pending.insert(seq, (Instant::now(), read)).is_some() {
                        return None;
                    }
                    read
                }
                (false, 3) => {
                    if let Some((started, read)) = self.pending.remove(&seq) {
                        if self.samples.len() == 128 {
                            self.samples.pop_front();
                        }
                        self.samples.push_back(started.elapsed().as_micros() as u64);
                        read
                    } else {
                        /* UNLINK 先于迟到的完成帧时，只恢复方向以跳过载荷，不计耗时。 */
                        let pos = self.cancelled.iter().position(|(n, _)| *n == seq)?;
                        self.cancelled.remove(pos)?.1
                    }
                }
                (true, 2) if self.unlinks.len() < 1024 => {
                    self.unlinks.insert(seq, field(20));
                    continue;
                }
                (false, 4) => {
                    if let Some(target) = self.unlinks.remove(&seq) {
                        if let Some((_, read)) = self.pending.remove(&target) {
                            if self.cancelled.len() == 128 {
                                self.cancelled.pop_front();
                            }
                            self.cancelled.push_back((target, read));
                        }
                    }
                    continue;
                }
                _ => return None,
            };
            let packets = field(32);
            let count = if packets == u32::MAX { 0 } else { packets };
            if count > 65535 || field(24) > 64 * 1024 * 1024 {
                return None;
            }
            c.skip += 16 * count as usize;
            if incoming != out {
                c.skip += field(24) as usize;
            }
        }
        Some(())
    }

    /** 采用最近 128 个已关联响应的最近秩百分位。 */
    fn p95(&self) -> Option<u64> {
        let mut v: Vec<_> = self.samples.iter().copied().collect();
        v.sort_unstable();
        v.get((v.len() * 95).div_ceil(100).checked_sub(1)?).copied()
    }
}

/** 计数随一次成功接入重置。采样时间只用单调时钟。 */
pub(super) struct Meter {
    start: Instant,
    pub up: AtomicU64,
    pub down: AtomicU64,
    pub lost: AtomicBool,
    last: Mutex<Sample>,
    usb: Mutex<Latency>,
}

/** 每秒刷新一次速率和系统 RTT，读取快照不会改变统计时间窗。 */
#[derive(Default)]
struct Sample {
    ms: u64,
    bytes: [u64; 2],
    rates: [u64; 2],
    rtt: Option<u32>,
}

impl Meter {
    /** 在驱动导入后记录流量事件。 */
    fn observe(&self, out: bool, bytes: &[u8]) {
        let mut usb = self.usb.lock().unwrap();
        if !usb.disabled && usb.accept(out, bytes).is_none() {
            *usb = Latency {
                disabled: true,
                ..Default::default()
            };
        }
    }
    /** 在本地一次性监听器建立时分配本次会话计数。 */
    pub fn new() -> Self {
        Self {
            start: Instant::now(),
            up: AtomicU64::new(0),
            down: AtomicU64::new(0),
            lost: AtomicBool::new(false),
            last: Mutex::default(),
            usb: Mutex::default(),
        }
    }

    /** 客户端和共享端都启用小包直发。仅接入端采样连接，副本随代理任务销毁。 */
    pub async fn sample(&self, socket: Option<socket2::Socket>) {
        let mut timer = tokio::time::interval(Duration::from_secs(1));
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            timer.tick().await;
            self.update(
                self.start.elapsed().as_millis() as u64,
                socket.as_ref().and_then(rtt),
            );
        }
    }

    /** 空闲窗口速率为零，短窗口不进行除零或溢出运算。 */
    fn update(&self, ms: u64, rtt: Option<u32>) {
        let mut s = self.last.lock().unwrap();
        s.rtt = rtt;
        if ms <= s.ms {
            return;
        }
        let bytes = [self.up.load(Relaxed), self.down.load(Relaxed)];
        for (i, n) in bytes.iter().enumerate() {
            s.rates[i] = n.saturating_sub(s.bytes[i]).saturating_mul(1000) / (ms - s.ms);
        }
        s.bytes = bytes;
        s.ms = ms;
    }

    /** TCP 指标不能充当 USB 请求耗时，未测量项明确为空。 */
    pub fn snapshot(&self) -> Value {
        let s = self.last.lock().unwrap();
        json!({"elapsedMs":self.start.elapsed().as_millis() as u64,
          "upBytes":self.up.load(Relaxed),"downBytes":self.down.load(Relaxed),
          "upBps":s.rates[0],"downBps":s.rates[1],"rttUs":s.rtt,"usbP95Us":self.usb.lock().unwrap().p95(),"encrypted":true})
    }
}

/** 同步读取当前进程持有的 TCP 连接，旧系统不支持此查询时返回未知。 */
#[cfg(windows)]
fn rtt(socket: &socket2::Socket) -> Option<u32> {
    let version = 0u32;
    let mut info = TCP_INFO_v0::default();
    let len = std::mem::size_of::<TCP_INFO_v0>() as u32;
    let mut n = 0;
    /* 两个缓冲区大小与 Windows ABI 一致。同步调用不保留指针，句柄由 socket 持有。 */
    let status = unsafe {
        WSAIoctl(
            socket.as_raw_socket() as _,
            SIO_TCP_INFO,
            std::ptr::addr_of!(version).cast(),
            4,
            std::ptr::addr_of_mut!(info).cast(),
            len,
            &mut n,
            std::ptr::null_mut(),
            None,
        )
    };
    (status == 0 && n >= len && info.RttUs > 0).then_some(info.RttUs)
}

/** 只读取当前 TLS 连接内核提供的平滑往返微秒数。系统不支持时保持未测。 */
#[cfg(target_os = "linux")]
fn rtt(socket: &socket2::Socket) -> Option<u32> {
    use std::os::fd::AsRawFd;
    /* 内核按提供的结构大小写入，失败和短写均丢弃。 */
    unsafe {
        let mut info: libc::tcp_info = std::mem::zeroed();
        let mut len = std::mem::size_of_val(&info) as libc::socklen_t;
        let rc = libc::getsockopt(
            socket.as_raw_fd(),
            libc::IPPROTO_TCP,
            libc::TCP_INFO,
            std::ptr::addr_of_mut!(info).cast(),
            &mut len,
        );
        (rc == 0 && len as usize >= std::mem::size_of_val(&info) && info.tcpi_rtt > 0)
            .then_some(info.tcpi_rtt)
    }
}

/** SDK 原型不声称已测量网络延迟。 */
#[cfg(target_os = "macos")]
fn rtt(_: &socket2::Socket) -> Option<u32> {
    None
}

/** 沿用异步写端的背压和部分成功语义，不为每个块分配或复制数据。 */
pub(super) struct Count<'a, W> {
    pub writer: W,
    pub meter: Option<&'a Meter>,
    pub outbound: bool,
    pub failed: bool,
}

impl<W: AsyncWrite + Unpin> AsyncWrite for Count<'_, W> {
    /** 只计入下游确认接收的字节。 */
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<io::Result<usize>> {
        let result = Pin::new(&mut self.writer).poll_write(cx, bytes);
        if matches!(result, Poll::Ready(Err(_)))
            || (!bytes.is_empty() && matches!(result, Poll::Ready(Ok(0))))
        {
            self.failed = true;
        }
        if let (Some(m), Poll::Ready(Ok(n))) = (self.meter, &result) {
            let counter = if self.outbound { &m.up } else { &m.down };
            counter.fetch_add(*n as u64, Relaxed);
            m.observe(self.outbound, &bytes[..*n]);
        }
        result
    }
    /** 透传刷新，避免短请求滞留。 */
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let result = Pin::new(&mut self.writer).poll_flush(cx);
        self.failed |= matches!(result, Poll::Ready(Err(_)));
        result
    }
    /** 关闭由原写端处理。 */
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.writer).poll_shutdown(cx)
    }
}

/** 同一间隔内的收发速率互不干扰，下一空闲周期清零。 */
#[test]
fn sample_does_not_alias_rtt_or_reset_bytes() {
    let m = Meter::new();
    m.up.store(2100, Relaxed);
    m.down.store(408, Relaxed);
    m.update(2000, Some(440));
    let v = m.snapshot();
    assert_eq!(v["upBps"], 1050);
    assert_eq!(v["downBps"], 204);
    assert_eq!(v["rttUs"], 440);
    assert!(v["usbP95Us"].is_null());
    m.update(3000, None);
    assert_eq!(m.snapshot()["upBps"], 0);
    assert_eq!(m.snapshot()["upBytes"], 2100);
}

/** 同一请求横跨多个写入分片，跳过 OUT 数据；返回端方向由原请求确定。 */
#[test]
fn usb_latency_streaming() {
    let m = Meter::new();
    let mut req = [0; 52];
    req[3] = 1;
    req[7] = 9;
    req[27] = 4;
    req[48..].copy_from_slice(b"data");
    m.observe(true, &req[..27]);
    m.observe(true, &req[27..]);
    assert!(m.snapshot()["usbP95Us"].is_null());
    std::thread::sleep(Duration::from_millis(1));
    let mut reply = [0; 48];
    reply[3] = 3;
    reply[7] = 9;
    reply[27] = 4;
    m.observe(false, &reply);
    assert!(m.snapshot()["usbP95Us"].as_u64().is_some_and(|v| v > 0));
    m.observe(true, &[0; 48]);
    assert!(m.snapshot()["usbP95Us"].is_null());
}

/** USB/IP 帧号和等时描述符数量必须分别处理，连续帧不能错位。 */
#[test]
fn relay_regression_iso_offset() {
    let mut parser = Latency::default();
    for n in 1..=3 {
        let mut frame = [0; 64];
        frame[3] = 1;
        frame[7] = n;
        frame[31] = 7;
        frame[35] = 1;
        parser.accept(true, &frame).unwrap();
        frame[3] = 3;
        parser.accept(false, &frame).unwrap();
    }
    assert_eq!(parser.samples.len(), 3);
}

/** 取消完成后不再收到 RET_SUBMIT 的情况不能占满待处理表。 */
#[test]
fn relay_regression_unlink_limit() {
    let mut parser = Latency::default();
    for n in 0..1100u32 {
        let mut frame = [0; 48];
        frame[3] = 1;
        frame[4..8].copy_from_slice(&n.to_be_bytes());
        parser.accept(true, &frame).unwrap();
        frame[3] = 2;
        frame[4..8].copy_from_slice(&(n + 2000).to_be_bytes());
        frame[20..24].copy_from_slice(&n.to_be_bytes());
        parser.accept(true, &frame).unwrap();
        frame[3] = 4;
        frame[20..24].copy_from_slice(&(-104i32).to_be_bytes());
        parser.accept(false, &frame).unwrap();
    }
    assert!(parser.pending.is_empty());
}
