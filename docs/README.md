---
title: LendUSB 项目文档总索引
tags:
  - USB
  - USB/IP
  - LendUSB
  - documentation
project: LendUSB
category: index
created: 2026-12-20
updated: 2026-12-26
source_repo: USB-IP
---

# LendUSB 文档总索引

**LendUSB**（原名 PortBridge / USB Bridge）让你在另一台电脑上使用已插好的 USB 设备。本页按使用场景整理设计、接口、集成、SDK、排障和验收文档。

为兼容已有安装和开发工具，项目保留了部分旧名称。桌面源码位于 `apps/portbridge-web`，Linux 软件包和命令仍叫 `portbridge`，Python 模块仍叫 `usb_bridge`。

> [!TIP]
> **快速跳转**：[仓库首页（中文）](../README.md) · [Repository README (English)](../README_EN.md) · [贡献指南](../CONTRIBUTING.md) · [安全策略](../SECURITY.md) · [开源许可（MIT）](../LICENSE) · [第三方组件许可](../THIRD_PARTY_LICENSES.md)

## 推荐阅读路径

```mermaid
flowchart LR
    A["1. 上手与安装<br/>quickstart-flow / 安装指南"] --> B["2. 架构与安全边界<br/>usb-bridge-design / desktop-0.4~0.6"]
    B --> C["3. 协议与 SDK<br/>control-plane / desktop-usb-0.6 / embedded"]
    C --> D["4. 验证与排障<br/>desktop-0.6 验收 / troubleshooting"]
```

