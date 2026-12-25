---
title: Windows Host 与 WSL/Linux Client USB/IP 联调指南
tags:
  - USB
  - USB/IP
  - Windows
  - WSL
project: LendUSB
category: integration
created: 2026-12-20
updated: 2026-12-20
source_repo: USB-IP
---

# Windows Host 与 WSL/Linux Client USB/IP 联调指南

## 当前支持边界

Windows Host 可以使用 `usbipd-win` 导出本机 USB 设备。`usbipd-win 5.3.0` 的 `attach --help` 明确说明当前 Client 目标只有 WSL，Windows 原生 Client 需要额外的虚拟 USB Client 驱动。本仓库当前可验证的路径是 Windows Host 到 WSL Client，或 Windows Host 到具备 `vhci-hcd` 的 Linux Client。

```mermaid
sequenceDiagram
    participant USB as Windows physical USB
    participant WD as usbipd-win service
    participant NET as TCP 3240
    participant LC as WSL/Linux usbip
    participant VHCI as vhci-hcd
    participant APP as Client application

    USB->>WD: list and bind busid
    LC->>WD: list remote devices
    LC->>WD: OP_REQ_IMPORT
    WD-->>VHCI: imported USB/IP device
    VHCI->>APP: enumerate virtual device
```

## 当前机器的探针结果

- 已安装 `usbipd-win 5.3.0`，Windows 服务状态为 `Running`，启动类型为 `Automatic`。
- `usbipd list` 能发现 7 个设备，当前全部是 `Not shared`。
- 设备包含 USB 输入设备、Bluetooth 和 Xbox 360 手柄，均不适合作为未确认的首轮 bind 对象。
- Windows 本机 TCP 3240 探测成功。
- `usbipd attach` 的帮助文本显示只支持 WSL。
- WSL 使用 `usbipd-win\WSL\usbip` 可以运行 `usbip-utils 2.0`，但当前没有 exportable device。

## 本轮实机结果

已使用安全的 CDC ACM 设备完成 Windows Host 到 WSL Client 的真实链路。

| 步骤 | 结果 |
|---|---|
| Windows Host bind | BUSID `7-2`、VID:PID `1a86:55d3`，状态变为 `Shared` |
| WSL attach | `usbipd attach --wsl Ubuntu-24.04 --busid 7-2` 返回 0 |
| WSL 内核模块 | `usbip_core` 和 `vhci_hcd` 自动加载 |
| USB/IP 端口 | Port `00` 显示 `Port in Use`，远端设备 `1a86:55d3` |
| Linux USB 枚举 | `/sys/bus/usb/devices/1-1`，产品名 `USB Single Serial` |
| CDC 驱动 | `cdc_acm` 创建 `/dev/ttyACM0` |
| 只读传输 | root 非阻塞打开成功，首轮读取到 12 字节，后续窗口无数据 |
| 115200 8N1 测试 | 写出 `USBIP-TEST\r\n` 共 12 字节，2 秒内无回显 |
| 回滚 | detach 成功，重试 unbind 成功，Windows 恢复 COM6 和 `Not shared` |

普通 WSL 用户当前不在 `dialout` 组，直接打开 `/dev/ttyACM0` 会收到 `Permission denied`。本轮串口检查使用 WSL root 完成，测试结束后设备已回滚到 Windows 本地状态。

`usbip port` 报告缺少 `/usr/share/hwdata/usb.ids`，但仍然成功显示端口、VID:PID 和远端 bus 信息。这个提示只影响名称解析，不影响本次 USB/IP 链路。

## Windows Host 流程

应用层适配器位于 `src/usb_bridge/windows_usbip.py`，公共入口是 `WindowsUsbIpHost`。当前 PowerShell 进程如果没有刷新安装器 PATH，可以把 `usbipd_path` 指向 `C:\Program Files\usbipd-win\usbipd.exe`。

```python
from usb_bridge import WindowsUsbIpHost

host = WindowsUsbIpHost(
    usbipd_path=r"C:\Program Files\usbipd-win\usbipd.exe"
)
devices = host.list_devices()
state = host.state()
```

管理员 PowerShell 中先确认服务和设备列表。

```powershell
& "$env:ProgramFiles\usbipd-win\usbipd.exe" --version
& "$env:ProgramFiles\usbipd-win\usbipd.exe" list
Get-Service usbipd
Test-NetConnection -ComputerName 127.0.0.1 -Port 3240
```

确认使用专用的 CDC ACM 或 vendor bulk 设备后，再执行 bind。示例 busid 需要替换为实际值。

```powershell
& "$env:ProgramFiles\usbipd-win\usbipd.exe" bind --busid 1-6
& "$env:ProgramFiles\usbipd-win\usbipd.exe" state
```

`bind` 会把设备注册为可共享对象。`bind --force` 会阻止 Windows Host 继续使用设备，首轮联调不要对键盘、鼠标、Bluetooth、手柄、摄像头和系统关键设备使用该选项。

## WSL Client 流程

`usbipd-win` 安装目录内提供 Linux `usbip` 客户端。若系统没有发行版自带的 `usbip`，可以在 WSL 中使用该二进制。

