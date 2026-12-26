---
title: LendUSB 桌面应用
tags: [USB, Tauri, desktop, LendUSB]
project: LendUSB
category: app
created: 2026-12-20
updated: 2026-12-26
source_repo: USB-IP
---

# LendUSB 桌面应用

异地电脑可在「安全管理 → 设置」中配置自建中继，使用一次性邀请完成配对。在「我的电脑」选择来源后仍按设备审批。部署与诊断见[跨网络接入接口](../../docs/api/desktop-0.7.md)。

LendUSB（原名 PortBridge，目录 `apps/portbridge-web` 按兼容约束保留原名）定位为「设备不用拔，换台电脑接着用。」。0.6.0 新增 Linux 角色设置、平台与架构提示、旧版 Linux 兼容性提示和 macOS SDK 模式。启动、配对及传输限制见[桌面接口](../../docs/api/desktop-0.6.md)。从仓库根目录执行 Linux 打包与校验，命令和构建范围见[验收记录](../../docs/verification/desktop-0.6.md)。

LendUSB 通过本机 Agent 读取设备、逐台共享 USB 设备、查找远端设备并管理虚拟端口。0.1.2 起不再按厂商、型号或接口类型筛选。Windows 与 Linux 需要对应的 USB/IP 工具、服务和驱动。使用前请阅读[双机快速开始](../../docs/ui/quickstart-flow.md)。

在“已接入设备”中切换到“统一设备中心”，可查看本机、已选远端、收藏和活动会话。收藏卡片提供独立的接入条件与路径设置。开发和验证时请区分前端受控 IPC、真实 Agent 只读检查、双机驱动接入三个层级，详见[自动接入与诊断接口](../../docs/api/desktop-0.8.md)。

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

Windows 可执行文件位于 `src-tauri/target/release/portbridge.exe`，已内嵌界面和 Agent，运行时无需另启开发服务器或 Python。Tauri 自带的打包命令只处理应用。制作在线标准版和本地验收用的离线完整版 [Windows x64 安装包](../../docs/integration/windows-installer.md)，请在本目录继续运行以下命令。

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

此测试检查快速切页、过期响应、设备移除、确认期间暂停刷新、断网恢复、单次接入、断开后原页重新接入、原页等待或取消审批、历史删除与窄窗口布局。实际驱动兼容性、局域网广播和 TCP 连通性另按[双机快速开始](../../docs/ui/quickstart-flow.md)检查。

## 代码入口

[1.0 更新检查](../../docs/api/desktop-1.0.md)延续本机下载目录的只读流程。Rust 核对安装包、发布公钥和说明签名。界面只在摘要匹配且发布签名有效时显示更新说明。开发候选版默认不包含正式公钥。

[0.9 后台系统服务和 CLI](../../docs/api/desktop-0.9.md)共用 Rust Agent。`src/services/desktopV9.ts` 与 `src/components/ServicePanel.tsx` 负责本机服务管理。服务状态独立读取，桌面退出不停止独立服务。下述托盘退出行为只适用于桌面模式。

Windows 0.4.3 的[重新接入](../../docs/api/desktop-0.4.md#主动断开后重新接入)由 `src/services/reconnect.ts` 根据成功接入和主动断开的端口回读生成。快捷项只在本窗口内保留，不能从 `deviceMemory.ts` 还原。刷新页面数据不会主动发起接入。

Windows 0.4.2 的[安全管理](../../docs/api/desktop-0.4.md)由 desktopV4.ts 调用常驻 Agent，按本机返回的截止时间展示倒计时。配对后查找设备不申请授权。双方使用 0.4.1 或更新版本时，desktopAgent.ts 在接入获批后用原申请继续一次。旧版可被发现，无法建立安全连接时不会自动退回原生直连。退出托盘会断开加密隧道。升级共享电脑时请勾选[共享组件](../../docs/integration/windows-secure-install.md)。

[0.3.0 的常驻 Agent](../../docs/api/desktop-0.3.md)复用本地 IPC v1，兼容 [0.2.0 的发现与诊断](../../docs/api/desktop-0.2.md)。主窗口在找到共享工具时启动 UDP 43240 发现应答。自动刷新、查找设备与运行诊断都不会接入或断开设备。Windows 关闭窗口后留在托盘，右键退出会结束本次监控。安装更新前请先退出旧版。

| 路径 | 职责 |
| --- | --- |
| `src/App.tsx`、`src/components/QuickStartView.tsx` | 共享、接入、端口管理、运行状态、确认与错误反馈 |
| `src/services/desktopAgent.ts`、`src/services/tauriClient.ts` | 类型化请求和 Tauri 调用 |
| `src/services/desktopV2.ts`、`src/services/DesktopProbes.tsx` | 发现候选主机、本机诊断与失败反馈 |
| `src/services/useLiveSnapshots.ts`、`src/services/liveSync.ts`、`src/services/deviceMemory.ts` | 可见页面的只读刷新、选择失效与本机设备记录 |
| `src-tauri/src/lib.rs` | 主窗口网关、并发控制及子进程入口 |
| `src-tauri/src/agent/` | 请求校验、USB/IP 发现、系统命令、身份核对和状态回读 |
| `src-tauri/tests/agent_stdio.rs` | 使用实际可执行文件验证 IPC 边界 |

生产入口不导入 `createMockAgentClient`。旧工作台及 fixture 仅保留为原型和协议测试材料。当前本地接口仅覆盖原生 USB/IP，未实现跨 Agent 的认证、租约或接口级隔离。完整参数、权限、错误和只读验证示例见[本地 Agent 契约](../../docs/api/desktop-agent.md)。

## Windows 0.5.0

[设备中心](../../docs/api/desktop-0.5.md)由常驻 Agent 提供。已接入页按地址、接口、端口匹配实时会话。收藏由 Agent 保存，托盘选择交由前端核对，设备接入仍走配对与授权。自动恢复仅针对用户开启的合资格设备，关闭窗口后由常驻进程继续监视，完全退出则结束本次监视。诊断页导出脱敏 JSON（`LendUSB-diagnostics-*.json`）到系统下载目录。

`node tests/desktop-live.cjs` 使用受控的桌面 IPC。验证方法与真实硬件边界见[双机验收](../../docs/verification/windows-0.5.md)。
