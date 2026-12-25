---
title: LendUSB Rust control-plane codec
tags:
  - USB
  - Rust
  - protobuf
  - LendUSB
project: LendUSB
category: sdk
created: 2026-12-20
updated: 2026-12-25
source_repo: USB-IP
---

# LendUSB Rust control-plane codec（原 USB Bridge）

这个 crate 使用 Rust 标准库实现冻结 `schemas/control-plane.proto` 的完整消息 codec，不依赖 `prost` 或 protobuf runtime。编码器输出字段号升序的 canonical bytes，解码器忽略合法未知字段并拒绝截断、非法 varint、未知枚举和字段约束错误。

## 公共消息

crate 覆盖 `Limits`、`Hello`、`HelloAck`、`Auth`、`AuthResult`、`DeviceSummary`、`DeviceListResult`、`Claim`、`ClaimGrant`、`OpenData`、`DataReady`、`Heartbeat`、`HeartbeatAck`、`Release`、`Released` 和 `ErrorMessage`。

每个消息提供 `encode_<message>` 与 `decode_<message>` 函数，返回 `Result<T, CodecError>`。`fencing_token` 固定为 8 字节，设备和租约 ID 固定为 16 字节，`Hello.nonce` 与 `Claim.client_nonce` 固定为 32 字节。

## 验证

```powershell
cargo test --manifest-path sdk/rust/control_plane_codec/Cargo.toml --all-targets
```

`compatibility.rs` 使用 Python 和 C 共用的 `HELLO`、`CLAIM_GRANT`、`ERROR` fixture。`full_messages.rs` 对 schema 中全部消息执行 encode/decode round-trip，并检查嵌套消息、repeated capability 字段以及多个 packed segment 的追加语义。
