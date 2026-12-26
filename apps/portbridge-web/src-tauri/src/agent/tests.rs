/*!
 * 以真实工具的记录格式驱动整个分发器，测试中绝不调用物理设备写操作。
 */
use super::inventory::decode_list;
use super::*;
use serde_json::json;
use std::cell::RefCell;

/** 省略诊断目标才表示仅检查本机；显式空值或非字符串应当作为输入错误拒绝。 */
#[test]
fn diagnosis_requires_a_text_address_if_provided() {
    for host in [json!(null), json!([192, 168, 88, 21]), json!("")] {
        assert!(
            matches!(parse("DIAGNOSE", json!({"host":host})), Err(e) if e.code == "INVALID_ARGUMENT")
        );
    }
    assert!(parse("DIAGNOSE", json!({})).is_ok());
}

/** 网络检查只读设备列表，某一角色未就绪时保留其他结果。 */
#[test]
fn diagnostics_do_not_change_devices() {
    let sys = Fake::default();
    let report = dispatch(&sys, "DIAGNOSE", json!({"host":"192.168.88.21"})).unwrap();
    let checks = report.as_array().unwrap();
    /* 测试后端没有安装共享服务，不能把运行测试的本机环境混入结果。 */
    assert!(!checks.iter().any(|c| c["id"] == "service"));
    assert!(checks
        .iter()
        .any(|c| c["id"] == "host" && c["state"] != "ok"));
    assert!(checks
        .iter()
        .any(|c| c["id"] == "remote" && c["state"] == "ok"));
    assert!(sys.calls.borrow().is_empty());
    assert!(!report.to_string().contains("7-2"));
}

/** 本机地址不得被当成远端发起查找、诊断或接入。 */
#[test]
fn reject_self_as_remote_target() {
    let sys = Fake {
        own_ip: true,
        ..Fake::default()
    };
    for command in ["REMOTE_LIST", "DIAGNOSE", "PEER_VERSION"] {
        assert_eq!(
            dispatch(&sys, command, json!({"host":"192.168.88.21"}))
                .unwrap_err()
                .code,
            "INVALID_ARGUMENT"
        );
    }
    assert!(sys.calls.borrow().is_empty());
}

const LOCAL: &str = r#"{"Devices":[{"BusId":"7-2","Description":"CH343","InstanceId":"USB\\VID_1A86&PID_55D3\\board1","PersistedGuid":null},{"BusId":"1-3","InstanceId":"USB\\VID_2717&PID_5010\\keyboard"},{"BusId":null,"PersistedGuid":"deadbeef-1234-1234-1234-123456789abc","InstanceId":"USB\\VID_1A86&PID_55D3\\board0"}]}"#;
const PORT:&str="Imported USB devices\n====================\nPort 01: device in use at full speed\n       USB Serial (1a86:55d3)\n         -> usbip://192.168.88.21:3240/7-2\n         -> remote bus/dev: 007/002";

/** 保存系统命令和后续回读，模拟设备热插拔。 */
#[derive(Default)]
struct Fake {
    tracker: recovery::Tracker,
    state: RefCell<String>,
    ports: RefCell<String>,
    remote: Option<Vec<u8>>,
    calls: RefCell<Vec<String>>,
    no_change: bool,
    linux: bool,
    own_ip: bool,
}

