---
title: Protobuf 跨语言 fixture 验证记录
tags:
  - USB
  - protobuf
  - troubleshooting
project: LendUSB
category: troubleshooting
created: 2026-12-20
updated: 2026-12-20
source_repo: USB-IP
---

# Protobuf 跨语言 fixture 验证记录

## 症状与复现命令

在 C99 codec 首次运行时，`test_control_plane_codec` 的 HELLO fixture 比较失败。失败命令如下。

```powershell
gcc -std=c99 -Wall -Wextra -Werror -pedantic -Isdk/embedded/include `
  sdk/embedded/src/usb_bridge_control_codec.c `
  sdk/embedded/tests/test_control_plane_codec.c -o .tmp_control_codec_test.exe
./.tmp_control_codec_test.exe
```

观察到 C encoder 输出的 `node_id` 是 `00 01 02 ... 0f`，fixture 约定的 node ID 是 `00 11 22 ... ff`。

## 根因

Python fixture 使用了协议示例中的 16 字节 node ID，而 C 测试初始化时错误地把循环下标直接写入 node ID。codec wire 实现本身的 field key、length 和 varint 均已与 fixture 对齐。

## 已排除路径

- 没有修改 schema 或调整 fixture 来掩盖 C 测试错误。
- 没有放宽 node ID 长度约束。固定长度约束仍由 Python、C 和 Rust decoder 执行。
- 没有把 fencing token 改成整数。它保持 8 字节 opaque bytes，避免端序差异。

## 已验证修复

将 C 测试 node ID 改为与 fixture 相同的明确 16 字节数组后，严格 GCC 编译和 CTest 均通过。

```text
Python unittest: 26 passed
CMake/CTest: 2 passed
fixture SHA-256: hello.bin d2b9febcc0250f6d5504a7ce850eb5efc19053711fa6509208572a5ea0fc650c
```

## 预防清单

- 新 fixture 先由 Python canonical encoder 生成，再让 C/Rust 测试读取或复现同一 bytes。
- 每个 fixture 记录 SHA-256，跨语言测试同时验证 encode 和 decode。
- C 测试构造身份字段时使用明确字节数组，不用循环下标假设示例格式。
- schema 字段编号、packed 约定或 token 长度变化时，先更新三端契约测试并记录兼容性决定。

## 追加问题：repeated packed 字段的分段语义

### 症状与复现命令

Rust 全量消息测试加入两个合法的 capability packed segment 后，decoder 只保留最后一个 segment。

```powershell
cargo test --manifest-path sdk/rust/control_plane_codec/Cargo.toml --test full_messages repeated_packed_capabilities_are_appended_across_segments
```

Red 阶段观察到解码结果只有 `Interrupt`，缺少前一段的 `Control` 和 `Bulk`。

### 根因

`DeviceSummary.capabilities` 和 `Claim.capabilities` 的 packed 分支直接替换了当前 vector。Protobuf 允许同一个 repeated 字段出现多个 length-delimited segment，decoder 必须按 wire 顺序追加并继续执行总数限制。

### 已排除路径

- 没有修改 schema 的 packed 约定，也没有要求发送端把多个 segment 强制合并成一个字段。
- 没有放宽 capability 枚举或 repeated 数量上限。

### 已验证修复

两个 decoder 分支现在先解码当前 segment，再追加到已有 vector，并在合并后检查最多 8 项。原失败测试已转 Green。

```text
cargo test --manifest-path sdk/rust/control_plane_codec/Cargo.toml --all-targets
4 个 compatibility 测试通过，3 个 full-message 测试通过
```

### 预防清单

- repeated packed 字段测试至少覆盖多个 segment、packed/unpacked 混合和数量上限。
- decoder 对 repeated 字段使用追加语义，不能在每个 segment 到达时重新赋值。
- 跨语言 fixture 之外，保留 schema 全量消息 round-trip 和边界 wire 测试。

## 本机 CMake 生成器差异

### 症状与复现命令

Windows 本机直接使用默认 CMake 生成器后运行 `ctest --test-dir .tmp_embedded_build --output-on-failure`，两个测试显示 `Not Run`，并提示缺少配置参数。

### 根因

默认生成器是 Visual Studio 多配置工程。CTest 需要额外的 `-C Release`，而 Ubuntu CI 使用单配置 Unix Makefiles，不需要这个参数。

### 已验证修复

本机改用 MinGW 单配置生成器后，CMake 构建和两个 CTest 均通过。GitHub Actions 保留默认 Ubuntu 生成器，命令保持简洁。

### 预防清单

- Windows 多配置构建使用 `ctest -C Release`，或显式选择 MinGW 生成器。
- CI 先固定 runner 和生成器，再复用对应的 CTest 命令。

## 环境限制

### Python 生成器与 runtime 版本约束

- 症状：开发机的 `protoc 37.1` 生成 Python 模块时，加载固定的 `protobuf 5.28.3` runtime 会报 major-version mismatch。
- 根因：生成代码携带 protobuf major 7 的版本标记，runtime 仍是 major 5。
- 修复：CI 固定 `protoc 27.3` 与 `protobuf 5.28.3`。本地 Python 生成检查使用 `grpcio-tools 27.2`，`protoc 37.1` 仅用于 prost Rust 和 descriptor 交叉验证。

```powershell
python -m grpc_tools.protoc --proto_path=schemas --python_out=$temp schemas/control-plane.proto
python ci/verify_generated_codec.py --generated-dir $temp
```

- 开发机的 Scoop `protoc 37.1` 仅用于 prost Rust 生成和 descriptor 交叉验证。Python 生成代码检查使用 `grpcio-tools` 内置 `libprotoc 27.2`, 因为它与固定的 `protobuf 5.28.3` runtime 匹配。WSL Ubuntu 24.04 使用 `protoc 27.3` 和 protobuf-c 1.4.1 运行了生成 C 探针。GitHub Actions 固定使用 `protoc 27.3`, Python、protobuf-c C、C99 和 Rust Cargo 测试在同一 job 中执行, descriptor baseline 也在 CI 中比较。

## 本地跨平台 matrix 验证

Windows 和 WSL Ubuntu 使用同一份 workflow 步骤运行了完整验收。

- Windows 使用临时 `protoc 27.3`，Python 3.11.9、protobuf 5.28.3。Python 26 个、CTest 2 个、Rust 手写 7 个和生成 Rust 3 个全部通过。
- WSL Ubuntu 24.04 使用 `protoc 27.3`、protobuf-c 1.4.1、GCC 13.3、CMake 3.28.3 和 Rust 1.100.1。Python 3.12.3 与 workflow 的 3.11 不同，其余步骤和版本均已完整执行。
- 两条 leg 都通过 descriptor diff、生成 Python 兼容、Python unittest、CMake/CTest 和 Rust 兼容性。Ubuntu 额外通过 protobuf-c C pack/unpack 探针。
