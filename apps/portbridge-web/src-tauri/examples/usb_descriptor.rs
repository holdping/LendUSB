/*!
 * 用户态 SDK 示例。只给地址时枚举，明确给出设备标识才申请接入并读取标准描述符。
 * 不设置配置、不切换接口、不执行自定义控制命令。
 */
use portbridge_lib::sdk::Client;

/** 同步调用须在普通线程执行。错误不输出底层本地路径或证书。 */
fn main() -> Result<(), String> {
    let mut args = std::env::args().skip(1);
    let usage = "usb_descriptor <私网IPv4> [设备标识]";
    let host = args.next().ok_or(usage)?.parse().map_err(|_| usage)?;
    let id = args.next();
    if args.next().is_some() {
        return Err(usage.into());
    }
    let explain = |e: portbridge_lib::IpcErrorPayload| format!("{} {}", e.code, e.message);
    let client = Client::new().map_err(explain)?;
    if let Some(id) = id {
        let mut session = client.open(host, &id).map_err(explain)?;
        let data = session.descriptor().map_err(explain)?;
        session.close().map_err(explain)?;
        println!("设备描述符 {data:02x?}");
    } else {
        for d in client.list(host).map_err(explain)? {
            println!("{} {} {} {}", d.busid, d.vid_pid, d.name, d.id);
        }
    }
    Ok(())
}
