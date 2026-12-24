---
title: USB-IP 跨平台桌面应用 UI 设计规范
tags:
  - USB
  - USB/IP
  - UI
  - macOS
  - design-system
project: USB-IP
category: ui
created: 2026-12-20
updated: 2026-12-20
source_repo: USB-IP
---

# USB-IP 跨平台桌面应用 UI 设计规范

> 产品代号：**PortBridge**（对应架构基线 **USB Bridge**，数据面兼容 USB/IP `v1.1.1`，控制面对齐 `control-plane-v0.md`）<br/>
> 目标平台：**macOS**、**Linux**、**Windows**（桌面端工作台，兼顾窄屏诊断视图）<br/>
> 视觉方向：**macOS 原生半透明极简风**（磨砂半透明侧栏 + Inset Grouped 卡片 + Sheet 形态审计抽屉）

## 1. 设计目标与视觉方向

USB-IP 桌面控制端属于高信息密度的系统与硬件工程工具，核心用户为嵌入式工程师、测试实验室人员与运维人员。界面的首要任务是让用户**快速识别设备归属、确认模式兼容性、安全完成独占租约操作，并在异常断连时清晰判断恢复路径**。

### 1.1 美学基调：macOS 原生半透明极简风
- **跳过营销式首屏**：打开即进入 live 设备工作台，不设 Hero Banner、口号或装饰统计条。
- **材质层次**：模拟 Tauri v2 `window-vibrancy`（macOS `NSVisualEffectMaterial::Sidebar` / Windows `Mica` / Linux 实体低饱和底色降级），左侧栏与顶部工具栏采用真实 `backdrop-filter` 半透明磨砂，主区使用纯净柔和的 `Inset Grouped` 卡片与 `0.5px` 发丝描边。
- **去装饰噪声**：不使用预标题 eyebrow/kicker、无交互胶囊或 `01/02` 编号前缀，仅在数据表语义状态列与交互控件中使用柔和语义色块。
- **诚实表达能力边界**：如实呈现跨平台驱动差异（macOS 透明模式需 DriverKit 签名验证）、默认阻止的高危设备、**不做虚假“仅限只读”过滤**（首版接口审计采用 `允许 / 隔离阻止` 二态），以及断连后不自动重放 OUT 请求。

### 1.2 Design Tokens（全部文字与按钮对比度 >= 4.5:1 WCAG AA）

| Token | 浅色材质（默认） | 深色材质（午夜石墨） | 用途 |
|---|---|---|---|
| `--bg-sidebar` | `rgba(245, 246, 249, 0.62)` | `rgba(30, 32, 38, 0.60)` | 半透明磨砂左侧栏 |
| `--bg-canvas` | `#F5F5F7` | `#18191D` | 主内容区画布底色 |
| `--bg-surface` | `rgba(255, 255, 255, 0.94)` | `rgba(40, 42, 49, 0.90)` | Inset Grouped 卡片与详情面板 |
| `--bg-surface-solid` | `#FFFFFF` | `#282A31` | Sheet 弹窗与不透明按钮底色 |
| `--bg-inset` | `rgba(120, 120, 128, 0.09)` | `rgba(255, 255, 255, 0.09)` | Segmented 轨道、搜索框底色 |
| `--border-hairline` | `rgba(60, 60, 67, 0.12)` | `rgba(255, 255, 255, 0.10)` | 分割线与控件发丝描边 |
| `--text-primary` | `#1D1D1F` | `#F5F5F7` | 主标题、设备名、关键数值 |
| `--text-secondary` | `#4E4E56` | `#C0C0C8` | 说明文案、辅助标签 |
| `--text-muted` | `#63636B` | `#9A9AA3` | 元信息与占位文字 |
| `--accent` | `#0062CC` | `#0A84FF` | 主按钮与强调态（浅色白字对比度 `>= 5.8:1`） |
| `--accent-contrast` | `#FFFFFF` | `#061325` | 主按钮文字（确保浅/深色主题均 `>= 4.5:1`） |
| `--accent-soft` | `rgba(0, 98, 204, 0.11)` | `rgba(10, 132, 255, 0.22)` | 选中行、选中导航项弱底色 |
| `--state-ok` | `#1B7F37` | `#32D74B` | 可挂载、已挂载、TLS 校验通过 |
| `--state-warn` | `#9A5506` | `#FFD60A` | 他人独占、断连待确认、待核验 |
| `--state-danger` | `#B42318` | `#FF6961` | 策略阻止、高风险告警 |
| `--danger-btn-bg` | `#C5192D` | `#C81E1E` | 危险主按钮背景（配白字 `#FFFFFF` 对比度 `>= 5.8:1`） |

#### 字体与字号层级（严格 3 档正文/UI 字号）

