/*!
 * 统一系统设备枚举和 USB/IP 1.1.1 发现报文。原始设备路径用于比对，不跨越 IPC。
 */
use super::{fail, Backend, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    io::Read,
    net::{IpAddr, Ipv4Addr},
};

/** 只显示私网地址，避免把环回或公网地址作为接入建议。 */
pub(super) fn addresses() -> Vec<Ipv4Addr> {
    let mut ips: Vec<_> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|iface| match iface.ip() {
            IpAddr::V4(ip) if ip.is_private() => Some(ip),
            _ => None,
        })
        .collect();
    ips.sort_unstable();
    ips.dedup();
    ips
}

/** USB 拓扑只允许十进制总线和点分端口，拒绝工具选项、路径和截断字符串。 */
pub(super) fn valid_busid(s: &str) -> bool {
    let decimal = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
    s.len() < 32
        && s.split_once('-')
            .is_some_and(|(bus, path)| decimal(bus) && path.split('.').all(decimal))
}

/** 本地与远程列表共用的安全摘要。离线 GUID 仅用于原生端撤销。 */
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Device {
    pub id: String,
    pub busid: String,
    pub(super) vid_pid: String,
    pub(super) name: String,
    pub state: &'static str,
    pub allowed: bool,
    pub forced: bool,
    /** 仅供共享端核对，平台生成的拓扑名不足以识别重新插入的同型号实物。 */
    #[serde(skip)]
    pub identifiable: bool,
    /** 仅本机自动共享使用，不能充当对端权限或登录凭据。 */
    #[serde(skip)]
    pub(super) physical: String,
    client: Option<String>,
    #[serde(skip)]
    pub guid: Option<String>,
}

/** 本机系统名称优先，已知型号仅改善远端显示。缺少商品名不影响共享。 */
fn model(vid_pid: &str) -> Option<&'static str> {
    Some(match vid_pid {
        "045e:028e" => "Xbox 360 手柄",
        "8087:0029" => "Intel 蓝牙适配器",
        "1a86:55d3" => "CH343 USB 串口",
        "1a86:7523" | "1a86:5523" => "CH340 USB 串口",
        "10c4:ea60" => "CP210x USB 串口",
        "0403:6001" => "FT232 USB 串口",
        _ => return None,
    })
}

/** DEVLIST 不含商品名。按设备类或全部接口提供显示名称，不用类型判断权限。 */
fn remote_label(class: u8, interfaces: &[u8]) -> &'static str {
    let Some(&first) = interfaces.first() else {
        return "USB 设备";
    };
    let mixed = interfaces.chunks_exact(4).any(|i| i[0] != first);
    if (class == 0 || class == 0xef) && mixed {
        return "USB 复合设备";
    }
    match if class == 0 { first } else { class } {
        0x01 => "USB 音频设备",
        0x02 | 0x0a => "USB 通信设备",
        0x03 => "USB 输入设备",
        0x06 => "USB 图像设备",
        0x07 => "USB 打印机",
        0x08 => "USB 存储设备",
        0x09 => "USB 集线器",
        0x0b => "USB 智能卡设备",
        0x0e => "USB 视频设备",
        0xe0 => "USB 无线设备",
        0xff => "厂商自定义 USB 设备",
        _ => "USB 设备",
    }
}

/** 只检查身份字段的结构，不按厂商或产品编号筛选。避免 sysfs 暂时读取失败时误开放。 */
pub(super) fn valid_product(vid_pid: &str) -> bool {
    vid_pid.split_once(':').is_some_and(|(vid, pid)| {
        vid.len() == 4
            && pid.len() == 4
            && vid
                .bytes()
                .chain(pid.bytes())
                .all(|b| b.is_ascii_hexdigit())
    })
}

