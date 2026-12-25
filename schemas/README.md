---
title: LendUSB 控制面 schema v1
tags:
  - USB
  - protobuf
  - protocol
  - LendUSB
project: LendUSB
category: api
created: 2026-12-20
updated: 2026-12-25
source_repo: USB-IP
---

# LendUSB 控制面 schema v1（原 USB Bridge）

`schemas/control-plane.proto` 是桌面 Agent、嵌入式 codec 和未来 Relay 共享的 Protobuf v3 冻结文件。固定 24 字节 envelope 负责版本、消息类型、request ID 和 payload 长度，Protobuf 负责消息字段。

冻结范围包含字段编号、枚举编号、repeated 数字字段的 packed 形式、bytes 身份字段长度和错误码。`protoc` 生成代码可以替换手写参考实现，但不能改变这些 wire 约束。

仓库同时保存 `control-plane.desc` 作为 descriptor 基线。它由以下命令生成，不包含 source location，便于不同环境比较 schema 结构。

```powershell
protoc --proto_path=schemas --descriptor_set_out=schemas/control-plane.desc --include_imports schemas/control-plane.proto
```

## 已冻结的 wire 约束

- `Hello.protocol_versions` 和 `Hello.modes` 使用 packed repeated 字段，按字段号升序 canonical 编码。
- `node_id` 为 16 到 32 字节，`nonce` 为 32 字节，`device_id` 和 `lease_id` 为 16 字节。
- `fencing_token` 为 8 字节 opaque bytes，禁止按本机整数端序直接发送。
- `requested_ttl_sec` 的有效范围为 1 到 3600，`data_token` 最多 64 字节。
- 参考 codec 为固定内存实现，`protocol_versions`、`modes` 和 capability repeated 字段最多 8 项。
- `Error.Code` 的 1 到 13 编号已经占用，新的错误只能追加编号。
- 解码器必须拒绝截断 length-delimited 字段、超过 64 位的 varint 和未知 wire type，同时忽略合法未知字段。

当前 P0 Python 模拟器继续使用 JSON 诊断 payload，C SDK 默认继续使用固定二进制 profile。两者都围绕这份 schema 的字段和状态语义演进，生产控制面使用本页列出的 Protobuf codec 和兼容测试。

## 生成约束

- 不在消息中复用已经发布过的字段编号。
- 新字段先以 optional 语义增加，旧端忽略未知字段。
- `bytes` 形式的 `device_id`、`lease_id` 和 `data_token` 不允许在日志中输出明文。
- 设备 capability 由策略控制，新增 capability 不能改变旧枚举值含义。
- `Error.Code` 只承载机器可读结果，自然语言诊断通过 `detail_id` 查询本地日志。

## 参考 codec 和兼容测试

仓库提供不依赖生成器的参考实现和共享 fixture。

| 语言 | 实现 | 验证入口 |
|---|---|---|
| Python | `src/usb_bridge/control_plane.py` | `tests/test_control_plane_codec.py` |
| C99 | `sdk/embedded/include/usb_bridge_control_codec.h` 与 `sdk/embedded/src/usb_bridge_control_codec.c` | `usb_bridge_control_codec_test` CTest |
| Rust | `sdk/rust/control_plane_codec` | `cargo test` |

三端都验证 `HELLO`、`CLAIM_GRANT` 和 `ERROR` 的完全相同字节，以及未知字段兼容和非法 varint 拒绝。Rust codec 另外覆盖 schema 的全部消息并执行 round-trip。fixture 位于 `tests/fixtures/control_plane/`，新增消息必须先加入 fixture 和跨语言测试再进入生产状态机。

CI 会在三个操作系矩阵 runner 中生成 Python 和 prost Rust 临时代码，并在 Ubuntu runner 中额外使用 `protobuf-c` 生成 C 代码。生成 C、生成 Rust 与手写 codec 都必须通过共享 fixture，descriptor diff 则阻止未同步更新基线的 schema 变更。
