---
title: LendUSB control-plane wire fixtures
tags:
  - USB
  - protobuf
  - fixture
  - LendUSB
project: LendUSB
category: verification
created: 2026-12-20
updated: 2026-12-25
source_repo: USB-IP
---

# Control-plane wire fixtures

这些二进制文件是 Python、C99 和 Rust codec 共用的 canonical Protobuf bytes。字段按编号升序编码，repeated 数字字段使用 packed 形式。

| 文件 | message | SHA-256 |
|---|---|---|
| `hello.bin` | `Hello` | `d2b9febcc0250f6d5504a7ce850eb5efc19053711fa6509208572a5ea0fc650c` |
| `claim_grant.bin` | `ClaimGrant` | `1dedac8bad4e4f1c8968b2f38f871e27a70f0d865f7a660765a6210eeb1cdd26` |
| `error.bin` | `Error` | `cd53275b3ef862a3bd1eb507a37491586e5aac9fe7dd9bf1f490931f8c64bb6a` |

修改 schema 字段编号、枚举值或 canonical 编码时，必须先更新三端测试和 SHA-256，并在协议评审中记录兼容性影响。
