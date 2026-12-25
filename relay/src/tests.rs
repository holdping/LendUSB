/*! 真实 TCP 回环。中继不使用 USB 驱动或用户的持久身份。 */
use super::*;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    time::{timeout, Duration},
};

/** 错误部署密钥不得登记。两端分别出站，交会成功后字节双向透明。 */
#[tokio::test]
async fn outbound_pair_is_authenticated_and_bounded() {
    timeout(Duration::from_secs(6), async {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let ep = server.local_addr().unwrap().to_string();
        let key = "ab".repeat(32);
        let route = "ca".repeat(32);
        let task = tokio::spawn(server::listen(server, key.clone(), 8, 0, 1));
        assert!(wire::dial(&ep, &"cd".repeat(32), &route, true)
            .await
            .is_err());
        let mut host = wire::dial(&ep, &key, &route, true)
            .await
            .expect("允许受信出站登记");
        assert!(wire::dial(&ep, &key, &route, true).await.is_err());
        let mut guest = wire::dial(&ep, &key, &route, false).await.unwrap();
        assert_eq!(host.read_u8().await.unwrap(), 1);
        guest.write_all(b"test").await.unwrap();
        let mut out = [0; 4];
        host.read_exact(&mut out).await.unwrap();
        assert_eq!(&out, b"test");
        host.write_u8(12).await.unwrap();
        assert_eq!(guest.read_u8().await.unwrap(), 12);
        assert_eq!(guest.read(&mut out).await.unwrap(), 0);
        task.abort();
    })
    .await
    .unwrap();
}
