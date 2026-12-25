---
title: Windows 托盘常驻与断线提示回归
tags: [PortBridge, Windows, USB-IP, regression]
project: LendUSB
category: troubleshooting
created: 2026-12-25
updated: 2026-12-25
source_repo: USB-IP
---

# Windows 托盘常驻与断线提示回归

适用版本为 [[desktop-0.3]]。原生端验收使用 Windows x64 发布程序，前端交互使用生产静态资源和受控 IPC。

## 复现与根因

| 操作 | 复现结果 | 原因 |
| --- | --- | --- |
| 关闭主窗口，再运行相同的程序 | 第二次启动的进程仍在运行，原窗口未恢复 | 关闭事件隐藏窗口后，启动路径没有通知原进程 |
| 两个设备同时断线 | stable_recovery_order 的首行端口实际为 2，期望为 1 | 后台轮转检查顺序直接影响展示顺序 |
| 忽略失败后使 Agent 握手失效 | desktop-live.cjs 记录 [false, 1]，期望 [true, 0] | 查询成功抹掉操作错误，暂停刷新保留了过期提示 |
| 慢诊断与恢复查询同时发起 | independent_reads_and_write_deadline 得到 Some(35)，期望 None | 两者共用串行管道，超时清理可能丢失恢复记录 |
| 后台枚举刚开始时接入 | 写入预算 60 秒小于最坏等待总和 | 后台设备查询、远端发现、操作复核都有独立上限 |

## 修正及验证

- 启动时通过当前 Windows 会话的命名事件唤回原窗口，管道入口在单实例判断前分流。托盘退出先阻止新写入并回收常驻子进程。安装器只读打开事件，提示先退出。
- 仅隐藏主窗口无法释放程序文件。向运行中的实例发关闭请求也只能触发相同的隐藏逻辑。安装器不强制结束应用。
- 无状态的只读操作独立执行，管道写入预算增加到 75 秒。后台轮流复查，显示按地址、接口和端口排序。忽略失败独立提示，握手不可用时清空旧列表。

从仓库根目录运行下列命令，交互回归需要按前端 README 配置 Playwright。

```powershell
cargo test --offline --manifest-path apps/portbridge-web/src-tauri/Cargo.toml
npm.cmd --prefix apps/portbridge-web test
npm.cmd --prefix apps/portbridge-web run build
node apps/portbridge-web/tests/desktop-live.cjs
powershell.exe -NoProfile -File packaging/windows/Build.ps1 -Offline
powershell.exe -NoProfile -File packaging/windows/Verify.ps1
```

## 下次验收

- 在隔离的 Windows 桌面验证同一主窗口及常驻子进程的 PID。包括关窗、托盘打开、再关窗、再次运行快捷方式、托盘退出。自动化隔离桌面应使用独立 WebView2 用户数据目录。复用当前用户正在运行的 WebView2 目录曾导致测试找不到主窗口。
- 在有空闲测试设备的两台 Windows 上比较同版、不同版、未上报版本。核对自动发现和手工输入地址两条路径。用无写盘任务的非关键外设测试断线后重新查找、手工接入及主动断开。
- 在需要安装组件的测试系统中核对进度、重启提示和失败重试。四种角色组合的只读预检不能替代交互安装。
