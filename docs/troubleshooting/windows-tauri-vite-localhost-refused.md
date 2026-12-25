---
title: Windows 下 Tauri v2 窗口访问 localhost:5173 拒绝连接排查
tags:
  - troubleshooting
  - Tauri
  - Vite
  - Windows
  - networking
project: LendUSB
category: troubleshooting
created: 2026-12-20
updated: 2026-12-20
source_repo: USB-IP
---

# Windows 下 Tauri v2 窗口访问 `localhost:5173` 拒绝连接排查

## 1. 现象与复现
- 环境：Windows、Node `v24.15.0`、Vite `v8.4.4`、Tauri `v2`（WebView2 `159.0.4402.72`）。
- 症状：执行 `npm run tauri:dev` 后，桌面窗口提示 `ERR_CONNECTION_REFUSED`（`localhost` 拒绝连接）。
- 复现与诊断命令：
  ```powershell
  Get-NetTCPConnection -LocalPort 5173 | Format-Table LocalAddress, LocalPort, State, OwningProcess -AutoSize
  ```

## 2. 根因分析
- 实测发现 Vite 进程（PID `36060`）仅监听在 IPv6 回环 `::1:5173`，未监听 IPv4 回环 `127.0.0.1:5173`。
- Windows 下 WebView2 解析 `localhost` 访问到 IPv4 `127.0.0.1:5173` 时触发 `ERR_CONNECTION_REFUSED`。

## 3. 验证通过的修复
1. 在 [vite.config.ts](../../apps/portbridge-web/vite.config.ts) 显式固定 `server.host: "127.0.0.1"`（避免暴露到局域网 `0.0.0.0`）。
2. 在 [tauri.conf.json](../../apps/portbridge-web/src-tauri/tauri.conf.json) 将 `build.devUrl` 同步改为 `"http://127.0.0.1:5173"`。
3. 回归验证结果：
   - `Get-NetTCPConnection -LocalPort 5173` 显示监听地址切换为 `127.0.0.1:5173` 并已出现 `Established` 连接；
   - `Invoke-WebRequest -Uri "http://127.0.0.1:5173" -UseBasicParsing` 返回 `StatusCode=200`；
   - `npm run build` 退出码 `0`（`123ms`）。

## 4. 预防清单
- Windows 平台初始化 Tauri v2 + Vite 工程时，统一将 Vite `server.host` 与 Tauri `devUrl` 固定为 `127.0.0.1` 而非依赖 `localhost` 的双栈解析顺序。
- 若遇到 `ERR_CONNECTION_REFUSED`，优先检查 `Get-NetTCPConnection -LocalPort <port>` 确认监听地址族（`::1` vs `127.0.0.1`）。
