---
title: Tauri Windows 打包时 WiX 下载无响应
tags:
  - troubleshooting
  - Tauri
  - Windows
project: USB-IP
category: troubleshooting
created: 2026-12-20
updated: 2026-12-20
source_repo: USB-IP
---

# Tauri Windows 打包时 WiX 下载无响应

## 症状与复现命令

在 `apps/portbridge-web` 执行以下命令。

```powershell
<# 使用当前终端已经配置的 Rust 工具链，先检查命令是否可用。 #>
Get-Command cargo, rustc -ErrorAction Stop
npm run tauri:build
```

Rust release 构建和 `portbridge.exe` 生成成功，随后 Tauri MSI bundler 尝试从 GitHub 下载 `wix314-binaries.zip`，长时间没有新输出。

## 根因分析

失败发生在外部 WiX 下载阶段。编译器、Windows SDK、WebView2 和 Tauri Rust 目标均已完成验证，问题不在 APP 源码或链接阶段。

## 已排除路径

- 没有强制终止正在工作的 Rust 编译任务。
- 没有把完整 `npm run tauri:build` 标记为成功，因为 MSI 没有生成。
- 没有修改 bundler 配置去绕过安装包签名或 WiX 依赖。

## 验证通过的处理

执行以下命令跳过安装包 bundler。

```powershell
npm run tauri:build -- --no-bundle
```

命令退出码为 0，生成文件为 `apps/portbridge-web/src-tauri/target/release/portbridge.exe`。完整安装包需要在可访问 GitHub Release 的构建机重试原命令。

## 预防清单

- CI 打包 job 需要在下载 WiX 前执行网络可达性检查，并保留缓存的 WiX 工具链。
- 本地联调优先使用 `--no-bundle`，避免把安装包下载失败误判为 Rust 或前端代码失败。
- 发布验收同时检查 exe、MSI 或 NSIS 产物的实际文件存在性和退出码。
