---
title: LendUSB 控制面协议 v1
tags:
  - USB
  - protocol
  - API
  - security
project: LendUSB
category: api
created: 2026-12-20
updated: 2026-12-24
source_repo: USB-IP
---

# LendUSB 控制面协议 v1（原 USB Bridge）

## 1. 状态与范围

本文定义 Agent 之间的控制面语义和冻结 Protobuf wire contract。它用于认证、发现、设备租约和观测。USB 传输数据面使用 USB/IP `v1.1.1` 兼容帧，本文只定义数据通道的建立方式。

- 传输协议为 TLS 1.3 over TCP。
- 控制消息 payload 使用 Protobuf v3。
- 所有 envelope 字段使用 network byte order。
- 控制端口和数据端口由 Agent 配置。默认只监听 loopback、私有网卡或 Relay 出站连接。
- 未完成版本协商和认证前，不返回完整序列号和敏感描述符。

## 2. Envelope

每个控制消息都以 24 字节固定头开始，后跟 `payload_len` 字节 payload。

| Offset | Length | Field | Description |
|---:|---:|---|---|
| 0 | 4 | `magic` | 固定值 `0x55534258` |
| 4 | 2 | `version` | 当前为 `1` |
| 6 | 2 | `kind` | 消息类型枚举 |
| 8 | 4 | `flags` | 压缩、错误和扩展标记 |
| 12 | 8 | `request_id` | 连接内递增，响应复用请求号 |
| 20 | 4 | `payload_len` | 0 到 1 MiB |

解析要求如下。

- `magic`、`version`、`kind` 和 `payload_len` 必须先校验，再分配 payload 缓冲区。
- `request_id` 在同一连接中不能回绕。回绕前应关闭连接并重新建立。
- 未知 `kind` 返回 `UNSUPPORTED`，不能按已知消息猜测解析。
- `flags` 的未知位必须被忽略，除非消息类型要求严格识别。

## 3. 连接流程

```mermaid
sequenceDiagram
    participant C as Client agent
    participant H as Host agent

    C->>H: TLS ClientHello
    H-->>C: TLS ServerHello and certificate
    C->>H: HELLO(version, platform, capabilities)
    H-->>C: HELLO_ACK(version, limits)
    C->>H: AUTH(pairing or mTLS identity)
    H-->>C: AUTH_RESULT(principal, policy summary)
    C->>H: DEVICE_LIST
    H-->>C: DEVICE_LIST_RESULT
```

## 4. 消息定义

### 4.1 `HELLO`

请求字段

| Field | Type | Required | Constraint |
|---|---|---:|---|
| `protocol_versions` | repeated `uint32` | yes | 按降序排列 |
| `agent_version` | string | yes | SemVer，长度不超过 64 |
| `node_id` | bytes | yes | 16 到 32 字节 |
| `platform` | enum | yes | `LINUX`、`WINDOWS`、`MACOS`、`EMBEDDED` |
| `architecture` | string | yes | UTF-8，长度不超过 32 字节 |
| `modes` | repeated enum | yes | `TRANSPARENT`、`SDK` |
| `nonce` | bytes | yes | 32 字节随机数 |

响应字段

| Field | Type | Required | Constraint |
|---|---|---:|---|
| `selected_version` | `uint32` | yes | 双方支持的最高公共版本 |
| `server_node_id` | bytes | yes | 当前 Host 或 Relay 节点 |
| `limits` | message | yes | 传输、请求和队列上限 |
| `requires_auth` | bool | yes | 未认证时必须为 true |

### 4.2 `AUTH`

`AUTH` 使用 mTLS 身份作为主认证，pairing token 只在首次建立信任时使用。`certificate_fingerprint` 在 mTLS 已建立时为 32 字节，pairing bootstrap 可以省略。

| Field | Type | Required | Constraint |
|---|---|---:|---|
| `principal_id` | string | yes | 1 到 128 字节 |
| `pairing_token` | bytes | no | 一次性，默认 60 秒有效 |
| `certificate_fingerprint` | bytes | no | mTLS 场景为 SHA-256 的 32 字节 |
| `requested_device_ids` | repeated bytes | no | 每个设备 ID 为 16 字节 |

