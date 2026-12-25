---
title: LendUSB 嵌入式 SDK 设计与接口
tags:
  - USB
  - embedded
  - SDK
  - C99
  - LendUSB
project: LendUSB
category: sdk
created: 2026-12-20
updated: 2026-12-20
source_repo: USB-IP
---

# LendUSB 嵌入式 SDK 设计与接口（原 USB Bridge）

## 1. 目标

嵌入式 SDK 让 MCU、RTOS 设备或轻量 Linux 设备通过一个小型、非阻塞、无堆内存的客户端状态机连接 LendUSB（原 USB Bridge）Host。SDK 负责握手、认证、租约、心跳和释放，USB 控制器、网络栈和任务调度由产品固件提供。

SDK 的外部接口保持较小的深度。应用只需要提供发送回调、固定发送缓冲区、固定接收缓冲区和状态回调，复杂的 envelope、request ID、fencing token 和恢复状态都由 SDK 管理。

## 2. 设计约束

- C99，兼容裸机和 RTOS。
- 不调用 `malloc`、`free`、文件系统或线程 API。
- 所有网络发送通过非阻塞 `transport.send` 回调完成。
- `ub_client_feed` 和 `ub_client_poll` 由产品主循环或专用任务调用，不在 USB ISR 或网络 ISR 中调用。
- 调用方拥有 `ub_client_t`、TX buffer 和 RX buffer 的生命周期。
- SDK 不保存设备业务 payload，不记录密钥和 USB 数据日志。
- 首版只封装控制面和租约。透明 USB 总线或 bulk/interrupt 数据面由平台适配层继续实现。

## 3. 状态机

```mermaid
stateDiagram-v2
    [*] --> RESET
    RESET --> HELLO_SENT: ub_client_start
    HELLO_SENT --> AUTH_SENT: receive HELLO_ACK
    AUTH_SENT --> READY: receive AUTH_RESULT accepted
    AUTH_SENT --> ERROR: auth rejected
    READY --> CLAIMING: ub_client_claim
    CLAIMING --> ACTIVE: receive CLAIM_GRANT
    CLAIMING --> ERROR: receive ERROR
    ACTIVE --> ACTIVE: ub_client_poll sends HEARTBEAT
    ACTIVE --> RELEASING: ub_client_release
    ACTIVE --> ERROR: lease expired or stale
    RELEASING --> READY: receive RELEASED
    RELEASING --> ERROR: release rejected
    ERROR --> RESET: application reinitializes context
```

## 4. 内存和执行模型

| 资源 | 默认要求 | 所有者 |
|---|---:|---|
| `ub_client_t` | 静态或栈上分配 | 应用固件 |
| TX buffer | 至少 `280` 字节 | 应用固件 |
| RX buffer | 至少 `280` 字节 | 应用固件 |
| 最大 envelope payload | `256` 字节 | SDK 固定上限 |
| principal | 最多 `64` 字节 | SDK 内部复制 |
| pairing token | 最多 `64` 字节 | SDK 内部复制 |
| 活跃租约 | 每个 client 一个 | SDK 内部保存 |

如果设备需要更大的描述符或传输控制 payload，应在 SDK 上层增加分片协议，不直接提高固定 buffer 上限。

## 5. 公共接口

头文件位于 [`sdk/embedded/include/usb_bridge_embedded.h`](../../sdk/embedded/include/usb_bridge_embedded.h)，参考实现位于 [`sdk/embedded/src/usb_bridge_embedded.c`](../../sdk/embedded/src/usb_bridge_embedded.c)。

| 函数 | 前置条件 | 行为 |
|---|---|---|
| `ub_client_init` | 配置、回调和 buffer 非空，buffer 至少 280 字节 | 复制认证材料，状态变为 `RESET` |
| `ub_client_start` | 当前状态为 `RESET` | 发送 HELLO，状态变为 `HELLO_SENT` |
| `ub_client_feed` | 输入是网络收到的任意分片 | 缓存、解析完整帧并推进状态 |
| `ub_client_poll` | 可在主循环周期调用 | 发送心跳或报告租约过期 |
| `ub_client_claim` | 当前状态为 `READY` | 发送 claim，状态变为 `CLAIMING` |
| `ub_client_release` | 当前状态为 `ACTIVE` | 发送 release，状态变为 `RELEASING` |
| `ub_client_state` | client 可为空 | 返回当前状态，空指针返回 `ERROR` |

### 5.1 transport.send 合约

- SDK 只在调用期间读取 TX buffer。
- 返回 `0` 表示底层已经接受整帧，SDK 可以复用 buffer。
- 返回非零表示发送失败，SDK 返回 `UB_ERR_TRANSPORT`，不会自动重放带副作用的请求。
- 回调不得阻塞等待远端响应。TLS、TCP 或串口发送队列由产品网络适配层处理。

### 5.2 错误码

| 错误码 | 含义 | 应用动作 |
|---|---|---|
| `UB_OK` | 成功 | 继续主循环 |
| `UB_INCOMPLETE` | 收到部分帧 | 等待更多网络字节 |
| `UB_ERR_INVALID_ARGUMENT` | 参数或配置不合法 | 修复配置后重新初始化 |
| `UB_ERR_BUFFER_TOO_SMALL` | buffer 或帧太大 | 增大 buffer 或拒绝设备 |
| `UB_ERR_PROTOCOL` | magic、版本、长度或消息类型错误 | 关闭连接并重新握手 |
| `UB_ERR_TRANSPORT` | 发送回调失败 | 由应用重建网络连接 |
| `UB_ERR_NOT_READY` | 当前状态不能执行操作 | 读取 `ub_client_state` |
| `UB_ERR_BUSY` | 握手或释放仍在进行 | 等待状态回调 |
| `UB_ERR_STALE_LEASE` | fencing token 过期或租约失效 | 丢弃设备句柄并重新 claim |
| `UB_ERR_AUTH` | 认证失败 | 重新配对或停止连接 |
| `UB_ERR_EXPIRED` | 租约时间已到 | 重新 claim，不重放 OUT 请求 |

