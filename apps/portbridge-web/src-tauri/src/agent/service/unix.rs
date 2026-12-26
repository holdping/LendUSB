/*!
 * Linux 使用按数字 UID 实例化的系统单元。套接字位于现有 0700 身份目录；
 * 服务与客户端均检查内核提供的对端 UID，拒绝 root 会话和其他账户。
 */
use super::*;
use std::{
    os::unix::fs::{FileTypeExt, MetadataExt},
    path::PathBuf,
};
use tokio::net::{UnixListener, UnixStream};

/** 实例名只由有效 UID 生成，不能由命令行指定其他用户。 */
fn uid() -> u32 {
    unsafe { libc::geteuid() }
}
/** 仅安装系统模板并不代表当前账户已经选择服务模式。 */
fn unit() -> String {
    format!("lendusb@{}.service", uid())
}
/** 只有管理员写入的启动链接才能启用永久服务管理。 */
pub(super) fn configured() -> bool {
    std::path::Path::new("/etc/systemd/system/multi-user.target.wants")
        .join(unit())
        .is_symlink()
}
/** 模板采用 enable --now，禁用并停止等价于移除实例。 */
pub(super) fn automatic() -> bool {
    configured()
}
/** 使用原有身份目录的属主及权限核验。 */
fn endpoint() -> io::Result<PathBuf> {
    Ok(crate::agent::desktop_dir()?.join("service.sock"))
}
/** 仅识别同一账户的本机套接字，服务崩溃后由下次启动清理。 */
fn owned_socket() -> bool {
    endpoint()
        .and_then(std::fs::symlink_metadata)
        .is_ok_and(|m| m.file_type().is_socket() && m.uid() == uid())
}
/** 非 systemd 的前台实例退出时可能遗留套接字，连接被拒绝后允许回到桌面模式。 */
pub(super) fn present() -> bool {
    owned_socket()
        && !matches!(endpoint().and_then(std::os::unix::net::UnixStream::connect),Err(e) if e.kind()==io::ErrorKind::ConnectionRefused)
}
/** 从私有路径连接，写入凭据前验证服务器。 */
pub(super) async fn connect() -> io::Result<UnixStream> {
    let stream = UnixStream::connect(endpoint()?).await?;
    if uid() == 0 || stream.peer_cred()?.uid() != uid() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(stream)
}
/** 此时已拿到独占身份锁，绝不删除同名普通文件或软链接。 */
pub(super) fn listen() -> io::Result<UnixListener> {
    if uid() == 0 || !cfg!(target_os = "linux") {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let path = endpoint()?;
    if owned_socket() {
        std::fs::remove_file(&path)?;
    }
    UnixListener::bind(path)
}
/** 信号回调只设置无锁标记，文件清理由事件循环执行。 */
static STOP: AtomicBool = AtomicBool::new(false);
extern "C" fn terminate(_: libc::c_int) {
    STOP.store(true, Ordering::Release);
}

/** 限制同时处理的本地连接，停止时仅清理本进程绑定的原始文件节点。 */
pub(super) async fn run(listener: UnixListener) -> io::Result<()> {
    let path = endpoint()?;
    let original = std::fs::symlink_metadata(&path)?;
    for sig in [libc::SIGTERM, libc::SIGINT] {
        if unsafe { libc::signal(sig, terminate as *const () as libc::sighandler_t) }
            == libc::SIG_ERR
        {
            return Err(io::Error::last_os_error());
        }
    }
    let slots = std::sync::Arc::new(tokio::sync::Semaphore::new(12));
    while !STOP.load(Ordering::Acquire) {
        let Ok(result) = timeout(Duration::from_millis(150), listener.accept()).await else {
            continue;
        };
        let (stream, _) = result?;
        let Ok(permit) = slots.clone().try_acquire_owned() else {
            continue;
        };
        if stream.peer_cred().is_ok_and(|p| p.uid() == uid()) {
            tokio::spawn(async move {
                let _permit = permit;
                accept(stream).await;
            });
        }
    }
    drop(listener);
    if std::fs::symlink_metadata(&path)
        .is_ok_and(|m| m.ino() == original.ino() && m.dev() == original.dev())
    {
        std::fs::remove_file(path)?;
    }
    Ok(())
}
/** 命令行仅通过系统自带的授权流程修改本账户的固定实例，绝不转交用户输入。 */
pub(super) fn control(action: &str) -> Result<()> {
    if uid() == 0 || !cfg!(target_os = "linux") {
        return Err(invalid());
    }
    let args = match action {
        "install" => vec!["enable", "--now"],
        "remove" => vec!["disable", "--now"],
        "start" | "stop" | "restart" if configured() => vec![action],
        _ => return Err(invalid()),
    };
    let mut cmd = std::process::Command::new("/usr/bin/systemctl");
    cmd.args(args).arg(unit());
    if transport::execute(cmd, 90)?.0 {
        Ok(())
    } else {
        Err(fail(
            "PERMISSION_DENIED",
            "请核对 systemd、系统授权和指定用户的服务状态。",
        ))
    }
}
