---
title: Windows Host 到 WSL Client 首轮 USB/IP 联调记录
tags:
  - USB
  - USB/IP
  - Windows
  - WSL
  - troubleshooting
project: LendUSB
category: troubleshooting
created: 2026-12-20
updated: 2026-12-20
source_repo: USB-IP
---

# Windows Host 到 WSL Client 首轮 USB/IP 联调记录

## 症状和复现命令

Windows 初始没有 `usbipd` 命令。WinGet 查询到 `dorssel.usbipd-win 5.3.0`，安装后使用完整路径执行。

```powershell
winget install --id dorssel.usbipd-win --version 5.3.0 --silent
& "$env:ProgramFiles\usbipd-win\usbipd.exe" list
```

安全 CDC ACM 设备出现为 BUSID `7-2`、VID:PID `1a86:55d3`。Host bind 和 WSL attach 使用以下命令。

```powershell
& "$env:ProgramFiles\usbipd-win\usbipd.exe" bind --busid 7-2
& "$env:ProgramFiles\usbipd-win\usbipd.exe" attach --wsl Ubuntu-24.04 --busid 7-2
```

## 根因分析

- 当前 PowerShell 进程没有刷新安装器更新的 PATH，因此 `usbipd` 短命令不可用，完整 exe 路径可以正常运行。
- `usbipd-win` 服务已经自动运行并监听 TCP 3240。
- WSL 原本没有加载 `vhci_hcd`。`usbipd attach --wsl` 自动加载了 `usbip_core` 和 `vhci_hcd`。
- WSL 普通用户不在 `dialout` 组，`/dev/ttyACM0` 的权限为 `root:dialout`，普通用户打开设备失败。
- WSL 提供的 `usbip` 缺少 `/usr/share/hwdata/usb.ids`，只影响厂商名称显示，端口状态仍然可读。

## 已排除的路径

- 没有对输入设备、Bluetooth 或 Xbox 手柄执行 bind，避免中断本机设备。
- 没有使用 `bind --force`。普通 bind 已成功，系统只输出 `EUsbHubFilter` 兼容性警告。
- 没有把 WSL attach 误判成 Windows 原生 Client。`usbipd attach --help` 明确当前只支持 WSL。
- 发送的测试串固定为 `USBIP-TEST\r\n`，没有继续发送其他未知串口命令。设备协议尚未提供，回读结果按实际字节记录。

## 验证结果

- Windows Host 状态变为 `Attached`，Client IP 为 `127.0.0.1`。
- WSL `usbip port` 显示 Port `00` 为 `Port in Use`，VID:PID 为 `1a86:55d3`。
- WSL sysfs 出现 `1-1`，产品名为 `USB Single Serial`。
- `cdc_acm` 创建 `/dev/ttyACM0`。
- root 非阻塞只读打开成功，读取到 12 字节，没有输出数据内容。
- `/dev/ttyACM0` 以写模式打开成功，没有发送字节。

## 115200 8N1 安全字符串验证

在设备重新 attach 并完成 CDC ACM 枚举后，使用 root 以 115200 8N1 配置串口，清空输入输出缓冲，发送短 ASCII 字符串 `USBIP-TEST\r\n`。

```text
SENT_BYTES=12
SENT_HEX=55534249502d544553540d0a
RESPONSE_BYTES=0
RESPONSE_HEX=
ECHO_MATCH=False
```

写入系统调用成功，2 秒读取窗口内没有回显。Windows `usbipd` 仍报告 ClientIPAddress `127.0.0.1`，WSL 仍有 `vhci_hcd`、`usbip_core` 和 `/dev/ttyACM0`，说明 USB/IP 会话没有因测试串断开。设备协议没有提供回显约定，因此本轮停止继续写入，等待明确的串口协议或预期响应。

## 后续修复和预防

1. 为 WSL 用户加入 `dialout` 组，重新登录后以普通用户打开 `/dev/ttyACM0`。
2. 确认 CDC ACM 设备的串口协议和安全测试字符串，再执行最小写入和回读。
3. 测试结束后使用 `usbipd detach --busid 7-2`，再决定是否 `usbipd unbind --busid 7-2`。
4. 在脚本中固定完整 `usbipd.exe` 路径或刷新 PATH，避免新安装后当前 PowerShell 找不到命令。

