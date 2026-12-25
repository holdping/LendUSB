/*!
 * Linux 适配层。普通用户进程只访问固定系统套接字，角色授权由系统服务复核。
 * 管理请求不能指定远程地址；真实导入只能连接 Agent 创建的本地单次监听器。
 */
use super::{fail, Result};
use std::{
    io::{Read, Write},
    os::unix::net::UnixStream,
    path::Path,
    time::Duration,
};
pub(super) const IMPORT: &str = "/run/portbridge-import.sock";
const CONTROL: &str = "/run/portbridge-driver.sock";

/** 系统角色只属于安装时明确授权的本地用户。驱动服务还会通过 SO_PEERCRED 独立复核。 */
pub(super) fn enabled(host: bool) -> bool {
    let Ok(data) = std::fs::read_to_string("/etc/portbridge/roles") else {
        return false;
    };
    let Some((uid, role)) = data.trim().split_once(' ') else {
        return false;
    };
    /* 只读本进程的有效用户编号。 */
    uid.parse::<u32>().ok() == Some(unsafe { libc::geteuid() })
        && (role == "both" || role == if host { "share" } else { "connect" })
        && service_socket(CONTROL)
        && (!host || service_socket(IMPORT))
}

/** 旧式 USB/IP 监听会绕过设备审批。读取失败或另有 TCP 3240 监听时拒绝启用共享。 */
pub(super) fn isolated() -> bool {
    enabled(true)
        && ["/proc/net/tcp", "/proc/net/tcp6"]
            .iter()
            .all(|p| table_safe(p.ends_with('6'), std::fs::read_to_string(p)))
}

/** 仅检查本机监听状态，已连接的远端端口与私有命名空间不在当前表内。 */
fn no_listener(table: &str) -> bool {
    table.contains("local_address")
        && !table.lines().skip(1).any(|line| {
            let mut cols = line.split_whitespace();
            let local = cols.nth(1).unwrap_or_default();
            local.ends_with(":0CA8") && cols.nth(1) == Some("0A")
        })
}

/** 仅允许内核未编入 IPv6 时缺失 tcp6，读取权限等其他错误阻止共享。 */
fn table_safe(v6: bool, table: std::io::Result<String>) -> bool {
    match table {
        Ok(table) => no_listener(&table),
        Err(e) => v6 && e.kind() == std::io::ErrorKind::NotFound,
    }
}

/** 角色可用必须有 systemd 持有的 Unix 端点，拒绝符号链接和普通文件。 */
fn service_socket(path: &str) -> bool {
    use std::os::unix::fs::{FileTypeExt, MetadataExt};
    Path::new(path)
        .symlink_metadata()
        .is_ok_and(|m| m.file_type().is_socket() && m.uid() == 0)
}

/** 从源端点查找发起方的 TCP 记录，不能误用 Agent 自己的服务端记录。 */
fn root_connection(table: &str, client: u16, listener: u16) -> bool {
    let from = format!("0100007F:{client:04X}");
    let to = format!("0100007F:{listener:04X}");
    table.lines().skip(1).any(|row| {
        let mut cols = row.split_whitespace();
        cols.nth(1) == Some(from.as_str())
            && cols.next() == Some(to.as_str())
            && cols.next() == Some("01")
            && cols.nth(3) == Some("0")
    })
}

/** 在任何导入或设备数据转发之前确认驱动服务的系统身份。 */
pub(super) fn trusted_driver(client: u16, listener: u16) -> bool {
    std::fs::read_to_string("/proc/net/tcp")
        .is_ok_and(|table| root_connection(&table, client, listener))
}

