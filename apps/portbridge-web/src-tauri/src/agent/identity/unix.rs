/*!
 * Unix 本机身份存储。独占用户目录和文件权限构成访问边界，ring AEAD 绑定文件用途。
 * 密钥与数据均保存在该用户目录，不能抵抗已取得该账号权限的进程。
 */
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::unix::{
        fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
        io::AsRawFd,
    },
    path::{Path, PathBuf},
};
pub(super) const KEY: &[u8] = b"PortBridge/6/identity";
pub(super) const STATE: &[u8] = b"PortBridge/6/state";

/** 所有对象都必须归当前用户所有，拒绝组、其他用户权限及符号链接。 */
fn validate(meta: &fs::Metadata) -> io::Result<()> {
    /* geteuid 无参数，不改动进程权限。 */
    if meta.uid() != unsafe { libc::geteuid() }
        || meta.permissions().mode() & 0o077 != 0
        || meta.is_symlink()
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}
use std::os::unix::fs::PermissionsExt;

/** 身份库独立于可公开读取的桌面启动文件，首次启动以 0700 创建。 */
pub(super) fn directory() -> io::Result<PathBuf> {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or(io::ErrorKind::NotFound)?;
    let path = home.join(".portbridge");
    private_dir(&path)?;
    Ok(path)
}

/** 并发首次创建允许目录已存在，必须复查所有者与权限。 */
fn private_dir(dir: &Path) -> io::Result<()> {
    match fs::DirBuilder::new().mode(0o700).create(dir) {
        Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
        _ => {}
    }
    let meta = fs::symlink_metadata(dir)?;
    if !meta.is_dir() {
        return Err(super::invalid(()));
    }
    validate(&meta)
}

/** 非阻塞文件锁随句柄释放。持锁期间不替换锁文件。 */
pub(super) fn open_lock(path: &Path) -> io::Result<File> {
    let f = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .custom_flags(libc::O_NOFOLLOW)
        .mode(0o600)
        .open(path)?;
    validate(&f.metadata()?)?;
    /* 仅对自己持有且生命周期覆盖调用的描述符加锁。 */
    if unsafe { libc::flock(f.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(f)
}

/** 用同目录随机临时文件完成原子发布。首次创建通过硬链接拒绝覆盖并发胜者。 */
fn publish(path: &Path, data: &[u8], replace: bool) -> io::Result<()> {
    let tmp = path.with_extension(format!(
        "tmp-{:016x}",
        getrandom::u64().map_err(super::invalid)?
    ));
    let mut f = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&tmp)?;
    let result = (|| {
        f.write_all(data)?;
        f.sync_all()?;
        drop(f);
        if replace {
            fs::rename(&tmp, path)?;
        } else {
            fs::hard_link(&tmp, path)?;
        }
        File::open(path.parent().ok_or(io::ErrorKind::InvalidInput)?)?.sync_all()
    })();
    let _ = fs::remove_file(tmp);
    result
}

/** 有界读取普通文件，禁止管道、链接和过大的内容。 */
fn read(path: &Path) -> io::Result<Vec<u8>> {
    let f = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let m = f.metadata()?;
    validate(&m)?;
    if !m.is_file() || m.len() > 4 * 1024 * 1024 {
        return Err(super::invalid(()));
    }
    let mut buf = Vec::new();
    f.take(4 * 1024 * 1024 + 1).read_to_end(&mut buf)?;
    Ok(buf)
}

/** 不在读取失败时创建替代密钥。损坏或密钥遗失必须由用户主动恢复。 */
fn master(path: &Path, create: bool) -> io::Result<LessSafeKey> {
    let dir = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    private_dir(dir)?;
    let file = dir.join("master.key");
    if create && !file.try_exists()? {
        let mut key = [0u8; 32];
        getrandom::fill(&mut key).map_err(super::invalid)?;
        if let Err(e) = publish(&file, &key, false) {
            if e.kind() != io::ErrorKind::AlreadyExists {
                return Err(e);
            }
        }
    }
    Ok(LessSafeKey::new(
        UnboundKey::new(&AES_256_GCM, &read(&file)?).map_err(super::invalid)?,
    ))
}

/** 缺少文件返回空值，认证失败不被当作首次启动。 */
pub(super) fn read_sealed(path: &Path, purpose: &[u8]) -> io::Result<Option<Vec<u8>>> {
    let mut data = match read(path) {
        Ok(buf) => buf,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    if data.len() < 28 {
        return Err(super::invalid(()));
    }
    let (nonce, cipher) = data.split_at_mut(12);
    let key = master(path, false)?;
    let bytes = key
        .open_in_place(
            Nonce::try_assume_unique_for_key(nonce).map_err(super::invalid)?,
            Aad::from(purpose),
            cipher,
        )
        .map_err(super::invalid)?;
    Ok(Some(bytes.to_vec()))
}

/** 每次发布使用独立随机 nonce，身份与策略不能互换。 */
pub(super) fn write_sealed(
    path: &Path,
    purpose: &[u8],
    data: &[u8],
    replace: bool,
) -> io::Result<()> {
    let key = master(path, purpose == KEY)?;
    let mut nonce = [0u8; 12];
    getrandom::fill(&mut nonce).map_err(super::invalid)?;
    let mut cipher = data.to_vec();
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(nonce),
        Aad::from(purpose),
        &mut cipher,
    )
    .map_err(super::invalid)?;
    publish(path, &[&nonce[..], &cipher].concat(), replace)
}
