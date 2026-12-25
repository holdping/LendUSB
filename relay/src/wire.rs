/*! 中继登记与拨号共用一个固定长度协议。双方用部署密钥认证各自的随机挑战，
 * 路由只供匹配，不能代替后续配对或双向 TLS。 */
use ring::{
    hmac,
    rand::{SecureRandom, SystemRandom},
};
use std::io;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};

/** 对外统一返回认证失败，不携带原始帧或密钥。 */
pub(super) fn invalid() -> io::Error {
    io::ErrorKind::PermissionDenied.into()
}

/** 每次连接独立生成随机挑战。 */
pub fn nonce() -> io::Result<[u8; 32]> {
    let mut bytes = [0; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| invalid())?;
    Ok(bytes)
}

/** 固定长度报文内的字段包含角色、目标路由及两端挑战，以方向前缀区分证明。 */
pub(super) fn proof(
    key: &str,
    side: u8,
    challenge: &[u8; 32],
    request: &[u8; 97],
) -> (hmac::Key, Vec<u8>) {
    let key = hmac::Key::new(hmac::HMAC_SHA256, key.as_bytes());
    (
        key,
        [b"LUR1".as_slice(), &[side], challenge, request].concat(),
    )
}

/** 登记成功之后还须等一个匹配字节。拨号成功立即进入端到端握手。总超时由调用方提供。 */
#[cfg_attr(not(test), allow(dead_code))]
pub async fn dial(endpoint: &str, key: &str, route: &str, register: bool) -> io::Result<TcpStream> {
    if route.len() != 64 || key.len() != 64 {
        return Err(invalid());
    }
    let mut tcp = TcpStream::connect(endpoint).await?;
    tcp.set_nodelay(true)?;
    let mut challenge = [0; 32];
    tcp.read_exact(&mut challenge).await?;
    let mut request = [0; 97];
    request[0] = u8::from(register);
    request[1..65].copy_from_slice(route.as_bytes());
    request[65..].copy_from_slice(&nonce()?);
    let (k, input) = proof(key, 0, &challenge, &request);
    tcp.write_all(&[request.as_slice(), hmac::sign(&k, &input).as_ref()].concat())
        .await?;
    let mut ack = [0; 32];
    tcp.read_exact(&mut ack).await?;
    let (k, input) = proof(key, 1, &challenge, &request);
    hmac::verify(&k, &input, &ack).map_err(|_| invalid())?;
    Ok(tcp)
}