/** 将平台参数收窄为无 shell、无路径的有界控制消息。 */
fn request(host: bool, args: &[&str]) -> Option<String> {
    use super::inventory::valid_busid;
    match (host, args) {
        (true, [op @ ("bind" | "unbind"), "--busid", bus]) if valid_busid(bus) => {
            Some(format!("{op} {bus}"))
        }
        (false, ["port"]) => Some("port".into()),
        (false, ["detach", "-p", port]) if port.parse::<u16>().is_ok() => {
            Some(format!("detach {port}"))
        }
        (false, ["--tcp-port", port, "attach", "--once", "-r", "127.0.0.1", "-b", bus])
            if port.parse::<u16>().is_ok_and(|p| p >= 1024) && valid_busid(bus) =>
        {
            Some(format!("attach {port} {bus}"))
        }
        _ => None,
    }
}

/** 原生工具的错误输出留在系统侧，不返回用户地址、设备路径和命令行参数。 */
pub(super) fn run(host: bool, args: &[&str]) -> Result<String> {
    let cmd =
        request(host, args).ok_or_else(|| fail("INVALID_ARGUMENT", "无法识别 Linux 设备操作。"))?;
    if !enabled(host) {
        return Err(fail("UNSUPPORTED", "请在诊断页配置本机 Linux 角色。"));
    }
    let unavailable = |_| {
        fail(
            "TRANSPORT_UNAVAILABLE",
            "无法联系 Linux USB 服务，请检查角色配置和 systemd。",
        )
    };
    let mut socket = UnixStream::connect(CONTROL).map_err(unavailable)?;
    socket
        .set_read_timeout(Some(Duration::from_secs(12)))
        .map_err(unavailable)?;
    socket
        .set_write_timeout(Some(Duration::from_secs(2)))
        .map_err(unavailable)?;
    writeln!(socket, "{cmd}").map_err(unavailable)?;
    let mut reply = String::new();
    socket
        .take(262145)
        .read_to_string(&mut reply)
        .map_err(unavailable)?;
    if reply.len() > 262144 {
        return Err(fail("RESOURCE_EXHAUSTED", "USB 服务响应过长。"));
    }
    match reply.split_once('\n') {
        Some(("OK", body)) => Ok(body.into()),
        Some(("DENIED", _)) => Err(fail(
            "PERMISSION_DENIED",
            "设备或系统角色已变化，请核对当前用户。",
        )),
        Some(("BUSY", _)) => Err(fail("DRIVER_BUSY", "当前设备或驱动正在使用中。")),
        _ => Err(fail(
            "TRANSFER_FAILED",
            "Linux USB 操作未确认，请检查驱动与设备状态。",
        )),
    }
}

/** 未授权地址、路径和端口一概拒绝，保留 Linux 的合法 0 号虚拟端口。 */
#[test]
fn driver_boundary() {
    let missing = || Err(std::io::Error::from(std::io::ErrorKind::NotFound));
    assert!(table_safe(true, missing()));
    assert!(!table_safe(false, missing()));
    assert!(!table_safe(
        true,
        Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied))
    ));
    let fake = "sl local_address rem_address st\n0: 0100007F:FDE8 0100007F:BC00 01 0 0 0 1001 0 0";
    assert!(!root_connection(fake, 65000, 48128));
    assert!(root_connection(&fake.replace("1001", "0"), 65000, 48128));
    assert_eq!(
        request(false, &["detach", "-p", "0"]).as_deref(),
        Some("detach 0")
    );
    assert!(request(true, &["bind", "--busid", "../../x"]).is_none());
    assert!(request(
        false,
        &[
            "--tcp-port",
            "42000",
            "attach",
            "--once",
            "-r",
            "192.168.1.5",
            "-b",
            "7-2"
        ]
    )
    .is_none());
    assert!(request(
        false,
        &[
            "--tcp-port",
            "42000",
            "attach",
            "--once",
            "-r",
            "127.0.0.1",
            "-b",
            "7-2"
        ]
    )
    .is_some());
    assert!(!no_listener(
        "sl local_address remote_address st\n0: 00000000:0CA8 00000000:0000 0A"
    ));
    assert!(no_listener(
        "sl local_address remote_address st\n0: 00000000:0CA8 00000000:0000 01"
    ));
    assert!(!no_listener(""));
}
