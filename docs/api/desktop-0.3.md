---
title: LendUSB 0.3.0 桌面常驻与恢复（原 PortBridge）
tags: [LendUSB, IPC, USB-IP]
project: LendUSB
category: api
created: 2026-12-25
updated: 2026-12-25
source_repo: USB-IP
---

# LendUSB 0.3.0 桌面常驻与恢复（原 PortBridge）

沿用 [[desktop-0.2]] 的本机主窗口白名单。Windows 登录会话内，首次请求启动常驻子进程。关闭主窗口时隐藏到托盘，托盘不可用时正常退出。从托盘退出后结束 Agent，保留系统已有的共享和接入状态。无需系统服务、开机启动或管理员常驻。

```mermaid
flowchart LR
  A["主窗口"] --> B["桌面网关"]
  B --> C["私有管道 Agent"]
  C --> D["系统 USB/IP 工具"]
  D --> E["核对端口归属"]
  E -->|意外丢失| F["只读复查共享列表"]
  F --> G["用户重新查找和确认"]
  G --> A
```

## 增量契约

每次调用使用现有 agent_control_call，参数为 command 和 payload。拒绝多余字段，地址仅允许其他电脑的私网 IPv4。下表中 host、busid 为字符串，port 为原虚拟端口号 u16。

| 命令 | payload | 成功返回 |
| --- | --- | --- |
| STATUS | {} | 增加 appVersion 字符串和 resident 布尔值，桌面端补 trayActive |
| DISCOVER_HOSTS | {} | 每项增加 appVersion，未上报为 null |
| PEER_VERSION | {host} | 同网段定向查询，返回三段版本字符串或 null |
| RECOVERY_LIST | {} | 本次会话意外丢失的 {host,busid,port,state} 数组 |
| DISMISS_RECOVERY | {host,busid,port} | 忽略该提示后剩余的数组，不执行断开 |
| DIAGNOSE | {} 或 {host} | 沿用检查项格式，增加驱动和服务运行状态 |

恢复状态 checking、offline、missing、changed、ready 分别表示复查中、无法访问、未共享、身份或接口变化、可重新核对。只跟踪本次进程已确认接入的设备。端口读取失败不能推断断开，主动释放不触发恢复。0.3 仅提供手动恢复。后续版本的例外见 [0.5 的受限断网恢复](desktop-0.5.md#接入与恢复)。所有版本都禁止重放 USB 写入，设备摘要不作为身份认证依据。退出或 Agent 重启清空记录。

0.2 的 UDP 43240 发现仍使用 PB-LAN1 和 16 字节随机数。并行发送 PB-LAN2?、10 字节随机数和 6 个零字节，应答第 8 字节为 W 或 L，末尾是大端 u16 主、次、补丁号。始终为 24 字节。按地址合并，优先带版本的有效回复。版本差异和未上报只提示，不影响手动查找或接入。

```powershell
'{"command":"STATUS","payload":{}}' | .\portbridge.exe --usbbridge-agent
```

单次入口仍以 EOF 结束。常驻入口 --usbbridge-agent-resident 使用逐行 UTF-8 JSON，每帧最多 1 MiB，返回 Ok 或 Err。白名单外为 UNSUPPORTED，参数错误为 INVALID_ARGUMENT，繁忙为 DRIVER_BUSY，管道失败为 TRANSPORT_UNAVAILABLE，超长为 RESOURCE_EXHAUSTED。写入结果未知时先刷新核对。

## 运行边界

Windows 同一会话内再次打开快捷方式会唤回原窗口。托盘左键打开，右键退出。设备变更期间退出请求会先恢复窗口，请在操作完成后再退出。发现、设备枚举与诊断走独立的只读线程，避免慢诊断占用常驻管道。常驻管道内状态类请求最多等待 12 秒，设备变更最多等待 75 秒，包含监控端口查询及工具回读时间。程序不会自动提权。

后台每轮等待 5 秒再检查已跟踪的端口，最多记录 256 项，每轮只复查一个失联目标，按主机、接口和原端口稳定展示。界面可见时每隔 4 秒读取恢复列表。若底层驱动仍保留失效端口，单凭端口列表无法判断业务流量是否中断。关闭后重新打开应用不从历史中恢复监控。

Windows 的 DIAGNOSE 只读查询 usbipd、VBoxUSBMon、usbip2_ude 和 usbip2_filter。缺失、无法读取、停止或启动中分别显示提示。驱动运行状态和实际端口读取结果需要共同核对。

## 验收分工

界面组件限 ReleaseInfo、HostDiscoveryPanel、release.css 和对应单测。主线程负责 IPC、App 与 QuickStartView 集成、安装器和回归。验收要覆盖旧版发现、版本不同仍可查找、管道多帧与退出、断线与主动释放、驱动缺失和按选项计算安装步骤。
