---
title: LendUSB 跨平台桌面应用 UI 设计规范
tags:
  - USB
  - USB/IP
  - UI
  - macOS
  - design-system
project: LendUSB
category: ui
created: 2026-12-20
updated: 2026-12-24
source_repo: USB-IP
---

# LendUSB 跨平台桌面应用 UI 设计规范

> 产品名称：**LendUSB**（原桌面代号 **PortBridge**、原架构基线 **USB Bridge**，桌面正式版 v0.1.3+ 面向原生 USB/IP `v1.1.1` 双机直连，控制面 v1 演进规划对齐 `control-plane-v0.md`）<br/>
> 目标平台：**Windows**、**Linux**、**macOS**（桌面端工作台，兼顾窄屏视图）<br/>
> 视觉方向：**macOS 原生半透明极简风**（磨砂半透明侧栏 + Inset Grouped 卡片 + 原生模态确认/Sheet）<br/>
> 现状审计与改进依据：参见 [LendUSB（原 PortBridge）桌面端 UX 现状走查与可用性审计报告](./ux-audit-report.md)

## 1. 设计目标与视觉方向

LendUSB 桌面控制端属于高确定性的系统与硬件工程工具，核心用户为开发者、测试工程师与跨机共享外设的桌面用户。界面的首要任务是让用户**快速区分当前本机角色（共享端 / 接入端）、精准识别设备与接口归属、明确感知风险与状态语义，并在操作异常时第一时间获得可执行的恢复路径**。

### 1.1 美学基调：macOS 原生半透明极简风
- **跳过营销式首屏**：打开即进入真实系统状态工作台，不设 Hero Banner、口号、演示数据回退或装饰性统计条。
- **材质层次**：衔接 Tauri v2 `window-vibrancy`（macOS `NSVisualEffectMaterial::Sidebar` / Windows `Mica` / Linux 低饱和实体底色），左侧栏与顶部工具栏采用真实 `backdrop-filter` 半透明磨砂，主区使用柔和的 `Inset Grouped` 卡片与 `0.5px` 发丝描边。
- **去装饰噪声**：不使用预标题 eyebrow/kicker、无交互胶囊或 `01/02` 编号前缀，仅在语义状态徽章、活跃计数与交互控件中使用克制的语义色块。
- **诚实表达能力边界**：
  - 所有列表与状态必须来自本机 Agent 实时回读，不做前端乐观更新；写操作失败清空旧快照并引导刷新核对，绝不自动重放写操作。
  - 原生 USB/IP 无端到端加密与单机授权，且共享按整台物理设备进行；界面须在摘要卡、确认弹窗与运行状态页持续明示边界。
  - **全类型开放 + 情境风险提示**：0.1.2+ 不按设备类别、厂商或型号硬拦截，而是在不禁用操作的前提下，按设备特征（键鼠/无线接收器、存储卷、音视频、复合设备）提供精准的操作前核对清单。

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
| 品牌字标（豁免） | `17px` | `600` | `1.2` | 侧栏产品名 `LendUSB`（原 `PortBridge`） |
| `--text-heading` | `16px` | `600` | `1.35` | 视图标题、详情设备名、Sheet 标题 |
| `--text-body` | `14px` | `400` / `500` | `1.48` | 导航项、设备名称、按钮、正文 |
| `--text-sm` | `13px` | `400` / `500` | `1.45` | 表头、辅助说明、端点元数据、日志列（**全局下限 `13px`**） |

- **字体族**：优先 `-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI", sans-serif`；普通数字开启 `font-variant-numeric: tabular-nums`。
- **等宽字体适用边界**：仅用于 `VID:PID`、`BusID`、端点地址、指纹哈希、`allow_mask` 及 USB/IP 协议消息流。
- **动效规范**：统一使用 `150ms` `cubic-bezier(0.22, 1, 0.36, 1)`，仅对 `background-color`、`border-color`、`color`、`opacity`、`transform` 做显式过渡，禁止 `transition: all`，并支持 `@media (prefers-reduced-motion: reduce)`。

## 2. 信息架构与导航结构（正式桌面版 v0.1.3+）

