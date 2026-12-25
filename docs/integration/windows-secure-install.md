---
title: Windows 安全共享安装与验收
tags: [LendUSB, Windows, USB-IP, 防火墙]
project: LendUSB
category: integration
created: 2026-12-25
updated: 2026-12-26
source_repo: USB-IP
---

# Windows 安全共享安装与验收

**升级前先断开旧连接，停止旧版共享，再从托盘退出 LendUSB（旧版为 PortBridge）。** 在提供 USB 设备的电脑上安装并勾选「共享」（如 0.5.0 及以上）。只使用远端设备的电脑可单独勾选「接入」。两端都使用 0.4.1 或更新版本时，批准即可继续原申请。0.4.2 的审批倒计时只需要更新显示审批的这台电脑。0.5.0 及以上接入端可以手动接入旧版 0.4 共享端。要使用可选的断网恢复，请两端都安装 0.5.0 或更新版本，按[双机验收](../verification/windows-0.5.md)逐台测试。请把两台电脑放在受信的专用或域网络。

> [!warning] 与旧版和 WSL 的兼容性
> 共享安装会阻止来自网络的原生 USB/IP 直连。旧版、WSL 和其他依赖 TCP 3240 的客户端可能无法再连接。原厂服务和原先登记的设备仍会保留。只安装接入端或直接运行便携版不会补上缺失的隔离策略。已有共享也不会因此自动受到保护。

## 安装器执行顺序

```mermaid
flowchart TD
    A["校验应用、声明、隔离脚本和原厂组件配置"] --> B{"只读检查或静默模式"}
    B -->|是| C["记录自检结果并退出，不执行脚本"]
    B -->|否| P["先排查残缺安装，下载或解包并校验所需组件"]
    P -->|通过| D{"选中共享"}
    P -->|失败| Q["停止，不启动原厂安装器"]
    D -->|否| E["继续安装其他所选组件"]
    D -->|是| F["先配置 TCP 3240 入站阻断并核对有效策略"]
    F -->|失败| G["停止安装并保留已有保护"]
    F -->|成功| H["按应用路径配置局域网入口"]
    H --> I["安装或复用 usbipd-win"]
    I --> J["再次核验隔离，测试 127.0.0.1 的 TCP 3240"]
    J -->|失败| G
    J -->|成功| E
```

| 持久规则名 | 入站范围 | 作用 |
| --- | --- | --- |
| `PortBridge.BlockNative.4` | 所有配置文件、程序、网卡、IPv4 与 IPv6 地址 | 阻止网络直连 TCP 3240 |
| `PortBridge.Agent.4` | 域或专用网络的本地子网、当前 `portbridge.exe` | 允许 TCP 43241 配对及加密连接 |
| `PortBridge.Discovery.4` | 同上 | 允许 UDP 43240 发现 |

原厂 usbipd 规则保留。[Windows 防火墙规则优先级](https://learn.microsoft.com/windows/security/operating-system-security/network-security/windows-firewall/rules)规定显式阻断优先于普通允许规则。网络策略由系统管理员管理。安装器不会自动开启防火墙、修改组策略、重置第三方规则或把公共网络切到专用网络。勾选共享后，如果应用目录包含百分号，向导会在选择功能页提示返回更换目录。只安装接入端没有这项限制。

Agent 通过系统 PowerShell 只读核对活动策略、关联过滤器、三类网络、网卡排除项、BFE 与 MpsSvc 服务。出现禁用的配置文件、局部规则、IPsec 入站覆盖例外、读取失败或检查超过 8 秒时，不确认隔离。非私有局域网地址仍受 Agent 自身策略限制。单机规则检查无法证明对端访问路径，也不能替代第三方防火墙、端口代理、VPN 和其他网络路径的独立验收。

## 验收

仓库根目录下运行以下只读测试。第一条用模拟规则验证安装顺序与错误分支。第二条要求已构建 0.4 安装包及管理员权限，验证安装包中的脚本摘要和静默预检。

```powershell
powershell.exe -NoProfile -File packaging/windows/Test-Firewall.ps1
powershell.exe -NoProfile -File packaging/windows/Verify.ps1
```

在已完成共享安装的 A 机，用平时运行 LendUSB 的标准账户打开 PowerShell，核对实际策略（防火墙规则名兼容保留 `PortBridge.*` 前缀）和环回代理的原生入口。最后一项应显示 `TcpTestSucceeded = True`。安装器最多等待服务冷启动 12 秒，只建立 TCP 连接，不发送 USB/IP 请求。

```powershell
Get-NetFirewallRule -PolicyStore ActiveStore -Name 'PortBridge.*' -ErrorAction Stop |
    Select-Object Name,Enabled,Profile,Direction,Action,EnforcementStatus
Get-NetFirewallRule -PolicyStore ActiveStore -Name PortBridge.BlockNative.4 -ErrorAction Stop |
    Get-NetFirewallPortFilter -ErrorAction Stop
Test-NetConnection 127.0.0.1 -Port 3240
```

在 B 机运行以下检查，将示例地址替换为 A 机当前地址。要求 A 机的 Agent 正在监听。对每个实际可达的 IPv4 和 IPv6 网络接口都要检查直连阻断，尤其是有线、Wi-Fi 和 VPN 并存时。

```powershell
$server = '192.168.88.21'
Test-NetConnection $server -Port 3240
Test-NetConnection $server -Port 43241
```

只在受信的同一专用或域子网测试 TCP 43241，应可达。TCP 3240 应从 B 机不可达，其他未配对电脑也应无法直接枚举设备。仅凭目标主机离线造成的连接失败不能判定通过。最后在两端完成发现、配对、授权、接入、回读与撤销测试。

## 故障与卸载

- **隔离失败**　检查三种防火墙配置文件、BFE、MpsSvc、有效组策略及所选网卡。发现同名冲突时由管理员核对规则来源，再运行安装器。不要放开原生端口作为修复。
- **无权读取策略或脚本受阻**　标准账户读取 `ActiveStore` 时若收到“拒绝访问”，应用将提示隔离未就绪并禁止新建共享。请管理员检查读取权限、受管脚本策略及 Windows PowerShell 的可用性。安装脚本在独立进程内使用 `RemoteSigned`，无需修改全局执行策略。管理员账户成功读取策略不能代替标准账户验收。
- **本机连接失败**　检查 usbipd 是否已启动、是否需要重启及本机安全软件是否过滤环回。原生服务恢复后重新运行安装器。
- **取消或安装失败**　已创建的阻断会保留。重新安装时会核验并复用已有配置；更换应用目录只更新本应用的入口路径。
- **卸载**　安装器尝试移除本应用的两项入站许可。保留 TCP 3240 阻断、原厂组件和设备登记。需要退回其他 USB/IP 方案时，先解除设备共享，再由管理员评估并调整规则。

相关文档见 [[windows-installer]] 和 [[desktop-agent]]。
