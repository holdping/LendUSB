/*!
 * 独立 CLI 不进入图形事件循环。退出码包含用法、服务不可用与驱动失败。
 */
fn main() {
    std::process::exit(portbridge_lib::cli());
}