成功响应返回 `principal_id`、允许的设备过滤器、允许的模式和策略版本。失败时只返回通用错误码，避免泄露设备存在性。

### 4.3 `DEVICE_LIST`

未授权的 Client 只能获得经过脱敏的设备摘要。完整字符串描述符只在 `CLAIM` 授权后返回。

| Field | Type | Description |
|---|---|---|
| `device_id` | bytes | 稳定的 Agent 设备 ID |
| `display_name` | string | 用户可读名称 |
| `vendor_id`、`product_id` | `uint32` | USB 厂商和产品 ID |
| `capabilities` | repeated `Capability` | 控制、批量、中断、等时 |
| `state` | enum | `SHAREABLE`、`RESERVED`、`ACTIVE`、`BLOCKED`、`OFFLINE` |
| `descriptor_hash` | bytes | 用于检测设备变化 |

### 4.4 `CLAIM`

Client 申请独占租约。

| Field | Type | Required | Constraint |
|---|---|---:|---|
| `device_id` | bytes | yes | 必须来自已发现列表 |
| `mode` | enum | yes | `TRANSPARENT` 或 `SDK` |
| `requested_ttl_sec` | `uint32` | yes | 1 到 3600 |
| `capabilities` | repeated `Capability` | no | 不得超过设备能力矩阵 |
| `client_nonce` | bytes | yes | 32 字节相关性 nonce |

`CLAIM_GRANT` 返回以下内容。

- `lease_id`，随机生成的租约 ID。
- `fencing_token`，用于拒绝旧 session。
- `expires_at`，UTC 时间戳。
- `data_endpoint`，数据连接地址或 Relay 路由。
- `data_token`，一次性 token，只能打开一个数据连接。
- `descriptor_hash`，Host 在设备列表阶段提供的描述符摘要。

桌面 UI 的 `interface_allow_mask` 属于本地 IPC 策略扩展，当前不占用 v1 Protobuf 字段。它只在 SDK 模式生效，不能被透明模式端点当作设备级安全边界。

### 4.5 `OPEN_DATA`

Client 在单独 TLS 连接中发送 `OPEN_DATA`。Host 校验 `data_token`、`lease_id`、`fencing_token` 和 Client 证书后，发送 `DATA_READY`。随后连接切换到 USB/IP `v1.1.1` 数据帧。

### 4.6 `HEARTBEAT`

心跳每 5 秒发送一次，超过 15 秒没有有效心跳时进入恢复流程。

| Field | Type | Description |
|---|---|---|
| `lease_id` | bytes | 当前租约 |
| `fencing_token` | bytes | 8 字节租约 fencing token |
| `sent_at_unix_ms` | uint64 | 发送时间 |
| `inflight_urbs` | uint32 | 当前未完成请求 |
| `queue_depth` | uint32 | 当前队列深度 |
| `rtt_ms` | uint32 | 最近测得的 RTT |

### 4.7 `RELEASE`

Client 请求释放租约。Host 先停止接受新请求，再取消未完成请求，确认设备安全状态，最后恢复本地驱动并返回 `RELEASED`。

### 4.8 `ERROR`

错误响应包含 `code`、`retryable`、`detail_id` 和可选 `retry_after_ms`。`detail` 只在本地管理界面显示，网络对端不应依赖自然语言文本。

## 5. 错误码

