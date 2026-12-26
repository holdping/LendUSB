---
title: LendUSB 本地 USB/IP Agent
tags: [USB, desktop, IPC, LendUSB]
project: LendUSB
category: api
created: 2026-12-24
updated: 2026-12-26
source_repo: USB-IP
---

# LendUSB 本地 USB/IP Agent（原 PortBridge）

## v1 验收约定

本文记录 `1320378` 的初版入口。Windows 扩展见 [0.4 安全共享](desktop-0.4.md) 和 [0.5 收藏、传输监控与受限恢复](desktop-0.5.md)。范围为 Tauri 网关、独立子进程、桌面交互及本地测试。Agent 以当前用户身份执行原生 USB/IP 工具。无自动提权、驱动安装、远端管理服务、模拟数据回退或跨 Agent 租约。既有控制面 Protobuf 定义保持不变。

- 默认读取操作系统状态。浏览器和缺失工具显示具体限制，不产生示例设备。
- 桌面写操作必须先由用户确认，Agent 按实际身份、状态和设备准入规则再检查。禁止强制抢占，禁止 Windows 端口 0 及整批断开。
- 原生工具返回后再次枚举。状态不符时报告失败，不自动重发写操作。Windows 0.4.0 只通过 [TCP 43241 安全通道](desktop-0.4.md)查询远端设备。Linux 原生模式和旧版本使用 TCP 3240。局域网发现独立于设备查询。
- 在 `apps/portbridge-web` 执行 `npm test`、`npm run build`、`cargo test --manifest-path src-tauri/Cargo.toml` 及 `npm run tauri:build -- --no-bundle`，都应返回 0。对发布程序执行只读本机枚举和远端发现，与实际系统状态核对。

## 调用与信任边界

```mermaid
sequenceDiagram
    actor U as 使用者
    participant UI as LendUSB 主窗口
    participant G as Tauri 网关
    participant A as 本地 Agent 子进程
    participant OS as 系统工具或 USB/IP 服务
    U->>UI: 刷新或查找设备
    UI->>G: 请求设备列表
    G->>A: 匿名管道传递单个请求
    A->>OS: 枚举或只读 DEVLIST
    OS-->>A: 设备状态
    A-->>G: 设备摘要
    G-->>UI: 显示设备和权限限制
    U->>UI: 选择并确认一次操作
    UI->>G: 发送设备标识或完整端口归属
    G->>A: 新进程校验命令
    A->>OS: 重新核对身份和当前状态
    opt 目标唯一且允许操作
        A->>OS: 仅执行一次系统变更
        A->>OS: 回读设备或端口
    end
    A-->>G: 已验证的快照或结构化错误
    G-->>UI: 更新列表或提示先刷新
```

从 [0.3.0](desktop-0.3.md) 开始，桌面程序通过 `--usbbridge-agent-resident` 启动自身的独立子进程，复用一对匿名管道。Windows 0.4.0 的设备变更、远端查询、端口枚举、诊断、安全管理与恢复状态走常驻管道。局域网发现、查询版本和本机设备枚举由桌面网关的独立后台线程执行。`stdio://usbbridge-agent` 是逻辑端点。网关只接受 `main` 窗口的控制请求。工具路径由原生端确定，不接收 shell 命令。系统用户权限决定可执行的操作。

确认框属于桌面交互。能直接运行程序的本地用户也能调用子进程，权限与直接调用原生工具相同。进程间无全局锁。工具调用前重读可以发现多数设备变化，但无法原子锁定系统总线，执行期间请避免拔插或在别的工具中操作。

本接口是本机 JSON 适配层。Windows 0.4.0 新增桌面专用配对与加密通道，未使用[控制面原型](control-plane-v0.md)的 Protobuf 报文。Linux 与旧版的原生 USB/IP 没有端到端加密，请仅在可信网络使用。

## Tauri 与子进程接口

