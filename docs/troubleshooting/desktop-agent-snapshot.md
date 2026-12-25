---
title: USB/IP 设备身份和端口回读的排障记录
tags: [USB, USB/IP, Tauri, troubleshooting]
project: LendUSB
category: troubleshooting
created: 2026-12-24
updated: 2026-12-24
source_repo: USB-IP
---

# USB/IP 设备身份和端口回读的排障记录

## 症状与复现

在 Windows x64 的 `apps/portbridge-web` 中运行以下测试。用合成的 USB/IP 记录和工具输出复现热插拔，不需要占用真实设备。

```powershell
cargo test --manifest-path src-tauri/Cargo.toml --lib
npm test -- src/services/desktopAgent.test.ts
```

修复前，`remote_identity_includes_address` 报 ``assertion `left != right` failed``。`retry_initializing_port_then_confirm` 在第一次读到 `Port 00: <Port Initializing>` 时返回 `TRANSFER_FAILED`。`offline_requires_valid_registration` 发现无效 GUID 被忽略。缺少 Linux 共享工具的页面仍显示操作按钮，握手失败时实际错误丢失。

## 根因与无效做法

- `src-tauri/src/agent/inventory.rs` 的远端身份原先只包含设备记录。两个系统可以提供逐字节相同的描述，BUSID 也可能重复。仅在页面改地址时清空选择无法保护原生层。
- 原本将无法解析的 GUID 当作无登记，导致错误快照可能被解释为已撤销。将未绑定驱动视为普通空闲设备同样有误判风险。
- `src-tauri/src/agent/mod.rs` 的 `verify` 原先只对合法但状态未变化的列表重读。驱动未完成初始化时拿不到完整列表，一次查询无法验证是否完成。重复执行写命令会引入副作用。

## 已验证的处理

远端摘要加入主机地址。无效登记拒绝解析，未就绪设备单独标记。端口明确属于外部服务时显示为只读，归属无法辨认时拒绝确认释放。暂时性错误只触发只读复核。前端按工具能力控制操作并保留诊断编号。修复后 11 项 Rust 单元测试、2 项子进程测试、25 项前端测试通过。

Windows 发布版只读检查使用 `usbipd-win 5.3.0`。`usbipd state` 与 `DEVICE_LIST` 的 BUSID 集合一致，包括一条没有在线总线号的离线 CH343 登记。现场没有对该登记执行撤销。Linux 驱动切换和双机写操作仅由测试样本覆盖。

## 0.1.1 显示“仅查看”

在 Windows 同时连接手柄、输入设备、蓝牙和串口时，0.1.1 的 `DEVICE_LIST` 可枚举 7 台设备，但仅 CH343 的 `allowed` 为真。原来的 `inventory.rs` 将型号名称表用于本机准入，`decode_list` 又独立限制远端设备和接口类别。单改页面按钮无法通过 Agent 的写前复核。

在 `apps/portbridge-web` 运行以下命令复核 0.1.2 的规则。更换两端的应用即可使用新规则，无需为此重装可用的驱动。

```powershell
<# 使用合成的设备列表、命令回读和远端报文，测试不会共享真实键鼠。 #>
cargo test --offline --manifest-path src-tauri/Cargo.toml --lib agent::tests
npm.cmd test -- src/services/desktopAgent.test.ts
```

旧版在 `045e:028e` 手柄、复合设备和新型号的设备类测试中返回 `allowed=false`。0.1.2 全部通过。实际比对仅执行[只读查询](../api/desktop-agent.md#只读示例)，同一批 7 台设备均显示“可共享”。测试用合成报文遍历 256 种类别码，覆盖 HID、存储及厂商接口并存的设备。设备传输、操作系统驱动兼容性和持续读写须另行实测。

## 复核清单

- [ ] 跨主机相同描述、BUSID 复用和设备更换都应使过期选择失效。
- [ ] 未知归属不能当成空端口，Windows 禁止断开端口 0。
- [ ] 两只同型号手柄必须根据 BUSID 分别确认。远端地址或任一接口发生变化，旧选择失效。
- [ ] 命令退出码、操作后的系统快照和实际设备功能要分别验证。
- [ ] 测试按[双机快速开始](../ui/quickstart-flow.md)先断开再停止共享，保留原有无关登记。
