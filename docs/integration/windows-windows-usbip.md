---
title: Windows Host 到 Windows Client 原生 USB/IP 联调指南
tags:
  - USB
  - USB/IP
  - Windows
  - UDE
project: LendUSB
category: integration
created: 2026-12-20
updated: 2026-12-26
source_repo: USB-IP
---

# Windows Host 到 Windows Client 原生 USB/IP 联调指南

两台 Windows x64 电脑可使用同一份[Windows 安装包](windows-installer.md)，然后按[双机快速开始](../ui/quickstart-flow.md)操作。LendUSB（原 PortBridge）直接发送只读 DEVLIST 查询，B 即使没有安装接入工具也能先查找设备。实际导入仍需 usbip-win2 及虚拟驱动。下文保留独立的命令行及 Python 适配器联调方法。

## 支持边界

`usbipd-win` 负责 Windows Host 的 USB 设备导出。它的官方 Client 路径是 Linux 或 WSL，Windows 原生 Client 需要额外的 UDE 虚拟 USB 驱动。这个仓库现在提供两台 Windows 的应用层命令适配器，调用 `usbip-win2` 的 `usbip.exe` 完成远端发现、导入、端口查询和释放。

透明模式的完整链路如下。

```mermaid
sequenceDiagram
    participant Device as Windows A 物理 USB
    participant Host as Windows A usbipd-win
    participant Net as TCP 3240
    participant Client as Windows B usbip-win2
    participant UDE as Windows B UDE 虚拟 USB
    participant Driver as Windows B 设备驱动
    participant App as Windows B 应用

    Device->>Host: bind BUSID
    Client->>Host: list -r HOST
    Client->>Host: attach -r HOST -b BUSID
    Host-->>UDE: USB/IP URB 数据
    UDE-->>Driver: 枚举虚拟 USB 设备
    Driver-->>App: 设备接口
```

用户态 Python 代码不替代 UDE 驱动，也不直接伪造 Windows USB 总线。未安装 UDE 驱动时，`list` 可以工作，但 `attach` 不能让设备出现在设备管理器中。

## 先决条件

Host A 需要安装并运行 `usbipd-win`，Client B 需要安装带 UDE 驱动的 `usbip-win2` 发行包。`usbip-win2` 的实现说明了 UDE 驱动、设备专用 filter、Winsock Kernel 数据通道和 USB/IP v1.1.1 兼容要求。驱动安装前应创建系统还原点，生产机不要直接启用未签名驱动的测试模式。

两台机器还需要满足以下条件。

- Windows 10 1903 或更高版本，或 Windows 11。
- Host A 的 TCP 3240 能被 Client B 访问。
- Host A 和 Client B 使用同一版本或兼容版本的 USB/IP 协议。
- 首轮使用 ESP32-S3 的 CH343 CDC ACM 设备等非存储设备。
- Host A 绑定设备前确认没有本地串口工具、烧录器或监控程序占用设备。
- Client B 安装 UDE 驱动后重启，再开始导入测试。

## Client B 安装 usbip-win2

当前联调使用官方仓库的 `0.9.8.1` x64 安装包。安装包下载后先检查 Authenticode 签名，再启动安装器。下面命令需要在 Client B 的管理员 PowerShell 中执行。脚本不会自动修改测试签名模式，签名状态不是 `Valid` 时会停止。

```powershell
$ErrorActionPreference = "Stop"
$url = "https://github.com/vadimgrn/usbip-win2/releases/download/v.0.9.8.1/USBip-0.9.8.1-x64.exe"
$installer = Join-Path $env:TEMP "USBip-0.9.8.1-x64.exe"

Invoke-WebRequest -Uri $url -OutFile $installer
$signature = Get-AuthenticodeSignature -FilePath $installer
$signature | Format-List Status,StatusMessage,SignerCertificate
if ($signature.Status -ne "Valid") {
    throw "usbip-win2 installer Authenticode signature is not Valid"
}

Start-Process -FilePath $installer -Verb RunAs -Wait
Write-Host "安装器已退出。请重启 Client B，再继续 USB/IP attach。"
```

安装期间 USB 设备可能短暂重启。重启 Client B 后确认程序和驱动登记。若曾自定义安装位置，使用“已安装的应用”中 USBip 对应的实际目录，详见[路径排查](../troubleshooting/windows-usbip-custom-directory.md)。

```powershell
<# 以下为虚构安装目录，请替换为上一步核对过的程序路径。 #>
$usbip = 'D:\ExampleApps\USBip\usbip.exe'
if (!(Test-Path -LiteralPath $usbip -PathType Leaf)) { throw '请核对 USBip 安装路径' }
if ((Get-AuthenticodeSignature -LiteralPath $usbip).Status -ne 'Valid') { throw '请核对 USBip 签名和来源' }
Test-Path -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Services\usbip2_ude'
Get-PnpDevice -PresentOnly | Where-Object { $_.InstanceId -like "ROOT\USBIP_WIN2*" }
```

若 Client B 是 ARM64，应下载发行页中的 ARM64 安装包，并确认驱动签名状态和目标系统架构匹配。不要在生产机启用 `bcdedit /set testsigning on` 来绕过签名问题。

## Host A 操作