- `get_runtime_info() -> RuntimeInfo` 返回 `platform`、`arch`、`agentIpcEndpoint` 字符串与 `transparentClientSupported`、`nativeVibrancyEnabled` 布尔值。接入能力只反映是否找到工具。
- `agent_ipc_status() -> Status` 实际请求 `STATUS`。`connected: true` 只证明 Agent 能应答。`protocolVersion` 固定为 `1`，`platform` 为 `WINDOWS | LINUX | MACOS`，`addresses` 为私网 IPv4 字符串数组。`hostTool`、`clientTool` 为工具存在性布尔值。`endpoint`、`note` 为字符串。
- `agent_control_call(command: string, payload: object) -> Promise<T>` 的参数名与下表一致。所有字段必填，不接受附加字段。Tauri 成功时直接返回结果，失败时拒绝 Promise 并返回 `{code, message, retryable, detailId}`。
- 兼容入口 `--usbbridge-agent` 从标准输入读取一个 UTF-8 JSON `{"command":"STATUS","payload":{}}`，以 EOF 结束。常驻入口每行一帧，以 LF 结束。每帧返回一份 `{"Ok":T}` 或 `{"Err":{...}}`。调用者必须检查 JSON。每帧上限 1 MiB，工具每条输出流也限制为 1 MiB。工具超时 8 秒，远程连接、写请求与读取整份列表的超时各为 3 秒，桌面网关发出本地帧后最多等待 75 秒。

| command | payload | 成功返回与约束 |
| --- | --- | --- |
| `STATUS` | `{}` | `Status` |
| `DISCOVER_HOSTS` | `{}` | `LanHost[]`，同网段候选，不代表设备已共享 |
| `DIAGNOSE` | `{}` 或 `{host}` | `DiagnosticCheck[]`，可选目标须为另一台电脑的私网 IPv4 |
| `DEVICE_LIST` | `{}` | `Device[]`，包含 Windows 离线登记 |
| `REMOTE_LIST` | `{host}` | `Device[]`，最多 256 台，空列表有效，0.2.0 起拒绝本机地址 |
| `PORT_LIST` | `{}` | `Port[]`，读取 `usbip port` |
| `EXPORT_DEVICE` | `{id}` | `Device[]`，新状态为 `shared` 或 `attached` |
| `UNEXPORT_DEVICE` | `{id}` | `Device[]`，仅停止空闲共享或撤销单条离线登记 |
| `CLAIM` | `{host,id}` | `Port[]` 或 `{ticket}`。Windows 0.4.1 的待审批结果只表示已申请，回读到对应主机及 BUSID 才成功 |
| `CHECK_APPROVAL` | `{host,id,ticket}` | `"waiting"` 或 `"approved"`，只查询原申请 |
| `CANCEL_CLAIM` | `{host,id,ticket}` | `true`，使本次申请或未消费的一次授权失效 |
| `RESUME_CLAIM` | `{host,id,ticket}` | `Port[]`，批准后只继续一次，不能提交新申请 |
| `RELEASE` | `{host,busid,port}` | `Port[]`，操作前精确匹配，回读确认目标端口及来源设备均已消失 |

