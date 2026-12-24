---
title: USB-IP 项目设计文档索引
tags:
  - USB
  - documentation
  - USB/IP
project: USB-IP
category: index
created: 2026-12-20
updated: 2026-12-24
source_repo: USB-IP
---

# USB-IP 项目设计文档索引

当前设计把功能名称写作 **USB Bridge**。桌面控制台的工作代号为 **PortBridge**，两者指向同一套产品方案。

## 设计基线

- [跨平台架构设计](architecture/usb-bridge-design.md)
- [架构可视化图](architecture/usb-bridge-architecture.html)
- [实施路线与仓库结构](architecture/implementation-roadmap.md)
- [控制面协议 v1](api/control-plane-v0.md)
- [控制面 schema v1](../schemas/control-plane.proto)
- [Protobuf codec 参考接口](api/control-plane-codec.md)
- [MVP 验证矩阵](verification/mvp-test-matrix.md)
- [嵌入式 SDK 设计](sdk/embedded-sdk-design.md)
- [Linux Host/Client 原生 USB/IP 联调指南](integration/linux-usbip.md)
- [Windows Host 与 WSL/Linux Client 联调指南](integration/windows-usbip.md)
- [Windows Host 与 Windows Client 原生 USB/IP 联调指南](integration/windows-windows-usbip.md)
- [Windows USB/IP Client 适配器 API](api/windows-usbip-client.md)
- [Windows 到 WSL 首轮联调记录](troubleshooting/windows-wsl-usbip-first-run.md)
- [ESP32-S3 启动日志证据](troubleshooting/windows-wsl-esp32s3-boot-capture.txt)

## 桌面控制台设计

- [UI 设计规范](ui/ui-design-spec.md)
- [可交互原型（工业极简基线）](ui/prototype.html)
- [可交互原型（macOS 原生半透明极简风）](ui/prototype-macos.html)
- [双机快速开始](ui/quickstart-flow.md)
- [Windows x64 驱动集成安装包](integration/windows-installer.md)
- [USBip 自定义安装目录误报](troubleshooting/windows-usbip-custom-directory.md)
- [桌面 Agent 接口](api/desktop-agent.md)
- [设备身份和端口回读排障](troubleshooting/desktop-agent-snapshot.md)
- [桌面程序构建与验证](../apps/portbridge-web/README.md)

## 推荐阅读顺序

1. 先读架构设计，确认 Host、Client、Relay、透明模式和 SDK 模式的边界。
2. 再读控制面协议，确认认证、租约、数据通道和错误码。
3. 打开架构图查看组件关系和数据流。
4. 最后按验证矩阵规划真实硬件、网络故障和驱动恢复测试。

## 当前未冻结的决策

- macOS 透明模式是否进入首个可发布版本。
- Relay 是否需要账号体系和公网注册服务。
- 存储设备和等时设备的支持等级。
- SDK 的语言绑定优先级，建议先提供 Rust、C 和 TypeScript。