| 层级 | 字号 | 字重 | 行高 | 用途 |
|---|---|---|---|---|
| 品牌字标（豁免） | `17px` | `600` | `1.2` | 侧栏产品名 `PortBridge` |
| `--text-heading` | `16px` | `600` | `1.35` | 视图标题、详情设备名、Sheet 标题 |
| `--text-body` | `14px` | `400` / `500` | `1.48` | 导航项、设备名称、按钮、正文 |
| `--text-sm` | `13px` | `400` / `500` | `1.45` | 表头、辅助说明、端点元数据、日志列（**全局下限 `13px`**） |

- **字体族**：优先 `-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI", sans-serif`；普通数字开启 `font-variant-numeric: tabular-nums`。
- **等宽字体适用边界**：仅用于 `VID:PID`、`BusID`、端点地址、指纹哈希、`allow_mask` 及 USB/IP 协议消息流。
- **动效规范**：统一使用 `150ms` `cubic-bezier(0.22, 1, 0.36, 1)`，仅对 `background-color`、`border-color`、`color`、`opacity`、`transform` 做显式过渡，禁止 `transition: all`，并支持 `@media (prefers-reduced-motion: reduce)`。

## 2. 信息架构与导航结构

桌面端（`>= 768px`）采用左侧 `220px` 半透明磨砂侧栏 + 右侧工作区；窄屏（`<= 767px`）自动折叠为底部 5 项固定导航栏。

```mermaid
flowchart LR
    App["PortBridge 桌面端"] --> Devices["设备工作台 (默认首屏)"]
    App --> Nodes["节点与拓扑"]
    App --> Diag["传输诊断"]
    App --> Security["策略与审计"]
    App --> Settings["系统设置"]

    Devices --> List["Inset 分组设备列表"]
    Devices --> Inspector["右侧检查器与独占租约控制"]
    Devices --> AuditSheet["接口级安全审计 Sheet 抽屉"]
    Devices --> GuardModal["风险覆写与强制回收弹窗"]

    Nodes --> Topo["Host / Relay / Client 拓扑图"]
    Nodes --> Matrix["跨平台能力矩阵"]

    Diag --> FSM["会话状态机与断连恢复"]
    Diag --> Chart["RTT 延迟趋势图"]
    Diag --> URB["USB/IP 协议消息流"]

    Security --> Policy["类别准入与安全开关 (含二次确认)"]
    Security --> Audit["审计日志表"]
```

## 3. 核心交互流程与状态机

### 3.1 对齐后端契约的设备状态机

状态枚举严格对齐 [control-plane-v0.md](../api/control-plane-v0.md) 与 [lease.py](../../src/usb_bridge/lease.py)：`SHAREABLE`、`RESERVED`、`ACTIVE`、`BLOCKED`、`OFFLINE`；“本机独占 vs 他人独占”由 `owner === currentHostName` 区分，不再复用 `RESERVED` 含义。

```mermaid
stateDiagram-v2
    [*] --> BLOCKED: 未通过准入策略或未完成接口审计
    [*] --> SHAREABLE: 策略允许导出
    BLOCKED --> SHAREABLE: OVERRIDE 风险确认或接口审计通过
    SHAREABLE --> RESERVED: CLAIM 成功 (分配 lease_id 与 fencing_token)
    RESERVED --> ACTIVE: OPEN_DATA 与 DATA_READY 完成
    RESERVED --> SHAREABLE: 超时回收或 RELEASE
    ACTIVE --> SHAREABLE: RELEASE 或 Host 强制回收
    ACTIVE --> OFFLINE: 物理拔出或失联 (取消未完成请求，不重放 OUT)
    OFFLINE --> BLOCKED: 重新插入但 descriptor_hash 变化 (旧审计失效)
    OFFLINE --> SHAREABLE: 重新插入且指纹与策略校验通过
```

### 3.2 租约、接口白名单与断连恢复时序

默认租约 TTL 为 **`60s`**（每 `5s` 心跳续租，超过 `15s` 无心跳进入恢复流程），单次申请最大上限为 **`3600s`（60 min）**。

```mermaid
sequenceDiagram
    actor User as 工程师
    participant UI as PortBridge UI
    participant IPC as 本地 IPC (Agent)
    participant Host as Host Agent

    User->>UI: 选择设备并点击“挂载到本机”
    UI->>UI: resolveEffectiveMode() 收敛平台模式 (macOS 强制 SDK)
    UI->>UI: 校验策略状态与复合设备 descriptor_hash 审计有效期
    UI->>IPC: claimDevice(device_id, effectiveMode, ttlSec=60, allowMask)
    IPC->>Host: CLAIM (interface_allow_mask 仅 SDK 模式生效)
    Host-->>IPC: CLAIM_GRANT (lease_id, fencing_token: string, data_token)
    IPC-->>UI: 状态进入 RESERVED -> OPEN_DATA / DATA_READY -> ACTIVE
    Host-->>UI: 心跳/链路超时 (>15s) 进入断连待人工确认
    User->>UI: 选择“人工确认重连” (重新 CLAIM 并重新枚举，不重放 OUT)
```

