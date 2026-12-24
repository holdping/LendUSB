/*
 * PortBridge 桌面端二进制入口
 * Windows 发布构建自动隐藏额外控制台窗口，所有逻辑收敛在 portbridge_lib 中。
 */
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    portbridge_lib::run();
}
