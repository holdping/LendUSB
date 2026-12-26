/*!
 * 0.9.0 外部契约。只调用无副作用的帮助、拒绝路径和状态探针，不接触真实驱动。
 */
use std::process::Command;

/** 通过 Cargo 解析独立工具，与被测桌面一起构建。 */
fn cli(args: &[&str]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_lendusb"))
        .args(args)
        .output()
        .expect("启动命令行")
}

/** 任意主机名、未知系统动作与无符号范围外的端口必须在联络服务前拒绝。 */
#[test]
fn rejects_invalid_cli_before_transport() {
    for args in [
        &["connect", "example.org", "7-2", "--json"][..],
        &["service", "delete", "--json"],
        &["disconnect", "65536", "--json"],
        &["share", "--force", "--json"],
    ] {
        let out = cli(args);
        assert_eq!(out.status.code(), Some(2));
        let reply: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(reply["error"]["code"], "INVALID_ARGUMENT");
    }
}

/** 离线仍可诊断服务，桌面与脚本读取相同字段。 */
#[test]
fn service_status_without_desktop() {
    let out = cli(&["service", "status", "--json"]);
    assert!(out.status.success());
    let reply: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    for key in ["supported", "installed", "running", "managed", "autoStart"] {
        assert!(reply["data"][key].is_boolean(), "{key}");
    }
    assert!(reply["data"]["rules"].is_array());
    assert!(reply["data"]["candidates"].is_array());
}

/** 发布检查通过独立命令核对构建时公钥，不能从进程启动环境临时替换。 */
#[test]
fn reports_compiled_update_key() {
    let out = Command::new(env!("CARGO_BIN_EXE_lendusb"))
        .env("LENDUSB_UPDATE_PUBLIC_KEY", "not-a-key")
        .args(["update-key", "--json"])
        .output()
        .unwrap();
    assert!(out.status.success());
    let reply: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(
        reply["data"],
        serde_json::json!(option_env!("LENDUSB_UPDATE_PUBLIC_KEY"))
    );
}
