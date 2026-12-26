/*!
 * 当前用户身份与受信通道。配对仅登记证书，传输前必须重新验证双方私钥。
 * 监听、握手超时、一次性口令的有效期和尝试次数归调用方管理。
 */
use ring::hmac;
use spake2::{Ed25519Group, Identity as Role, Password, Spake2};
use std::{io, path::Path, sync::Arc};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};
use tokio_rustls::{
    rustls::{
        self,
        pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer},
        server::WebPkiClientVerifier,
        ClientConfig, RootCertStore, ServerConfig,
    },
    TlsAcceptor, TlsConnector, TlsStream,
};

#[cfg_attr(unix, path = "identity/unix.rs")]
mod storage;
use storage::{directory, read_sealed, write_sealed, KEY, STATE};
#[cfg(test)]
mod tests;

/** 独立读取本用户的策略；仅确实缺失文件才视为初次启动。 */
pub(super) fn read_state() -> io::Result<Option<Vec<u8>>> {
    read_sealed(&directory()?.join("state.bin"), STATE)
}

/** 在同级目录原子替换策略快照，保护范围与身份相同但使用独立用途。 */
pub(super) fn write_state(data: &[u8]) -> io::Result<()> {
    write_sealed(&directory()?.join("state.bin"), STATE, data, true)
}

/** 会话锁独立于可替换的状态文件。正常退出或进程被终止后由系统释放。 */
pub(super) fn lock_session() -> io::Result<std::fs::File> {
    let dir = directory()?;
    std::fs::create_dir_all(&dir)?;
    open_lock(&dir.join("agent.lock"))
}

/** 同一用户不能有两个常驻进程同时覆盖授权记录。 */
#[cfg(windows)]
fn open_lock(path: &Path) -> io::Result<std::fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    std::fs::OpenOptions::new()
        .share_mode(0)
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
}
#[cfg(unix)]
use storage::open_lock;

/** 桌面单实例与常驻子进程分别持锁，并共用已校验的私有目录。 */
#[cfg(unix)]
pub(crate) fn desktop_dir() -> io::Result<std::path::PathBuf> {
    directory()
}

/** 同一用户的第二次启动只能发送唤醒信号，不能取代首个窗口。 */
#[cfg(all(unix, feature = "desktop"))]
pub(crate) fn desktop_lock(path: &Path) -> io::Result<std::fs::File> {
    open_lock(&path.join("desktop.lock"))
}
const DNS: &str = "usb.portbridge.invalid";
const PROTOCOL: &[u8] = b"portbridge/4";
const CERT_LIMIT: usize = 4096;
type Stream = TlsStream<TcpStream>;

/** 0.4 使用项目指定的 ring 后端，只启用 TLS 1.3。rustls 0.23.48 起将不支持
 * 后量子算法的 ring 构造器标记为弃用，将兼容例外收敛到这一处。 */
#[allow(deprecated)]
fn provider() -> Arc<rustls::crypto::CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/** 私钥仅在本进程使用，绝不实现 Debug 或可传给桌面界面的序列化接口。 */
pub(super) struct Identity {
    cert: CertificateDer<'static>,
    key: PrivateKeyDer<'static>,
}

/** 不向 IPC 泄露远端证书内容、密钥或握手报文。 */
fn invalid<E>(_: E) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "身份或配对验证未通过")
}

/** 只接受登记过的自签发证书作为根。握手结束后还要逐字节比对叶证书。 */
fn roots<'a>(certs: impl IntoIterator<Item = &'a [u8]>) -> io::Result<RootCertStore> {
    let mut store = RootCertStore::empty();
    for cert in certs {
        if cert.len() > CERT_LIMIT {
            return Err(invalid(()));
        }
        store
            .add(CertificateDer::from(cert.to_owned()))
            .map_err(invalid)?;
    }
    if store.is_empty() {
        return Err(invalid(()));
    }
    Ok(store)
}

