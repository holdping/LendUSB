---
title: PortBridge 桌面应用
tags: [USB, Tauri, desktop]
project: USB-IP
category: app
created: 2026-12-20
updated: 2026-12-24
source_repo: USB-IP
---

# PortBridge 桌面应用

PortBridge 通过本机 Agent 读取设备、逐台共享 USB 设备、查找远端设备并管理虚拟端口。0.1.2 起不再按厂商、型号或接口类型筛选。Windows 与 Linux 需要对应的 USB/IP 工具、服务和驱动。使用前请阅读[双机快速开始](../../docs/ui/quickstart-flow.md)。

## 开发与构建

在本目录运行以下命令。使用项目锁文件安装前端依赖。Windows 构建需要 Node.js、Rust、Visual Studio C++ 生成工具及 WebView2。

```powershell
npm ci
npm test
npm run typecheck
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
npm run tauri:build -- --no-bundle
```

Windows 可执行文件位于 `src-tauri/target/release/portbridge.exe`，已内嵌界面和 Agent，运行时无需另启开发服务器或 Python。Tauri 自带的打包命令只处理应用。制作包含两套 Windows x64 原厂驱动的[集成安装包](../../docs/integration/windows-installer.md)，请在本目录继续运行以下命令。

```powershell
powershell.exe -NoProfile -File ..\..\packaging\windows\Build.ps1 -UseExistingApp
powershell.exe -NoProfile -File ..\..\packaging\windows\Verify.ps1
```

本地调试用 `npm run tauri:dev`。开发窗口也会操作真实设备，勿在管理员权限下加载不可信的开发代码。`npm run dev` 仅启动 `127.0.0.1:5173` 的网页，浏览器会提示打开桌面版。

## 代码入口

| 路径 | 职责 |
| --- | --- |
| `src/App.tsx`、`src/components/QuickStartView.tsx` | 共享、接入、端口管理、运行状态、确认与错误反馈 |
| `src/services/desktopAgent.ts`、`src/services/tauriClient.ts` | 类型化请求和 Tauri 调用 |
| `src-tauri/src/lib.rs` | 主窗口网关、并发控制及子进程入口 |
| `src-tauri/src/agent/` | 请求校验、USB/IP 发现、系统命令、身份核对和状态回读 |
| `src-tauri/tests/agent_stdio.rs` | 使用实际可执行文件验证 IPC 边界 |

生产入口不导入 `createMockAgentClient`。旧工作台及 fixture 仅保留为原型和协议测试材料。当前本地接口仅覆盖原生 USB/IP，未实现跨 Agent 的认证、租约或接口级隔离。完整参数、权限、错误和只读验证示例见[本地 Agent 契约](../../docs/api/desktop-agent.md)。
