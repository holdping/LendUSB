/*!
 * 用实际桌面可执行文件验证匿名管道、帧边界和错误响应。
 * 无需管理员权限、已安装的驱动或 USB 硬件，测试不发送任何设备变更请求。
 */
use serde_json::Value;
use std::io::Write;
use std::process::{Command, Stdio};

/** 每个请求使用独立子进程。关闭输入后应收到唯一一份 JSON 响应，不能混有日志。 */
fn exchange(input: &[u8]) -> Value {
    let mut child = Command::new(env!("CARGO_BIN_EXE_portbridge"))
        .arg("--usbbridge-agent")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    serde_json::from_slice(&out.stdout).unwrap()
}

/** 只读握手证明启动的是实际 Agent，工具可用性由目标环境决定。 */
#[test]
fn handshake() {
    let status = exchange(br#"{"command":"STATUS","payload":{}}"#);
    let data = &status["Ok"];
    assert_eq!(data["endpoint"], "stdio://usbbridge-agent");
    assert_eq!(data["protocolVersion"], 1);
    assert_eq!(data["appVersion"], env!("CARGO_PKG_VERSION"));
    for manifest in [
        include_str!("../../package.json"),
        include_str!("../tauri.conf.json"),
    ] {
        let manifest: Value = serde_json::from_str(manifest).unwrap();
        assert_eq!(manifest["version"], data["appVersion"]);
    }
    assert_eq!(data["connected"], true);
    assert!(data["addresses"].is_array());
    assert!(data["hostTool"].is_boolean() && data["clientTool"].is_boolean());
}

/** 常驻入口须复用同一进程，独立处理坏请求，关闭输入后结束且无额外输出。 */
#[test]
fn resident_frames() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_portbridge"))
        .arg("--usbbridge-agent-resident")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(b"{\"command\":\"STATUS\",\"payload\":{}}\n{}\n{\"command\":\"RECOVERY_LIST\",\"payload\":{}}\n").unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    let values: Vec<Value> = String::from_utf8(out.stdout)
        .unwrap()
        .lines()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect();
    assert_eq!(values.len(), 3);
    assert_eq!(values[0]["Ok"]["resident"], true);
    assert_eq!(values[1]["Err"]["code"], "INVALID_ARGUMENT");
    assert_eq!(values[2]["Ok"], serde_json::json!([]));
}

/** 一次只能发一帧，错误也要保留可关联的结构化诊断编号。 */
#[test]
fn reject_unknown_multiple_and_oversize_frames() {
    for (frame, code) in [
        (&br#"{"command":"RUN","payload":{}}"#[..], "UNSUPPORTED"),
        (
            &br#"{"command":"STATUS","payload":{}}{}"#[..],
            "INVALID_ARGUMENT",
        ),
        (&vec![b'x'; (1 << 20) + 1][..], "RESOURCE_EXHAUSTED"),
    ] {
        let result = exchange(frame);
        assert_eq!(result["Err"]["code"], code);
        assert!(result["Err"]["detailId"].is_string());
    }
}