/** allowed 仅表示能否新建共享或接入。撤销登记及断开仍由各自的状态和归属校验决定。 */
fn device(busid: &str, vid_pid: &str, identity: &[u8], name: &str, state: &'static str) -> Device {
    let label = if name.trim().is_empty() {
        model(vid_pid).unwrap_or("USB 设备")
    } else {
        name
    };
    let id = Sha256::new()
        .chain_update(busid)
        .chain_update([0])
        .chain_update(vid_pid)
        .chain_update(identity)
        .finalize();
    Device {
        id: format!("{id:x}"),
        busid: busid.into(),
        vid_pid: vid_pid.into(),
        name: label.chars().take(160).collect(),
        state,
        allowed: matches!(state, "available" | "remote") && valid_product(vid_pid),
        forced: false,
        identifiable: false,
        physical: String::new(),
        client: None,
        guid: None,
    }
}

/** 仅从已校验且认证成功的设备摘要构建远端条目，设备标识同时绑定来源证书。 */
pub(super) fn secured(id: String, busid: String, vid_pid: String, name: String) -> Device {
    let mut d = device(&busid, &vid_pid, &[], &name, "remote");
    d.id = id;
    d
}

/** usbipd-win 的 JSON 使用 PersistedGuid 区分未共享与已共享，拔出设备可能只剩此字段。 */
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct WindowsState {
    devices: Vec<WindowsDevice>,
}

/** 未知的未来字段可忽略，不能将缺失的实例路径当作有效设备。 */
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct WindowsDevice {
    bus_id: Option<String>,
    description: Option<String>,
    instance_id: String,
    persisted_guid: Option<String>,
    #[serde(rename = "ClientIPAddress")]
    client: Option<String>,
    #[serde(default)]
    is_forced: bool,
}

/** 拒绝无法复核的输出，避免解析失败时把设备误当成已经释放。 */
fn invalid() -> super::IpcErrorPayload {
    fail(
        "TRANSFER_FAILED",
        "设备数据不完整或格式不兼容，请刷新并检查 USB/IP 工具版本。",
    )
}

