---
title: Linux Host 与 Client 原生 USB/IP 联调指南
tags:
  - USB
  - USB/IP
  - Linux
  - hardware
project: LendUSB
category: integration
created: 2026-12-20
updated: 2026-12-20
source_repo: USB-IP
---

# Linux Host 与 Client 原生 USB/IP 联调指南

## 目标和边界

Linux 透明模式直接使用内核的 `usbip-host` 和 `vhci-hcd`。Host 侧负责把物理设备导出，Client 侧负责创建虚拟 USB 总线，内核继续处理设备描述符、URB、`CMD_SUBMIT`、`RET_SUBMIT`、`CMD_UNLINK` 和 `RET_UNLINK`。

仓库中的 `usb_bridge.linux_usbip` 负责安全地编排发行版命令和解析诊断输出。它不在 Python 中重写 USB/IP 数据面，也不自动提权。控制面认证、租约和策略仍由上层 Agent 负责。

```mermaid
sequenceDiagram
    participant HUSB as Host physical USB
    participant HMOD as usbip-host
    participant HD as usbipd
    participant NET as TCP 3240
    participant CU as Client usbip
    participant VMOD as vhci-hcd
    participant APP as Client kernel driver

    HUSB->>HMOD: bind busid
    HMOD->>HD: export device
    CU->>HD: OP_REQ_DEVLIST
    HD-->>CU: OP_REP_DEVLIST
    CU->>HD: OP_REQ_IMPORT
    HD-->>VMOD: imported device stream
    VMOD->>APP: enumerate virtual USB device
    APP->>VMOD: submit URB
    VMOD->>NET: CMD_SUBMIT
    NET->>HMOD: native USB request
    HMOD-->>NET: RET_SUBMIT
    NET-->>VMOD: completion
```

## 适配层接口

模块位于 `src/usb_bridge/linux_usbip.py`，公共入口如下。

| 接口 | 作用 | 权限和副作用 |
|---|---|---|
| `LinuxUsbIpHost.list_local()` | 解析本地可导出设备 | 只读 |
| `LinuxUsbIpHost.start_daemon()` | 启动 `usbipd -D` | 创建 TCP 3240 监听 |
| `LinuxUsbIpHost.bind(busid)` | 绑定 `usbip-host` | 通常需要 root，会让本地驱动释放设备 |
| `LinuxUsbIpHost.unbind(busid)` | 解除绑定 | 通常需要 root，会触发本地驱动重新竞争 |
| `LinuxUsbIpClient.list_remote(host)` | 查询 Host 导出的设备 | 只读网络请求 |
| `LinuxUsbIpClient.attach(host, busid)` | 导入到 `vhci-hcd` | 通常需要 root，会创建虚拟 USB 设备 |
| `LinuxUsbIpClient.ports()` | 读取虚拟端口状态 | 只读 |
| `LinuxUsbIpClient.detach(port)` | 释放虚拟端口 | 通常需要 root，会移除 Client 设备 |

所有命令都通过参数数组和 `shell=False` 执行。`busid` 只接受类似 `1-2` 或 `1-2.3` 的 Linux USB 拓扑格式，端口必须是非负整数。命令找不到、超时或返回非零退出码时会抛出 `LinuxUsbIpError`，异常保留完整参数、退出码和 stderr。

## 两台 Linux 机器的前置条件

Host 和 Client 必须使用具备 USB/IP 内核支持的真实 Linux 内核。WSL 环境可能没有可用的 USB 控制器或可加载模块，不能把 WSL 单元测试结果当成硬件联调结果。

Host 需要以下能力。

```bash
sudo modprobe usbip-core
sudo modprobe usbip-host
command -v usbip
command -v usbipd
```

Client 需要以下能力。

```bash
sudo modprobe usbip-core
sudo modprobe vhci-hcd
command -v usbip
```

两台机器之间要允许 TCP `3240`。发行版的命令参数可能有小差异，正式联调前先执行 `usbip --help` 和 `usbipd --help`。

## 需要提供的 Linux 主机信息

请为 Host 和 Client 各提供一份预检报告。仓库内置的预检工具只执行帮助、列表、端口查询和 TCP 连接检查，不会改变 USB 设备状态。

```bash
PYTHONPATH=src python3 -m usb_bridge.linux_usbip_preflight \
  --role host \
  --peer <CLIENT_IP> > host-preflight.json

PYTHONPATH=src python3 -m usb_bridge.linux_usbip_preflight \
  --role client \
  --peer <HOST_IP> > client-preflight.json
```

如果目标机器没有仓库代码，可以把 `src/usb_bridge/linux_usbip_preflight.py` 复制到临时目录后运行 `python3 linux_usbip_preflight.py --role host --peer <CLIENT_IP>`，或者按下面的清单手工提供信息。请先检查 JSON 中是否包含不希望共享的主机名或设备描述，再发送报告。

每台机器需要以下信息。

- 角色和网络地址。请说明它是 Host 还是 Client、主机名、IPv4 或 IPv6 地址，以及两台机器之间是否经过防火墙或 NAT。
- 发行版、版本、内核版本和 CPU 架构。请包含 `cat /etc/os-release`、`uname -r` 和 `uname -m` 的结果。
- USB/IP 用户态工具版本。请包含 `command -v usbip`、`usbip --version`、`command -v usbipd` 和 `usbipd --help` 的摘要。
- 内核模块状态。请说明 `usbip_core`、`usbip_host`、`vhci_hcd` 是否已加载，Host 需要前两个，Client 需要前一个和后一个。
- 物理设备信息。Host 请提供 `lsusb`、`lsusb -t` 和 `usbip list --local`，包含 VID、PID、设备类别和 busid。不要使用已经挂载的存储设备作为首轮设备。
- Client 当前状态。请提供 `usbip port`、`lsusb` 和 `lsusb -t`。如果已经有其他虚拟 USB 设备，请说明占用的端口。
- 权限和服务状态。请说明是否可以使用 root 或无密码 `sudo`，以及 `usbipd` 是否由 systemd 管理或手动启动。
- 网络检查结果。请提供 Client 到 Host 的 TCP 3240 连通性，以及中间防火墙规则是否允许该端口。
- 设备基线。请说明设备在本地使用时的读写方式，例如 `/dev/ttyACM0`、`libusb` vendor bulk 或其他应用接口。

