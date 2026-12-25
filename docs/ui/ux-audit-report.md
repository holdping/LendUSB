---
title: LendUSB（原 PortBridge）桌面端 UX 现状走查与可用性审计报告
tags:
  - USB
  - USB/IP
  - LendUSB
  - PortBridge
  - UX
  - usability-audit
project: LendUSB
category: ui
created: 2026-12-24
updated: 2026-12-25
source_repo: USB-IP
---

# LendUSB（原 PortBridge）桌面端 UX 现状走查与可用性审计报告

> 审计范围：`apps/portbridge-web` 正式桌面入口（v0.1.3，覆盖 [App.tsx](../../apps/portbridge-web/src/App.tsx)、[QuickStartView.tsx](../../apps/portbridge-web/src/components/QuickStartView.tsx)、[Icons.tsx](../../apps/portbridge-web/src/components/Icons.tsx)、[tokens.css](../../apps/portbridge-web/src/styles/tokens.css)、[app.css](../../apps/portbridge-web/src/styles/app.css)）以及配套文档 [ui-design-spec.md](./ui-design-spec.md)、[quickstart-flow.md](./quickstart-flow.md)、[desktop-agent.md](../api/desktop-agent.md)。<br/>
> 审计基线：所有优化均严格遵守「原生 USB/IP 真实状态优先、不按设备类型强制禁用、写操作必须人工确认且失败不自动重放」的安全与协议红线。

## 1. 现状总览与核心断点

PortBridge 自 `0.1.2` 起从早期多模块原型切换为面向双机直连的 4 栏真实桌面工作台（**共享本机设备**、**接入远程设备**、**已接入设备**、**运行状态**），并移除了 Mock 降级与设备类别硬拦截。当前工程底座清晰、边界诚实，但在**高频双机操作效率、风险提示精准度、异常恢复引导、视觉状态辨识度及无障碍支持**五个维度存在明显体验断点。

```mermaid
flowchart LR
    A["双机准备阶段"] -->|"痛点: 工具就绪状态不直观<br/>多网卡地址无优先级与复制按钮"| B["选设备与查找阶段"]
    B -->|"痛点: 列表无搜索筛选<br/>4种状态共用绿色徽章<br/>无输入即时校验与历史主机"| C["确认与执行阶段"]
    C -->|"痛点: 确认框无风险分级<br/>高危设备缺乏情境提醒<br/>成功与加载态混用样式"| D["异常与释放阶段"]
    D -->|"痛点: 错误码无可执行恢复引导<br/>导航无后台活跃数量提示"| E["安全收尾"]
```

## 2. 问题清单（按优先级分级）

### P0 阻塞效率与防错核心问题

| 编号 | 维度 | 现状定位 | 问题描述与用户影响 | 建议方案 |
|---|---|---|---|---|
| **UX-01** | 规范一致性 | [ui-design-spec.md](./ui-design-spec.md) vs [App.tsx](../../apps/portbridge-web/src/App.tsx) | 设计规范仍停留在旧版 5 栏原型（租约 TTL、类别硬拦截、接口审计抽屉），与 `0.1.2+` 正式 4 栏双机桌面端脱节，研发与测试缺乏统一基线。 | 将正式 4 栏双机工作台升格为规范主章节，明确区分「当前正式桌面版 v0.1.x」与「未来控制面 v1 协议工作台规划」。 |
| **UX-02** | 双机连接效率 | [QuickStartView.tsx](../../apps/portbridge-web/src/components/QuickStartView.tsx) | 本机局域网 IPv4 仅以纯文本列出，缺少**一键复制**按钮与复制反馈；多网卡（局域网 / VPN / 虚拟网卡）并存时缺少优先提示，双机手敲地址易出错。 | 为每个私网 IPv4 提供一键复制按钮（带“已复制”瞬态反馈），并在多地址时提示选择与另一台电脑同一网段的地址。 |
| **UX-03** | 风险确认防呆 | [App.tsx](../../apps/portbridge-web/src/App.tsx) `ConfirmAction` | 所有写操作确认框（开始共享、接入、停止共享、取消离线共享、断开连接）均使用同一蓝色主按钮和纯文本拼接，未结构化展示目标信息（设备名、VID:PID、接口/端口、来源主机），也未区分高风险/破坏性语义。 | 升级确认弹窗结构：顶部展示目标属性摘要卡；按操作性质区分主按钮语义（停止共享/断开连接/高风险操作明确警示）；按设备类型叠加情境风险清单。 |
| **UX-04** | 错误恢复引导 | [App.tsx](../../apps/portbridge-web/src/App.tsx) `perform()` | 捕获 `ControlPlaneError` 后仅拼接原始错误码并清空列表，未映射 [desktop-agent.md](../api/desktop-agent.md) 中的恢复策略，也无就地「立即刷新核对」与「复制诊断编号」按钮。 | 建立结构化错误恢复映射器：为 `PERMISSION_DENIED`、`DRIVER_BUSY`、`DEVICE_GONE`、`TRANSFER_FAILED` 等错误提供人话下一步建议 + 一键刷新 + 复制 `detailId`。 |