桌面端（`>= 768px`）采用左侧 `220px` 半透明磨砂侧栏 + 右侧工作区；窄屏（`<= 767px`）自动折叠为底部固定导航栏。正式桌面版聚焦原生 USB/IP 四项高频任务，并在侧栏展示实时活跃数量或环境异常徽标，降低“关闭窗口或切换页面后遗忘后台共享/挂载”的风险。

```mermaid
flowchart LR
    App["LendUSB 桌面端 (v0.1.3+)"] --> Share["共享本机设备 (默认首屏)"]
    App --> Connect["接入远程设备"]
    App --> Ports["已接入设备"]
    App --> Status["运行状态"]

    Share --> ShareList["设备检索与状态筛选列表"]
    Share --> SharePanel["操作摘要 + 情境风险提醒 + 本机 IP 一键复制"]
    Share --> Confirm["结构化分级确认弹窗"]

    Connect --> HostSearch["私网 IPv4 即时校验 + 最近主机快捷填入"]
    Connect --> RemoteList["远端共享设备列表"]
    Connect --> RemotePanel["来源确认 + 情境风险提醒 + 接入按钮"]

    Ports --> PortRows["虚拟端口与来源归属清单"]
    Ports --> Disconnect["三元组校验断开确认"]

    Status --> Readiness["共享端 / 接入端分角色就绪评估"]
    Status --> EnvDetail["Agent 版本、局域网地址复制与工具探测"]
```

### 2.1 设备状态语义色分层规范

为避免“空闲可共享”“已共享”“正在被使用”全部显示绿色导致扫视困难，正式桌面版严格执行五级状态语义色：

| 设备状态 | 标签文案 | 视觉语义 | 对应 Token |
|---|---|---|---|
| `attached` | 正在使用 | 绿色活跃态（正在被远端占用） | `--state-ok` / `--state-ok-bg` |
| `shared` | 已共享 | 主题蓝强调态（已开放等待接入） | `--accent` / `--accent-surface` |
| `available` / `remote`（且 `allowed=true`） | 可共享 / 可接入 | 浅中性可操作态（或清晰就绪态） | `--state-neutral` / `--state-neutral-bg` |
| `offline` / `forced` | 已拔出 · 保留共享 / 需检查驱动 | 琥珀警告态（需人工核对或清理） | `--state-warn` / `--state-warn-bg` |
| `unavailable` / `!allowed` | 驱动未就绪 / 仅查看 | 低对比中性态（只读不可新建操作） | `--state-neutral` / `--state-neutral-bg` |

### 2.2 结构化确认弹窗与情境风险分级

所有写操作（开始共享、停止共享、取消离线共享、接入到本机、断开连接）均弹出原生 `<dialog>` 模态确认框，包含四段清晰层级：
1. **标题与操作性质**：明确动词（如“确认开始共享”“确认断开连接”）。
2. **目标属性摘要卡**：结构化展示设备名、`VID:PID`、接口编号或本机虚拟端口、来源主机，便于二次核对同名设备。
3. **通用安全边界 + 情境风险清单**：当设备名称/类型命中键鼠、无线/网卡、存储卷、音视频或复合设备特征时，前置展示针对性的 1-2 条操作前检查项（仅提醒，不拦截）。
4. **分级主操作按钮**：建立连接（`开始共享` / `接入到本机`）使用主题主按钮（高危提醒时伴随警告提示盒）；终止/清理连接（`停止共享` / `取消离线共享` / `断开连接`）使用高辨识度警告/危险按钮，并默认将初始焦点置于安全的「取消」按钮。

### 2.3 错误恢复引导映射（对齐 `desktop-agent.md`）

发生 `ControlPlaneError` 时，禁止只展示裸错误码。错误提示条必须包含：可读原因、按错误码映射的**下一步操作建议**、就地**重新刷新核对**按钮以及**复制诊断编号（`detailId`）**按钮：

