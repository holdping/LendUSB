---
title: LendUSB 桌面应用
tags: [USB, Tauri, desktop, LendUSB]
project: LendUSB
category: app
created: 2026-12-20
updated: 2026-12-27
source_repo: USB-IP
---

# LendUSB 桌面应用

LendUSB 1.0.0-rc.1 使用 React、TypeScript 和 Tauri 2。项目目录和桌面可执行文件名称沿用 `portbridge`，命令行入口为 `lendusb`。初次使用请先读[双机图解](../../docs/ui/quickstart-flow.md)。

| 使用方式 | 进程和权限 |
| --- | --- |
| 桌面模式 | 启动桌面时创建本机 Agent。托盘启用后可以关闭窗口，完全退出会结束本次连接 |
| [后台服务](../../docs/api/desktop-0.9.md) | 桌面和 CLI 共用已配置的服务。服务运行时，完全退出桌面也可保留连接。Windows 需要为服务身份单独配对 |
| [SDK 模式](../../docs/sdk/desktop-usb-0.6.md) | 业务应用直接通过 SDK 访问授权设备，不会创建系统虚拟端口 |

[架构图](../../docs/architecture/usb-bridge-architecture.html)展示本机通信、加密直连和可选的中继。网络发现只提供候选电脑。配对后查找设备不触发接入审批，真正接入时由共享端核对电脑和设备。

## 开发与构建

在 `apps/portbridge-web` 目录执行以下命令。参照 CI 使用 Node.js 24 和 Rust 稳定版，并安装 `rustfmt` 与 `clippy`。Windows 还需要 Visual Studio C++ 生成工具和 WebView2，Ubuntu 依赖见[仓库构建说明](../../README.md#从源码构建与验证)。

```bash
npm ci
npm test
npm run typecheck
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --locked --manifest-path src-tauri/Cargo.toml --all-targets
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo build --locked --manifest-path src-tauri/Cargo.toml --release --features tauri/custom-protocol
```

默认输出目录为 `src-tauri/target/release/`。Windows 包含 `portbridge.exe` 和 `lendusb.exe`，Linux 包含 `portbridge` 和 `lendusb`。自定义 `CARGO_TARGET_DIR` 时按实际目录查找。桌面和 CLI 的版本必须一致。

Linux 仅构建无桌面 CLI 时，在本目录执行 `cargo build --manifest-path src-tauri/Cargo.toml --release --locked --no-default-features --bin lendusb`，无需 WebKit 或 GTK。

在 Ubuntu 24.04 上按[打包指南](../../docs/integration/linux-setup.md#构建)从仓库根目录运行脚本。在 Windows x64 上使用默认输出目录时，可在本目录继续执行以下命令制作和检查安装包。

```powershell
powershell.exe -NoProfile -File ..\..\packaging\windows\Build.ps1 -UseExistingApp
powershell.exe -NoProfile -File ..\..\packaging\windows\Verify.ps1
powershell.exe -NoProfile -File ..\..\packaging\windows\Build.ps1 -UseExistingApp -Edition Offline
powershell.exe -NoProfile -File ..\..\packaging\windows\Verify.ps1 -Edition Offline
```

`-Offline` 单独控制打包时是否允许下载材料。离线完整版及源码包位于 `build/windows/offline-candidate/`，仅供本地验收。对外分发前请完成[许可和源码检查](../../docs/verification/licenses.md)。

本地调试用 `npm run tauri:dev`。开发窗口也会操作真实设备，勿在管理员权限下加载不可信的开发代码。`npm run dev` 仅启动 `127.0.0.1:5173` 的网页，浏览器会提示打开桌面版。

### 桌面交互回归

运行 `npm run build` 后，在本目录执行以下命令。Playwright 只用于此项可选测试。用独立的临时依赖目录即可保持应用依赖不变。

```powershell
<# 浏览器只加载本地 dist 资源。测试通过受控 IPC 模拟拔插、网络失败和写入确认。 #>
$tools = Join-Path $env:TEMP "portbridge-playwright-1.60.0"
npm.cmd install --prefix $tools --no-save --package-lock=false playwright@1.60.0
$env:NODE_PATH = Join-Path $tools "node_modules"
& (Join-Path $env:NODE_PATH ".bin\playwright.cmd") install chromium
node tests/desktop-live.cjs
```

此测试在独立浏览器上下文中加载本地构建，模拟设备、授权和服务状态。它覆盖审批续接、收藏、断线恢复、后台服务停机、旧版兼容和本地更新验签。实际硬件支持情况见[候选包验收记录](../../docs/verification/desktop-1.0.md)。

文档截图使用模拟设备和示例地址，截图前遮盖电脑指纹。不要从真实会话复制配对码、邀请或中继密钥。当前示例可在[双机图解](../../docs/ui/quickstart-flow.md)查看。

## 代码入口

| 路径 | 职责 |
| --- | --- |
| `src/App.tsx`、`src/components/QuickStartView.tsx` | 共享、接入、端口管理、运行状态、确认与错误反馈 |
| `src/services/desktopAgent.ts`、`src/services/tauriClient.ts` | 类型化请求和 Tauri 调用 |
| `src/services/desktopV2.ts`、`src/services/DesktopProbes.tsx` | 发现候选主机、本机诊断与失败反馈 |
| `src/services/useLiveSnapshots.ts`、`src/services/liveSync.ts`、`src/services/deviceMemory.ts` | 可见页面的只读刷新、选择失效与本机设备记录 |
| `src-tauri/src/lib.rs` | 主窗口网关、并发控制及子进程入口 |
| `src-tauri/src/agent/` | 请求校验、USB/IP 发现、系统命令、身份核对和状态回读 |
| `src-tauri/tests/agent_stdio.rs` | 使用实际可执行文件验证 IPC 边界 |
| `src/components/ServicePanel.tsx`、`src/services/desktopV9.ts` | 服务状态、启停及无人值守规则 |
| `src/components/About.tsx`、`src-tauri/src/update.rs` | 下载目录查找、SHA-256 比对和发布签名验证 |
| `src-tauri/src/agent/service.rs`、`src-tauri/src/agent/cli.rs` | 本机服务通信、管理操作和 CLI 参数 |
| `src-tauri/src/agent/secure/` | 可信电脑、设备权限、TLS 通道、中继与自动接入 |

生产入口不依赖 `createMockAgentClient`。请根据场景查阅[设备中心和自动接入](../../docs/api/desktop-0.8.md)、[自建中继](../../docs/api/desktop-0.7.md)、[服务与命令行](../../docs/api/desktop-0.9.md)及[更新签名](../../docs/api/desktop-1.0.md)。
