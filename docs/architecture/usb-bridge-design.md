---
title: LendUSB 跨平台 USB 共享应用架构设计
tags:
  - USB
  - USB/IP
  - architecture
  - cross-platform
project: LendUSB
category: architecture
created: 2026-12-20
updated: 2026-12-26
source_repo: USB-IP
---

# LendUSB 跨平台 USB 共享应用架构设计（原 USB Bridge / PortBridge）

## 文档状态

[查看可导出的 HTML 架构图](usb-bridge-architecture.html) · [查看 RC1 实测范围](../verification/desktop-1.0.md)

![LendUSB 共享端、接入端、局域网发现、直连与自建中继](../assets/lendusb-architecture.png)

图示为 **1.0.0-rc.1 的桌面透明接入路径**。桌面与 CLI 使用本机 Agent，Windows 和 Linux 可选[后台服务](../api/desktop-0.9.md)。跨网络路径见[中继协议](../api/desktop-0.7.md)。用户态 SDK 通过授权通道直接访问设备，不创建虚拟 USB 总线。

以下保留早期设计基线，用于说明架构取舍。租约、接口级共享和等时传输等设计目标不能作为当前可用性承诺。

| 项目 | 内容 |
|---|---|
| 版本 | `v0.1` 设计基线 |
| 目标 | Windows、Linux、macOS 之间共享 USB 设备 |
| 首版网络范围 | 局域网和可信私有网络 |
| 首版交付形态 | 后台 Agent、命令行、可选桌面控制台 |
| 当前结论 | 先实现协议和 Linux/Windows 透明链路，同时提供 macOS SDK 模式 |

> [!important] 设计前提
> 跨平台 USB 共享不是单纯的数据转发问题。远程设备最终要么由操作系统的虚拟 USB 总线接管，要么由接入 SDK 的应用直接访问。两条路径的驱动、权限和兼容性完全不同，必须在产品和协议层明确区分。

## 1. 产品目标

LendUSB 让用户把一台电脑上的 USB 设备授权给另一台电脑使用。用户可以看到设备描述、查看当前占用者、授予或撤销访问权，并在网络中断时安全结束会话。

首版需要解决以下问题。

- 在同一网络中发现可共享设备和远程设备。
- 由设备所有者显式授权，建立一个有期限的独占租约。
- 保留 USB 控制、批量、中断和等时传输的语义。
- 让 Linux 和 Windows 客户端以透明模式看到远程 USB 设备。
- 让 macOS 通过 SDK 模式访问远程设备，透明模式作为后续 DriverKit 项目。
- 记录可审计的会话和错误信息，默认不记录 USB 业务载荷。

### 1.1 非目标

- 首版不承诺把所有 USB 设备都变成可远程使用的设备。
- 首版不自动共享存储、启动关键输入和未经验证的等时音视频设备。
- 首版不把公网穿透、账号计费和多租户控制台作为协议前置依赖。
- 首版不允许多个客户端同时对同一设备发起写入。
- 首版不对 USB 设备的上层协议做语义翻译。设备仍然由客户端操作系统或 SDK 应用负责驱动。

## 2. 角色与运行形态

| 角色 | 运行位置 | 主要职责 |
|---|---|---|
| Host | 连接物理 USB 设备的电脑 | 枚举设备、解绑本地驱动、执行策略、持有设备租约、转发 USB 请求 |
| Client | 需要使用远程设备的电脑 | 发现设备、申请租约、接收 USB/IP 数据、创建透明设备或提供 SDK 句柄 |
| Relay | 可选中继节点 | 只转发出站加密连接和会话元数据，不读取 USB 载荷 |
| Console | Host 或 Client 本地界面 | 展示设备、授权、连接、释放、诊断和日志 |
| SDK App | Client 上的业务应用 | 在 SDK 模式下调用统一的 USB API |

每台电脑只运行一个 `usbbridge-agent` 实例。控制台和 SDK 通过本地 IPC 访问 Agent，不能直接操作远端网络接口。