impl Identity {
    /** 标准 WebPKI 校验固定服务名；主机唯一性由证书公钥和完整 DER 固定保证，不依赖地址。 */
    pub(super) fn generate() -> io::Result<Self> {
        let generated =
            rcgen::generate_simple_self_signed(vec![DNS.to_owned()]).map_err(invalid)?;
        let signing_key = PrivatePkcs8KeyDer::from(generated.key_pair.serialize_der());
        Ok(Self {
            cert: generated.cert.der().clone(),
            key: signing_key.into(),
        })
    }

    /** 策略仍存在但身份丢失时禁止隐式轮换，以免旧权限落到不匹配的新身份上。 */
    pub(super) fn load() -> io::Result<Self> {
        let dir = directory()?;
        let path = dir.join("identity.bin");
        if !path.try_exists()? && dir.join("state.bin").try_exists()? {
            return Err(invalid(()));
        }
        Self::load_at(&path)
    }

    /** 用途隔离的本地密封 明文为证书长度、DER 和 PKCS#8。并发首次运行只认可原子创建的胜者。 */
    fn load_at(path: &Path) -> io::Result<Self> {
        let stored = match read_sealed(path, KEY)? {
            Some(data) => data,
            None => {
                let identity = Self::generate()?;
                let data = [
                    &(identity.cert.len() as u16).to_be_bytes()[..],
                    identity.cert.as_ref(),
                    identity.key.secret_der(),
                ]
                .concat();
                match write_sealed(path, KEY, &data, false) {
                    Ok(()) => return Ok(identity),
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                        read_sealed(path, KEY)?.ok_or_else(|| invalid(()))?
                    }
                    Err(e) => return Err(e),
                }
            }
        };
        let len = u16::from_be_bytes(
            stored
                .get(..2)
                .ok_or_else(|| invalid(()))?
                .try_into()
                .map_err(invalid)?,
        ) as usize;
        if len > CERT_LIMIT || stored.len() <= 2 + len {
            return Err(invalid(()));
        }
        let cert = CertificateDer::from(stored[2..2 + len].to_vec());
        let key: PrivateKeyDer<'static> =
            PrivatePkcs8KeyDer::from(stored[2 + len..].to_vec()).into();
        /* 复用与连接相同的 TLS 1.3 提供方，项目仅启用 ring 后端。 */
        let signed =
            rustls::sign::CertifiedKey::from_der(vec![cert.clone()], key.clone_key(), &provider())
                .map_err(invalid)?;
        signed.keys_match().map_err(invalid)?;
        Ok(Self { cert, key })
    }

    /** DER 用于计算对外指纹和配对时登记对端信任。 */
    pub(super) fn cert(&self) -> Vec<u8> {
        self.cert.to_vec()
    }

    /** 以六位数字开启一次 SPAKE2。方向、握手报文和两张证书按固定次序绑定到双向确认。 */
    pub(super) async fn pair(
        &self,
        stream: &mut TcpStream,
        code: &str,
        server: bool,
    ) -> io::Result<Vec<u8>> {
        /* 本机六位码与远程高熵邀请分别在入口验证；SPAKE2 角色域也隔离两类凭证。 */
        let remote = code.len() == 32
            && code
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase());
        if !remote && (code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit())) {
            return Err(invalid(()));
        }
        let roles = if remote {
            (Role::new(b"LendUSB/7/client"), Role::new(b"LendUSB/7/host"))
        } else {
            (
                Role::new(b"PortBridge/4/client"),
                Role::new(b"PortBridge/4/host"),
            )
        };
        let password = Password::new(code.as_bytes());
        let (session, message) = if server {
            Spake2::<Ed25519Group>::start_b(&password, &roles.0, &roles.1)
        } else {
            Spake2::<Ed25519Group>::start_a(&password, &roles.0, &roles.1)
        };
        stream.write_all(&message).await?;
        stream.write_u16(self.cert.len() as u16).await?;
        stream.write_all(&self.cert).await?;
        let mut remote = vec![0; message.len()];
        stream.read_exact(&mut remote).await?;
        let len = stream.read_u16().await? as usize;
        if !(1..=CERT_LIMIT).contains(&len) {
            return Err(invalid(()));
        }
        let mut cert = vec![0; len];
        stream.read_exact(&mut cert).await?;
        if cert == self.cert.as_ref() {
            return Err(invalid(()));
        }
        let key = hmac::Key::new(
            hmac::HMAC_SHA256,
            &session.finish(&remote).map_err(invalid)?,
        );
        let local = [message.as_slice(), self.cert.as_ref()];
        let peer = [remote.as_slice(), cert.as_slice()];
        let (client, host) = if server { (peer, local) } else { (local, peer) };
        let mut transcript = b"PortBridge/4/pair/".to_vec();
        for field in client.into_iter().chain(host) {
            transcript.extend_from_slice(&(field.len() as u16).to_be_bytes());
            transcript.extend_from_slice(field);
        }

        /* 客户端先证明口令正确，服务端验证成功才发确认。两种角色不能复用对方的标签。 */
        let mut proof = [0; 32];
        transcript.push(0);
        if server {
            stream.read_exact(&mut proof).await?;
            hmac::verify(&key, &transcript, &proof).map_err(invalid)?;
            roots([cert.as_slice()])?;
            transcript.pop();
            transcript.push(1);
            stream
                .write_all(hmac::sign(&key, &transcript).as_ref())
                .await?;
        } else {
            stream
                .write_all(hmac::sign(&key, &transcript).as_ref())
                .await?;
            transcript.pop();
            transcript.push(1);
            stream.read_exact(&mut proof).await?;
            hmac::verify(&key, &transcript, &proof).map_err(invalid)?;
            roots([cert.as_slice()])?;
        }
        Ok(cert)
    }

    /** TLS 1.3 客户端。发送业务请求前等待对端完成客户端证书验证，禁止匿名或明文回退。 */
    pub(super) async fn connect(&self, stream: TcpStream, peer: &[u8]) -> io::Result<Stream> {
        let mut config = ClientConfig::builder_with_provider(provider())
            .with_protocol_versions(&[&rustls::version::TLS13])
            .map_err(invalid)?
            .with_root_certificates(roots([peer])?)
            .with_client_auth_cert(vec![self.cert.clone()], self.key.clone_key())
            .map_err(invalid)?;
        config.alpn_protocols = vec![PROTOCOL.to_vec()];
        let mut tls = TlsConnector::from(Arc::new(config))
            .connect(DNS.try_into().map_err(invalid)?, stream)
            .await?;
        let (_, session) = tls.get_ref();
        let leaf = session
            .peer_certificates()
            .and_then(|chain| chain.first())
            .ok_or_else(|| invalid(()))?;
        if session.alpn_protocol() != Some(PROTOCOL)
            || leaf.as_ref() != peer
            || tls.read_u8().await? != 1
        {
            return Err(invalid(()));
        }
        Ok(tls.into())
    }

    /** 每次连接使用最新信任快照。标准证书验证后按叶证书精确匹配，返回它供上层复查撤销和授权。 */
    pub(super) async fn accept(
        &self,
        stream: TcpStream,
        peers: &[Vec<u8>],
    ) -> io::Result<(Stream, Vec<u8>)> {
        let crypto = provider();
        let verifier = WebPkiClientVerifier::builder_with_provider(
            Arc::new(roots(peers.iter().map(Vec::as_slice))?),
            crypto.clone(),
        )
        .build()
        .map_err(invalid)?;
        let mut config = ServerConfig::builder_with_provider(crypto)
            .with_protocol_versions(&[&rustls::version::TLS13])
            .map_err(invalid)?
            .with_client_cert_verifier(verifier)
            .with_single_cert(vec![self.cert.clone()], self.key.clone_key())
            .map_err(invalid)?;
        config.alpn_protocols = vec![PROTOCOL.to_vec()];
        config.send_tls13_tickets = 0;
        let mut tls = TlsAcceptor::from(Arc::new(config)).accept(stream).await?;
        let (_, session) = tls.get_ref();
        let leaf = session
            .peer_certificates()
            .and_then(|chain| chain.first())
            .ok_or_else(|| invalid(()))?
            .to_vec();
        if session.alpn_protocol() != Some(PROTOCOL) || !peers.contains(&leaf) {
            return Err(invalid(()));
        }
        tls.write_u8(1).await?;
        tls.flush().await?;
        Ok((tls.into(), leaf))
    }
}