## 4. 关键界面状态与安全护栏

### 4.1 跨平台能力矩阵

| 平台 | Host 导出 | 透明 Client | SDK Client | 底层依赖 |
|---|---|---|---|---|
| Linux（x64 / arm64） | 已支持 | 已支持 | 已支持 | `usbip_host` / `vhci_hcd` |
| Windows（10/11 x64） | MVP 验证 | 已支持 | 已支持 | `usbip-win2` (UDE) / `WinUSB` |
| macOS（Apple Silicon / x64） | 用户态受限 | 待签名验证 | 已支持 | `DriverKit` / `System Extension` |

### 4.2 默认策略阻止与二次确认规则

| 设备类型 | 默认策略 | UI 呈现与安全约束 |
|---|---|---|
| 串口 UART / 打印机 / 自定义 Bulk | 允许共享 | 直接展示导出/挂载/释放动作；他人持有时仅限授权操作 |
| 启动关键输入（HID Boot） | 默认锁定 | 防止断连后失去本机键盘/鼠标控制；开启策略或解锁须二次确认 |
| 大容量存储（MSC / U 盘） | 默认禁止 | 详情说明断线重连损坏文件系统风险；须输入 `OVERRIDE` 并写审计 |
| 等时音视频（UVC / UAC） | 默认禁止 | 首版不支持等时传输与低抖动恢复，仅只读展示硬件描述符 |
| 未验证复合设备（Composite） | 默认隔离 | **强制通过接口级审计抽屉**；全局开关开启亦不可绕过指纹审计与 `allowMask === 0` 拦截 |
| 离线/已拔出（`OFFLINE`） | 不可操作 | 状态明确标注“已离线”，主操作按钮置灰禁用 |

- **全局策略与安全开关联动**：在「策略与审计」开启高危类别或关闭 `TLS 1.3` / 协议边界限流时，必须弹出二次确认对话框并写入审计日志；关闭某高危类别开关时，自动撤销该类别下已人工覆写的 `overrideApproved` 状态。
- **TLS 降级与超时状态语义**：TLS 已降级与 `TIMEOUT` / `ABORT` 协议帧严禁显示绿色正常状态，必须使用琥珀或红色语义色。

### 4.3 自定义接口级审计抽屉（Sheet）

- **整机独占红线**：复合设备仍按整机独占管理，不拆分多客户端共享。
- **诚实二态决策（移除虚假“仅限只读”）**：由于透明模式导出原始描述符与 URB、且 Mass Storage BOT 等设备的 `Bulk OUT` 端点同时承载读/写命令，在不做协议语义解析的前提下无法实现真实“仅限只读”。因此首版接口审计采用诚实的 **`允许 / 隔离阻止`** 二态，并在协议契约 [control-plane-v0.md](../api/control-plane-v0.md) 中明确 `interface_allow_mask` **仅在 `SDK` 模式生效**（透明模式提示为整机透传）。
- **指纹绑定与安全默认值**：绑定 `descriptor_hash`；重插导致指纹变化时，清空旧 `allowMaskHex` 并强制重新审计。未完成审计或全隔离（`allowMask === 0`）的复合设备默认掩码为 `0x00000000`（严禁回退 `0xFFFFFFFF`）。
- **风险确认门禁**：只要任一高风险接口处于 `允许` 状态，底部“保存审计结论”必须锁定，直至勾选风险知情确认。草稿编辑支持取消/Esc 回滚，不污染原设备对象。

## 5. 原型与前端工程交付物

- **前端正式工程脚手架（macOS 原生半透明极简风）**：[apps/portbridge-web](../../apps/portbridge-web/README.md)（React 19 + TypeScript + Vite + Vitest）。
- **macOS 原生半透明极简风交互对比原型**：[prototype-macos.html](./prototype-macos.html)。
- **早期工业极简基线原型**：[prototype.html](./prototype.html)（保留作为视觉演进对照）。

## 6. 无障碍与验收基线

1. 全站文字 `>= 13px`，正文/UI 严格遵循 `16px / 14px / 13px`（品牌字标 `17px`）。
2. 所有亮/暗主题按钮与正文对比度满足 WCAG AA `>= 4.5:1`（特别是暗色危险按钮底色与浅色主按钮蓝底）。
3. 所有 Switch 开关具备 `aria-label`；Modal 与 Sheet 具备焦点进入、Tab 焦点陷阱、Esc 关闭（屏蔽底层全局快捷键）及关闭回焦；设备列表支持 `aria-selected` 与上下方向键导航。
4. 全部动态设备描述字符串在 HTML 原型中均经 `escapeHtml` 转义，杜绝恶意 USB 描述符触发 DOM XSS。
5. 所有写操作统一通过 `PortBridgeIpcClient` 执行，带异步 pending 锁、统一 `ControlPlaneError` 错误码与 `detailId` 反馈。