使用管理员 PowerShell。`usbipd.exe` 路径如果没有进入当前 PATH，可使用完整安装路径。

```powershell
$usbipd = "$env:ProgramFiles\usbipd-win\usbipd.exe"
& $usbipd list
& $usbipd bind --busid 7-2
& $usbipd list
Get-NetTCPConnection -LocalPort 3240 -State Listen
```

把 `7-2` 替换成安全设备的实际 BUSID。绑定后设备会离开 Host 的本地驱动栈，测试结束必须先由 Client detach，再由 Host unbind。

## Client B 操作

下文使用示例 IP 和 BUSID，运行前请替换为 Host A 的实际地址和设备编号。管理员 PowerShell 使用 `usbip-win2` 的 `usbip.exe`。不同安装包可能把它放在 `C:\Program Files\USBip\usbip.exe` 或其他目录。

```powershell
<# 沿用已确认的接入端程序路径，先只读查端口。 #>
& $usbip port
if ($LASTEXITCODE -ne 0) { throw '请先核对 USBip 程序和驱动状态' }
& $usbip list -r 192.168.88.21
& $usbip attach -r 192.168.88.21 -b 7-2
& $usbip port
```

成功导入后，设备管理器中应出现新的 USB 设备节点，Windows 类驱动会尝试绑定。CDC ACM 设备可能显示为新的 COM 端口，实际端口号以设备管理器和 `Get-PnpDevice` 为准。

释放设备时执行以下命令。

```powershell
& $usbip port
$port = Read-Host '请核对来源并输入目标 Windows 虚拟端口号'
if ($port -notmatch '^[0-9]{1,3}$' -or [int]$port -lt 1) { throw '需要指定单个非零端口' }
& $usbip detach -p ([int]$port)
```

端口号以 `usbip port` 的实际输出为准。Windows 接入工具的[端口 0 有批量断开语义](https://github.com/vadimgrn/usbip-win2/blob/v.0.9.8.1/userspace/usbip/detach.cpp)，不要照搬 Linux 的端口号。detach 完成后，回到 Host A 执行 unbind。

## 本仓库的 Python 适配器

适配器只编排参数数组，默认使用 `shell=False`，不会自动安装驱动、修改 BCD 或提升权限。

```python
from usb_bridge import WindowsUsbIpClient

client = WindowsUsbIpClient(
    usbip_path=r"C:\Program Files\USBip\usbip.exe",
)
devices = client.list_remote("192.168.88.21")
for device in devices:
    print(device.busid, device.vendor_id, device.product_id, device.description)

client.attach("192.168.88.21", "7-2")
print(client.ports())
```

API 约束如下。

| API | 参数 | 返回值或错误 |
|---|---|---|
| `WindowsUsbIpClient.list_remote(host)` | 非空主机名或 IP | `WindowsUsbIpClientRemoteDevice` 元组 |
| `WindowsUsbIpClient.attach(host, busid)` | Host、合法 USB topology BUSID | `WindowsUsbIpClientCommandResult`，失败抛 `WindowsUsbIpClientError` |
| `WindowsUsbIpClient.ports()` | 无 | `WindowsUsbIpClientPort` 元组 |
| `WindowsUsbIpClient.detach(port)` | 非负整数端口 | `WindowsUsbIpClientCommandResult` |

`host`、`busid` 和 `port` 在执行前校验，空白、NUL、shell 元字符和负端口会被拒绝。适配器只解析命令输出，设备驱动和 Windows PnP 枚举由 Client 操作系统完成。

## 第一轮 ESP32-S3 验收

1. Host A 连接 CH343 设备，确认本地串口监控程序已关闭。
2. Host A bind，Client B attach。
3. Client B 确认新设备节点、驱动状态和 COM 端口。
4. 以 115200 8N1 打开新的 COM 端口，先只读取启动日志。
5. 只有在固件协议明确后才发送一条只读命令，保存原始十六进制回读。
6. Client B detach，Host A unbind，确认原始 COM 端口恢复。

不要把 `usbip list` 成功当作透明设备已经安装。必须同时有 `attach` 成功、UDE 虚拟设备节点、类驱动绑定和应用层读写证据。

## 故障与回滚

- `list` 成功但 `attach` 失败，优先检查 Client B 的 UDE 驱动、驱动签名、管理员权限和 `usbip-win2` 日志。
- attach 后设备管理器出现未知设备，保留 USB 描述符、UDE 和 filter 日志，先 detach，不要反复拔插 Host 物理设备。
- 设备复位或网络中断后，先确认 Client 端口，再 detach 并重新 attach。Host 端不要在 Client 仍 attached 时直接 unbind。
- Host 侧 `unbind` 报设备不存在时等待设备状态收敛后重试，不使用 `--force` 破坏本地驱动恢复。
- 测试结束的顺序必须是 Client detach、Host unbind、确认 Host 本地驱动恢复。

## 版本和来源

- USB/IP wire protocol 以 Linux 内核 USB/IP 协议文档为基准。
- UDE 设备栈以 Microsoft UDE 架构和 UDE Client Driver 文档为基准。
- `usbip-win2` 是外部 Windows Client 实现，使用 BSD 2-Clause License。部署时应锁定经过审计的版本和驱动签名状态。