## 3. 总体架构（设计基线）

```mermaid
flowchart LR
    subgraph HostMachine["Host computer"]
        HConsole["Console or CLI"]
        HAgent["usbbridge-agent"]
        HPolicy["Lease and policy engine"]
        HAdapter["Host USB adapter"]
        HUsb["Physical USB device"]
        HConsole -->|"local IPC"| HAgent
        HAgent --> HPolicy
        HAgent --> HAdapter
        HAdapter --> HUsb
    end

    subgraph Network["Private network"]
        Ctl["TLS 1.3 control channel"]
        Data["TLS 1.3 data channel<br/>USB/IP 1.1.1 frames"]
        Relay["Optional L4 relay<br/>end-to-end TLS"]
        Ctl --- Relay
        Data --- Relay
    end

    subgraph ClientMachine["Client computer"]
        CConsole["Console or CLI"]
        CAgent["usbbridge-agent"]
        CAdapter["Client USB adapter"]
        CApp["OS applications or SDK app"]
        CConsole -->|"local IPC"| CAgent
        CAgent --> CAdapter
        CAdapter --> CApp
    end

    HAgent -->|"discovery, auth, lease"| Ctl
    HAgent -->|"USB transfer stream"| Data
    Ctl --> CAgent
    Data --> CAgent
```

### 3.1 进程边界

- `usbbridge-agent` 使用 Rust 编写，承载协议、会话、策略、日志和跨平台抽象。
- `platform-host` 负责物理设备访问。Linux 优先复用 `usbip-host` 或 `libusb`，Windows 使用 USB/IP stub 或 WinUSB，macOS 使用 IOKit、DriverKit 或 libusb 适配。
- `platform-client` 负责远程设备接入。Linux 使用 `vhci-hcd`，Windows 使用 UDE/USB/IP 客户端，macOS 首版提供 SDK 句柄。Linux Host/Client 的首轮原生链路已提供命令适配层，详见 [Linux USB/IP 联调指南](../integration/linux-usbip.md)。适配层调用发行版 `usbip` 和 `usbipd`，不在用户态重写内核 URB 数据面。
- `usbbridge-console` 只通过本地 Unix domain socket、Windows named pipe 或本地 loopback RPC 调用 Agent。
- 可选 Relay 运行在无状态转发层。Agent 之间的 TLS 由端到端建立，Relay 不能解密 USB 载荷。

## 4. 双模式产品定义

### 4.1 透明模式

透明模式在 Client 上创建虚拟 USB 设备。操作系统会加载原有的类驱动或设备驱动，应用可以像使用本地 USB 设备一样使用它。

| 平台 | 首版状态 | 适配方式 |
|---|---|---|
| Linux Client | P0 | `vhci-hcd` 加载远程 USB/IP 设备 |
| Windows Client | P0 | UDE 和 USB/IP 客户端驱动 |
| macOS Client | P2 | 先做 DriverKit 虚拟总线原型，完成签名和卸载验证后再承诺 |

透明模式需要管理员权限或系统扩展安装。安装器必须显示驱动来源、签名状态、影响范围和卸载路径。

### 4.2 SDK 模式

SDK 模式不向操作系统注册虚拟 USB 设备。业务应用使用 LendUSB SDK（原 USB Bridge SDK）访问设备描述符、端点和传输操作。

| 平台 | 首版状态 | 适配方式 |
|---|---|---|
| Linux | P0 | `libusb` 或 Agent 侧 USB/IP 适配 |
| Windows | P0 | WinUSB 或 USB/IP 适配 |
| macOS | P0 | IOKit、DriverKit 或 `libusb` 适配 |

SDK 模式是 macOS 的首选路径，也适合自动化测试、嵌入式工具和不希望安装系统驱动的场景。SDK 不允许绕过设备租约和策略验证。

## 5. 设备能力矩阵

