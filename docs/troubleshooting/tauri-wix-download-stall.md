---
title: Tauri Windows 打包时 WiX 下载无响应
tags:
  - troubleshooting
  - Tauri
  - Windows
project: LendUSB
category: troubleshooting
created: 2026-12-20
updated: 2026-12-24
source_repo: USB-IP
---

# Tauri Windows 打包时 WiX 下载无响应

> [!info] 2026-12-24 更新
> [Windows x64 集成安装包](../integration/windows-installer.md)已使用 Tauri 可执行文件和独立的 Inno Setup 编译流程，不需要 WiX。下文的 WiX 限制仍适用于原先的 MSI 打包路径。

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

## 原厂组件下载与离线复核

使用 `curl.exe --max-time 90` 从 GitHub Release 获取安装器时，实测出现 `curl: (28) Operation timed out after 90083 milliseconds with 3603133 out of 4501504 bytes received`。同一原始地址的 HEAD 最终返回 200，分段请求返回 206。超时发生在传输过程中。仅更换 GitHub API 地址或并发重试短超时请求都不能稳定完成传输。

本机按范围取回原始发行物，拼接后逐一比对 GitHub 发布的 SHA-256，并用 Windows Authenticode 校验签名。构建脚本通过较长超时、支持续传的临时文件和本地缓存减少重复下载。缓存只在通过摘要与签名检查后使用。传输中断会保留断点，已传完但验证失败的临时文件会清除，避免下次续传仍从错误位置开始。正式缓存不自动替换。

已有应用和完整缓存时执行以下命令。实际通过了离线编译及四种角色组合的检查。在单独的临时目录中将 MSI 替换为测试文本，先观测到哈希拒绝。只把该目录的清单哈希改成测试文本的摘要后，构建仍因签名不受信任而停止。

```powershell
powershell.exe -NoProfile -File packaging/windows/Build.ps1 -UseExistingApp -Offline
powershell.exe -NoProfile -File packaging/windows/Verify.ps1
```
