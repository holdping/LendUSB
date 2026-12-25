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

/** 计数随一次成功接入重置。采样时间只用单调时钟。 */
pub(super) struct Meter {
    start: Instant,
    pub up: AtomicU64,
    pub down: AtomicU64,
    pub lost: AtomicBool,
    last: Mutex<Sample>,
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
    /** 在本地一次性监听器建立时分配本次会话计数。 */
    pub fn new() -> Self {
        Self {
            start: Instant::now(),
            up: AtomicU64::new(0),
            down: AtomicU64::new(0),
            lost: AtomicBool::new(false),
            last: Mutex::default(),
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
          "upBps":s.rates[0],"downBps":s.rates[1],"rttUs":s.rtt,"usbP95Us":null,"encrypted":true})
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
    pub counter: Option<&'a AtomicU64>,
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
        if let (Some(counter), Poll::Ready(Ok(n))) = (self.counter, &result) {
            counter.fetch_add(*n as u64, Relaxed);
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