## 6. 嵌入式控制帧格式

### 6.1 Envelope

SDK 使用与 P0 相同的 24 字节网络字节序头。

| Offset | Length | Field |
|---:|---:|---|
| 0 | 4 | ASCII `USBX` |
| 4 | 2 | `version = 1` |
| 6 | 2 | `message_kind` |
| 8 | 4 | `flags = 0` |
| 12 | 8 | connection-local `request_id` |
| 20 | 4 | payload length，最大 256 |

### 6.2 固定 payload

| 消息 | Payload |
|---|---|
| `HELLO` | protocol version、平台标识、SDK mode capability |
| `AUTH` | principal length + principal + token length + token |
| `CLAIM` | 16 字节 device ID、1 字节 mode、4 字节 TTL |
| `CLAIM_GRANT` | 16 字节 device ID、16 字节 lease ID、8 字节 fencing token、8 字节到期时间、1 字节 state |
| `HEARTBEAT` | 16 字节 lease ID、8 字节 fencing token |
| `RELEASE` | 16 字节 lease ID、8 字节 fencing token |
| `ERROR` | 2 字节 wire error code、1 字节 retryable |

这个固定 payload 是嵌入式 profile，目标是让固件在没有 Protobuf runtime 的情况下工作。它只与同一 profile 的 Agent 互通，不能把 payload 直接当作 `control-plane.proto` 的 Protobuf bytes。需要加入跨平台控制面时，使用 `usb_bridge_control_codec.h` 中的固定内存 Protobuf codec，并以 `tests/fixtures/control_plane/` 作为 wire compatibility 依据。Protobuf profile 与固定 profile 必须通过连接能力协商，不能在同一连接中混用。

### 6.3 Protobuf codec

`sdk/embedded/include/usb_bridge_control_codec.h` 和对应 C99 实现覆盖冻结 schema 的 `HELLO`、`CLAIM_GRANT`、`ERROR` fixture，以及 SDK 握手、认证、claim、心跳和释放所需的基础消息。codec 不使用堆内存或外部 Protobuf runtime，调用方提供输出缓冲区。所有 bytes 字段按 schema 约束校验，`fencing_token` 固定为 8 字节 opaque bytes。

## 7. 集成示例

```c
#include "usb_bridge_embedded.h"

static uint8_t tx_buffer[512];
static uint8_t rx_buffer[512];
static ub_client_t client;

static int network_send(void *context, const uint8_t *data, size_t length) {
    return network_queue_frame(context, data, length);
}

void bridge_start(void *network_context) {
    ub_client_config_t config = {0};
    config.transport.context = network_context;
    config.transport.send = network_send;
    config.tx_buffer = tx_buffer;
    config.tx_capacity = sizeof(tx_buffer);
    config.rx_buffer = rx_buffer;
    config.rx_capacity = sizeof(rx_buffer);
    config.principal = "sensor-node-01";
    config.principal_length = 14u;
    config.pairing_token = pairing_token;
    config.pairing_token_length = 16u;
    config.heartbeat_interval_ms = 5000u;
    ub_client_init(&client, &config);
    ub_client_start(&client);
}

void bridge_network_rx(const uint8_t *data, size_t length) {
    ub_client_feed(&client, data, length);
}

void bridge_main_loop(uint64_t now_ms) {
    ub_client_poll(&client, now_ms);
}
```

应用必须检查每个返回值，并把 `ERROR` 状态视为当前设备句柄不可继续使用。SDK 不替应用决定是否重新连接。

## 8. 安全边界

- pairing token 只作为首次建立信任的材料，不能直接当长期密码。
- SDK 不实现 TLS。建议由 MCU TLS 库或上游安全网关提供加密连接。
- 如果设备没有硬件安全存储，pairing token 至少应存放在受保护的 Flash 区域，并限制导出调试接口。
- `fencing_token` 由 Host 生成，嵌入式设备只保存当前值，不能自行递增或复用旧 token。
- 网络重连后必须重新完成 HELLO、AUTH 和 CLAIM。SDK 不自动重放 OUT 请求。

## 9. 平台适配

- 裸机或 RTOS 使用一个网络任务接收数据，把字节分片提交给 `ub_client_feed`。
- `transport.send` 只把 frame 放入网络发送队列，DMA 完成中断只更新队列状态。
- 需要透明 USB 设备时，嵌入式侧还要提供 USB host controller 或设备代理适配层。SDK 本身不假设 MCU 具有虚拟 USB 总线。
- 需要离线运行时，可以仅使用 SDK 的 lease 和设备认证部分，把 USB payload 交给本地 USB 栈。

## 10. 已知限制

- 当前 C 参考状态机仍默认使用固定 payload profile，不包含 TLS 或 USB bulk 数据面。Protobuf codec 作为独立可选层提供，接入产品时必须让 Host 和 SDK 同时选择同一 profile。
- P0 Python 模拟器使用 JSON 诊断 payload。它与固定 payload 和 Protobuf payload 都共享 envelope 常量和消息编号，但三种 payload 不能直接互换。
- Rust fixture 测试源代码已加入仓库。当前开发环境已安装 Cargo，本机可执行 `cargo test --manifest-path sdk/rust/control_plane_codec/Cargo.toml --all-targets`，CI 仍应保留同一命令。
