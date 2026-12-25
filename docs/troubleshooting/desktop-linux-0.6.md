---
title: Linux 端口枚举与常驻窗口故障复现
tags: [LendUSB, PortBridge, Linux, USB-IP, systemd, vhci]
project: LendUSB
category: troubleshooting
created: 2026-12-25
updated: 2026-12-25
source_repo: USB-IP
---

# Linux 端口枚举与常驻窗口故障复现

## 旧版安装后显示未配置

旧版 Ubuntu 安装命令 `sudo dpkg -i portbridge_0.6.0_amd64.deb` 在没有系统工具的电脑上报告 `portbridge 依赖于 usbip | linux-tools-generic`，包状态停在 `unpacked`。即使补齐用户态程序，首次使用仍需选择本机角色。诊断页显示「未配置」本身不能证明内核模块缺失。

单纯移除新版 DEB 的外部工具依赖，仍可能在升级时触发 `E: Unmet dependencies. Try 'apt --fix-broken install'`。APT 在模拟升级前检查了旧包的依赖。先单独修复旧版会额外下载旧版需要的 linux-tools 软件包。

0.6.0-1 使用[单文件安装器](../integration/linux-setup.md)，把原生工具放到私有目录。安装器在同一条 APT 命令中指定本地修订版、`--fix-broken` 和 `--no-remove`，确认已配置的版本后才启动所选角色。常规 DEB 安装仅更新程序，角色可从应用内配置。

运行 `bash packaging/linux/verify.sh` 可复现未配置状态升级模拟。回归检查要求 APT 计划中包含 `Conf portbridge (0.6.0-1`，且不含安装 linux-tools、usbip 或卸载其他软件的条目。还要执行包内两个工具的版本命令，防止误包入 Ubuntu 的包装脚本。

## 适用环境

PortBridge 0.6 开发阶段，Windows x64 与 WSL Ubuntu 24.04.4。以下是自动化测试复现的缺陷和真实环境中的端口冲突，均未向物理设备发起挂载。

## 接入后立即报错

从仓库根目录运行以下用例，模拟第一次返回 `Port 00: <Port Initializing>`，第二次才显示当前代理的 URL。

```bash
cd packaging/linux
python3 -B -m unittest test_driver.DriverTests.test_attach
```

旧实现的 `driver.py::remember` 只读取一次端口，因此报 `OSError: USB port not confirmed`。只在 Rust 的下一层重试不能解决此错误，代理已收到失败并结束通道。现在最多等待 3 秒重读系统映射，检查用户、环回、TCP 端口和 BUSID。超时关闭原转发，不重复 attach，不猜测需要断开的端口。测试验证只执行一次 attach、两次 port，并确认保存端口 0。硬件慢枚举超出预算时仍需核对系统端口。

## 再次打开后安全服务不可用

旧版只在 Windows 调用单实例入口。第二个 Unix 窗口争用常驻进程的身份锁，产生 `SECURITY_UNAVAILABLE`。移除身份锁会破坏配置写入的互斥性。修正后同一私有目录内的 `desktop.lock` 和 `window.sock` 负责桌面唤醒，`agent.lock` 独立保护身份库。测试覆盖首次取得锁、二次启动发送一个固定字节、原进程退出后的套接字清理及重新绑定。

## 诊断错标 Windows

`favorite_persistence_and_redaction` 在 Linux 上曾返回 `left: String("WINDOWS")`、`right: "LINUX"`。根因是 `secure/center.rs::report` 写死平台。现在诊断与状态使用同一个本机平台枚举，解包检查还会调用真实的 EXPORT_DIAGNOSTICS。使用以下命令复核三项 Rust 回归。

```bash
cd apps/portbridge-web/src-tauri
cargo test --lib startup_precedes_window_visibility
cargo test --lib wake_and_rebind
cargo test --lib favorite_persistence_and_redaction
```

## 镜像网络端口冲突

本轮 Ubuntu 解包验证的 `SECURITY_STATUS` 返回 `listening=false`。在 Windows 运行以下只读命令，确认当时占用 TCP 43241 的程序为 `PortBridge-0.5.0-x64`。未停止已有进程。临时端口互通不能证明默认端口在该环境中可用。

```powershell
Get-NetTCPConnection -State Listen -LocalPort 43241 |
  ForEach-Object { Get-Process -Id $_.OwningProcess } |
  Select-Object Id, ProcessName
```

保留 Windows 旧进程后，在 WSL 使用以下对照命令。隔离环境的实际结果为 `listening=true`，说明解包程序在端口空闲时可以启动监听。此命令只作用于测试进程，需要系统允许普通用户创建命名空间。

```bash
stage=$(mktemp -d)
dpkg-deb -x build/linux/portbridge_0.6.0_amd64.deb "$stage"
printf '%s\n' '{"command":"SECURITY_STATUS","payload":{}}' |
  HOME="$stage" unshare --user --map-current-user --net "$stage/usr/bin/portbridge" --usbbridge-agent-resident |
  python3 -c 'import sys,json; print(json.load(sys.stdin)["Ok"]["listening"])'
```

## 防回归

- 驱动测试保留初始化、未知归属和端口复用样本，避免模拟掉需要验证的回读过程。
- 升级前完成原会话释放，检查托盘与默认端口。真实双机验证优先使用独立主机。
- 每次变更增加平台后，核对状态、导出和包中应用实际返回的平台字段，避免只在前端修饰显示。
- 旧版 0.6.0 搜索系统工具。0.6.0-1 改用 `/usr/lib/portbridge/tools` 下的私有原生程序，不依赖 PATH。