/** 严格识别标准 GUID，确保离线撤销永远只影响一条记录。 */
fn guid_ok(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(n, b)| {
            if matches!(n, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

/** 通过 USB 实例硬件段匹配产品 ID，绝不从描述或序列号中猜设备类型。 */
fn product(instance: &str) -> String {
    let lowered = instance.to_ascii_lowercase();
    let Some(rest) = lowered.strip_prefix("usb\\vid_") else {
        return String::new();
    };
    let Some((hardware, instance)) = rest.split_once('\\') else {
        return String::new();
    };
    let Some((vendor, tail)) = hardware.split_once("&pid_") else {
        return String::new();
    };
    let pid = tail.split('&').next().unwrap_or_default();
    let pair = format!("{vendor}:{pid}");
    if !instance.trim().is_empty() && valid_product(&pair) {
        pair
    } else {
        String::new()
    }
}

/** 读取系统设备，所有可写目标须具备唯一的总线编号。 */
pub(super) fn local(sys: &impl Backend) -> Result<Vec<Device>> {
    if !sys.windows() {
        return linux_local();
    }
    let raw = sys.run(true, &["state"])?;
    let state: WindowsState =
        serde_json::from_str(raw.trim_start_matches('\u{feff}')).map_err(|_| invalid())?;
    let mut devices = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for item in state.devices {
        let bus = item.bus_id.unwrap_or_default();
        /* GUID 损坏不等于共享登记消失，尤其不能据此确认撤销成功。 */
        let guid = item.persisted_guid;
        if guid.as_deref().is_some_and(|g| !guid_ok(g)) {
            return Err(invalid());
        }
        let state = if bus.is_empty() {
            if guid.is_none() {
                continue;
            }
            "offline"
        } else if !valid_busid(&bus) || !seen.insert(bus.clone()) {
            return Err(invalid());
        } else if item.client.is_some() {
            "attached"
        } else if guid.is_some() {
            "shared"
        } else {
            "available"
        };
        let identity = if bus.is_empty() {
            guid.as_deref().unwrap_or_default()
        } else {
            &item.instance_id
        };
        let mut d = device(
            &bus,
            &product(&item.instance_id),
            identity.as_bytes(),
            item.description.as_deref().unwrap_or_default(),
            state,
        );
        /* 带 & 的 Windows 位置实例不能证明 USB 设备具有独立的硬件序列。 */
        d.identifiable = item
            .instance_id
            .rsplit_once('\\')
            .is_some_and(|(_, serial)| !serial.trim().is_empty() && !serial.contains('&'));
        if d.identifiable && !bus.is_empty() {
            d.physical = d.id.clone();
        }
        d.client = item.client;
        d.guid = guid;
        d.forced = item.is_forced;
        d.allowed &= !d.forced;
        devices.push(d);
    }
    Ok(devices)
}

/** 从 Linux sysfs 的驱动链接和状态文件判断设备当前的所有者。 */
pub(super) fn linux_state(driver: Option<&std::path::Path>, status: &str) -> &'static str {
    /* 驱动切换期间链接可能暂时消失，不推断为已释放，也不影响其他设备。 */
    match driver {
        Some(d) if d.ends_with("usbip-host") => match status {
            "1" => "shared",
            "2" => "attached",
            _ => "unavailable",
        },
        Some(d) if d.ends_with("usb") => "available",
        _ => "unavailable",
    }
}

/** Linux 从 sysfs 获取真实驱动、枚举序号和设备身份，排除 vhci 回环和根集线器。 */
fn linux_local() -> Result<Vec<Device>> {
    if !cfg!(target_os = "linux") {
        return Err(fail("UNSUPPORTED", "此平台暂不支持本机 USB 共享。"));
    }
    let entries = std::fs::read_dir("/sys/bus/usb/devices")
        .map_err(|_| fail("TRANSPORT_UNAVAILABLE", "无法读取 Linux USB 总线。"))?;
    let mut devices = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|_| invalid())?;
        let bus = entry.file_name().to_string_lossy().into_owned();
        if !valid_busid(&bus) {
            continue;
        }
        let path = match entry.path().canonicalize() {
            Ok(path) => path,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err(invalid()),
        };
        if path.to_string_lossy().contains("/vhci_hcd.")
            || std::fs::read_to_string(path.join("bDeviceClass")).is_ok_and(|c| c.trim() == "09")
        {
            continue;
        }
        let read = |key: &str| {
            std::fs::read_to_string(path.join(key))
                .unwrap_or_default()
                .trim()
                .to_string()
        };
        let vid_pid = format!("{}:{}", read("idVendor"), read("idProduct"));
        let devnum = read("devnum");
        let serial = read("serial");
        let identity = format!("{}:{}:{}", path.display(), devnum, serial);
        let driver = path.join("driver").read_link().ok();
        let state = if devnum.parse::<u8>().is_ok_and(|n| n != 0) {
            linux_state(driver.as_deref(), &read("usbip_status"))
        } else {
            "unavailable"
        };
        let mut d = device(&bus, &vid_pid, identity.as_bytes(), &read("product"), state);
        d.identifiable = !serial.trim().is_empty();
        /* Linux devnum 在重新枚举后变化。只为自动共享另存端口及序列摘要，原有授权独立核对。 */
        if d.identifiable {
            d.physical = device(&bus, &vid_pid, serial.as_bytes(), "", state).id;
        }
        devices.push(d);
    }
    Ok(devices)
}

