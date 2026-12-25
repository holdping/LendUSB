---
title: LendUSB 0.6.0 跨平台桌面接口
tags: [LendUSB, Linux, USB-IP, macOS]
project: LendUSB
category: api
created: 2026-12-25
updated: 2026-12-25
source_repo: USB-IP
---

# LendUSB 0.6.0 跨平台桌面接口（原 PortBridge）

## 接口基线 v1

基线 `c4049eb`。单一工作区内按接口分阶段交接，不建额外工作树。桌面线程负责 `apps/portbridge-web/src/` 下界面和 TypeScript 类型、单元测试以及 `tests/desktop-live.cjs`。主线程负责 Rust、版本、Linux 集成、SDK、CI 及文档。UX 完成独立只读复核。排除真实驱动变更、自动提权、生产凭据、明文回退和 macOS 透明挂载。

- `STATUS {}` 延续 0.5 字段，增加 `arch:string`（x86_64、aarch64 等）、`osVersion:string`（数字版本或空串）、`secureAgent:boolean`（支持配对与加密）、`sdkOnly:boolean`（仅 macOS 为 true）、`roleSetup:boolean`（仅安装了 Linux 角色管理组件才为 true）。旧端可缺省。平台沿用 WINDOWS / LINUX / MACOS。hostTool、clientTool 是本机角色可用性，不能替代安全状态。
- `DISCOVER_HOSTS {}` 的每个 LanHost 增加可选 `platform`、`arch`、`osVersion`，旧报文无架构或系统版本时隐藏缺失信息。未认证的发现应答不能作为信任依据。系统版本只显示数字，不发送主机名。配对状态以 SECURITY_STATUS 返回为准。旧 Linux 0.5 及以前未实现加密互通，提示升级。
- `CONFIGURE_ROLES {share:boolean,connect:boolean}` 仅限 Linux 主窗口，由用户明确确认系统授权后交给固定路径的角色配置工具。两项至少选一，不接受额外字段。成功返回 true，重新查询 STATUS 和 DIAGNOSE。取消或失败不伪造已启用状态。
- Windows 沿用 0.5 管道和能力。Linux 0.6 常驻会话沿用同一 SECURITY_STATUS、配对、审批、端口、恢复、收藏、监控、托盘、登录启动及脱敏导出接口。Linux 虚拟端口 0 合法。macOS 0.6 可发现、配对、枚举已配对主机远程设备和诊断，隐藏透明接入、驱动配置与自动恢复，文案注明 SDK 验证。平台提示不引导使用 root 启动桌面。
- 原有错误模型不变。无授权为 PERMISSION_DENIED，能力不可用为 UNSUPPORTED，参数错误为 INVALID_ARGUMENT，安全环境异常为 SECURITY_UNAVAILABLE，操作冲突为 DRIVER_BUSY。仅允许在用户主动操作时发起硬件写入或配置角色。断线恢复沿用 [0.5 规则](desktop-0.5.md)。
- `CONFIGURE_ROLES` 的两个必填布尔值表示保存后的完整配置，取消勾选会移除该角色。界面默认保留已有角色，移除时明确提醒。授权不支持通过网页传递用户、路径、工具参数或主机名。保留设备时系统可拒绝改配。配置成功仍要按实际状态显示。
- `PORT_LIST` 的 `port` 允许 Linux 返回 0。仅由当前 Agent 的本地环回映射确认的来源可断开。未知归属不可写。导出诊断时平台以本机为准，禁止使用局域网应答中的字段。

## IPC 调用

以下示例运行在 Tauri 主窗口，沿用 `agent_control_call`。角色配置需要先让用户确认并通过系统授权。STATUS、DISCOVER_HOSTS 的 payload 均为空对象。角色配置不会接入或共享一台具体设备。

```ts
import { invoke } from "@tauri-apps/api/core";

/** 仅由用户点击确认后调用。先核验安装版能力，再回读实际配置。 */
async function enableBoth() {
  const query = () => invoke<{ roleSetup?: boolean }>("agent_control_call", {
    command: "STATUS", payload: {},
  });
  if (!(await query()).roleSetup) return;
  await invoke<boolean>("agent_control_call", {
    command: "CONFIGURE_ROLES", payload: { share: true, connect: true },
  });
  return query();
}
```

## 局域网发现报文

UDP 43240 仅在私网直连子网内查找。PB-LAN3 请求和应答均为 40 字节。偏移从 0 计，整数为无符号大端。旧端继续收发 24 字节 PB-LAN1 / PB-LAN2，新端对同源回复优先保留最新格式。发现超时仍可手动输入地址，但任何发现结果都不能覆盖 TLS 身份或授权。

| 字节 | 请求 | 应答 |
|---|---|---|
| 0–7 | ASCII `PB-LAN3?` | 最后一字节 W、L 或 M |
| 8–23 | 本次随机数 | 原样回显 |
| 24–29 | 全零 | 应用版本，三个 u16 |
| 30 | 0 | 0 未知、1 x86_64、2 aarch64 |
| 31 | 0 | 系统版本段数 0 到 3 |
| 32–37 | 全零 | 最多三个 u16，未使用部分全零 |
| 38–39 | 全零 | 保留为零 |

架构缺失和系统版本未知时对应字段为 null。非法长度、版本、保留位、架构或随机数直接丢弃。TCP 43241 沿用[安全共享协议](desktop-0.4.md)，没有开放远程管理接口。共享操作见[Linux 角色和隔离](../integration/linux-desktop-0.6.md)，用户态编程见[SDK](../sdk/desktop-usb-0.6.md)。

## 验收
- 验收要求为 Windows 和 Linux 的 `cargo test`、`cargo clippy --all-targets -- -D warnings`、前端 `npm.cmd test -- --run`、`npm.cmd run typecheck`、`npm.cmd run build`、`node tests/desktop-live.cjs`，另测 Linux 角色、安装包与模拟设备。跨机实测与平台 CI 分开记录。
