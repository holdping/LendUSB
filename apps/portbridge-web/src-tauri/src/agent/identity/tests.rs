/*!
 * 仅在临时目录和环回套接字验证配对、证书固定和当前用户的受保护存储。
 * 不访问已有身份、系统信任库、真实 USB/IP 端口或防火墙配置。
 */
use super::*;
use tokio::{
    net::TcpListener,
    time::{timeout, Duration},
};

/** 每条链路独享系统分配的临时端口，外部路由前缀由上层解析。 */
async fn sockets() -> (TcpStream, TcpStream) {
    let listen = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let a = TcpStream::connect(listen.local_addr().unwrap())
        .await
        .unwrap();
    (a, listen.accept().await.unwrap().0)
}

/** 配对只授予公钥信任，只有持有对应私钥的对端能建立传输。 */
#[tokio::test]
async fn paired_and_authenticated() {
    let a = Identity::generate().unwrap();
    let b = Identity::generate().unwrap();
    let (mut c, mut s) = sockets().await;
    timeout(Duration::from_secs(8), async {
        let (client, server) = tokio::join!(
            a.pair(&mut c, "023456", false),
            b.pair(&mut s, "023456", true)
        );
        let client = client.unwrap();
        let server = server.unwrap();
        assert_eq!(client, b.cert());
        assert_eq!(server, a.cert());
        let peers = vec![server];
        let (client, server) = tokio::join!(a.connect(c, &client), b.accept(s, &peers));
        let mut c = client.unwrap();
        let (mut s, id) = server.unwrap();
        assert_eq!(id, a.cert());
        assert_eq!(
            s.get_ref().1.protocol_version(),
            Some(rustls::ProtocolVersion::TLSv1_3)
        );
        c.write_all(b"test").await.unwrap();
        let mut msg = [0; 4];
        s.read_exact(&mut msg).await.unwrap();
        assert_eq!(&msg, b"test");
    })
    .await
    .unwrap();
}

/** 每端失败后立即关闭自己的流，使另一端能够观察到 EOF。 */
#[tokio::test]
async fn reject_bad_codes_and_role_confusion() {
    let a = Identity::generate().unwrap();
    let b = Identity::generate().unwrap();
    for (code, server) in [("999999", true), ("012345", false), ("123", true)] {
        let (mut c, mut s) = sockets().await;
        timeout(Duration::from_secs(8), async {
            let (c, s) = tokio::join!(
                async {
                    let r = a.pair(&mut c, "012345", false).await;
                    drop(c);
                    r
                },
                async {
                    let r = b.pair(&mut s, code, server).await;
                    drop(s);
                    r
                }
            );
            assert!(c.is_err() && s.is_err());
        })
        .await
        .unwrap();
    }
}

/** 错误的主机指纹和未获信任的客户端在应用帧之前被拦截。 */
#[tokio::test]
async fn wrong_identity_denied_on_either_side() {
    let a = Identity::generate().unwrap();
    let b = Identity::generate().unwrap();
    let unknown = Identity::generate().unwrap();
    for (peer, peers) in [
        (b.cert(), vec![unknown.cert()]),
        (unknown.cert(), vec![a.cert()]),
    ] {
        let (c, s) = sockets().await;
        let (client, server) = timeout(Duration::from_secs(8), async {
            tokio::join!(a.connect(c, &peer), b.accept(s, &peers))
        })
        .await
        .unwrap();
        assert!(server.is_err() && client.is_err());
    }
}

/** DPAPI 密文不跨用途复用，文件损坏不可自动轮换身份或清空已有策略。 */
#[test]
fn sealed_state_atomic_replace_and_corruption() {
    let dir = std::env::temp_dir().join(format!("pb04-test-{:016x}", getrandom::u64().unwrap()));
    let path = dir.join("id");
    let state = dir.join("state");
    let a = Identity::load_at(&path).unwrap();
    assert_eq!(a.cert(), Identity::load_at(&path).unwrap().cert());
    let bytes = std::fs::read(&path).unwrap();
    assert!(!bytes.windows(a.cert().len()).any(|w| w == a.cert()));
    std::fs::write(&state, bytes).unwrap();
    assert!(read_sealed(&state, STATE).is_err());
    for payload in [b"first".as_slice(), b"second".as_slice()] {
        write_sealed(&state, STATE, payload, true).unwrap();
        assert_eq!(read_sealed(&state, STATE).unwrap().unwrap(), payload);
    }
    std::fs::write(&path, b"damaged").unwrap();
    assert!(Identity::load_at(&path).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), b"damaged");
    std::fs::remove_file(path).unwrap();
    std::fs::remove_file(state).unwrap();
    #[cfg(unix)]
    std::fs::remove_file(dir.join("master.key")).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

/** 所有对端具有相同的固定服务名，多个信任根共存时必须返回实际握手的叶证书。 */
#[tokio::test]
async fn returns_the_authenticated_client_among_multiple_peers() {
    let host = Identity::generate().unwrap();
    let client = Identity::generate().unwrap();
    let other = Identity::generate().unwrap();
    let peers = [other.cert(), client.cert()];
    let cert = host.cert();
    let (c, s) = sockets().await;
    let (client_result, server_result) = timeout(Duration::from_secs(8), async {
        tokio::join!(client.connect(c, &cert), host.accept(s, &peers))
    })
    .await
    .unwrap();
    assert!(client_result.is_ok());
    assert_eq!(server_result.unwrap().1, client.cert());
}

/** 同时首次生成身份时只允许一个持久化结果，其他调用者应重新读取该结果。 */
#[test]
fn concurrent_first_launch_preserves_first_identity() {
    let dir = std::env::temp_dir().join(format!("pb04-test-{:016x}", getrandom::u64().unwrap()));
    let path = dir.join("identity.bin");
    let wait = std::sync::Barrier::new(4);
    std::thread::scope(|scope| {
        let workers = (0..4)
            .map(|_| {
                scope.spawn(|| {
                    wait.wait();
                    Identity::load_at(&path).unwrap().cert()
                })
            })
            .collect::<Vec<_>>();
        let initial = workers
            .into_iter()
            .map(|worker| worker.join().unwrap())
            .collect::<Vec<_>>();
        let persisted = Identity::load_at(&path).unwrap().cert();
        assert!(initial.iter().all(|cert| *cert == persisted));
    });
    std::fs::remove_file(path).unwrap();
    #[cfg(unix)]
    std::fs::remove_file(dir.join("master.key")).unwrap();
    std::fs::remove_dir(dir).unwrap();
}
/** 使用临时占位文件验证第二个进程无法获得写权限，持有者退出后可立即复用。 */
#[test]
fn only_one_session_can_change_trust() {
    let path = std::env::temp_dir().join(format!("pb-owner-{}.lock", getrandom::u64().unwrap()));
    let first = super::open_lock(&path).unwrap();
    assert!(super::open_lock(&path).is_err());
    drop(first);
    drop(super::open_lock(&path).unwrap());
    std::fs::remove_file(path).unwrap();
}