```mermaid
flowchart TD
    Err["捕获 ControlPlaneError"] --> Clear["清空旧设备/端口快照 (防基于脏数据误操作)"]
    Clear --> Map{"按 error.code 映射恢复建议"}
    Map -->|"TRANSFER_FAILED / TRANSPORT_UNAVAILABLE"| Hint1["命令可能已生效：先刷新核对，勿直接重试写入"]
    Map -->|"PERMISSION_DENIED"| Hint2["权限或签名受限：核对管理员权限与工具安装位置"]
    Map -->|"DEVICE_GONE"| Hint3["设备身份或端口已变化：刷新后重新选择目标"]
    Map -->|"DRIVER_BUSY / ALREADY_CLAIMED"| Hint4["驱动忙或已被占用：关闭占用程序后刷新"]
    Map -->|"INVALID_ARGUMENT / UNSUPPORTED"| Hint5["核对私网 IPv4、系统平台与对应驱动"]
    Map -->|"其他 / INTERNAL"| Hint6["保留 detailId 供排查并刷新重试"]
```

### 2.4 正式版键盘快捷键与主题记忆

- **列表导航**：设备列表支持 `↑ / ↓ / Home / End` 键盘快速切换选中设备。
- **全局快捷键**（仅在无模态确认框且焦点不在输入框内时生效）：
  - `1` ~ `4`：依次切换「共享本机设备 / 接入远程设备 / 已接入设备 / 运行状态」
  - `Ctrl / Cmd + K`：聚焦当前页搜索框或远端地址输入框
  - `F5` 或 `Ctrl / Cmd + R`：执行受单请求锁保护的安全刷新
- **主题偏好**：默认优先读取 `localStorage` 中用户保存的外观，首次启动跟随系统 `prefers-color-scheme`，切换按钮提供明确 `aria-label`。

### 2.5 LendUSB 0.2.0（原 PortBridge）扩展组件挂载与防竞态 UX 契约

面向 `0.2.0` 的只读扩展（[desktop-0.2.md](../api/desktop-0.2.md)）新增 4 项协作能力，采用**最小侵入插槽契约**与 UI 设计师独立组件对接：

```mermaid
flowchart LR
    App["App.tsx 宿主壳"] --> SyncSlot["syncStatusSlot (.topbar 下方)<br/>SyncStatusBar 静默刷新/断网细条"]
    App --> Connect["QuickStartView (connect)"]
    App --> Status["运行状态页顶部"]

    Connect --> DiscoverySlot["discoverySlot (表单下方)<br/>HostDiscoveryPanel 局域网发现"]
    Connect --> RecentSlot["recentSlot<br/>RecentDevicesList 最近设备与别名"]
    Status --> DiagSlot["diagnosticsSlot<br/>DiagnosticsPanel 一键环境诊断"]
```

- **挂载与去重约束**：
  - 已接入设备的来源地址在最近设备列表中显示。最近主机只保留未在设备历史中出现的地址。
  - 当 `discoverySlot` 或 `recentSlot` 存在时，自动收起大块静态入门引导卡片，确保首屏信息密度紧凑；
  - 支持可选 `getDeviceDisplayAlias(device)` 回调：展示用户本地别名时，副标题与右侧检查器同步保留设备原名、`VID:PID` 与接口编号，绝不隐藏真实硬件身份。
- **静默刷新 vs 写操作分层约束**：
  - `SyncStatusBar` 接入后，顶部工具栏的静态“已同步时间”自动让位，避免重复；
  - 静默刷新期间保留当前列表、不锁死侧栏导航、不抢夺键盘焦点；一旦用户切换页面、修改远端地址或打开写操作确认弹窗，必须立刻丢弃过期回包，且报错不得冒充空列表或自动重放任何写操作。
- **跨组件校验与错误口径统一**：
  - 发现候选和历史记录复用 [liveUx.ts](../../apps/portbridge-web/src/utils/liveUx.ts) 中的 `validatePrivateIpv4` 和 `describeControlError`。一键诊断只检查本机，不使用地址栏中的远程目标。

---

## 3. 控制面 v1 协议工作台演进规划（多节点 / 租约 / 接口审计）

以下架构与状态机对应未来接入跨 Agent mTLS 控制面（[control-plane-v0.md](../api/control-plane-v0.md)）后的 5 栏专家模式规划（相关原型与协议验证代码留存于 `DevicesView`、`DeviceInspector`、`InterfaceAuditDrawer`、`SecondaryViews` 中，当前正式桌面入口不启用 Mock 回退）：

```mermaid
flowchart LR
    App["LendUSB 控制面 v1 规划"] --> Devices["设备工作台"]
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
    participant UI as LendUSB UI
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