### P1 显著影响信息密度与交互体验的问题

| 编号 | 维度 | 现状定位 | 问题描述与用户影响 | 建议方案 |
|---|---|---|---|---|
| **UX-05** | 状态视觉语义 | [QuickStartView.tsx](../../apps/portbridge-web/src/components/QuickStartView.tsx) | “可共享”“已共享”“正在使用”“可接入”全部复用绿色 `.status-ok`，用户扫视列表无法一眼区分**正在共享/正在被占用**与**空闲待共享**设备。 | 重新分层语义色：空闲可共享/可接入使用中性或浅蓝强调、**已共享**使用主题蓝强调、**正在使用**使用绿色活跃态、**已拔出·保留共享**使用琥珀警告、**强制绑定/未就绪/仅查看**使用中性/警告明确区分。 |
| **UX-06** | 列表检索与过滤 | [QuickStartView.tsx](../../apps/portbridge-web/src/components/QuickStartView.tsx) | 接入多台外设（集线器、键鼠、蓝牙、调试器、历史离线登记）时无搜索框与状态过滤，用户需逐行肉眼核对 `VID:PID` 和接口编号。 | 在设备数较多或常规视图下提供轻量关键词搜索（匹配名称、`VID:PID`、`BusID`）与状态分组筛选（全部 / 已共享与使用中 / 可共享 / 离线登记），并统计展示对应数量。 |
| **UX-07** | 远端地址校验与历史 | [QuickStartView.tsx](../../apps/portbridge-web/src/components/QuickStartView.tsx) | 地址输入无客户端私网 IPv4 即时校验与本机地址防自连提示；未记录最近成功查找的主机，跨页切回需重复手输。 | 增加私网 IPv4 格式校验（自动提示如勿带端口 `:3240`、勿填本机地址）；持久化最近成功查找的私网主机列表（最多 5 个）支持一键填入与清除。 |
| **UX-08** | 情境风险提醒 | [QuickStartView.tsx](../../apps/portbridge-web/src/components/QuickStartView.tsx) | 所有设备共用同一段长警告，易造成警告疲劳；键鼠/网卡失联风险、U 盘卷卸载风险、摄像头/麦克风隐私风险、复合设备整机移交风险未能按设备精准突出。 | 新增纯前端情境风险识别（仅作提示，绝不禁用或拦截操作），在右侧摘要卡与确认弹窗中按设备特征高亮最关键的 1-2 条操作前检查项。 |
| **UX-09** | 后台活跃态感知 | [App.tsx](../../apps/portbridge-web/src/App.tsx) 侧栏导航 | 侧栏无已共享数量、已接入端口数量或环境异常徽标，而关闭窗口不会自动释放连接，用户容易遗忘后台仍有共享或挂载设备。 | 在侧栏展示实时摘要计数（如共享中数量、已接入端口数量、环境待配置指示），并在「运行状态」提供清晰的分角色（共享端 / 接入端）就绪评估卡。 |
| **UX-10** | 反馈层级混淆 | [App.tsx](../../apps/portbridge-web/src/App.tsx) `busy / notice` | 进行中状态（`busy`）与操作成功结果（`notice`）复用同一个蓝色提示框，且无法手动关闭；缺少成功语义色与操作后下一步快捷入口（如刚接入成功后跳转或刚共享后提示复制 IP）。 | 拆分加载状态条（带轻量旋转指示器，遵守 `prefers-reduced-motion`）与可关闭的成功反馈条（`.notice-success`），并在关键空态提供直达按钮（如「已接入设备」空态直达「接入远程设备」）。 |

