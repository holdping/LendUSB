/*!
 * 0.2.0 验收边界。直接启动发布时使用的子进程入口，不启动桌面和硬件写命令。
 */
use serde_json::{json, Value};
use std::io::Write;
use std::process::{Command, Stdio};

/** 将单帧请求写到独立子进程，不使用 shell，不显示系统工具的原始输出。 */
fn request(command: &str, payload: Value) -> Value {
    let mut child = Command::new(env!("CARGO_BIN_EXE_portbridge"))
        .arg("--usbbridge-agent")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let frame = json!({ "command": command, "payload": payload });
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

/** 即使没有驱动或私网，诊断也应逐项提供结果，不能因单项失败丢失整个报告。 */
#[test]
fn local_diagnostics_describe_each_role() {
    let report = request("DIAGNOSE", json!({}));
    let checks = report["Ok"].as_array().expect("缺少诊断报告");
    for id in ["network", "host", "client", "access"] {
        assert!(checks.iter().any(|c| c["id"] == id));
    }
    /* SDK 模式必须明确告知用户不提供系统端口，不能把未做的驱动检查报告为正常。 */
    if cfg!(target_os = "macos") {
        let client = checks.iter().find(|c| c["id"] == "client").unwrap();
        assert_eq!(client["state"], "warn");
        let detail = client["detail"].as_str().unwrap();
        assert!(detail.contains("SDK") && detail.contains("虚拟 USB 端口"));
    }
    for c in checks {
        assert!(matches!(c["state"].as_str(), Some("ok" | "warn" | "error")));
        for field in ["label", "detail"] {
            assert!(!c[field].as_str().unwrap().is_empty());
        }
    }
}

/** 私网之外、任意端口或扩展参数不能触发探测。 */
#[test]
fn reject_untrusted_probe_parameters() {
    for (cmd, payload) in [
        ("DISCOVER_HOSTS", json!({"host":"192.168.88.21"})),
        ("DISCOVER_HOSTS", json!({"port":3240})),
        ("DIAGNOSE", json!({"host":"127.0.0.1"})),
        ("DIAGNOSE", json!({"host":"8.8.8.8"})),
        ("DIAGNOSE", json!({"exec":"bind"})),
    ] {
        assert_eq!(request(cmd, payload)["Err"]["code"], "INVALID_ARGUMENT");
    }
}
