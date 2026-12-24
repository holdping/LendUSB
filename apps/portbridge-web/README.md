# PortBridge Web 控制台前端脚手架

基于 **React 19 + TypeScript + Vite + Vitest** 的桌面控制台前端工程（**macOS 原生半透明极简风**主题），后续可直接嵌入 Tauri v2（macOS `window-vibrancy` / Windows `Mica` / Linux 实体低饱和降级）并通过本地 IPC（Unix domain socket / Windows named pipe）对接 `usbbridge-agent`。

## 模块结构

| 路径 | 职责 |
|---|---|
| `package.json` | 依赖与 `dev` / `build` / `typecheck` / `test` 脚本 |
| `tsconfig.json` | TypeScript 严格模式配置 |
| `vite.config.ts` | Vite 构建与 Vitest 单元测试配置 |
| `index.html` | 页面入口与主题挂载 |
| `src/main.tsx` | React 19 应用挂载入口 |
| `src/App.tsx` | 全局状态编排、IPC 异步锁、错误提示、快捷键与弹窗/抽屉控制 |
| `src/styles/tokens.css` | macOS 原生半透明极简风 Design Tokens（浅/深双材质，WCAG AA >= 4.5:1） |
| `src/styles/app.css` | 窗口、半透明侧栏、Inset Grouped 卡片、Sheet 抽屉与响应式样式 |
| `src/types/controlPlane.ts` | 对齐 `docs/api/control-plane-v0.md` 与 `src/usb_bridge` 的强类型契约 |
| `src/utils/policy.ts` | 策略阻断、二态 `allow_mask` 计算、指纹失效与错误码映射纯函数 |
| `src/utils/policy.test.ts` | 策略与状态映射单元测试 |
| `src/services/ipcClient.ts` | `PortBridgeIpcClient` 本地 IPC 抽象接口与确定性 Mock 实现 |
| `src/services/ipcClient.test.ts` | IPC 状态流、fencing token 与错误语义单元测试 |
| `src/services/tauriClient.ts` | Tauri v2 运行时探测与白名单命令网关桥接 |
| `src/services/tauriClient.test.ts` | 浏览器降级行为单元测试 |
| `src-tauri/` | Tauri v2 原生桌面壳（`Cargo.toml`、`tauri.conf.json`、`capabilities/`、`icons/`、`src/lib.rs`） |
| `src/data/mockFixtures.ts` | 覆盖 7 类 USB 设备与复合设备接口描述符的演示基线 |
| `src/components/Icons.tsx` | 单色线性 SVG 图标集 |
| `src/components/DevicesView.tsx` | 设备工作台（搜索/范围/类别筛选与 Inset 列表） |
| `src/components/DeviceInspector.tsx` | 右侧设备详情、模式切换、导出/挂载/释放/回收动作 |
| `src/components/QuickStartView.tsx` | 面向普通用户的三步快速开始向导 |
| `src/utils/quickStart.ts` | 快速开始的设备与节点安全候选筛选 |
| `src/components/InterfaceAuditDrawer.tsx` | 整机独占前提下的接口级安全审计 Sheet 抽屉（`允许 / 隔离阻止` 二态） |
| `src/components/SecondaryViews.tsx` | 节点与拓扑、传输诊断、策略与审计、系统设置视图 |

## 常用命令

```bash
npm install
npm run dev        # 启动本地开发服务（http://localhost:5173）
npm run typecheck  # TypeScript 严格模式类型检查
npm run test       # 运行 Vitest 单元测试
npm run build      # 类型检查并产出 dist/ 静态包
npm audit          # 检查依赖安全告警
```

## Tauri v2 桌面壳说明

- **原生材质策略**：
  - **macOS**：`titleBarStyle: "Overlay"` + `window-vibrancy`（`NSVisualEffectMaterial::Sidebar`），自动增加 `38px` 顶部交通灯安全留白。
  - **Windows**：优先 `Mica`，不支持时自动回退至 `Acrylic` 半透明材质。
  - **Linux**：默认不强开透明合成，避免 Wayland / NVIDIA 驱动差异导致的渲染撕裂。
- **前置工具链（Windows）**：需安装 Rust (`rustup`) 与 Visual Studio 2022 的「使用 C++ 的桌面开发」工作负载（MSVC）；WebView2 已就绪。
- **启动与打包命令**：

```bash
npm run tauri:dev    # 启动 Tauri v2 桌面开发窗口
npm run tauri:build  # 编译 Rust 壳并生成安装包
npm run tauri:build -- --no-bundle  # 只生成可执行文件，跳过 WiX / NSIS 安装包
```

当前 Windows 本地验证已经生成 `src-tauri/target/release/portbridge.exe`。若构建机无法访问 GitHub 下载 WiX，使用 `--no-bundle` 仍可得到可直接运行的桌面程序。完整安装包需要在可下载 WiX 的环境中重新执行不带 `--no-bundle` 的命令。

- **安全边界**：`tauri.conf.json` 启用严格最小权限 CSP；`capabilities/default.json` 仅开放核心窗口操作；`agent_control_call` 强制校验命令白名单与 `1 MiB` 载荷上限。

## 对接真实 Agent 指南

当前快速开始页使用 `createMockAgentClient` 演示完整的三步状态流转，成功提示不代表真实 USB/IP 设备已经改变。接入生产 Agent 时，在 [src/services/ipcClient.ts](src/services/ipcClient.ts) 中实现 `PortBridgeIpcClient` 的 Tauri / 本地 IPC 适配器，保留 `types/controlPlane.ts` 中的枚举、`fencingToken` 字符串语义、`ControlPlaneError` 结构及二态 `interfaceAllowMask` 契约。