/** 模拟 Windows 本机，不信任网页传入的状态。 */
impl Backend for Fake {
    /** 每个模拟设备环境拥有独立会话，避免测试互相影响。 */
    fn tracker(&self) -> Option<&recovery::Tracker> {
        Some(&self.tracker)
    }
    /** 只在自连接测试中返回本机地址。 */
    fn addresses(&self) -> Vec<Ipv4Addr> {
        if self.own_ip {
            vec![Ipv4Addr::new(192, 168, 88, 21)]
        } else {
            vec![]
        }
    }
    fn windows(&self) -> bool {
        !self.linux
    }
    fn run(&self, host: bool, args: &[&str]) -> Result<String> {
        let cmd = args.join(" ");
        if host && cmd == "state" {
            return Ok(self.state.borrow().clone());
        }
        if !host && cmd == "port" {
            return Ok(self.ports.borrow().clone());
        }
        self.calls.borrow_mut().push(cmd.clone());
        if !self.no_change {
            match cmd.as_str() {
                /* 只改变命令指定的那条登记，以验证同型号设备不会被一起共享。 */
                _ if matches!(args, ["bind" | "unbind", "--busid", _]) => {
                    let mut snapshot: Value = serde_json::from_str(&self.state.borrow()).unwrap();
                    let item = snapshot["Devices"]
                        .as_array_mut()
                        .unwrap()
                        .iter_mut()
                        .find(|d| d["BusId"] == args[2])
                        .unwrap();
                    item["PersistedGuid"] = if args[0] == "bind" {
                        json!("deadbeef-1234-1234-1234-123456789ab1")
                    } else {
                        Value::Null
                    };
                    self.state.replace(snapshot.to_string())
                }
                "unbind --guid deadbeef-1234-1234-1234-123456789abc" => {
                    let mut snapshot: Value = serde_json::from_str(LOCAL).unwrap();
                    snapshot["Devices"].as_array_mut().unwrap().pop();
                    self.state.replace(snapshot.to_string())
                }
                "attach -r 192.168.88.21 -b 7-2" => self.ports.replace(PORT.into()),
                "detach -p 1" => self.ports.replace(String::new()),
                _ => panic!("意外写命令 {cmd}"),
            };
        }
        Ok(String::new())
    }
    fn discover(&self, host: std::net::Ipv4Addr) -> Result<Vec<Device>> {
        decode_list(host, self.remote.as_deref().unwrap_or(&response()))
    }
}

/** 创建一个包含两个 CDC 接口的 USB/IP 1.1.1 响应。 */
fn response() -> Vec<u8> {
    let mut bytes = vec![0u8; 12 + 312 + 8];
    bytes[..12].copy_from_slice(&[1, 17, 0, 5, 0, 0, 0, 0, 0, 0, 0, 1]);
    bytes[268..271].copy_from_slice(b"7-2");
    bytes[312..316].copy_from_slice(&[0x1a, 0x86, 0x55, 0xd3]);
    bytes[318] = 2;
    bytes[323] = 2;
    bytes[324..].copy_from_slice(&[2, 2, 1, 0, 10, 0, 0, 0]);
    bytes
}

/** 在线、离线登记和未知设备必须可区分，且页面看不到硬件序列号。 */
#[test]
fn actual_state_and_share_cycle() {
    let sys = Fake::default();
    sys.state.replace(LOCAL.into());
    let list = dispatch(&sys, "DEVICE_LIST", json!({})).unwrap();
    assert_eq!(list[0]["state"], "available");
    assert_eq!(list[1]["allowed"], true);
    assert_eq!(list[2]["state"], "offline");
    assert_eq!(list[2]["allowed"], false);
    assert!(!list.to_string().contains("board1"));
    assert_eq!(
        dispatch(&sys, "EXPORT_DEVICE", json!({"id":list[2]["id"]}))
            .unwrap_err()
            .code,
        "PERMISSION_DENIED"
    );
    let shared = dispatch(&sys, "EXPORT_DEVICE", json!({"id":list[0]["id"]})).unwrap();
    assert_eq!(shared[0]["state"], "shared");
    let local = dispatch(&sys, "UNEXPORT_DEVICE", json!({"id":shared[0]["id"]})).unwrap();
    assert_eq!(local[0]["state"], "available");
    assert_eq!(
        *sys.calls.borrow(),
        ["bind --busid 7-2", "unbind --busid 7-2"]
    );
}