敏感信息可以脱敏。设备序列号、用户名、内网域名和完整日志路径不影响第一轮判断，保留 VID、PID、busid、内核版本和错误文本即可。

## Host 操作流程

先确认物理设备和本地驱动状态。首轮建议使用 USB CDC ACM 串口或 vendor bulk 设备，暂时不要选择文件系统已经挂载的存储设备。

```bash
lsusb
lsusb -t
sudo usbipd -D
usbip list --local
sudo usbip bind --busid 1-2
```

`1-2` 只是示例，必须替换为 `usbip list --local` 返回的 busid。绑定后再次查看 `lsusb -t`，确认设备已经由 `usbip-host` 接管。若绑定失败，先检查 root 权限、本地驱动占用和内核模块日志。

Python 适配层的等价调用如下。

```python
from usb_bridge import LinuxUsbIpHost

host = LinuxUsbIpHost()
devices = host.list_local()
host.start_daemon()
host.bind(devices[0].busid)
```

上层 Agent 应在创建租约并完成策略确认后才调用 `bind`。适配层不会替 Agent 保存租约或自动恢复设备。

## Client 操作流程

先确认远端设备可发现，再加载虚拟主控制器并导入设备。

```bash
usbip list --remote 192.0.2.10
sudo usbip attach --remote 192.0.2.10 --busid 1-2
usbip port
lsusb
lsusb -t
```

导入成功后，`usbip port` 应显示 `Port in Use`，`lsusb` 应出现远程设备，系统原有类驱动会尝试加载。CDC ACM 设备可以进一步检查 `/dev/ttyACM*`，vendor bulk 设备应由目标应用或 `libusb` 完成一次只读控制请求和一次小块 bulk 请求。

Python 适配层的等价调用如下。

```python
from usb_bridge import LinuxUsbIpClient

client = LinuxUsbIpClient()
devices = client.list_remote("192.0.2.10")
client.attach("192.0.2.10", devices[0].busid)
ports = client.ports()
```

## 释放和回滚

正常释放必须先在 Client detach，再在 Host unbind。端口号来自 `usbip port`，不要假设一定是 `0`。

```bash
sudo usbip detach --port 0
sudo usbip unbind --busid 1-2
lsusb -t
```

如果 Client 进程崩溃，先用 `usbip port` 找到仍为 `Port in Use` 的端口并执行 detach。Host 侧仍然保持绑定时，不要拔出设备或强行重新加载驱动。恢复失败时保留 `dmesg`, `usbip port`, `lsusb -t` 和 `usbipd` 日志，再重启对应的 USB/IP 模块。

## 第一轮硬件联调清单

### 连接前

- [ ] 两台真实 Linux 机器的内核版本、架构和发行版已记录。
- [ ] Host 连接非存储类 USB 设备，设备的本地读写基线已通过。
- [ ] Host 和 Client 的 TCP 3240 连通，防火墙规则已记录。
- [ ] `usbip-core`、`usbip-host` 和 `vhci-hcd` 已加载。
- [ ] `usbip list --local` 输出和物理设备照片已归档。

### 连接中

- [ ] Host `bind` 后本地驱动释放设备。
- [ ] Client `list --remote` 能看到相同 busid、VID 和 PID。
- [ ] Client `attach` 后 `usbip port` 显示使用中端口。
- [ ] `lsusb` 和 `lsusb -t` 显示虚拟设备及预期类驱动。
- [ ] 目标应用完成一次 control 请求和一次小块 bulk 或串口读写。
- [ ] 记录首个请求的耗时、返回码、设备日志和 `dmesg` 片段。

### 释放和故障

- [ ] 主动 detach 后 Client 设备消失。
- [ ] Host unbind 后本地驱动恢复，设备可以再次使用。
- [ ] Client 网络断开时没有自动重放 OUT 请求。
- [ ] 物理拔出时未完成请求返回错误，重新插入后不会自动继承旧租约。
- [ ] 所有失败步骤都记录命令、退出码、stderr、`dmesg` 和恢复动作。

### 联调记录模板

```text
日期：
Host：发行版 / 内核 / 架构 / IP
Client：发行版 / 内核 / 架构 / IP
设备：制造商 / VID:PID / busid / 类别
usbip 工具版本：
内核模块：usbip-core / usbip-host / vhci-hcd
测试步骤和时间：
control 结果：
bulk 或串口结果：
detach/unbind 结果：
故障注入和恢复：
日志路径：
结论：通过 / 阻塞 / 需要修复
```

## 已知限制

- 当前适配层不安装内核模块、不调用 `sudo`，也不修改防火墙。
- 当前 WSL 开发环境没有 `usbip`、`usbipd` 和物理 USB 设备，因此只能完成命令编排和 mock 测试。
- 真实硬件验证仍需要两台具备 USB/IP 内核能力的 Linux 机器和一个非存储类 USB 设备。
- 存储、等时音视频、启动输入和复合设备不纳入第一轮通过标准。
- `usbipd` 的守护进程生命周期由系统服务或运维脚本管理，`start_daemon()` 只负责发起启动命令。