1. **桌面用户**：先读[双机快速开始](ui/quickstart-flow.md)，再按平台查看 [Windows 安装包](integration/windows-installer.md) 或 [Ubuntu 0.6 联调指南](integration/linux-desktop-0.6.md)。
2. **协议与架构开发者**：先读[跨平台架构设计](architecture/usb-bridge-design.md)与[控制面协议 v1](api/control-plane-v0.md)，再对照 [control-plane.proto](../schemas/control-plane.proto) 与 [Protobuf Codec 参考接口](api/control-plane-codec.md)。
3. **应用 / 嵌入式集成方**：按目标形态选择[用户态 Rust USB SDK](sdk/desktop-usb-0.6.md) 或[嵌入式 C99 SDK 设计](sdk/embedded-sdk-design.md)。
4. **测试与维护者**：先看 [0.6.0 桌面验收记录](verification/desktop-0.6.md) 与 [MVP 验证矩阵](verification/mvp-test-matrix.md)，遇到环境或驱动异常优先检索[排障知识库](#7-排障知识库)。

## 1. 架构设计与路线图

| 文档 | 内容摘要 |
| --- | --- |
| [LendUSB 版本计划](architecture/version-roadmap.md) | 1.0.0 正式发布准备、历史验收和延后的嵌入式与远程管理 |
| [跨平台架构设计](architecture/usb-bridge-design.md) | Host / Client / Relay 角色定义、透明模式与 SDK 双路径、进程与安全边界 |
| [架构可视化图（HTML）](architecture/usb-bridge-architecture.html) | 交互式组件关系与数据流架构图 |
| [实施路线与仓库结构](architecture/implementation-roadmap.md) | 阶段里程碑规划与多语言模块组织 |

## 2. 安装、集成与跨平台联调

### 桌面应用安装与配置

| 文档 | 适用范围 |
| --- | --- |
| [Windows x64 在线标准版与离线完整版](integration/windows-installer.md) | Windows 10/11 安装位置、共享/接入组件选择、驱动校验与卸载 |
| [Windows 安全共享安装与验收](integration/windows-secure-install.md) | TCP 3240 端口隔离、TCP 43241 加密监听与防火墙规则说明 |
| [LendUSB 0.6 Ubuntu 桌面联调](integration/linux-desktop-0.6.md) | Ubuntu 24.04 `.deb` 安装、polkit 角色配置、网络命名空间隔离与只读排查 |
| [Ubuntu 一键安装与修复](integration/linux-setup.md) | 单文件安装器参数（`--role` / `--check`）、内嵌 usbip 工具与升级约定 |
| [桌面程序构建与本地调试](../apps/portbridge-web/README.md) | 前端 / Tauri / Rust 构建、Playwright 交互回归与代码入口地图 |

### 原生 USB/IP 命令行联调

| 文档 | 适用范围 |
| --- | --- |
| [Linux Host 与 Client 原生 USB/IP 联调指南](integration/linux-usbip.md) | Linux 内核模块（`usbip-host` / `vhci-hcd`）、预检脚本与原生命令适配 |
| [Windows Host 与 WSL/Linux Client 联调指南](integration/windows-usbip.md) | `usbipd-win` 共享给 WSL/Linux Client 的操作步骤与边界 |
| [Windows Host 到 Windows Client 原生 USB/IP 联调指南](integration/windows-windows-usbip.md) | `usbipd-win` 与 `usbip-win2` 原生命令行适配层指南 |

## 3. 协议与桌面 API 契约

### 桌面应用演进契约（LendUSB 0.1 ～ 0.6，原 PortBridge）

| 版本 | 文档 | 核心变更 |
| --- | --- | --- |
| 基线 | [本地 USB/IP Agent 契约](api/desktop-agent.md) | 本地 IPC v1 帧模型、只读校验与错误码基线 |
| `0.2.0` | [桌面版 0.2.0 只读扩展](api/desktop-0.2.md) | 局域网发现、设备自动刷新、历史别名与本机诊断 |
| `0.3.0` | [桌面常驻与恢复](api/desktop-0.3.md) | 系统托盘常驻、登录自启、断线提示与实例唤醒 |
| `0.4.x` | [Windows 安全共享](api/desktop-0.4.md) | SPAKE2 配对、双向 TLS、按设备审批、倒计时续接与同页重连 |
| `0.5.0` | [Windows 0.5.0 桌面接口](api/desktop-0.5.md) | 跨重启收藏、托盘菜单、传输监控、断网自动恢复与脱敏诊断导出 |
| `0.6.0` | [跨平台桌面接口](api/desktop-0.6.md) | PB-LAN3 发现、平台/架构识别、Linux `CONFIGURE_ROLES` 与 macOS SDK 模式 |
| `0.7.0` | [远程电脑与自建中继](api/desktop-0.7.md) | 远程邀请、连接路径、设备授权与中继部署 |
| `0.8.0` | [设备自动接入与诊断](api/desktop-0.8.md) | 收藏触发条件、取消尝试、路径选择、中继测试与本地更新检查 |
| `1.0.0` | [更新校验与签名](api/desktop-1.0.md) | 候选版升级、发布签名、完整性校验和离线检查 |
| `0.9.0` | [后台服务与命令行](api/desktop-0.9.md) | 服务管理、自动共享、无桌面部署和退出码 |

### 控制面协议与底层适配器

| 文档 | 内容摘要 |
| --- | --- |
| [控制面协议 v1](api/control-plane-v0.md) | 固定 24 字节 envelope、认证、租约、数据通道与错误码定义 |
| [控制面 Schema v1（.proto）](../schemas/control-plane.proto) | 冻结的 Protobuf v3 schema 源文件（配套说明见 [schemas/README.md](../schemas/README.md)） |
| [Protobuf Codec 参考接口](api/control-plane-codec.md) | Python / C99 / Rust 参考实现接口与 canonical wire 约束 |
| [Windows USB/IP Client 适配器 API](api/windows-usbip-client.md) | `WindowsUsbIpClient` Python 命令适配层接口说明 |

## 4. SDK 与多语言参考实现

| 文档 / 模块 | 目标场景 |
| --- | --- |
| [LendUSB 0.6 用户态 Rust USB SDK](sdk/desktop-usb-0.6.md) | 免虚拟驱动远程访问已授权 USB 设备（`portbridge_lib::sdk`，含 macOS 方案） |
| [嵌入式 C99 SDK 设计与接口](sdk/embedded-sdk-design.md) | 无动态内存、无线程依赖、调用方持有缓冲区的嵌入式客户端状态机 |
| [嵌入式 C99 SDK 模块说明](../sdk/embedded/README.md) | C99 源码清单、CMake / GCC 编译与测试命令 |
| [Rust 控制面 Codec Crate](../sdk/rust/control_plane_codec/README.md) | 零第三方依赖 Rust 标准库 Protobuf Codec 与 round-trip 测试 |
| [跨语言 Wire Fixtures 说明](../tests/fixtures/control_plane/README.md) | Python / C / Rust 共享测试样本与兼容性验证方式 |

## 5. UI 规范、原型与用户指南

| 文档 | 内容摘要 |
| --- | --- |
| [双机快速开始与安全释放](ui/quickstart-flow.md) | 端到端使用流程、设备类别风险提示、收藏与断网恢复操作 |
| [UI 设计规范](ui/ui-design-spec.md) | 视觉风格、组件层级、状态反馈与交互约束 |
| [UX 现状走查与可用性审计报告](ui/ux-audit-report.md) | 多端可用性走查问题与优化建议 |
| [可交互原型（工业极简基线）](ui/prototype.html) | 桌面界面早期 HTML 原型 |
| [可交互原型（macOS 半透明极简风）](ui/prototype-macos.html) | macOS 视觉风格参考原型 |

## 6. 验证矩阵与版本验收记录

| 文档 | 内容摘要 |
| --- | --- |
| [LendUSB 1.0 发布候选验收](verification/desktop-1.0.md) | RC 升级、安装器、跨版本直连与中继、签名演练及待验证项 |
| [LendUSB 0.9.0 候选包验收](verification/desktop-0.9.md) | 无桌面实例、系统服务边界、隔离容器和真实窗口复测 |
| [LendUSB 0.8.0 候选包验收](verification/desktop-0.8.md) | 自动接入、Windows Agent、Ubuntu 实际窗口、故障回归和待验收范围 |
| [LendUSB 0.6.0 桌面验收记录](verification/desktop-0.6.md) | Windows/Ubuntu 模拟互通、包校验摘要、复现命令与实机放行清单 |
| [LendUSB 许可证清单与源码交付检查](verification/licenses.md) | 离线许可清单生成/检查/导出、MPL-2.0 与上游补齐依据、外部源码归档审计与边界 |
| [PortBridge 0.5.0 双机验收与性能记录（历史）](verification/windows-0.5.md) | 两台 Windows 实机测试结果、收藏/恢复边界与性能实测记录 |
| [MVP 验证矩阵](verification/mvp-test-matrix.md) | 真实硬件、网络异常、租约冲突与驱动恢复的总体测试矩阵 |

## 7. 排障知识库

### 桌面端与跨平台排障

| 文档 | 覆盖问题 |
| --- | --- |
| [后台服务运行模式与停机恢复排查](troubleshooting/service-0.9.md) | 独立服务、冷启动不可达、权限与真实发现状态 |
| [中继续期和 USB 延迟采样](troubleshooting/relay-0.7.md) | 登记间歇超时、审批时切换路径、延迟偏高或缺失 |
| [Linux 端口枚举与常驻窗口故障复现](troubleshooting/desktop-linux-0.6.md) | Linux 0.6 端口 0 归属、系统角色与常驻会话排障 |
| [Windows 0.5 断开、重连与端口竞态](troubleshooting/windows-recovery-0.5.md) | 断网恢复、主动断开边界与虚拟端口状态竞态 |
| [两台 Windows 电脑安全联调排障](troubleshooting/windows-secure-0.4.md) | 0.4 安全配对、审批续接与端口隔离排障记录 |
| [Windows 托盘常驻与断线提示回归](troubleshooting/desktop-0.3-resident.md) | 0.3 托盘行为、实例唤醒与退出清理回归 |
| [快速切页与设备状态回归](troubleshooting/desktop-0.2-refresh.md) | 0.2 自动刷新竞态、过期响应与选择失效 |
| [设备身份和端口回读排障](troubleshooting/desktop-agent-snapshot.md) | 本地 Agent 快照回读与设备身份摘要校验 |

### 构建、驱动与协议排障

| 文档 | 覆盖问题 |
| --- | --- |
| [安装包嵌套依赖的声明缺口](troubleshooting/distribution-notices.md) | 原厂归档、静态库、ISC 声明与历史交付排查 |
| [已安装 USBip 但提示缺少程序或驱动](troubleshooting/windows-usbip-custom-directory.md) | Windows 自定义目录安装 `usbip-win2` 的检测与修复 |
| [Tauri Windows 打包时 WiX 下载无响应](troubleshooting/tauri-wix-download-stall.md) | WiX 工具链离线缓存与打包卡死排查 |
| [Windows 下 Tauri v2 访问 localhost:5173 拒绝连接](troubleshooting/windows-tauri-vite-localhost-refused.md) | 开发模式端口绑定与回环地址排查 |
| [Protobuf 跨语言 Fixture 验证记录](troubleshooting/protobuf-cross-language-fixtures.md) | Python / C / Rust 跨语言 canonical wire 一致性排障 |
| [Windows Host 到 WSL Client 首轮联调记录](troubleshooting/windows-wsl-usbip-first-run.md) | Windows + WSL 原生 USB/IP 首轮实测记录 |
| [ESP32-S3 启动日志证据（TXT）](troubleshooting/windows-wsl-esp32s3-boot-capture.txt) | 跨机串口接入 ESP32-S3 的 115200 8N1 启动日志抓取证据 |

## 当前未冻结的长期决策

- macOS 透明模式（DriverKit）的长期路线与签名分发方案。
- 公网 Relay 是否引入账号体系、注册服务及多租户审计。
- 大容量存储设备与等时音视频设备的跨平台支持等级。
- 用户态 SDK 在 Rust 之外的语言绑定优先级（计划评估 C 与 TypeScript）。