### P2 键盘效率、无障碍与细节打磨

| 编号 | 维度 | 现状定位 | 问题描述与用户影响 | 建议方案 |
|---|---|---|---|---|
| **UX-11** | 键盘导航与主题记忆 | [App.tsx](../../apps/portbridge-web/src/App.tsx) & [QuickStartView.tsx](../../apps/portbridge-web/src/components/QuickStartView.tsx) | 设备列表不支持 `↑ / ↓` 方向键切换；缺少 `1-4` 切页、`Ctrl/Cmd + K` 聚焦搜索/地址、`F5` 刷新等桌面快捷键（弹窗打开时自动屏蔽）；主题未持久化且不尊重系统深色偏好。 | 为设备列表补齐 `ArrowUp / ArrowDown / Home / End` 键盘导航；增加非侵入式桌面快捷键与提示；主题初始化读取 `localStorage` 与 `prefers-color-scheme` 并自动保存。 |
| **UX-12** | 图标语义与细节对齐 | [Icons.tsx](../../apps/portbridge-web/src/components/Icons.tsx) & [app.css](../../apps/portbridge-web/src/styles/app.css) | 导航图标复用旧工作台图标且 `quickstart` 图标尺寸（`16px`）与其他导航项（`17px`）不一致；列表刷新无最近同步时间戳。 | 为 4 个正式页面补充语义准确的统一 `17px` 单色线性图标；顶部工具栏或列表头展示最近同步时间，强化“真实回读快照”的信任感。 |

## 3. 安全与协议红线自查

本次审计确认的所有优化方案均严格满足以下约束，无任何越界：

1. **只读真实数据**：绝不引入模拟数据或前端乐观更新；所有列表与状态变更结果仍以本地 Agent 回读快照为唯一事实来源。
2. **全类型开放原则**：情境风险提示仅用于辅助用户决策，**不改变** `allowed` 逻辑，不按类别/厂商/型号屏蔽共享或接入按钮。
3. **写操作安全门禁**：保留全局单请求同步锁 `locked.current`、原生确认弹窗、端口三元组精确断开与写失败清空旧快照机制。
4. **WCAG AA 与无障碍**：全局正文/辅助文字保持 `>= 13px`，亮/暗双主题文字与按钮对比度 `>= 4.5:1`，动效严格遵守 `150ms` 显式属性过渡与 `prefers-reduced-motion`。

## 4. 0.2.0 界面与交互验收

依据 [0.2.0 只读扩展契约](../api/desktop-0.2.md)核对自动发现、设备记录、状态提醒和一键诊断。

- [QuickStartView.tsx](../../apps/portbridge-web/src/components/QuickStartView.tsx) 展示候选电脑和设备别名，保留原名、型号与接口号。地址输入框通过 `aria-describedby` 关联错误提示。
- [App.tsx](../../apps/portbridge-web/src/App.tsx) 对最近主机和最近设备按地址去重，将一键诊断置于运行状态页顶部。静默刷新失败时，状态条提示当前读取结果已失效。
- [交互回归](../../apps/portbridge-web/tests/desktop-live.cjs)覆盖快速切页、查询失败与恢复、历史记录删除、确认期间暂停刷新以及窄窗口明暗主题。详见[复现与修复记录](../troubleshooting/desktop-0.2-refresh.md)。
