/*! 独立部署的 LendUSB 中继。只输出监听地址，不记录连接身份、凭据和载荷。 */
mod server;
#[cfg(test)]
mod tests;
mod wire;
use std::{env, io};
use tokio::net::TcpListener;

/** 错误值直接拒绝启动，避免误将限流配置解释为无限制。 */
fn number(name: &str, default: u64, min: u64, max: u64) -> io::Result<u64> {
    match env::var(name) {
        Err(env::VarError::NotPresent) => Ok(default),
        Ok(s) => s
            .parse()
            .ok()
            .filter(|n| (min..=max).contains(n))
            .ok_or_else(wire::invalid),
        _ => Err(wire::invalid()),
    }
}

/** 密钥只从运行环境或只读文件加载。未显式设置监听地址时仅允许环回。 */
#[tokio::main]
async fn main() -> io::Result<()> {
    if env::args().nth(1).as_deref() == Some("keygen") {
        for b in wire::nonce()? {
            print!("{b:02x}")
        }
        println!();
        return Ok(());
    }
    let key = match env::var("LENDUSB_KEY_FILE") {
        Ok(path) => std::fs::read_to_string(path)?.trim().to_string(),
        Err(_) => env::var("LENDUSB_KEY").unwrap_or_default(),
    };
    if key.len() != 64
        || !key
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "需要 64 位小写十六进制 LENDUSB_KEY_FILE 或 LENDUSB_KEY",
        ));
    }
    let addr = env::var("LENDUSB_LISTEN").unwrap_or_else(|_| "127.0.0.1:43242".into());
    let listener = TcpListener::bind(addr).await?;
    let limit = number("LENDUSB_CONNECTIONS", 256, 4, 16384)? as usize;
    let rate = number("LENDUSB_BYTES_PER_SEC", 0, 0, 10_000_000_000)?;
    let idle = number("LENDUSB_IDLE_SECONDS", 900, 10, 86400)?;
    println!(
        "LendUSB Relay {} listening {}",
        env!("CARGO_PKG_VERSION"),
        listener.local_addr()?
    );
    server::listen(listener, key, limit, rate, idle).await;
    Ok(())
}
