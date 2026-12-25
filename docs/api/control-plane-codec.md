---
title: LendUSB Protobuf codec 参考接口
tags:
  - USB
  - protobuf
  - codec
  - compatibility
project: LendUSB
category: api
created: 2026-12-20
updated: 2026-12-20
source_repo: USB-IP
---

# LendUSB Protobuf codec 参考接口（原 USB Bridge）

本文描述冻结 `schemas/control-plane.proto` 的三种无运行时依赖参考实现。生产项目可以替换为 `protoc`、`prost` 或 `protobuf-c` 生成代码，必须保持相同字段编号和 fixture bytes。

## 调用流程

```mermaid
sequenceDiagram
    participant App as 应用状态机
    participant Codec as 语言 codec
    participant Wire as USBX envelope
    App->>Codec: 结构化消息和字段约束
    Codec-->>App: canonical Protobuf bytes
    App->>Wire: kind、request_id、payload_len
    Wire-->>App: 收到完整 payload
    App->>Codec: decode(payload)
    Codec-->>App: 结构化消息或明确错误
```

## Python

模块为 `usb_bridge.control_plane`。

```python
message = Hello(
    protocol_versions=(1,),
    agent_version="usbbridge-1.0.0",
    node_id=bytes.fromhex("00112233445566778899aabbccddeeff"),
    platform=Platform.LINUX,
    architecture="x86_64",
    modes=(Mode.SDK,),
    nonce=bytes(range(32)),
)
wire_bytes = encode_hello(message)
decoded = decode_hello(wire_bytes)
```

`encode_hello`、`encode_claim_grant` 和 `encode_error` 返回 `bytes`。对应 decode 函数接收单个完整 payload，返回不可变 dataclass。非法 varint、截断字段、未知枚举、固定长度错误和超出范围字段抛出 `CodecError`。未知合法字段会被忽略。

## C99

公共头文件为 `sdk/embedded/include/usb_bridge_control_codec.h`。调用方提供输出缓冲区。

```c
uint8_t payload[256];
size_t payload_length = 0u;
ub_pb_hello_t hello = {0};
hello.protocol_versions[0] = 1u;
hello.protocol_version_count = 1u;
/* 其余必填字段按 schema 约束填充。 */
ub_pb_result_t result = ub_pb_encode_hello(
    &hello, payload, sizeof(payload), &payload_length);
```

返回 `UB_PB_OK` 表示成功。`UB_PB_ERR_BUFFER_TOO_SMALL` 表示调用方 buffer 不能容纳完整结果，`UB_PB_ERR_MALFORMED` 表示 wire bytes 损坏，`UB_PB_ERR_CONSTRAINT` 表示消息字段违反 schema 约束，`UB_PB_ERR_INVALID_ARGUMENT` 表示指针或长度参数无效。codec 不分配堆内存，不保存输入 buffer。

## Rust

crate 位于 `sdk/rust/control_plane_codec`，没有第三方依赖。

```rust
let bytes = encode_error(&ErrorMessage {
    code: ErrorCode::StaleLease,
    retryable: true,
    retry_after_ms: 250,
    detail_id: String::from("lease.expired"),
})?;
let decoded = decode_error(&bytes)?;
```

Rust codec 返回 `Result<T, CodecError>`。crate 已覆盖 schema 的全部消息，`cargo test` 会读取与 Python、C 共用的 `tests/fixtures/control_plane/` 文件，并执行全量消息 round-trip。repeated packed 字段允许多个合法 segment，decoder 会按 wire 顺序追加并执行总数限制。

## 兼容性和边界

- `HELLO`、`CLAIM_GRANT` 和 `ERROR` fixture 是当前跨语言兼容基线。
- repeated 数字字段使用 packed encoding，编码字段按编号升序排列。
- `node_id` 为 16 到 32 字节，`nonce` 为 32 字节，`device_id` 和 `lease_id` 为 16 字节，`fencing_token` 为 8 字节。
- codec 不负责 24 字节 `USBX` envelope、TLS、重试、租约状态机或 USB/IP 数据面。
- JSON P0 profile、固定内存 embedded profile 和 Protobuf profile 不能在一个连接中混用。连接建立时必须先协商 payload profile。

## 验证命令

```powershell
$env:PYTHONPATH = "src"
python -m unittest discover -s tests -p "test_control_plane_codec.py" -v
cmake -S sdk/embedded -B .tmp_embedded_build -G "MinGW Makefiles"
cmake --build .tmp_embedded_build --config Release
ctest --test-dir .tmp_embedded_build --output-on-failure
cargo test --manifest-path sdk/rust/control_plane_codec/Cargo.toml --all-targets
```

当前开发机已提供 Rust 1.100.1，Rust 命令可直接执行。CI 应固定运行同一 Cargo 命令并保留共享 fixture。

## CI 生成代码校验

`.github/workflows/ci.yml` 在 `ubuntu-24.04`、`windows-2025` 和 `macos-15` 矩阵中安装固定版本的 `protoc` 和 Python `protobuf` runtime。每个 runner 都会从 `schemas/control-plane.proto` 生成 Python classes 和 descriptor，再运行 `ci/verify_generated_codec.py`。该脚本对 `HELLO`、`CLAIM_GRANT` 和 `ERROR` 分别验证生成 codec 与手写 codec 的双向兼容。

- 生成 message class 编码结果与共享 fixture 完全一致。
- 手写 Python codec 的 bytes 能被生成 message class 解码。
- 生成 message class 解码后的字段与手写 codec 解码结果一致。

三个 runner 都会运行 Python、C99、CTest 和 Rust 测试。生成的 `control_plane_pb2.py` 只存在于对应 CI 工作目录，不纳入仓库版本控制。

Ubuntu runner 额外使用 `protobuf-c` 生成 C 文件，并编译 `ci/generated_c_compat.c`。该探针让生成 C encoder 与手写 C99 encoder 对比全部三个冻结 fixture，也让生成 C decoder 直接读取这些 fixture。Rust 部分在三个 runner 上使用 `prost-build` 生成临时 module，`ci/generated_rust_compat` 将其与手写 Rust codec 逐个比较。

`schemas/control-plane.desc` 是不含 source location 的 `FileDescriptorSet` 基线。CI 重新生成 descriptor 后运行 `ci/check_descriptor.py`，字节不一致时输出 text-format unified diff。
- CI 固定使用 `protoc` 27.3, Python `protobuf` 5.28.3 和 Ubuntu 24.04。开发机的 `grpcio-tools` 27.2 用于 Python 生成检查, Scoop 提供的 `protoc` 37.1 用于 prost Rust 和 descriptor 交叉验证。

本地等价命令需要一个可用的 `protoc` 和 `protobuf` Python runtime。

```powershell
protoc --proto_path=schemas --python_out=.ci_generated schemas/control-plane.proto
protoc --proto_path=schemas --descriptor_set_out=.ci_generated/control-plane.desc --include_imports schemas/control-plane.proto
protoc --proto_path=schemas --c_out=.ci_generated schemas/control-plane.proto
python ci/check_descriptor.py --expected schemas/control-plane.desc --actual .ci_generated/control-plane.desc
python ci/verify_generated_codec.py --generated-dir .ci_generated
cargo test --manifest-path ci/generated_rust_compat/Cargo.toml --all-targets
```