/** 即便 BUSID 一样，设备换过或状态未回读成功都不能报告写入成功。 */
#[test]
fn unplug_and_inconclusive_write() {
    let sys = Fake {
        no_change: true,
        ..Fake::default()
    };
    sys.state.replace(LOCAL.into());
    let list = dispatch(&sys, "DEVICE_LIST", json!({})).unwrap();
    let args = json!({"id":list[0]["id"]});
    sys.state.replace(LOCAL.replace("board1", "board2"));
    assert_eq!(
        dispatch(&sys, "EXPORT_DEVICE", args.clone())
            .unwrap_err()
            .code,
        "DEVICE_GONE"
    );
    assert!(sys.calls.borrow().is_empty());
    sys.state.replace(LOCAL.into());
    assert_eq!(
        dispatch(&sys, "EXPORT_DEVICE", args).unwrap_err().code,
        "TRANSFER_FAILED"
    );
    assert_eq!(sys.calls.borrow().len(), 1);
}

/** 必须复核远程地址、总线和端口，禁止 Windows 断开所有端口。 */
#[test]
fn import_and_exact_release() {
    let sys = Fake::default();
    let host = "192.168.88.21";
    let remote = dispatch(&sys, "REMOTE_LIST", json!({"host":host})).unwrap();
    assert_eq!(remote[0]["vidPid"], "1a86:55d3");
    let ports = dispatch(&sys, "CLAIM", json!({"host":host,"id":remote[0]["id"]})).unwrap();
    assert_eq!(ports[0]["port"], 1);
    for (port, busid) in [(0, "7-2"), (1, "7-3")] {
        assert!(dispatch(
            &sys,
            "RELEASE",
            json!({"host":host,"busid":busid,"port":port})
        )
        .is_err());
    }
    assert_eq!(
        dispatch(&sys, "RELEASE", json!({"host":host,"busid":"7-2","port":1})).unwrap(),
        json!([])
    );
    assert_eq!(
        *sys.calls.borrow(),
        ["attach -r 192.168.88.21 -b 7-2", "detach -p 1"]
    );
    sys.tracker.tick(&sys);
    assert_eq!(
        dispatch(&sys, "RECOVERY_LIST", json!({})).unwrap(),
        json!([])
    );
}