设备能力由 `device class`、端点类型、传输方向、设备描述符和安全策略共同决定。默认策略是拒绝未知能力，用户必须显式打开高风险类别。

| 设备类型 | MVP | 默认策略 | 主要限制 |
|---|---:|---|---|
| CDC ACM 串口 | P0 | 允许独占 | 不自动重试写入，断线后应用重新打开 |
| Vendor bulk/control | P0 | 允许独占 | 限制单次传输长度和并发请求数 |
| HID 非启动设备 | P1 | 允许独占 | 键盘和鼠标需要二次确认 |
| 打印机 | P1 | 允许独占 | 暂不保证厂商私有扫描接口 |
| CCID 智能卡 | P1 | 允许独占 | 需要审计和超时策略 |
| 复合设备 | P1 | 按整机独占 | 不做接口级多客户端共享 |
| 大容量存储 | P2 | 默认拒绝 | 需要缓存一致性和断线恢复设计 |
| 音频、摄像头等时设备 | P2 | 默认拒绝 | 需要带宽预留和时钟同步 |
| 启动盘、系统恢复设备 | 禁止 | 拒绝 | 防止远程破坏启动链和本地恢复流程 |

## 6. 设备身份与租约

### 6.1 设备身份

USB bus ID 和设备号会随重插和拓扑变化，不能直接作为长期身份。Agent 生成稳定的 `device_id`，输入包括以下信息。

- 设备序列号，存在时优先使用。
- VID、PID、bcdDevice 和完整配置描述符哈希。
- Host 生成的随机盐，防止在未授权发现阶段泄露真实序列号。
- 当前物理路径只用于诊断和本次连接，不参与长期授权判断。

描述符变化会生成新的设备指纹。旧租约不能自动迁移到新指纹。

### 6.2 租约状态

```mermaid
stateDiagram-v2
    [*] --> Detected
    Detected --> Shareable: policy allows
    Detected --> Blocked: policy denies
    Shareable --> Reserved: CLAIM accepted
    Reserved --> Attaching: adapter quiesced
    Attaching --> Active: data channel ready
    Active --> Releasing: RELEASE or lease expiry
    Active --> Recovering: heartbeat lost or USB error
    Recovering --> Shareable: device safe to restore
    Releasing --> Shareable: local driver restored
    Active --> Detached: physical unplug
    Detached --> Detected: matching device reappears
    Recovering --> Blocked: recovery safety check fails
```

### 6.3 租约规则

- 一台物理设备只允许一个活跃租约。
- `claim` 成功后返回不可预测的 `lease_id`、到期时间和 fencing token。
- 每次数据请求携带 session 绑定信息。旧 session 的请求在 Agent 侧被拒绝。
- 默认租约 TTL 为 60 秒，由心跳续租。建议心跳周期为 5 秒，失联后在 15 秒内进入恢复流程。
- Host 不能在未取消未完成请求前恢复本地驱动。
- 设备断开时取消所有未完成请求，应用必须重新打开设备。系统不自动重放 OUT 请求。

## 7. 核心用户流程

### 7.1 发现和连接

```mermaid
sequenceDiagram
    participant U as User
    participant HC as Host console
    participant HA as Host agent
    participant CA as Client agent
    participant CC as Client console

    U->>HC: Enable sharing for a device
    HC->>HA: Share request with local confirmation
    HA-->>HC: Device is shareable
    CC->>CA: List remote devices
    CA->>HA: TLS control HELLO and AUTH
    HA-->>CA: Device list with capability summary
    U->>CC: Select device and attach
    CC->>CA: CLAIM device_id
    CA->>HA: CLAIM with scoped token
    HA->>HA: Quiesce local driver and create lease
    HA-->>CA: CLAIM_GRANT with lease and data token
    CA->>HA: Open TLS data channel
    HA-->>CA: USB/IP device descriptors
    CA-->>CC: Device is ready
```

### 7.2 传输和释放

