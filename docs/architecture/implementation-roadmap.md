---
title: LendUSB 实施路线与仓库结构
tags:
  - USB
  - roadmap
  - Rust
  - implementation
project: LendUSB
category: architecture
created: 2026-12-20
updated: 2026-12-26
source_repo: USB-IP
---

# LendUSB 实施路线与仓库结构（原 USB Bridge）

本页按技术阶段组织。桌面版功能优先级、UX 实机验收和后续发布方向见 [LendUSB 版本计划](version-roadmap.md)。

## 1. 推荐仓库结构

```text
usb-ip/
├── crates/
│   ├── protocol/          # 控制面 envelope、Protobuf、错误码
│   ├── usbip-codec/       # USB/IP v1.1.1 编解码和边界校验
│   ├── session/           # TLS、HELLO、AUTH、心跳和重连
│   ├── lease/             # 设备身份、租约、fencing token 和策略
│   ├── host-adapter/      # HostAdapter trait 与平台实现
│   ├── client-adapter/    # ClientAdapter trait 与平台实现
│   ├── sdk/               # SDK 模式 API 和语言绑定入口
│   ├── agent/             # 后台服务、IPC、日志、指标、doctor
│   └── test-fixtures/     # 协议、设备描述符和故障注入夹具
├── platforms/
│   ├── linux/
│   ├── windows/
│   └── macos/
├── apps/
│   ├── cli/
│   └── console/           # Tauri 或其他桌面壳，禁止直接触碰驱动
├── schemas/
│   ├── control-plane.proto
│   └── device-capabilities.yaml
├── docs/
└── tests/
    ├── protocol/
    ├── integration/
    ├── hardware/
    └── fuzz/
```

核心 Agent 使用 Rust。驱动和系统扩展保留平台原生语言边界，所有跨边界调用都通过稳定的 C ABI 或本地 IPC，不把平台类型泄露到控制面协议。

## 2. 阶段交付

### P0：协议模拟器

交付控制面和 USB/IP 编解码，不需要真实驱动。

- 完成 `HELLO`、`AUTH`、`DEVICE_LIST`、`CLAIM`、`OPEN_DATA`、`HEARTBEAT`、`RELEASE`。
- 完成 envelope 长度、版本、request ID、错误码和资源上限校验。
- 用虚拟 USB 设备描述符和确定性传输模拟 `SUBMIT`、`RET_SUBMIT`、`UNLINK`。
- 通过 fuzz 验证 Agent 不因恶意长度和未知枚举崩溃。

通过条件是协议测试、租约状态机测试和安全边界测试全部通过。

### P1：Linux 透明链路

交付 Linux Host 到 Linux Client 的真实设备共享。

- Host 复用 `usbip-host`，Client 复用 `vhci-hcd`。
- 首先支持 CDC ACM 和 vendor bulk。
- 通过真实拔插、网络断开和 `UNLINK` 测试设备恢复。
- 保留 direct mode 作为兼容性诊断工具，但默认走 Agent 控制面。

当前仓库已经提供 Python 原生命令适配层和 [Linux USB/IP 联调指南](../integration/linux-usbip.md)。真实两机 attach、读写和故障恢复仍需在具备 USB/IP 内核模块的硬件环境完成。

### P2：Windows Client

交付 Linux Host 到 Windows Client 的透明链路。

- 集成签名的 UDE/USB/IP 客户端驱动。
- 安装器、UAC、驱动恢复点、卸载和重启提示单独验收。
- Agent 负责策略、租约、诊断，驱动只负责虚拟设备和数据通道。

### P3：Windows Host 与 macOS SDK

- Windows Host 优先覆盖 WinUSB 设备和验证过的 USB/IP stub 路径。
- macOS SDK 完成 descriptor、control、bulk、interrupt 的统一接口。
- macOS transparent mode 只做 DriverKit 原型，先完成安装、用户批准、升级和卸载验证。

### P4：Relay 与公网路径

- Relay 只做 L4 转发，Agent 之间维持端到端 TLS。
- 支持出站连接、短期路由 token、连接超时和带宽限额。
- 先完成两个 Agent 在 NAT 后的连通性，再增加账号、组织和审计导出。

### P5：高风险设备

- HID 需要二次确认和启动关键输入保护。
- 打印机和 CCID 按设备模型补充能力测试。
- 等时设备需要带宽预留、时钟和抖动测试。
- 存储设备先只读，完成断线一致性、缓存刷新和安全卸载后再考虑写入。

## 3. 接口冻结顺序

1. 先冻结 `control-plane.proto`、错误码和 capability 枚举。
2. 再冻结 `HostAdapter`、`ClientAdapter` 和 `SdkAdapter` 的最小接口。
3. 用虚拟设备实现协议红测试，确认 lease、fencing 和故障恢复行为。
4. 平台实现只能补齐适配层，不能改变控制面字段含义。
5. 设备类别新增必须先更新能力矩阵、策略和验证用例。

## 4. 发布与运维

- Agent、Console、驱动和系统扩展分别生成版本号，兼容矩阵记录在发布说明中。
- Windows 驱动必须使用可验证的签名链，macOS System Extension 必须完成 notarization 和用户批准路径。
- 安装器提供恢复点、卸载和日志导出入口。
- `doctor` 输出可复制的诊断摘要，不包含证书私钥、pairing token 或 USB payload。
- 每次发布前执行协议兼容测试、驱动安装卸载测试和真实硬件矩阵。
