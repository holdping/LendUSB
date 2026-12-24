---
title: PortBridge 快速开始流程
tags:
  - USB
  - USB/IP
  - PortBridge
  - UI
  - quickstart
project: USB-IP
category: ui
created: 2026-12-20
updated: 2026-12-20
source_repo: USB-IP
---

# PortBridge 快速开始流程

快速开始页面向第一次使用 PortBridge 的用户。页面把 Host 共享和 Client 接入压缩为三个选择步骤，隐藏 BusID、租约、fencing token 和驱动切换等实现细节。实际写操作仍统一经过现有 IPC 入口，页面不会绕过策略、接口审计或租约校验。

## 用户流程

```mermaid
flowchart LR
    A["选择操作"] --> B{"共享本机设备？"}
    B -->|是| C["筛选本机在线且未被策略阻止的设备"]
    B -->|否| D["筛选远程在线、空闲且已共享的设备"]
    C --> E["选择可使用的目标电脑"]
    D --> F["显示设备所在的 Host"]
    E --> G["确认连接"]
    F --> G
    G --> H["调用现有 IPC 动作入口"]
    H --> I["刷新设备状态并显示结果"]
```

## 候选设备规则

| 操作 | 设备条件 | 目标节点条件 |
| --- | --- | --- |
| 共享本机设备 | origin=local、在线、通过策略检查，状态为 SHAREABLE 或已导出 | 排除设备所在 Host 和当前本机，避免把自己选成使用方 |
| 接入远程设备 | origin=remote、在线、SHAREABLE、没有其他租约 | 只显示设备真实所在的 Host |

高风险 HID、存储、复合设备和等时设备继续沿用现有策略矩阵。候选列表为空时，页面显示下一步提示并提供进入完整设备工作台的入口。

## 交互与状态

- 快速开始是默认视图，专家工作台仍保留在“设备”导航中。
- 共享模式首次演示使用未导出的 FTDI 串口设备，因此可以直接点击“开始共享”验证 UI 状态流转。
- 已导出的设备只显示“已经在共享”，不会重复触发导出。
- 接入动作和共享动作都复用 App.tsx 的 handlePrimaryAction，成功或失败均通过现有 Toast 和 ControlPlaneError 反馈。
- 当前前端仍使用 createMockAgentClient。真实 usbbridge-agent 接入后，快速开始页可以沿用同一组动作和错误语义。
- 页面顶部始终显示演示模式提示，避免把 Mock IPC 的状态变更误认为真实 USB/IP 设备变更。

## 相关实现

- apps/portbridge-web/src/components/QuickStartView.tsx
- apps/portbridge-web/src/utils/quickStart.ts
- apps/portbridge-web/src/utils/quickStart.test.ts
- apps/portbridge-web/src/App.tsx

## 当前边界

快速开始页已经完成桌面和移动端布局、键盘可访问性和安全候选筛选。它目前是可运行的前端工作台，真实 USB/IP 数据仍需要通过 Tauri 本地 IPC 接入 Agent 后才能用于生产硬件操作。
