---
title: LendUSB 后台服务运行模式与停机恢复排查
tags: [LendUSB, 诊断, systemd, IPC]
project: LendUSB
category: troubleshooting
created: 2026-12-26
updated: 2026-12-26
source_repo: USB-IP
---

# 后台服务运行模式与停机恢复排查

## 症状与复现

0.9.0 首轮 WSL Ubuntu 24.04 的独立服务能继续响应 CLI，运行状态页却同时显示“运行中”和“当前保持桌面模式”。相反，注册过服务但进程不可达时，`STATUS` 返回 `SERVICE_UNAVAILABLE`，服务管理入口可能消失。

先用普通账户执行以下只读检查。Windows 在管理员终端的安装目录将命令替换为 `.\lendusb.exe`。

```bash
lendusb service status --json
lendusb status --json
lendusb doctor --json
```

| 观测 | 含义和处理 |
| --- | --- |
| `managed=false` 且 `installed=false` | 默认桌面模式。没有外部服务响应属于预期 |
| `installed=false` 且 `running=true` | 独立服务或容器正在运行，可管理规则。退出桌面不停止它，不要再次注册 |
| `installed=true` 且 `running=false` | 核对本地账户、权限、版本与服务管理器，空数组不能证明规则已清空 |
| `VERSION_MISMATCH` | 检查 CLI、桌面和后台进程的版本。升级后重启旧服务 |
| `DRIVER_BUSY` 且提示端口 43241 | 核对原有服务、桌面和其他进程。不要强杀未知进程或改用未加密通道 |

## 根因与排除

`App.tsx` 原先依赖 Agent 握手成功才查询服务状态。`ServicePanel.tsx` 把系统注册当作运行前提。仅以桌面已连接的模拟快照进行回归，会漏掉冷启动时整个面板消失的情形。UDP 43240 监听状态也必须由真正监听的进程报告。仅凭桌面进程内的标志，无法确认服务端的发现能力。

## 修复验证与预防

- 在前端目录执行 `npm test -- --run` 和 `node tests/desktop-live.cjs`。测试分别构造独立服务、桌面回退、停机冷启动及恢复场景。管理页单独请求 `SERVICE_STATUS`，模式说明随回读变化。
- 在[隔离环境](../verification/desktop-0.9.md)执行 `packaging/linux/verify-service.py`。核对监听冲突时服务拒绝启动、诊断包含发现项、正常停止清理套接字、再次启动保留原身份和暂停状态。
- 真实窗口分别检查首页、运行状态和安全管理的退出说明。服务停机时保留启动及刷新入口，未确认运行时不给出“退出不中断”的承诺。上线前仍须由管理员在测试主机核对真实启停与重启。