```mermaid
sequenceDiagram
    participant App as Client OS or SDK app
    participant Adapter as Client USB adapter
    participant CA as Client agent
    participant HA as Host agent
    participant USB as Physical device

    App->>Adapter: Submit USB request
    Adapter->>CA: URB submit
    CA->>HA: USB/IP CMD_SUBMIT
    HA->>USB: Native USB transfer
    USB-->>HA: Completion or error
    HA-->>CA: USB/IP RET_SUBMIT
    CA-->>Adapter: Complete request
    Adapter-->>App: Return status and payload
    App->>Adapter: Close device
    Adapter->>CA: Release session
    CA->>HA: RELEASE
    HA->>HA: Cancel outstanding requests and restore driver
```

## 8. 网络协议设计

### 8.1 控制面

控制面使用 TLS 1.3 over TCP。连接建立后使用固定长度的网络字节序 envelope，payload 使用 Protobuf v3。控制面和数据面使用不同 TLS 连接，便于独立限流、诊断和重连。

固定 envelope 逻辑字段如下。

| 字段 | 类型 | 约束 |
|---|---|---|
| `magic` | `u32` | 固定为 `0x55534258`，表示 `USBX` |
| `version` | `u16` | 当前为 `1` |
| `kind` | `u16` | 控制消息类型 |
| `flags` | `u32` | 压缩、错误和扩展标志 |
| `request_id` | `u64` | 连接内递增，响应复用请求号 |
| `payload_len` | `u32` | 控制面默认上限 1 MiB |

核心消息如下。

| 消息 | 方向 | 作用 |
|---|---|---|
| `HELLO` | 双向 | 协议版本、平台、能力和随机 nonce |
| `AUTH` | Client 到 Host | mTLS 身份和短期 pairing 凭证 |
| `DEVICE_LIST` | Host 到 Client | 设备摘要和能力矩阵 |
| `CLAIM` | Client 到 Host | 申请设备租约 |
| `CLAIM_GRANT` | Host 到 Client | 返回租约、fencing token 和数据连接信息 |
| `OPEN_DATA` | Client 到 Host | 使用一次性 token 打开 USB/IP 数据连接 |
| `HEARTBEAT` | 双向 | 续租、链路质量和 Agent 版本 |
| `RELEASE` | Client 到 Host | 主动释放设备 |
| `DEVICE_EVENT` | Host 到 Client | 插拔、阻塞、状态变化 |
| `ERROR` | 双向 | 机器可读错误码和可重试建议 |
| `STATS` | 双向 | 传输计数、延迟、队列和丢失原因 |

详细字段和错误码见 [[../api/control-plane-v0]]。

### 8.2 数据面

数据面使用独立的 TLS 1.3 连接。完成 `DATA_HELLO` 后，连接承载 USB/IP `v1.1.1` 兼容帧。

- 设备描述和导入流程对应 `DEVLIST`、`IMPORT`。
- 请求使用 `CMD_SUBMIT`，响应使用 `RET_SUBMIT`。
- 取消请求使用 `CMD_UNLINK` 和 `RET_UNLINK`。
- 序列号只在当前数据连接内递增，不能跨连接复用。
- 所有长度、端点、方向和 ISO 描述符都在 Host 和 Client 两侧校验。
- OUT 请求不做透明重试。连接恢复后只重新枚举设备，不重放有副作用的请求。

为兼容现有 USB/IP 实现，可以提供关闭控制面的实验性 direct mode。direct mode 默认关闭，只允许本地管理员显式开启，并且必须在隔离网络中使用。

### 8.3 背压和资源限制

- 每个设备设置最大 in-flight URB 数量。
- 每个 endpoint 设置独立队列，控制传输和中断传输优先于批量传输。
- 单次 transfer buffer、总连接内存和待完成请求数都有上限。
- 任何超出上限的请求返回 `RESOURCE_EXHAUSTED`，不能让对端通过分配请求耗尽 Host 内存。
- 数据面只允许一个活跃设备 session，Relay 不承担协议重排和缓存。

## 9. 认证、安全和权限