| Code | Retryable | Meaning |
|---|---:|---|
| `UNAUTHENTICATED` | no | 身份未认证或证书无效 |
| `PERMISSION_DENIED` | no | 策略不允许当前操作 |
| `NOT_FOUND` | no | 设备或租约不存在 |
| `ALREADY_CLAIMED` | yes | 设备被其他 Client 占用 |
| `STALE_LEASE` | no | lease 或 fencing token 已过期 |
| `UNSUPPORTED` | no | 版本、平台或能力不支持 |
| `INVALID_ARGUMENT` | no | 字段格式或范围不合法 |
| `RESOURCE_EXHAUSTED` | yes | 队列、内存或并发配额已满 |
| `DEVICE_GONE` | no | 物理设备已拔出 |
| `DRIVER_BUSY` | yes | 本地驱动尚未释放设备 |
| `TRANSFER_FAILED` | depends | 单个 USB 请求失败 |
| `TRANSPORT_UNAVAILABLE` | yes | 当前网络路径不可用 |
| `INTERNAL` | no | Agent 内部错误，需查看 detail_id |

## 6. 本地 IPC

LendUSB（原名 PortBridge）当前使用[桌面本地 Agent](desktop-agent.md) 的父子进程匿名管道与原生 USB/IP 工具。其 JSON 操作不携带本协议的跨主机租约，不能将本地接入成功解释为控制面认证完成。

以下是常驻 Agent 的目标接口设计。控制台和 SDK 不直接连接 Host 的控制面端口。Agent 提供本地 IPC。

| 平台 | 默认方式 | 访问范围 |
|---|---|---|
| Linux | Unix domain socket | 文件权限和本地用户组 |
| macOS | Unix domain socket | 文件权限和用户批准 |
| Windows | Named pipe | DACL 绑定到本地用户和管理员组 |

本地 IPC 可以复用控制面消息，但必须重新执行本地身份检查。不能因为请求来自 loopback 就跳过授权。

## 7. 兼容性与演进

- `version` 使用整数主版本。主版本不兼容时拒绝连接。
- 新字段使用 Protobuf optional 字段或新消息类型，旧 Agent 必须忽略未知字段。
- 新的设备能力必须先出现在 `capabilities`，不能把旧枚举值重新解释成新的传输语义。
- USB/IP 数据面保持 `v1.1.1` 语义。扩展字段只能通过已协商的 capability，不修改已有 URB 字段含义。
- direct mode 是兼容性功能，不是安全默认值。启用时必须在诊断输出和审计日志中明确记录。

## 8. 最小示例

以下示例描述逻辑请求，实际线上使用 Protobuf 编码。

```json
{
  "kind": "CLAIM",
  "request_id": 42,
  "device_id": "base64url-device-id",
  "mode": "SDK",
  "requested_ttl_sec": 300,
  "capabilities": ["CONTROL", "BULK"],
  "client_nonce": "base64url-32-byte-nonce"
}
```

对应成功响应包含 `lease_id`、`fencing_token`、`expires_at` 和一次性 `data_token`。应用必须保存 `lease_id`，在关闭或异常退出时调用 `RELEASE`，超时则等待 Host 的租约回收。

## 9. Protobuf 冻结与参考实现

`schemas/control-plane.proto` 现已冻结为 v1 wire contract。字段编号、枚举编号、packed repeated 数字字段、身份 bytes 长度和错误码编号不能在兼容版本中修改。`fencing_token` 使用 8 字节 opaque bytes，避免不同语言把本机整数端序直接写入网络。

仓库提供三端无运行时依赖的参考 codec。Python 实现在 `src/usb_bridge/control_plane.py`，C99 实现在 `sdk/embedded/src/usb_bridge_control_codec.c`，Rust 实现在 `sdk/rust/control_plane_codec`。`tests/fixtures/control_plane/` 下的二进制 fixture 是三端共享的 wire source of truth，覆盖 `HELLO`、`CLAIM_GRANT` 和 `ERROR`，并验证未知字段忽略、非法 varint 拒绝和字段约束。

P0 模拟器仍使用 JSON 诊断 payload，因为它用于状态机故障注入，代码位于 `src/usb_bridge/`。生产控制面应使用冻结 Protobuf payload。嵌入式 SDK 继续保留固定 payload profile，以便没有 Protobuf runtime 的固件使用。该 profile 与 Protobuf codec 的兼容边界见 [[../sdk/embedded-sdk-design]]。
