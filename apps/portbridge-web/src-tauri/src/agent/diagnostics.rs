/*!
 * 按角色执行互不依赖的只读检查。只报告可行动的摘要，不输出工具路径或硬件标识。
 */
use super::{discovery, local, ports, Backend, Result};
use serde_json::{json, Value};
use std::net::Ipv4Addr;

/** 保持所有平台诊断字段一致。 */
fn row(id: &str, label: &str, state: &str, detail: &str) -> Value {
    json!({"id":id,"label":label,"state":state,"detail":detail})
}

/** 复用真实工具枚举，不把缺少可选角色误报成整个诊断失败。 */
fn summary<T>(id: &str, label: &str, result: Result<Vec<T>>) -> Value {
    match result {
        Ok(items) => row(
            id,
            label,
            "ok",
            &format!("已成功读取列表，共 {} 项。", items.len()),
        ),
        Err(e) => row(
            id,
            label,
            if e.code == "UNSUPPORTED" {
                "warn"
            } else {
                "error"
            },
            &e.message,
        ),
    }
}

/** 只查询当前令牌或进程的有效身份，不尝试提升权限。 */
fn elevated() -> bool {
    #[cfg(windows)]
    {
        /* 该系统调用无指针参数，仅检查当前用户是否在管理员组内。 */
        unsafe { windows_sys::Win32::UI::Shell::IsUserAnAdmin() != 0 }
    }
    #[cfg(not(windows))]
    {
        std::fs::read_to_string("/proc/self/status").is_ok_and(|s| {
            s.lines()
                .find(|l| l.starts_with("Uid:"))
                .and_then(|l| l.split_whitespace().nth(2))
                == Some("0")
        })
    }
}

/** 内核驱动不一定出现在普通服务列表中，单独查机器级登记并回读实际端口。 */
#[cfg(windows)]
fn windows_checks(report: &mut Vec<Value>) {
    use winreg::{
        enums::{HKEY_LOCAL_MACHINE, KEY_READ},
        RegKey,
    };
    let machine = RegKey::predef(HKEY_LOCAL_MACHINE);
    if machine
        .open_subkey_with_flags(r"SYSTEM\CurrentControlSet\Services\usbip2_ude", KEY_READ)
        .is_err()
    {
        report.push(row(
            "ude",
            "虚拟 USB 驱动",
            "warn",
            "未确认 usbip2_ude 登记。如需接入，请安装或修复 usbip-win2 后重启。",
        ));
    } else {
        report.push(row(
            "ude",
            "虚拟 USB 驱动",
            "ok",
            "找到 usbip2_ude 登记。请结合接入端口结果判断可用性。",
        ));
    }
    let filters = machine
        .open_subkey_with_flags(
            r"SYSTEM\CurrentControlSet\Control\Class\{36fc9e60-c465-11cf-8056-444553540000}",
            KEY_READ,
        )
        .and_then(|key| key.get_value::<Vec<String>, _>("UpperFilters"));
    if filters.is_ok_and(|names| {
        names
            .iter()
            .any(|name| name.eq_ignore_ascii_case("EUsbHubFilter"))
    }) {
        report.push(row(
            "filter",
            "USB 过滤驱动",
            "warn",
            "检测到 EUsbHubFilter。若共享失败，请检查驱动冲突，避免强制绑定。",
        ));
    }
}

/** 本地诊断仅联系环回地址。只有用户提供且已校验的私网目标才允许远程 DEVLIST。 */
pub(super) fn checks(sys: &impl Backend, host: Option<Ipv4Addr>) -> Vec<Value> {
    let ips = sys.addresses();
    let mut report = vec![if ips.is_empty() {
        row(
            "network",
            "局域网",
            "warn",
            "未发现私网 IPv4，请检查网线或 Wi-Fi。",
        )
    } else {
        row(
            "network",
            "局域网",
            "ok",
            &format!("检测到 {} 个私网 IPv4 地址。", ips.len()),
        )
    }];
    let host_tool = sys.has_host_tool();
    report.push(if !sys.windows() && !cfg!(target_os = "linux") {
        row(
            "host",
            "本机共享",
            "warn",
            "当前平台暂不支持原生 USB 共享。",
        )
    } else if !sys.windows()
        && (!host_tool || !std::path::Path::new("/sys/bus/usb/drivers/usbip-host").exists())
    {
        row(
            "host",
            "本机共享",
            "warn",
            "请检查 Linux usbip 工具和 usbip-host 模块。",
        )
    } else {
        summary("host", "本机设备", local(sys))
    });
    if host_tool {
        report.push(match sys.discover(Ipv4Addr::LOCALHOST) {
            Ok(devices) => row(
                "service",
                "本机共享服务",
                "ok",
                &format!(
                    "本机 TCP 3240 已响应，共 {} 项。远端可达性需在另一台电脑验证。",
                    devices.len()
                ),
            ),
            Err(_) => row(
                "service",
                "本机共享服务",
                "warn",
                "本机 TCP 3240 未返回有效设备列表，请检查 usbipd 和服务监听地址。",
            ),
        });
    }
    report.push(summary("client", "接入端口", ports(sys)));
    report.push(if elevated() {
        row(
            "access",
            "当前权限",
            "ok",
            "进程正以管理员或 root 身份运行。",
        )
    } else {
        row(
            "access",
            "当前权限",
            "warn",
            "当前为普通权限。若修改设备时权限不足，请使用管理员身份重新打开。",
        )
    });
    #[cfg(windows)]
    windows_checks(&mut report);
    if let Some(ip) = host {
        report.push(summary("remote", "远端共享服务", sys.discover(ip)));
    }
    report
}

/** 只有桌面进程持有 UDP 服务，子进程单独执行诊断时不报告监听结论。 */
pub(crate) fn append_discovery(result: &mut Value) {
    if let Some(rows) = result.as_array_mut() {
        rows.push(if discovery::listening() {
            row("discovery","局域网发现","ok","本机已监听 UDP 43240。若另一台电脑找不到本机，请检查专用网络权限，或手动输入地址。")
        } else {
            row("discovery","局域网发现","warn","未开启发现应答。请检查共享工具及 UDP 43240 占用情况，仍可手动输入地址。")
        });
    }
}