`host` 必须是 `10.0.0.0/8`、`172.16.0.0/12` 或 `192.168.0.0/16` 内的 IPv4 字符串，接入时拒绝已枚举到的本机地址。`busid` 是少于 32 字节的十进制总线和点分端口，例如 `7-2` 或 `1-2.3`。`port` 是实际枚举的无符号 16 位虚拟端口。Linux 允许端口 0，Windows 禁止端口 0，以免触发 [usbip-win2 的批量断开](https://github.com/vadimgrn/usbip-win2/blob/master/userspace/usbip/detach.cpp)。

### 返回对象

- `Device` 包含 `id`、`busid`、`vidPid`、`name`、`state` 字符串，`allowed`、`forced` 布尔值及 `client: string | null`。`id` 是不透明摘要，必须来自刚获取的列表。远程摘要包含地址和 USB 描述。原始实例路径和离线 GUID 留在本机原生端。
- `state` 可为 `available`、`shared`、`attached`、`offline`、`remote` 或 `unavailable`。离线记录的 `busid` 为空。占用、驱动未就绪或强制绑定的设备不能变更。`allowed` 仅描述新建共享或接入的准入条件，不能单独作为可写标志。
- `Port` 包含 `port: number`、`busid: string` 和 `host: string | null`。主机名、非私网地址或其他服务端口对应 `host: null`，仅供查看。端口信息残缺时拒绝确认断开。
- **0.1.2 行为变化** 本地 IPC v1 的命令和字段保持不变。共享端和接入端均移除串口型号及 USB 类别限制。旧版任一端仍会独立执行旧策略，请同步更新。一次确认仅作用于选中的一台设备及其全部接口。没有自动共享、批量接入或强制绑定。
- **本机共享** `allowed` 要求 `available`、有效的总线编号、格式为四位十六进制数对的 VID:PID，以及可复核的本机设备身份。Windows 还要求非强制绑定且实例标识完整。Linux 不枚举根集线器或本机 vhci 虚拟设备。已共享或离线时 `allowed` 为假，仍可按现有规则停止共享或撤销登记。
- **Windows 0.4 远端接入** 先核对已登记的证书和可见设备摘要，本机端口回读后才能显示已接入。受管环回连接通过本机代理端口和接口恢复真实来源。无映射的环回连接只能查看。设备类别本身不决定授权。
- **原生模式远端接入** Linux 及旧版逐条读取 [DEVLIST](https://www.kernel.org/doc/html/latest/usb/usbip_protocol.html) 接口记录。零接口记录仅可查看。来源地址、完整记录和全部接口均参与身份比对。身份摘要无法证明设备可信。
- Windows 使用 `%ProgramFiles%\usbipd-win\usbipd.exe` 的 `state`、`bind` 和 `unbind`，以及 USBip 的 `usbip.exe` 执行 `port`、`attach` 和 `detach`。自 0.1.1 起，Agent 依次读取原厂卸载键的 HKLM 64 位和 32 位 `InstallLocation`，再查 `%ProgramFiles%\USBip\usbip.exe`。仅接受本机固定盘的绝对目录和固定文件名。不执行卸载命令，不查 HKCU 或 PATH。使用非默认位置时，在调用前通过 [WinVerifyTrust](https://learn.microsoft.com/en-us/windows/win32/api/wintrust/nf-wintrust-winverifytrust) 离线验证签名，失败返回 `PERMISSION_DENIED`。`clientTool` 仍然只表示发现程序，IPC 字段和版本均未变化。
- Linux 从 `/sys/bus/usb/devices` 枚举，在 `/usr/sbin`、`/usr/bin` 或 `/sbin` 查找 `usbip`。服务和驱动需事先就绪。macOS 暂不支持本地设备变更。

## 错误处理

| 错误码 | 下一步 |
| --- | --- |
| `INVALID_ARGUMENT`、`UNSUPPORTED` | 检查字段、IP、平台和工具安装位置 |
| `PERMISSION_DENIED` | 核对系统权限与设备准入，不能通过强制绑定绕过 |
| `DRIVER_BUSY`、`ALREADY_CLAIMED` | 停止并发操作，核对设备占用、已有申请和驱动冲突 |
| `APPROVAL_REQUIRED`、`APPROVAL_EXPIRED` | 旧共享端需手动继续，失效申请不得自动重发。详见 [Windows 接入审批](desktop-0.4.md#接入审批) |
| `DEVICE_GONE` | 设备身份或端口归属已变化，重新选择 |
| `TRANSFER_FAILED`、`TRANSPORT_UNAVAILABLE` | 可能已有变更，先刷新，不要直接重试写入 |
| `RESOURCE_EXHAUSTED`、`INTERNAL` | 检查报文大小、设备数量和本地运行环境，保留 `detailId` |

`retryable` 是是否允许稍后重新检查的布尔提示。变更后最多读取 4 次，间隔为 200、500、1000 毫秒。结果只证明本机共享登记或虚拟端口已改变，远端可达性、设备驱动加载和实际功能需另行验证。

## 只读示例

在 `apps/portbridge-web` 构建发布程序后运行以下 Python 3 脚本。不会改变设备状态。

```python
"""依次验证本机 Agent 应答和实际 USB 设备列表。"""
import json
import os
import subprocess
from pathlib import Path

exe = Path("src-tauri/target/release") / ("portbridge.exe" if os.name == "nt" else "portbridge")
for command in ["STATUS", "DEVICE_LIST"]:
    request = json.dumps({"command": command, "payload": {}}).encode()
    result = subprocess.run([str(exe), "--usbbridge-agent"], input=request,
                            capture_output=True, check=True, timeout=65)
    print(command, json.loads(result.stdout))
```

日常使用见[双机快速开始](../ui/quickstart-flow.md)。桌面入口已经移除 Mock 降级。旧原型的租约方法与本地 `CLAIM` 的请求和返回值不兼容。
