---
title: LendUSB 0.6 用户态 Rust USB SDK
tags: [LendUSB, Linux, USB-IP, macOS, Rust]
project: LendUSB
category: sdk
created: 2026-12-25
updated: 2026-12-26
source_repo: USB-IP
---

# LendUSB 0.6 用户态 Rust USB SDK（原 PortBridge）

这是开发者预览接口，随桌面库 `portbridge_lib::sdk` 提供。目标是让应用在没有虚拟 USB 驱动时直接访问已授权设备。macOS 只规划这种访问方式，原生构建与硬件验证结果见[验收记录](../verification/desktop-0.6.md)。无系统 COM 口、透明挂载、等时传输或自动重放。

## 运行示例

先用桌面应用完成两台电脑的配对，在共享端共享一个专用测试设备。退出接入端托盘，并停止占用同一身份库的后台服务，让出当前用户的身份锁。共享端保持运行。以下命令从仓库根目录运行，需要桌面构建环境。请将示例地址替换为已配对主机的私网地址。第一次只列出设备，第二次将命令中的“设备ID”换为列表末尾的完整设备 ID。

```bash
cd apps/portbridge-web/src-tauri
cargo run --example usb_descriptor -- 10.80.0.11
cargo run --example usb_descriptor -- 10.80.0.11 "设备ID"
```

示例只申请所选设备的使用权，发出一次标准 GET_DESCRIPTOR，打印实际回读字节后关闭通道。SDK 没有独立添加信任的接口。每个进程在普通同步线程持有一个 Client，异步宿主应把整个生命周期放在专用阻塞线程中，避免嵌套 Tokio 运行时。

```mermaid
sequenceDiagram
    participant C as "应用与 SDK"
    participant H as "已配对共享端"
    participant U as "原生 USB/IP"
    C->>H: 双向认证后枚举
    C->>H: 选择设备并申请
    opt 需要人工授权
        H-->>C: 返回本次票据
        C->>H: 查询同一票据并在获准后继续
    end
    H->>U: 导入核对过的接口
    U-->>C: 通过共享端返回设备信息
    C->>H: 发送单个 USB 请求
    H->>U: 转发
    U-->>C: 通过共享端返回结果
    C->>H: 关闭会话
```

## API

所有调用返回 `Result<T, IpcErrorPayload>`。错误字段为 `code: String`、`message: String`、`retryable: bool` 和 `detail_id: String`。以下列出成功类型，参数均必填。

| 调用 | 成功类型 | 约束 |
|---|---|---|
| `Client::new()` | `Client` | 加载当前账号的身份与配对库，独占锁，不监听网络 |
| `client.list(host: Ipv4Addr)` | `Vec<DeviceInfo>` | 仅私网已配对主机。id、busid、vid_pid、name 均为 String |
| `client.open(host: Ipv4Addr, id: &str)` | `Session<'_>` | 用枚举得到的 64 位十六进制摘要重新查找。审批轮询预算 60 秒，另计连接、导入与取消时间 |
| `session.descriptor()` | `Vec<u8>` | 标准设备描述符，最长 18 字节，短读不会填充 |
| `session.control(setup: [u8; 8], data: &mut [u8])` | `usize` | 端点 0。wLength 小端值等于缓冲区长度，最大 65535 字节 |
| `session.bulk(address: u8, data: &mut [u8])` | `usize` | 批量端点，最大 65536 字节 |
| `session.interrupt(address: u8, interval: u16, data: &mut [u8])` | `usize` | 中断端点，最大 65536 字节。间隔 1 到 65535，按设备速度使用帧或微帧 |
| `session.close()` | `()` | 消费会话，主动发送 TLS 关闭通知 |

传输方法需要可变会话。端点地址低四位为 1 到 15，位 4 到 6 必须为零，最高位为 1 表示 IN。控制请求方向来自 bmRequestType。OUT 发送缓冲区内容，IN 仅前 n 个字节有效。调用方根据设备协议选择端点和间隔，每次最多一笔在途传输，超时 10 秒。用户自定义控制和 OUT 请求可能改变设备状态。

`SECURITY_UNAVAILABLE` 表示身份锁或密钥不可用。`PAIR_REQUIRED` 表示未配对或身份变化。`INVALID_ARGUMENT` 表示参数错误。`PERMISSION_DENIED` 表示审批未通过。`DEVICE_GONE` 表示设备身份变化。`TRANSPORT_UNAVAILABLE` 表示连接失败。`TRANSFER_FAILED` 表示传输被拒绝、响应异常或超时，会话随即失效。写入结果未知时必须由调用者先核实状态。该 API 独立于嵌入式 C SDK，不改变冻结的控制面 Protobuf。