```bash
USBIP=/mnt/c/Program\ Files/usbipd-win/WSL/usbip
sudo modprobe usbip-core
sudo modprobe vhci-hcd
$USBIP version
$USBIP list --remote <WINDOWS_HOST_IP>
sudo $USBIP attach --remote <WINDOWS_HOST_IP> --busid <BUSID>
$USBIP port
```

如果 Client 是同一台 Windows 机器上的 WSL，也可以使用 Windows 命令直接导入到 WSL。

```powershell
& "$env:ProgramFiles\usbipd-win\usbipd.exe" attach --wsl --busid 1-6
```

释放时先在 WSL 执行 detach，再在 Windows Host 执行 unbind。

```bash
sudo $USBIP detach --port <PORT>
```

```powershell
& "$env:ProgramFiles\usbipd-win\usbipd.exe" unbind --busid <BUSID>
```

## Windows 原生 Client

当前 `usbipd-win` 没有提供 Windows 原生虚拟 USB Client。Windows 原生透明模式需要额外的 UDE 或其他经过签名的虚拟 USB 驱动，本仓库暂未安装或实现该驱动。因此本轮可以完成 Windows Host 到 WSL/Linux Client 的链路验证，Windows 到 Windows 的透明链路仍属于后续平台适配阶段。

## 两台 Windows 的推荐拓扑

两台 Windows 可以这样联调。

```mermaid
flowchart LR
    A["Windows A Host<br/>连接 ESP32-S3"] -->|TCP 3240| B["Windows B WSL2<br/>Linux usbip + vhci-hcd"]
    B --> C["/dev/ttyACM0<br/>ESP32 UART"]
```

Windows A 运行 `usbipd-win` 并连接物理设备。Windows B 运行 WSL2，里面使用 Linux `usbip` Client。官方 `usbipd-win` 文档支持从另一台 Linux 机器执行 `usbip list --remote` 和 `usbip attach --remote`，Windows 原生 Client 工具不包含在该项目中。

### Windows A 作为 Host

管理员 PowerShell 执行。

```powershell
winget install --id dorssel.usbipd-win
usbipd list
usbipd bind --busid <BUSID>
usbipd state
Get-NetIPAddress -AddressFamily IPv4
```

把 `<BUSID>` 替换成 CDC ACM 设备的实际值，并记录 Windows A 的局域网 IP。Host 防火墙要允许 TCP `3240`。安装程序通常会创建 `usbipd` 防火墙规则，第三方防火墙仍需单独检查。

### Windows B 作为 WSL Client

先确认 WSL2 和内核支持。

```powershell
wsl --update
wsl --list --verbose
```

在 Windows B 的 WSL Ubuntu 中执行。

```bash
sudo modprobe usbip-core
sudo modprobe vhci-hcd
USBIP="/mnt/c/Program Files/usbipd-win/WSL/usbip"
"$USBIP" version
"$USBIP" list --remote=<WINDOWS_A_IP>
sudo "$USBIP" attach --remote=<WINDOWS_A_IP> --busid=<BUSID>
"$USBIP" port
lsusb
ls -l /dev/ttyACM*
```

如果 Windows B 没有 `usbipd-win` 提供的 WSL Client，可以在 Ubuntu 中安装发行版的 `usbip` 工具，再使用同样的 `list --remote` 和 `attach --remote` 参数。Client 侧还需要 `vhci_hcd` 内核模块。

Windows B 可以先检查 Windows A 的端口可达性。

```powershell
Test-NetConnection -ComputerName <WINDOWS_A_IP> -Port 3240
```

### 通过本项目适配器调用

Windows B 的 WSL 中可以直接使用本项目的 Linux 适配器。

```python
from usb_bridge import LinuxUsbIpClient

client = LinuxUsbIpClient(
    usbip_path="/mnt/c/Program Files/usbipd-win/WSL/usbip"
)
devices = client.list_remote("<WINDOWS_A_IP>")
client.attach("<WINDOWS_A_IP>", devices[0].busid)
print(client.ports())
```

### 释放

Windows B 先执行 detach。

```bash
sudo "$USBIP" detach --port <PORT>
```

Windows A 再执行 unbind。

```powershell
usbipd unbind --busid <BUSID>
```

`bind` 会持久保留共享注册，`attach` 在重启、设备复位或重新插拔后需要重新执行。首轮仍建议使用 CDC ACM 或 vendor bulk 设备。

## 首轮设备选择

请先连接一个专用的 USB CDC ACM 串口或 vendor bulk 设备，并确认它不会被本机输入、Bluetooth 或桌面应用使用。提供以下信息后再执行 bind。

- `usbipd list` 中的 BUSID、VID:PID 和 DEVICE 描述。
- Windows Host 的本地 IP 和 TCP 3240 防火墙结果。
- Client 是 WSL、独立 Linux 主机，还是 Windows 原生 Client。
- 设备本地读写基线，例如串口路径、控制请求或 vendor bulk 工具。
- 允许执行 bind 后设备暂时离开 Windows 本地驱动的确认。

不需要提供 Windows 密码、USB payload、证书私钥或租约 token。

本轮设备已确认是 CH343 桥接的 ESP32-S3 开发板，启动日志表明该设备运行基于 ESP-IDF v5.4.1 的自定义固件。这类固件的 UART 通常用于日志和自定义命令，通用文本不会自动回显。读取启动日志时可以使用 115200 8N1 和 RTS 普通复位，应用层命令需要按固件协议定义。
