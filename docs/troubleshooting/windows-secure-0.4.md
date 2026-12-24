---
title: PortBridge 0.4.0 双机安全共享联调
tags: [PortBridge, Windows, USB-IP, 验收]
project: USB-IP
category: troubleshooting
created: 2026-12-25
updated: 2026-12-25
source_repo: USB-IP
---

# 两台 Windows 电脑联调

本轮由 A 机共享，B 机接入。下文使用示例地址，请按实际环境替换 IP 和接口编号。首先用 ESP32-S3 串口验证双向操作，随后用 Xbox 手柄验证控制输入。不要使用当前唯一的键盘、鼠标、网卡或仍有写入的存储设备。

## 升级与验证

1. 在 B 的旧版 PortBridge 断开设备，在 A 停止旧版共享。两边从托盘退出。使用同一个 0.4.0 安装包，A 勾选共享，B 勾选接入。若两边都要共享，两项均勾选。安装包尚未签名，先核对 [构建脚本](../../packaging/windows/Build.ps1) 生成的 SHA-256。
2. 两边打开程序，核对版本号。A 打开「安全管理」，确认监听与端口隔离均就绪。若隔离未就绪，按 [[windows-secure-install]] 处理。不要尝试关闭防火墙或放行 3240。旧版与 WSL 直连可能受影响，卸载后阻断规则仍然保留。
3. 从 B 只检查 A 的两个指定端口。预期安全监听为 True，原生直连为 False。两个均为 False 不能证明隔离生效。

```powershell
$server = '192.168.88.21'
Test-NetConnection -ComputerName $server -Port 43241 -InformationLevel Quiet
Test-NetConnection -ComputerName $server -Port 3240 -InformationLevel Quiet
```

4. A 共享单个设备。B 首次只能申请配对，不能直接取设备列表。A 核对 B 地址后同意，B 在两分钟内输入六位码。失败三次需重新申请。为重新生成配对码，先核实当前来源，旧码不可继续使用。
5. B 选择设备接入。A 在「安全管理」批准「仅本次」，B 在 60 秒内再次手动接入。A 应能看到使用电脑，B 应显示原始 A 地址和接口。在系统设备管理器核对实际设备。验收时对受控测试流量抓包，确认网络侧无原生设备载荷或明文测试字符串。不保存配对码、证书、USB 载荷或设备序列号到仓库。
6. ESP32-S3 使用 115200 8N1。先核对 COM 口并读取已有输出。之前的自定义固件对 help 没有通用回显，成功写入和零字节返回不能证明双向通信。需要具备已知响应的固件或专用串口回环才能验收双向收发。本步骤不要求重启或烧录。
7. 用完后在 B 断开，再次申请应重新要求批准。选择「始终允许」后分别退出并重启应用，核对长期授权可用，临时授权消失。A 在安全管理中断开或撤销，B 的会话应结束，撤销后不能继续读取设备列表。再验证暂停、恢复、网络中断以及登录启动后不打开窗口时的可达性。
8. 串口验证完成后换用手柄。在 B 运行 `joy.cpl` 检查轴和按键，支持震动的应用另试震动。结束后 B 断开、A 停止共享并复查设备回到本机。暂停不会取消系统绑定。

| 验收项目 | 本轮结果 |
|---|---|
| Windows 本机 usbip-win2 0.9.8.1 自定义端口 | 只读 list 收到正确 DEVLIST，未调用实机 attach |
| 配对、错误码、持久化、双向 TLS、导入和撤销 | 本机测试通过，使用临时身份、独立环回端口与模拟 USB 端点 |
| 安装器与防火墙 | 四种选项、中文含空格目录、隔离策略模拟通过，未修改本机规则 |
| 实际管理员安装、标准用户读取有效策略、双机直连阻断和抓包 | 待实机验证 |
| ESP32-S3 与 Xbox 手柄 | 待通过新版加密链路实机验证 |

## 已解决的故障

### 托盘登录后首个连接不可用

Windows 隐藏启动后，页面轮询因 document.hidden 暂停。仅依赖页面调用 SECURITY_STATUS 会漏掉启动监听，异步绑定也可能让第一次快照误报。仅在前台打开界面测试无法覆盖此路径。现在由桌面 setup 在处理窗口前主动调度常驻进程，服务在第一个快照前尝试监听和隔离检查。

### 重新生成失败、旧连接清理或重复接入误消耗许可

首次打开码会移除待处理请求，按原请求再次查找会返回 DEVICE_GONE。现按来源与有效期限允许同一地址更新，快照只给出 codeHost。一次授权在主动导入前会消费，先检查本机端口以避免对已经接入的设备消耗许可。异步连接清理还需比对会话序号，撤销使用独立停止信号。错误复现曾出现 `assertion failed: other.try_recv().is_ok()` 和 `assertion failed: open(&mut s, b).is_err()`。

### 防回归检查

在 apps/portbridge-web/src-tauri 运行以下测试。第一组包含真实 TCP 和 TLS，第二组验证临时目录中的身份与进程互斥，第三组验证单帧拒绝路径。另在桌面目录运行 `node tests/desktop-live.cjs` 核对失败提示和事件顺序，需已构建前端及安装 Playwright。

```powershell
cargo test --offline --lib agent::secure::tests
cargo test --offline --lib agent::identity::tests
cargo test --offline --test secure_desktop
```

实机放行前须单独验证隐藏登录及两端系统驱动。菜单按钮、绿色提示或端口可达均不足以认定 USB 数据传输正常。接口和安全边界见 [[desktop-0.4]]。
