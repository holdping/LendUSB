---
title: PortBridge 0.2.0 快速切页、历史记录与只读并发
tags: [USB, Tauri, IPC, regression]
project: LendUSB
category: troubleshooting
created: 2026-12-25
updated: 2026-12-25
source_repo: USB-IP
---

# 快速切页与设备状态回归

## 症状与复现

Windows x64、PortBridge 0.2.0、Playwright 1.60.0。在 `apps/portbridge-web` 执行 `npm run build`，按[桌面端测试说明](../../apps/portbridge-web/README.md)准备 Chromium 后执行 `node tests/desktop-live.cjs`。使用测试数据，不接触硬件。

- 发现的 850 毫秒内切至状态页再切回来，第二轮查询遇到 `DRIVER_BUSY`。
- 删除最后一条已接入的手柄记录后，主机地址重新出现在最近使用列表。
- 查询失败后右侧仍显示目标为已确认的设备来源。

回归脚本在修复前返回 `AssertionError [ERR_ASSERTION]`，实际值为 `['repeated discovery', 'address resurrected', 'failed host as source']`。原生测试 `prevent_writes_during_inventory_or_diagnostics` 还复现了 `called Result::unwrap_err() on an Ok value: ()`。

## 原因和排除项

卸载组件只能阻止旧回包更新界面，不能取消独立 Agent 子进程。只在界面过滤重复主机，底层的查找历史仍会保留。把提交查询的 IP 同时用作设备来源会让未成功的查找被当成有效结果。原生层为读写操作分别限流，仍然允许本机工具在写操作期间枚举设备。

## 验证与预防

- [DesktopProbes.tsx](../../apps/portbridge-web/src/services/DesktopProbes.tsx) 仅复用正在进行的发现，完成后清除。组件卸载后忽略全部回包。
- [App.tsx](../../apps/portbridge-web/src/App.tsx) 分开处理查找地址与回读成功的来源。清除最后一条同地址设备时同时删除最近地址。刷新只读列表，不重放写操作。
- [原生网关](../../apps/portbridge-web/src-tauri/src/lib.rs) 允许有限并读。本机设备、端口枚举和诊断在写入事务期间返回 `DRIVER_BUSY`，写入也不能抢占读取。
- 从桌面工程执行 `cargo test --offline --manifest-path src-tauri/Cargo.toml`、`npm test` 和上面的交互脚本均退出 0。回归须包含快速切页、同型号不同接口、查询失败后刷新、清除历史以及确认框打开期间停止轮询。真实双机广播和物理设备仍需另行验证。
