---
title: LendUSB MVP 验证矩阵
tags:
  - USB
  - testing
  - verification
project: LendUSB
category: verification
created: 2026-12-20
updated: 2026-12-20
source_repo: USB-IP
---

# LendUSB MVP 验证矩阵（原 USB Bridge）

## 1. 目标

验证 LendUSB（原 USB Bridge）的协议、权限、传输、故障恢复和平台适配是否满足 MVP 设计。所有涉及 USB 设备的用例都要在真实硬件上执行，模拟器只用于协议和边界测试。

## 2. 测试环境

| 维度 | 最低覆盖 |
|---|---|
| Host | Ubuntu LTS x64、Windows 11 x64 |
| Client | Ubuntu LTS x64、Windows 11 x64、macOS Apple Silicon |
| 网络 | 同机回环、有线局域网、Wi-Fi、带丢包和延迟的网络仿真 |
| 设备 | CDC ACM 串口、vendor bulk、HID、打印机、至少一个复合设备 |
| 工具 | USB 抓包、系统日志、Agent 结构化日志、吞吐和延迟采样工具 |

## 3. 协议与安全

| ID | 场景 | 期望结果 | 证据 |
|---|---|---|---|
| P-01 | 正确的 `HELLO` 和 `AUTH` | 完成版本协商和身份认证 | 控制面日志和抓包 |
| P-02 | 不支持的主版本 | 返回 `UNSUPPORTED` 并关闭连接 | 客户端错误码 |
| P-03 | 错误 magic、超长 payload | 在分配内存前拒绝 | fuzz 日志和进程内存曲线 |
| P-04 | 重放旧 pairing token | 返回 `UNAUTHENTICATED` | 审计事件 |
| P-05 | 旧 lease token 发起请求 | 返回 `STALE_LEASE` | Host 日志 |
| P-06 | Relay 抓包 | Relay 无法读取 USB payload | TLS 抓包 |
| P-07 | 未授权 Client 枚举设备 | 返回脱敏摘要或拒绝 | 控制面响应 |

## 4. 租约与生命周期

| ID | 场景 | 期望结果 | 证据 |
|---|---|---|---|
| L-01 | 两个 Client 同时 claim | 只有一个成功，另一个得到 `ALREADY_CLAIMED` | Host lease 日志 |
| L-02 | 心跳正常续租 | 租约持续，设备保持 Active | 指标和状态变化 |
| L-03 | Client 断电 | Host 在 TTL 到期后释放设备 | 本地驱动恢复和日志 |
| L-04 | Host 断网 | Client 移除虚拟设备或 SDK handle | Client 事件 |
| L-05 | 物理拔出 | 所有未完成请求结束为 `DEVICE_GONE` | USB 和 Agent 日志 |
| L-06 | 设备重新插入但描述符变化 | 生成新指纹，不自动恢复旧租约 | 设备列表 |
| L-07 | 主动 release | 取消请求、恢复驱动、清理会话 | 系统设备状态 |

## 5. USB 传输

| ID | 场景 | 期望结果 | 证据 |
|---|---|---|---|
| T-01 | control IN/OUT | payload、status 和实际长度正确 | 设备回读和抓包 |
| T-02 | bulk 大传输 | 数据无缺失、无重复、顺序正确 | SHA-256 比对 |
| T-03 | interrupt 连续读写 | 延迟和丢包在目标范围内 | 时间序列 |
| T-04 | `CMD_UNLINK` | 目标请求被取消，不产生伪造 completion | 抓包和应用结果 |
| T-05 | 未知 endpoint | 请求被拒绝，Agent 不崩溃 | 错误码和稳定性 |
| T-06 | 超过 transfer 上限 | 返回 `RESOURCE_EXHAUSTED` | 错误码和内存曲线 |
| T-07 | OUT 请求中途断网 | 不自动重放，应用收到失败 | 设备端计数 |
| T-08 | 复合设备 | 整机独占，接口不会被不同 Client 分拆 | 设备管理器和日志 |

## 6. 平台适配

| ID | 场景 | 期望结果 | 证据 |
|---|---|---|---|
| A-01 | Linux Host 到 Linux Client 透明模式 | 目标设备被 `vhci-hcd` 枚举 | `usbip list`、`usbip port`、`lsusb`、应用访问和联调记录 |
| A-02 | Linux Host 到 Windows Client 透明模式 | 目标设备在 Windows 中出现并可用 | 设备管理器、目标应用 |
| A-03 | Windows Host 共享 WinUSB 设备 | Client 可发现、claim 和传输 | WinUSB 结果 |
| A-04 | macOS SDK descriptor/control/bulk | SDK 完成三类操作 | SDK 测试报告 |
| A-05 | 未安装驱动时透明模式 | 控制台给出安装、权限和重启提示 | UI 截图和日志 |
| A-06 | 驱动卸载 | 不留下虚拟设备和服务 | 系统清理检查 |
| A-07 | x64 与 arm64 | Agent 和适配层通过编译及基本传输测试 | CI 和实机 |

## 7. 性能目标

以下数值是 MVP 的验证目标，不是当前能力声明。

- 有线局域网中，vendor bulk 大块传输的有效吞吐达到本地路径基线的 70% 以上。
- 有线局域网中，非等时 control/interrupt 请求的额外 p95 延迟低于 10 ms。
- 单个设备的默认内存上限为 128 MiB，超过限制必须触发背压。
- 1000 个连续请求中，序列号、顺序和完成状态与本地基线一致。
- 24 小时运行测试中，Agent 无崩溃，租约和设备状态无泄漏。

## 8. Fuzz 和故障注入

- Envelope 的 magic、版本、消息类型、长度和 request ID fuzz。
- Protobuf 未知字段、重复字段和嵌套长度 fuzz。
- USB/IP 的 endpoint、方向、长度、ISO 描述符和 UNLINK 关系 fuzz。
- 注入 1% 到 10% 丢包、延迟、乱序和连接重置。
- 在 control、bulk、interrupt 传输期间拔出设备。
- 在 Host 正在恢复本地驱动时重复 claim。

所有崩溃、内存增长和设备状态卡死都应归档到 `docs/troubleshooting/`，并记录复现命令、根因、死路和回归结果。

## 9. 通过标准

- P、L、T、A 四组 P0 用例全部通过。
- 未授权、重放、超长请求和旧租约用例不能绕过策略。
- 设备断线后不会自动重放 OUT 请求。
- 透明模式卸载后系统恢复到安装前状态。
- 所有外部错误都能映射到公开错误码，日志含有可关联的 `detail_id`。