### 9.1 身份建立

- Agent 首次启动生成设备身份密钥，并保存到操作系统密钥存储。
- 配对使用一次性短码或二维码。短码只用于建立初始信任，不能作为长期密码。
- 后续连接使用 mTLS。每台 Agent 证书都绑定节点 ID 和用途。
- Relay 只转发双方已经建立的端到端 TLS，不能取得 USB 载荷明文。

### 9.2 授权模型

授权主体可以是本机用户、已配对的 Client 节点或组织策略。授权规则至少包含以下维度。

- `device_id` 或设备指纹
- Client 节点 ID
- 允许的模式，`transparent` 或 `sdk`
- 允许的设备类别和传输类型
- 租约最长时长
- 是否允许远程释放和重连

默认策略是拒绝未知 Client。设备共享必须由 Host 本地确认，除非用户明确配置了自动授权规则。

### 9.3 威胁与缓解

| 威胁 | 缓解措施 |
|---|---|
| 未授权读取设备数据 | mTLS、设备 ACL、短期 lease token |
| 恶意描述符和长度字段 | schema 校验、固定上限、拒绝未知端点 |
| 旧 Client 复用权限 | fencing token、证书吊销、版本下限 |
| 大量请求耗尽内存 | per-device quota、连接限流、背压 |
| Relay 读取 USB 载荷 | 端到端 TLS，Relay 只做 L4 转发 |
| 断线后误写设备 | 取消未完成请求，不自动重放 OUT |
| 设备身份冒用 | 序列号和描述符指纹，指纹变化触发重新授权 |
| 审计日志泄露敏感数据 | 默认只记录元数据，不记录传输载荷 |

## 10. 跨平台适配策略

| 平台 | Host 物理设备访问 | Client 透明模式 | Client SDK 模式 | 权限和交付注意 |
|---|---|---|---|---|
| Linux | `usbip-host`、`libusb` | `vhci-hcd` | `libusb` | 需要 udev 规则或管理员权限 |
| Windows | USB/IP stub、WinUSB | UDE、USB/IP 客户端 | WinUSB 或 Agent 代理 | 驱动签名、UAC、重启和恢复点 |
| macOS | IOKit、DriverKit、`libusb` | DriverKit 原型，首版不承诺 | IOKit、DriverKit 或 `libusb` | System Extension、用户批准、notarization |

适配层只暴露统一的内部接口，不让核心协议依赖平台类型。

```text
HostAdapter
  enumerate() -> DeviceDescriptor[]
  prepare_claim(device_id) -> ClaimContext
  submit_urb(context, urb) -> Completion
  cancel_urb(context, seqnum) -> CancelResult
  release_claim(context) -> Result

ClientAdapter
  create_virtual_device(descriptor) -> VirtualDevice
  complete_urb(seqnum, completion) -> Result
  remove_virtual_device() -> Result

SdkAdapter
  open(device_id) -> SdkHandle
  control_transfer(handle, request) -> TransferResult
  bulk_transfer(handle, endpoint, buffer) -> TransferResult
  interrupt_transfer(handle, endpoint, buffer) -> TransferResult
```

## 11. 故障处理

| 场景 | Host 行为 | Client 行为 | 用户可见结果 |
|---|---|---|---|
| Host 心跳丢失 | 取消 URB，恢复本地驱动 | 标记设备离线，停止新请求 | 连接中断，需要重新连接 |
| Client 心跳丢失 | 租约超时后释放 | 清理虚拟设备或 SDK handle | 应用收到设备移除 |
| USB 物理拔出 | 取消请求，标记 detached | 移除远程设备 | 显示设备已拔出 |
| 描述符变化 | 生成新指纹，拒绝旧租约恢复 | 要求重新授权 | 显示设备身份变化 |
| 单个 URB 失败 | 返回原始错误和诊断码 | 交给上层应用决定是否重试 | 保留 USB 错误语义 |
| 协议版本不兼容 | 关闭连接并记录版本 | 显示升级建议 | 不降级到未认证模式 |
| Relay 不可用 | 尝试直连或停止 | 重新发现可用路径 | 显示网络路径变化 |