## WSL 生命周期恢复

在后续检查中，WSL 实例重新启动后曾出现 Windows 状态仍为 `Attached`，但 WSL 内 `vhci_hcd` 和 `/dev/ttyACM0` 已消失的不同步状态。直接重复 attach 会返回“already attached”。恢复顺序如下。

```powershell
& "$env:ProgramFiles\usbipd-win\usbipd.exe" detach --busid 7-2
& "$env:ProgramFiles\usbipd-win\usbipd.exe" attach --wsl Ubuntu-24.04 --busid 7-2
```

重新 attach 后等待几秒，再用 `usbip port`、`ls -l /dev/ttyACM0` 和 `dmesg` 确认设备重新枚举。这个恢复动作没有改变设备内容，只清理并重建 USB/IP 会话。

## 串口测试回滚结果

安全字符串测试结束后执行 detach 和 unbind。detach 返回 0，第一次 unbind 因状态竞态返回“no device with busid”，等待 2 秒重试返回 0。最终 `usbipd list` 显示 `7-2` 为 `Not shared`，Windows PnP 恢复 `USB-Enhanced-SERIAL CH343 (COM6)`，WSL 端 `/dev/ttyACM0` 已移除。

## ESP32-S3 启动日志验证

设备确认是通过 CH343 连接的 ESP32-S3 开发板。重新 bind 和 attach 后，使用 115200 8N1 配置串口，通过 RTS 脉冲执行普通复位，DTR 保持非激活状态，整个过程没有发送串口数据。

```text
RESET=RTS_PULSE_DTR_INACTIVE
BOOT_LOG_BYTES=4278
```

关键启动日志确认如下。

- `ESP-ROM:esp32s3-20210327`
- `ESP-IDF v5.4.1-dirty 2nd stage bootloader`
- 芯片版本 `v0.2`
- Flash 大小 `16MB`，DIO 模式，80MHz
- 固件为自定义 ESP-IDF 应用，已省略内部项目名
- `app_main()` 已执行
- Wi-Fi SoftAP 已启动
- SoftAP 地址 `192.168.4.1`

启动日志证明 USB/IP 链路可以承载 ESP32-S3 的 UART 启动输出。此前 `USBIP-TEST\r\n` 没有回显符合当前自定义固件没有通用串口 echo 的现象。

## ESP32-S3 `help` 命令回读验证

第二台 Windows 的 Ubuntu-24.04 WSL Client 保持已 attach 状态时，使用 root 以 115200 8N1 打开 `/dev/ttyACM0`。脚本只清空串口缓存、发送一次 `help\r\n`，调用 `tcdrain`，然后等待 3 秒。脚本没有主动切换 DTR 或 RTS，也没有重复 attach。

实机输出如下。

```text
COMMAND=b'help\r\n'
SENT_BYTES=6
SENT_HEX=68656c700d0a
RESPONSE_BYTES=0
RESPONSE_HEX=
RESPONSE_REPR=b''
RESPONSE_TEXT=''
```

这个结果证明串口写系统调用完成，但当前固件没有对 `help` 返回可读数据。结合此前 `USBIP-TEST\r\n` 也没有回显、启动日志能够跨 USB/IP 到达 Client，可以确认现阶段缺少的是 该固件的应用层命令约定，不能据此判定 USB/IP 数据面失败。未获得固件协议前不再发送 `?`、空行或网络配置类命令，以免产生未知副作用。

完成有预期响应的回读前，需要提供固件串口命令表、`esp_console` 注册命令摘要，或一条明确的只读诊断命令及其预期响应。拿到协议后应只执行一条命令，记录发送和回读的原始十六进制，再执行 detach/unbind 回滚。


## 第二台 Windows 回滚确认

命令验证结束后，第二台 Windows 的 Ubuntu-24.04 WSL Client 已执行 `usbip detach --port 00`，随后 Windows 共享端已执行 `usbipd unbind --busid 7-2`。实机确认如下。

- WSL 中 `/dev/ttyACM0` 已消失。
- Windows `usbipd list` 中 BUSID `7-2` 显示 `Not shared`。
- 本轮没有执行强制绑定、写 Flash、升级或网络配置操作。

这标志着第二台 Windows 到 WSL Client 的首轮 USB/IP 实机联调已完成连接、串口写入探针和安全回滚闭环。
