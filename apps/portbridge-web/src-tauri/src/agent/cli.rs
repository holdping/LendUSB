/*!
 * 无桌面管理入口。命令按固定语法匹配，设备别名和 CLI 参数不得作为驱动参数。
 * 只通过本机服务读写状态，避免一次性进程初始化另一套身份。
 */
use super::{
    fail, inventory, security,
    service::{self, invalid, rpc},
    Result,
};
use serde_json::{json, Value};
use std::{io::Read, net::Ipv4Addr};

const HELP: &str = "lendusb [--json] <command>
  update-key | status | devices [HOST] | ports | discover | doctor [HOST] | logs
  share BUSID | unshare BUSID | connect HOST BUSID | disconnect PORT
  service status|install|remove|start|stop|restart | serve (Linux)
  unattended list | unattended on BUSID | unattended off RULE_ID
  security | pair request|open|accept HOST | policy PEER DEVICE_ID ask|once|always|deny
  revoke PEER | pause | resume | backup | restore
pair accept 从标准输入读取配对码，restore 从标准输入读取备份。";

/** CLI 仅允许直连私网地址，保留地址段不构成可路由目标。 */
fn host(value: &str) -> Result<Ipv4Addr> {
    value
        .parse::<Ipv4Addr>()
        .ok()
        .filter(Ipv4Addr::is_private)
        .ok_or_else(invalid)
}

/** 列表必须恰好命中一个目标；设备随后由 Agent 再次核对。 */
fn select<'a>(list: &'a Value, field: &str, value: Value) -> Result<&'a Value> {
    let mut iter = list
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .filter(|item| item[field] == value);
    iter.next()
        .filter(|_| iter.next().is_none())
        .ok_or_else(|| fail("DEVICE_GONE", "目标缺失或不唯一，请重新列出设备。"))
}

/** 申请待批准时只查询本次票据，经对方批准才继续一次。 */
fn connect(ip: Ipv4Addr, bus: &str) -> Result<Value> {
    let devices = rpc("REMOTE_LIST", json!({"host":ip}))?;
    let id = &select(&devices, "busid", json!(bus))?["id"];
    let result = rpc("CLAIM", json!({"host":ip,"id":id}))?;
    let Some(ticket) = result.get("ticket") else {
        return Ok(result);
    };
    let payload = json!({"host":ip,"id":id,"ticket":ticket});
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
    while std::time::Instant::now() < deadline {
        std::thread::sleep(std::time::Duration::from_secs(1));
        match rpc("CHECK_APPROVAL", payload.clone())?.as_str() {
            Some("approved") => return rpc("RESUME_CLAIM", payload),
            Some("waiting") => continue,
            _ => break,
        }
    }
    let _ = rpc("CANCEL_CLAIM", payload);
    Err(fail("APPROVAL_REQUIRED", "未获批准，未接入设备。"))
}

/** 导入数据限制为 64 KiB；不在命令参数、进程列表或诊断中保留配对码。 */
fn input() -> Result<String> {
    let mut text = String::new();
    std::io::stdin()
        .take(65537)
        .read_to_string(&mut text)
        .map_err(|_| invalid())?;
    if text.len() > 65536 {
        return Err(invalid());
    }
    Ok(text)
}