/** 解析 OP_REP_DEVLIST，逐段读取固定 312 字节设备记录以及每接口 4 字节描述。 */
pub(super) fn decode_list(host: Ipv4Addr, mut reader: impl Read) -> Result<Vec<Device>> {
    let mut header = [0; 12];
    reader.read_exact(&mut header).map_err(|_| invalid())?;
    if header[..8] != [1, 17, 0, 5, 0, 0, 0, 0] {
        return Err(invalid());
    }
    let count = u32::from_be_bytes(header[8..].try_into().unwrap());
    if count > 256 {
        return Err(fail("RESOURCE_EXHAUSTED", "远程设备列表超过 256 台。"));
    }
    let mut result = Vec::new();
    let mut buses = std::collections::HashSet::new();
    for _ in 0..count {
        let mut record = [0; 312];
        reader.read_exact(&mut record).map_err(|_| invalid())?;
        let end = record[256..288]
            .iter()
            .position(|b| *b == 0)
            .ok_or_else(invalid)?;
        let bus = std::str::from_utf8(&record[256..256 + end]).map_err(|_| invalid())?;
        if !valid_busid(bus) || !buses.insert(bus.to_string()) {
            return Err(invalid());
        }
        let id = format!(
            "{:02x}{:02x}:{:02x}{:02x}",
            record[300], record[301], record[302], record[303]
        );
        let mut interfaces = vec![0; record[311] as usize * 4];
        reader.read_exact(&mut interfaces).map_err(|_| invalid())?;
        /* 不同主机可能具有逐字节相同的设备描述，选择必须绑定原主机。 */
        let mut d = device(
            bus,
            &id,
            &[&host.octets()[..], &record[..], &interfaces[..]].concat(),
            model(&id).unwrap_or_else(|| remote_label(record[306], &interfaces)),
            "remote",
        );
        /* 零接口的记录仅展示。已声明的每个接口都参与上面的身份摘要和长度校验。 */
        d.allowed &= !interfaces.is_empty();
        result.push(d);
    }
    Ok(result)
}

/** 真实导入端口由虚拟端口号和远端 URL 共同标识。 */
#[derive(Serialize, PartialEq)]
pub(super) struct Port {
    pub port: u16,
    /** 外部连接隐藏地址，仅保留本机端口和总线以供只读诊断。 */
    pub host: Option<Ipv4Addr>,
    pub busid: String,
}

/** 解析 usbip-win2 和 Linux usbip port。没有远端归属时拒绝执行或确认断开。 */
pub(super) fn ports(sys: &impl Backend) -> Result<Vec<Port>> {
    let raw = sys.run(false, &["port"])?;
    let mut result = Vec::new();
    let mut current = None;
    for line in raw.lines().map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(s) = line.strip_prefix("Port ") {
            if current.is_some() {
                return Err(invalid());
            }
            let (num, status) = s.split_once(':').ok_or_else(invalid)?;
            if status.contains("Port Available") {
                continue;
            }
            if status.contains("Port Initializing") || status.contains("Port Error") {
                return Err(invalid());
            }
            let port = num.trim().parse::<u16>().map_err(|_| invalid())?;
            if (port == 0 && sys.windows()) || result.iter().any(|p: &Port| p.port == port) {
                return Err(invalid());
            }
            current = Some(port);
        } else if let Some((_, url)) = line.split_once("-> usbip://") {
            let port = current.take().ok_or_else(invalid)?;
            let (authority, bus) = url.split_once('/').ok_or_else(invalid)?;
            let (name, service) = authority.rsplit_once(':').ok_or_else(invalid)?;
            let tcp = service.parse::<u16>().map_err(|_| invalid())?;
            if name.is_empty()
                || name.contains(char::is_whitespace)
                || tcp == 0
                || !valid_busid(bus)
            {
                return Err(invalid());
            }
            let host = name
                .parse::<Ipv4Addr>()
                .ok()
                .filter(|ip| ip.is_private() && tcp == 3240);
            /* 真实环回代理的来源只能通过常驻进程持有的端口映射恢复。 */

            let host = if sys.secured() {
                (name == "127.0.0.1")
                    .then(|| super::secure::owner(tcp, bus))
                    .flatten()
            } else {
                host
            };
            result.push(Port {
                port,
                host,
                busid: bus.to_string(),
            });
        } else if result.is_empty()
            && current.is_none()
            && !line.starts_with("Imported USB devices")
            && !line.bytes().all(|b| b == b'=')
        {
            return Err(invalid());
        }
    }
    if current.is_some() {
        return Err(invalid());
    }
    Ok(result)
}
