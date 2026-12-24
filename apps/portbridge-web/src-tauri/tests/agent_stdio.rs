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
    assert_eq!(data["connected"], true);
    assert!(data["addresses"].is_array());
    assert!(data["hostTool"].is_boolean() && data["clientTool"].is_boolean());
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