/** 固定参数个数与值域，所有系统操作都由对应平台实现。 */
fn execute(args: &[&str]) -> Result<Value> {
    match args {
        [] | ["help" | "--help" | "-h"] => Ok(json!(HELP)),
        ["version" | "--version"] => Ok(json!(env!("CARGO_PKG_VERSION"))),
        /* 仅输出编译期的公开验证材料，始终不从用户环境读取签名私钥。 */
        ["update-key"] => Ok(json!(crate::UPDATE_PUBLIC_KEY)),
        #[cfg(unix)]
        ["serve"] => service::serve(),
        ["service", action] => service::control(action),
        ["status"] => rpc("STATUS", json!({})),
        ["devices"] => rpc("DEVICE_LIST", json!({})),
        ["devices", ip] => rpc("REMOTE_LIST", json!({"host":host(ip)?})),
        ["ports"] => rpc("PORT_LIST", json!({})),
        ["discover"] => rpc("DISCOVER_HOSTS", json!({})),
        ["doctor"] => rpc("DIAGNOSE", json!({})),
        ["doctor", ip] => rpc("DIAGNOSE", json!({"host":host(ip)?})),
        ["logs"] => Ok(rpc("SECURITY_STATUS", json!({}))?["events"].take()),
        ["security"] => rpc("SECURITY_STATUS", json!({})),
        ["pause" | "resume"] => rpc("PAUSE_SHARING", json!({"paused":args[0]=="pause"})),
        ["share" | "unshare", bus] if inventory::valid_busid(bus) => {
            let list = rpc("DEVICE_LIST", json!({}))?;
            let d = select(&list, "busid", json!(bus))?;
            rpc(
                if args[0] == "share" {
                    "EXPORT_DEVICE"
                } else {
                    "UNEXPORT_DEVICE"
                },
                json!({"id":d["id"]}),
            )
        }
        ["connect", ip, bus] if inventory::valid_busid(bus) => connect(host(ip)?, bus),
        ["disconnect", port] if port.bytes().all(|b| b.is_ascii_digit()) => {
            let number = port.parse::<u16>().map_err(|_| invalid())?;
            if cfg!(windows) && number == 0 {
                return Err(invalid());
            }
            let list = rpc("PORT_LIST", json!({}))?;
            let p = select(&list, "port", json!(number))?;
            if !p["host"].is_string() {
                return Err(fail("PERMISSION_DENIED", "该端口不属于当前安全连接。"));
            }
            rpc("RELEASE", p.clone())
        }
        ["unattended", "list"] => rpc("SERVICE_STATUS", json!({})),
        ["unattended", "on", bus] if inventory::valid_busid(bus) => {
            let status = rpc("SERVICE_STATUS", json!({}))?;
            let d = select(&status["candidates"], "busid", json!(bus))?;
            rpc("SET_UNATTENDED", json!({"id":d["id"],"enabled":true}))
        }
        ["unattended", "off", key] if security::digest(key) => {
            rpc("SET_UNATTENDED", json!({"id":key,"enabled":false}))
        }
        ["pair", "request", ip] => rpc("PAIR_REQUEST", json!({"host":host(ip)?})),
        ["pair", "open", ip] => rpc("PAIR_OPEN", json!({"host":host(ip)?})),
        ["pair", "accept", ip] => {
            let ip = host(ip)?;
            let mut code = String::new();
            std::io::BufRead::read_line(&mut std::io::stdin().lock().take(16), &mut code)
                .map_err(|_| invalid())?;
            let code = code.trim();
            if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
                return Err(invalid());
            }
            rpc("PAIR_CONNECT", json!({"host":ip,"code":code}))
        }
        ["policy", peer, id, policy @ ("ask" | "once" | "always" | "deny")]
            if security::digest(peer) && security::digest(id) =>
        {
            rpc("SET_POLICY", json!({"peer":peer,"id":id,"policy":policy}))
        }
        ["revoke", peer] if security::digest(peer) => rpc("REVOKE_PEER", json!({"peer":peer})),
        ["backup"] => rpc("BACKUP", json!({})),
        ["restore"] => {
            let value: Value = serde_json::from_str(&input()?).map_err(|_| invalid())?;
            rpc("RESTORE", value.get("data").cloned().unwrap_or(value))
        }
        _ => Err(invalid()),
    }
}

/** 机器输出只有一行 JSON。错误绝不混入原始系统命令或请求数据。 */
pub(crate) fn main() -> i32 {
    let all = std::env::args().skip(1).collect::<Vec<_>>();
    let args = all
        .iter()
        .map(String::as_str)
        .filter(|v| *v != "--json")
        .collect::<Vec<_>>();
    let machine = args.len() != all.len();
    match execute(&args) {
        Ok(data) => {
            if machine {
                println!("{}", json!({"ok":true,"data":data}))
            } else if let Some(text) = data.as_str() {
                println!("{text}")
            } else {
                println!("{data:#}")
            }
            0
        }
        Err(error) => {
            if machine {
                println!("{}", json!({"ok":false,"error":error}))
            } else {
                eprintln!("{}  {}", error.code, error.message)
            }
            match error.code.as_str() {
                "INVALID_ARGUMENT" => 2,
                "SERVICE_UNAVAILABLE" | "VERSION_MISMATCH" => 3,
                "PERMISSION_DENIED" | "APPROVAL_REQUIRED" | "PAIR_REQUIRED" => 4,
                _ => 1,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    /** 同名总线、伪造远程目标和截短摘要在发送前拒绝。 */
    #[test]
    fn reject_ambiguous_and_unsafe_cli() {
        assert!(select(&json!([{"port":1},{"port":1}]), "port", json!(1)).is_err());
        for args in [
            &["devices", "127.0.0.1"][..],
            &["connect", "240.1.1.1", "1-1"],
            &["revoke", "abcd"],
            &["pair", "request", "localhost"],
        ] {
            assert_eq!(execute(args).unwrap_err().code, "INVALID_ARGUMENT");
        }
    }
}
