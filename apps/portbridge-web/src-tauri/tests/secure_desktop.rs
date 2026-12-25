/*!
 * 0.4 系列的黑盒验收。走真实单帧入口，错误输入必须在网络、持久化和驱动调用之前停止。
 */
use serde_json::{json, Value};
use std::io::Write;
use std::process::{Command, Stdio};

/** 子进程退出码与结构化结果分别断言，避免将崩溃当作安全拒绝。 */
fn call(command: &str, payload: Value) -> Value {
    let mut child = Command::new(env!("CARGO_BIN_EXE_portbridge"))
        .arg("--usbbridge-agent")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let frame = json!({"command":command,"payload":payload});
    child
        .stdin
        .take()
        .unwrap()
        .write_all(frame.to_string().as_bytes())
        .unwrap();
    let result = child.wait_with_output().unwrap();
    assert!(result.status.success());
    serde_json::from_slice(&result.stdout).unwrap()
}

/** 所有平台显式协商能力，禁止借单帧命令传入任意特权程序或跳过桌面确认。 */
#[test]
fn platform_contract_v6() {
    let status = call("STATUS", json!({}));
    let s = &status["Ok"];
    assert_eq!(s["secureAgent"], true);
    assert_eq!(s["sdkOnly"], cfg!(target_os = "macos"));
    assert_eq!(s["arch"], std::env::consts::ARCH);
    assert!(s["osVersion"].is_string());
    assert!(s["roleSetup"].is_boolean());
    for payload in [
        json!({"share":false,"connect":false}),
        json!({"share":true,"connect":false,"path":"/tmp"}),
        json!({"share":true}),
    ] {
        assert_eq!(
            call("CONFIGURE_ROLES", payload)["Err"]["code"],
            "INVALID_ARGUMENT"
        );
    }
    assert!(call("CONFIGURE_ROLES", json!({"share":true,"connect":true}))["Err"].is_object());
}

/** 配对码必须是六位 ASCII 数字，授权只能引用 Agent 已知身份，不能指定驱动命令。 */
#[test]
fn reject_invalid_security_requests() {
    for (command, input) in [
        (
            "PAIR_CONNECT",
            json!({"host":"192.168.1.2","code":"12a456"}),
        ),
        ("PAIR_REQUEST", json!({"host":"127.0.0.1"})),
        ("PAIR_OPEN", json!({"host":"8.8.8.8"})),
        ("SECURITY_STATUS", json!({"debug":true})),
        (
            "SET_POLICY",
            json!({"peer":"abc","id":"*","policy":"always"}),
        ),
        ("REVOKE_PEER", json!({"peer":"192.168.1.2"})),
        ("PAUSE_SHARING", json!({"paused":true,"force":true})),
    ] {
        assert_eq!(
            call(command, input)["Err"]["code"],
            "INVALID_ARGUMENT",
            "{command}"
        );
    }
}

/** 独立单帧进程没有可持续的加密隧道，不能退回原生明文连接。 */
#[test]
fn windows_single_frame_cannot_bypass_resident() {
    /* 即使字段全部有效，也禁止绕过常驻 Agent 直接查询、取消或续接。 */
    /* 收藏与统计必须在持有本机用户锁的常驻进程执行，拒绝自由路径或伪造来源。 */
    for (cmd, args) in [
        ("DEVICE_CENTER", json!({})),
        (
            "FAVORITE_SET",
            json!({"key":"a".repeat(64),"enabled":true,"autoRecover":false}),
        ),
        ("FAVORITE_RESOLVE", json!({"key":"a".repeat(64)})),
        ("EXPORT_DIAGNOSTICS", json!({})),
    ] {
        assert_eq!(
            call(cmd, args)["Err"]["code"],
            "SECURITY_UNAVAILABLE",
            "{cmd}"
        );
        assert_eq!(
            call(cmd, json!({"path":"C:/report"}))["Err"]["code"],
            "INVALID_ARGUMENT"
        );
    }
    for cmd in ["CHECK_APPROVAL", "CANCEL_CLAIM", "RESUME_CLAIM"] {
        let args = json!({"host":"192.168.88.21","id":"a".repeat(64),"ticket":"b".repeat(64)});
        assert_eq!(
            call(cmd, args)["Err"]["code"],
            "SECURITY_UNAVAILABLE",
            "{cmd}"
        );
    }
    for cmd in ["SECURITY_STATUS", "REMOTE_LIST"] {
        let args = if cmd == "REMOTE_LIST" {
            json!({"host":"192.0.2.1"})
        } else {
            json!({})
        };
        let result = call(cmd, args);
        let expected = if cmd == "REMOTE_LIST" {
            "INVALID_ARGUMENT"
        } else {
            "SECURITY_UNAVAILABLE"
        };
        assert_eq!(result["Err"]["code"], expected);
    }
}