## 12. 可观测性

Agent 输出结构化日志，字段包含 `timestamp`、`node_id`、`device_id`、`session_id`、`request_id`、`operation`、`status`、`latency_ms` 和 `transport_path`。默认不输出 payload。

核心指标如下。

- 活跃租约数和每个设备的租约时长
- 每类 USB transfer 的数量、完成率、错误率和 p50/p95 延迟
- in-flight URB、队列深度和背压次数
- 心跳丢失、重连、物理拔出和驱动恢复次数
- Relay 连接数和端到端 RTT

`doctor` 命令检查驱动签名、权限、设备占用、协议版本、端口连通性和时间偏差。

## 13. 首版范围与路线

### 13.1 MVP

1. Rust Agent 核心、控制面 envelope、mTLS 配对和本地 IPC。
2. Linux Host 与 Linux Client 的 USB/IP 透明链路。
3. Linux Host 与 Windows Client 的 USB/IP 透明链路。
4. Windows Host 的受支持设备共享，先覆盖 WinUSB 和验证过的 USB/IP stub 路径。
5. macOS SDK 模式，支持描述符、控制传输和批量传输。
6. 设备租约、心跳、释放、断线取消和审计日志。
7. CLI 和最小桌面控制台，控制台只负责设备列表、共享、连接、释放和诊断。

### 13.2 后续阶段

- macOS DriverKit 透明模式原型和签名流水线
- 打印机、CCID 和经过验证的 HID 设备
- Relay 注册服务、出站连接和 NAT 场景
- 等时传输的带宽预留、时钟策略和音视频设备
- 存储设备的只读模式、缓存一致性和安全卸载
- 组织级策略、设备组、审计导出和升级服务

## 14. 验证计划

验证矩阵见 [[../verification/mvp-test-matrix]]。首版必须在真实硬件和网络故障下完成以下门槛。

- Linux 到 Linux 的串口和 vendor bulk 设备可枚举、传输、释放和重连。
- Linux 到 Windows 的透明模式在设备管理器和目标应用中可用。
- Windows Host 的共享设备在断线后能恢复本地占用，不留下僵尸设备节点。
- macOS SDK 能完成 descriptor、control、bulk 三类操作，权限错误可被明确提示。
- 旧 lease token、超长 buffer、未知 endpoint、重复 request ID 都被拒绝。
- Relay 只能看到连接元数据，抓包无法读取 USB payload。
- 断开网络时不会自动重放 OUT 请求。

## 15. 待决策项

| 决策 | 当前建议 | 需要的证据 |
|---|---|---|
| macOS 是否要求透明模式进入 MVP | 暂不进入 MVP | DriverKit 虚拟总线原型、签名和安装卸载测试 |
| 控制面编码 | Protobuf v3 | 跨语言代码生成和版本演进验证 |
| 数据面传输 | TLS 1.3 over TCP | 有序字节流、兼容 USB/IP 和故障诊断较简单 |
| 公网连接 | 后续 Relay | 先完成局域网 E2E，再测 NAT 和带宽 |
| 存储设备 | 默认拒绝 | 需要断线一致性和安全卸载方案 |
| 多客户端共享 | 不支持 | 设备协议语义和权限模型不足以保证安全 |

## 16. 参考资料

- [Linux USB/IP protocol](https://docs.kernel.org/next/usb/usbip_protocol.html)
- [usbip-win2](https://github.com/vadimgrn/usbip-win2)
- [Windows USB host-side drivers](https://learn.microsoft.com/en-us/windows-hardware/drivers/usbcon/usb-3-0-driver-stack-architecture)
- [Apple USBDriverKit](https://developer.apple.com/documentation/usbdriverkit)
- [Apple DriverKit](https://developer.apple.com/documentation/driverkit)