/** 端口查询失败、设备更换、失联与恢复均不应触发第二次写操作。 */
#[test]
fn recovery_requires_confirmation() {
    let mut sys = Fake::default();
    let host = "192.168.88.21";
    let remote = dispatch(&sys, "REMOTE_LIST", json!({"host":host})).unwrap();
    dispatch(&sys, "CLAIM", json!({"host":host,"id":remote[0]["id"]})).unwrap();
    let snapshot = |sys: &Fake| {
        sys.tracker.tick(sys);
        dispatch(sys, "RECOVERY_LIST", json!({})).unwrap()
    };
    assert_eq!(snapshot(&sys), json!([]));
    sys.ports.replace("Port bad: invalid".into());
    assert_eq!(snapshot(&sys), json!([]));
    sys.ports.replace(String::new());
    sys.remote = Some(vec![]);
    assert_eq!(snapshot(&sys)[0]["state"], "offline");
    sys.remote = Some(vec![1, 17, 0, 5, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert_eq!(snapshot(&sys)[0]["state"], "missing");
    let mut changed = response();
    changed[312] ^= 1;
    sys.remote = Some(changed);
    assert_eq!(snapshot(&sys)[0]["state"], "changed");
    sys.remote = None;
    assert_eq!(snapshot(&sys)[0]["state"], "ready");
    assert_eq!(
        dispatch(
            &sys,
            "DISMISS_RECOVERY",
            json!({"host":host,"busid":"7-2","port":1})
        )
        .unwrap(),
        json!([])
    );
    assert_eq!(snapshot(&sys), json!([]));
    assert_eq!(*sys.calls.borrow(), ["attach -r 192.168.88.21 -b 7-2"]);
}

/** 后台轮流复查两个来源时，显示行不能因为复查顺序而交换位置。 */
#[test]
fn stable_recovery_order() {
    let sys = Fake::default();
    for port in [1, 2] {
        let host = Ipv4Addr::new(192, 168, 88, port);
        let d = sys.discover(host).unwrap().remove(0);
        sys.tracker.watch(host, &d, u16::from(port));
    }
    for _ in 0..3 {
        sys.tracker.tick(&sys);
        let state = dispatch(&sys, "RECOVERY_LIST", json!({})).unwrap();
        assert_eq!(state[0]["port"], 1);
        assert_eq!(state[1]["port"], 2);
    }
}

/** 驱动诊断须逐项查询运行状态，登记项不等价于正在运行。 */
#[cfg(windows)]
#[test]
fn windows_driver_status() {
    let report = dispatch(&Fake::default(), "DIAGNOSE", json!({})).unwrap();
    for id in ["usbipd", "VBoxUSBMon", "usbip2_ude", "usbip2_filter"] {
        assert!(report
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["id"] == id || r["detail"].as_str().unwrap().contains(id)));
    }
}

/** 网关拒绝任意命令、错误参数、异常报文和非私网地址。 */
#[test]
fn reject_unsafe_inputs() {
    let sys = Fake::default();
    for host in ["127.0.0.1", "8.8.8.8", "--help", "192.168.88.21;cmd", "::1"] {
        assert_eq!(
            dispatch(&sys, "REMOTE_LIST", json!({"host":host}))
                .unwrap_err()
                .code,
            "INVALID_ARGUMENT"
        );
    }
    assert_eq!(
        dispatch(&sys, "RUN", json!({})).unwrap_err().code,
        "UNSUPPORTED"
    );
    assert_eq!(
        dispatch(&sys, "DEVICE_LIST", json!({"force":true}))
            .unwrap_err()
            .code,
        "INVALID_ARGUMENT"
    );
    let mut msg = response();
    let host = Ipv4Addr::new(192, 168, 88, 21);
    assert!(decode_list(host, &msg[..msg.len() - 1]).is_err());
    msg[2] = 128;
    assert!(decode_list(host, msg.as_slice()).is_err());
    assert!(sys.calls.borrow().is_empty());
}

/** 不同主机可能共享完全相同的 USB 描述。旧选择不能转给另一台主机。 */
#[test]
fn remote_identity_includes_address() {
    let sys = Fake::default();
    let first = dispatch(&sys, "REMOTE_LIST", json!({"host":"192.168.88.42"})).unwrap();
    let second = dispatch(&sys, "REMOTE_LIST", json!({"host":"192.168.88.21"})).unwrap();
    assert_ne!(first[0]["id"], second[0]["id"]);
    let wrong = json!({"host":"192.168.88.21","id":first[0]["id"]});
    assert_eq!(
        dispatch(&sys, "CLAIM", wrong).unwrap_err().code,
        "DEVICE_GONE"
    );
    assert!(sys.calls.borrow().is_empty());
}

/** 格式失配时不得报告撤销成功。离线登记只允许按本机 GUID 精确撤销。 */
#[test]
fn offline_requires_valid_registration() {
    let sys = Fake::default();
    sys.state.replace(LOCAL.replace("deadbeef", "bad"));
    assert!(dispatch(&sys, "DEVICE_LIST", json!({})).is_err());
    sys.state.replace(LOCAL.into());
    let list = dispatch(&sys, "DEVICE_LIST", json!({})).unwrap();
    assert!(!list.to_string().contains("deadbeef"));
    let removed = dispatch(&sys, "UNEXPORT_DEVICE", json!({"id":list[2]["id"]})).unwrap();
    assert_eq!(removed.as_array().unwrap().len(), 2);
    assert_eq!(
        *sys.calls.borrow(),
        ["unbind --guid deadbeef-1234-1234-1234-123456789abc"]
    );
}

/** 占用、强制驱动、不能确认归属的导入端口仍然不允许操作。 */
#[test]
fn do_not_disturb_busy_or_ambiguous_devices() {
    let sys = Fake::default();
    for flag in [r#""ClientIPAddress":"192.168.0.1""#, r#""IsForced":true"#] {
        sys.state
            .replace(LOCAL.replace(r#""PersistedGuid":null"#, flag));
        let list = dispatch(&sys, "DEVICE_LIST", json!({})).unwrap();
        for op in ["EXPORT_DEVICE", "UNEXPORT_DEVICE"] {
            assert!(dispatch(&sys, op, json!({"id":list[0]["id"]})).is_err());
        }
    }
    sys.ports.replace(
        "Port 01: device in use\n1-1 -> unknown host, remote port and remote busid".into(),
    );
    assert!(dispatch(&sys, "PORT_LIST", json!({})).is_err());
    assert!(sys.calls.borrow().is_empty());
}

/** 未完成绑定和驱动异常的设备必须局部隔离，不能将其误判成已释放。 */
#[test]
fn linux_driver_transition_is_read_only() {
    let usb = std::path::Path::new("/drivers/usb");
    let usbip = std::path::Path::new("/drivers/usbip-host");
    for (driver, status, expected) in [
        (None, "", "unavailable"),
        (Some(usbip), "3", "unavailable"),
        (Some(usbip), "1", "shared"),
        (Some(usbip), "2", "attached"),
        (Some(usb), "", "available"),
    ] {
        assert_eq!(inventory::linux_state(driver, status), expected);
    }
}

/** Linux 的端口 0 合法。初始化时应重读端口，不把不完整的快照当成断开成功。 */
#[test]
fn retry_initializing_port_then_confirm() {
    let sys = Fake {
        linux: true,
        ..Fake::default()
    };
    let mut reads = 0;
    let snap = verify(
        || {
            reads += 1;
            sys.ports.replace(if reads == 1 {
                "Port 00: <Port Initializing>".into()
            } else {
                "Port 00: <Port in Use>\n1-1 -> usbip://192.168.88.21:3240/7-2".into()
            });
            ports(&sys)
        },
        |items| !items.is_empty(),
    )
    .unwrap();
    assert_eq!(snap[0]["port"], 0);
    assert_eq!(reads, 2);
    assert!(sys.calls.borrow().is_empty());
}

/** 外部软件建立的连接只可查看，不得妨碍其他有效端口或被本应用释放。 */
#[test]
fn isolate_external_port() {
    let sys = Fake::default();
    sys.ports.replace(format!(
        "{PORT}\nPort 02: device in use\n -> usbip://lab.local:9999/8-2"
    ));
    let list = dispatch(&sys, "PORT_LIST", json!({})).unwrap();
    assert_eq!(list[0]["host"], "192.168.88.21");
    assert_eq!(list[1]["port"], 2);
    assert!(list[1]["host"].is_null());
    assert!(dispatch(
        &sys,
        "RELEASE",
        json!({"host":"192.168.88.21","busid":"8-2","port":2})
    )
    .is_err());
    assert!(sys.calls.borrow().is_empty());
}

/** 复现两只同型号手柄和输入、蓝牙设备。任意新型号都可以单独共享和撤销。 */
#[test]
fn share_by_instance_across_usb_models() {
    let sys = Fake::default();
    let devices = [
        ("7-3", "045E&PID_028E"),
        ("7-4", "045E&PID_028E"),
        ("1-4", "1EA7&PID_0064"),
        ("1-3", "2717&PID_5010"),
        ("2-3", "8087&PID_0029"),
        ("2-2", "8087&PID_1024"),
        ("4-1.3", "ABCD&PID_FFFF"),
    ]
    .map(|(bus, product)| json!({"BusId":bus,"InstanceId":format!(r"USB\VID_{product}\unit")}));
    sys.state.replace(json!({"Devices":devices}).to_string());
    let list = dispatch(&sys, "DEVICE_LIST", json!({})).unwrap();
    assert_ne!(list[0]["id"], list[1]["id"]);
    for (index, item) in list.as_array().unwrap().iter().enumerate() {
        assert_eq!(item["allowed"], true, "{}", item["vidPid"]);
        let args = json!({"id":item["id"]});
        let shared = dispatch(&sys, "EXPORT_DEVICE", args.clone()).unwrap();
        assert_eq!(shared[index]["state"], "shared");
        assert_eq!(
            shared
                .as_array()
                .unwrap()
                .iter()
                .filter(|d| d["state"] == "shared")
                .count(),
            1
        );
        assert_eq!(dispatch(&sys, "UNEXPORT_DEVICE", args).unwrap(), list);
    }
    assert_eq!(sys.calls.borrow().len(), 2 * devices.len());
}

/** 设备类、接口类、IAD 和厂商扩展只描述用途。声明但缺失的接口仍算损坏。 */
#[test]
fn remote_types_do_not_restrict_import() {
    let host = Ipv4Addr::new(192, 168, 88, 21);
    for class in 0..=u8::MAX {
        let mut packet = response();
        packet[312..316].copy_from_slice(&[0xab, 0xcd, 0x12, 0x34]);
        packet[318] = class;
        packet[324] = class;
        packet[328] = 3;
        assert!(
            decode_list(host, packet.as_slice()).unwrap()[0].allowed,
            "class {class}"
        );
        assert!(decode_list(host, &packet[..packet.len() - 1]).is_err());
    }
}

/** 从远端发现到接入和断开走完整分发器，复合设备不能只按第一个接口判定。 */
#[test]
fn import_mixed_hid_storage_and_vendor_interfaces() {
    let mut packet = response();
    packet[312..316].copy_from_slice(&[0x12, 0x34, 0xab, 0xcd]);
    packet[318..321].copy_from_slice(&[0xef, 2, 1]);
    packet[324] = 3;
    packet[328] = 8;
    packet[323] = 3;
    packet.extend([0xff, 0, 0, 0]);
    let sys = Fake {
        remote: Some(packet),
        ..Fake::default()
    };
    let host = "192.168.88.21";
    let device = &dispatch(&sys, "REMOTE_LIST", json!({"host":host})).unwrap()[0];
    assert_eq!(device["allowed"], true);
    assert!(device["name"].as_str().unwrap().contains("复合"));
    let args = json!({"host":host,"id":device["id"]});
    dispatch(&sys, "CLAIM", args.clone()).unwrap();
    assert_eq!(
        dispatch(&sys, "CLAIM", args).unwrap_err().code,
        "ALREADY_CLAIMED"
    );
    dispatch(&sys, "RELEASE", json!({"host":host,"busid":"7-2","port":1})).unwrap();
    assert_eq!(
        *sys.calls.borrow(),
        ["attach -r 192.168.88.21 -b 7-2", "detach -p 1"]
    );
}

/** 同型号远端手柄靠总线区分。重复总线或确认时末尾接口变化均不得执行接入。 */
#[test]
fn remote_twins_require_distinct_bus_and_unchanged_interfaces() {
    let mut packet = response();
    packet[270] = b'3';
    packet[312..316].copy_from_slice(&[0x04, 0x5e, 0x02, 0x8e]);
    packet[318] = 0xff;
    packet[324..].copy_from_slice(&[0xff, 0x5d, 1, 0, 0xff, 0x5d, 3, 0]);
    packet[11] = 2;
    let second = packet.len();
    packet.extend_from_within(12..);
    let host = Ipv4Addr::new(192, 168, 88, 21);
    assert!(decode_list(host, packet.as_slice()).is_err());
    packet[second + 258] = b'4';
    let devices = decode_list(host, packet.as_slice()).unwrap();
    assert_eq!(devices.len(), 2);
    assert_eq!(devices[0].busid, "7-3");
    assert_eq!(devices[1].busid, "7-4");
    assert_ne!(devices[0].id, devices[1].id);
    assert!(devices.iter().all(|d| d.allowed));
    packet[second + 316] = 3;
    let sys = Fake {
        remote: Some(packet),
        ..Fake::default()
    };
    let args = json!({"host":host,"id":devices[1].id});
    assert_eq!(
        dispatch(&sys, "CLAIM", args).unwrap_err().code,
        "DEVICE_GONE"
    );
    assert!(sys.calls.borrow().is_empty());
}

/** 去掉型号限制后，异常实例或接口信息仍然不能触发系统命令。 */
#[test]
fn incomplete_identity_is_read_only() {
    let sys = Fake::default();
    for bad in [
        "",
        "not-usb",
        r"USB\\VID_ABCD&PID_1234",
        r"USB\\VID_XXXX&PID_1234\\x",
    ] {
        sys.state
            .replace(LOCAL.replace(r"USB\\VID_1A86&PID_55D3\\board1", bad));
        let item = &dispatch(&sys, "DEVICE_LIST", json!({})).unwrap()[0];
        assert_eq!(item["allowed"], false);
        assert_eq!(
            dispatch(&sys, "EXPORT_DEVICE", json!({"id":item["id"]}))
                .unwrap_err()
                .code,
            "PERMISSION_DENIED"
        );
    }
    let mut empty = response();
    empty[323] = 0;
    assert!(!decode_list(Ipv4Addr::new(192, 168, 88, 21), &empty[..324]).unwrap()[0].allowed);
    assert!(sys.calls.borrow().is_empty());
}

/** 自动化只允许引用已知收藏，禁止脚本追加地址、设备身份、授权或路径。 */
#[test]
fn automation_contract_ipc() {
    let key = "ac".repeat(32);
    let prefs =
        json!({"key":key,"onStartup":true,"onOnline":false,"autoRecover":true,"allowRelay":false});
    for (cmd, payload) in [
        ("FAVORITE_AUTOMATION", prefs.clone()),
        ("CANCEL_AUTOMATION", json!({"key":key})),
        ("RELAY_TEST", json!({})),
    ] {
        assert!(parse(cmd, payload).is_ok(), "{cmd}");
    }
    for field in ["host", "peer", "id", "policy", "path"] {
        let mut bad = prefs.clone();
        bad[field] = json!("x");
        assert!(parse("FAVORITE_AUTOMATION", bad).is_err());
    }
    assert!(parse("FAVORITE_AUTOMATION", json!({"key":key})).is_err());
    assert!(parse("CANCEL_AUTOMATION", json!({"key":"all"})).is_err());
    assert!(parse("RELAY_TEST", json!({"endpoint":"local"})).is_err());
}

/** 0.7 桌面契约。中继只接受固定配置，虚拟标识仅在受信设备流程使用。 */
#[test]
fn relay_contract_ipc() {
    let key = "a3".repeat(32);
    for (cmd, payload) in [
        ("RELAY_STATUS", json!({})),
        (
            "RELAY_CONFIGURE",
            json!({"endpoint":"relay.example.org:43242","key":key}),
        ),
        ("RELAY_DISABLE", json!({})),
        ("RELAY_INVITE", json!({})),
        ("RELAY_CANCEL", json!({})),
        (
            "RELAY_JOIN",
            json!({"invite":format!("LU7-{key}-{}","ab".repeat(16))}),
        ),
        ("PEER_PROBE", json!({"peer":key})),
        (
            "PEER_UPDATE",
            json!({"peer":key,"alias":"实验室","favorite":true}),
        ),
        ("REMOTE_LIST", json!({"host":"240.1.2.3"})),
        ("CLAIM", json!({"host":"240.1.2.3","id":key})),
        (
            "CHECK_APPROVAL",
            json!({"host":"240.1.2.3","id":key,"ticket":key}),
        ),
    ] {
        assert!(parse(cmd, payload).is_ok(), "{cmd}");
    }
    for (cmd, payload) in [
        (
            "RELAY_CONFIGURE",
            json!({"endpoint":"user@site:1","key":key}),
        ),
        ("RELAY_CONFIGURE", json!({"endpoint":"site:0","key":key})),
        (
            "RELAY_CONFIGURE",
            json!({"endpoint":"site:43242","key":"weak"}),
        ),
        ("RELAY_JOIN", json!({"invite":"123456"})),
        ("RELAY_INVITE", json!({"ttl":9999})),
        (
            "PEER_UPDATE",
            json!({"peer":key,"alias":"x\n","favorite":true}),
        ),
        ("DIAGNOSE", json!({"host":"240.1.2.3"})),
        ("PAIR_REQUEST", json!({"host":"240.1.2.3"})),
        ("REMOTE_LIST", json!({"host":"8.8.8.8"})),
    ] {
        assert!(parse(cmd, payload).is_err(), "{cmd}");
    }
}
