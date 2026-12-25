---
title: Windows 自定义 USBip 安装目录误报
tags: [Windows, USBip, PortBridge, installer]
project: LendUSB
category: troubleshooting
created: 2026-12-24
updated: 2026-12-24
source_repo: USB-IP
---

# 已安装 USBip，PortBridge 仍提示缺少程序或驱动

PortBridge 0.1.0 在 Windows x64 上勾选“接入”后可能显示“已有 usbip-win2 安装记录，但缺少默认路径下的程序或驱动。请先修复，或取消勾选接入功能。” 如果 USBip 安装在其他目录，先退出旧向导，用 0.1.1 或更新版本。保留现有驱动，勿为消除提示移动程序或修改 PATH。

## 只读复现

在接入电脑的 PowerShell 中查询安装位置并检查该目录中的程序。现场使用 USBip 0.9.8.1 的非默认目录，以下示例路径已替换。不会接入、断开或重启设备。

```powershell
<# 查找机器级安装目录，按输出的 InstallLocation 替换下方示例路径。 #>
Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
    Where-Object DisplayName -Match '^USBip ' |
    Select-Object DisplayName, DisplayVersion, InstallLocation
$tool = 'D:\ExampleApps\USBip\usbip.exe'
Test-Path -LiteralPath "$env:ProgramFiles\USBip\usbip.exe" -PathType Leaf
Test-Path -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Services\usbip2_ude'
if (!(Test-Path -LiteralPath $tool -PathType Leaf)) { throw '请核对登记目录和文件' }
if ((Get-AuthenticodeSignature -LiteralPath $tool).Status -ne 'Valid') { throw '请核对程序签名和来源' }
& $tool port
"EXIT=$LASTEXITCODE"
```

| B 机观测 | 能确认的事实 |
| --- | --- |
| 默认文件不存在，`InstallLocation` 指向非默认目录 | 只查默认路径会漏报 |
| 实际文件存在，签名 `Valid` | 系统能验证该文件签名 |
| `Get-Service 'usbip2*'` 没有输出，`usbip2_ude` 注册表键存在 | 普通服务列表不足以判断内核驱动是否已登记 |
| `port` 输出为空，`EXIT=0` | 查询成功，未列出导入端口。仍需真实导入验证设备驱动 |

## 原因与修复

旧安装器根据卸载记录判断组件曾经安装，但仅在默认路径检查文件。旧 Agent 也只查该路径，跳过安装检查仍会导致桌面程序找不到工具。路径回归样本分别触发了安装器的 `PB:PATH:FAILED` 和 Agent 返回 `None`。

0.1.1 的 [InstalledClient](../../packaging/windows/PortBridge.iss) 和 [windows_tools](../../apps/portbridge-web/src-tauri/src/agent/windows_tools.rs) 使用同一顺序。先查原厂机器级卸载键的 64 位和 32 位 `InstallLocation`，再尝试默认路径。只接受固定盘绝对目录下的 `usbip.exe`。Agent 在调用非默认路径前校验签名。安装器发现程序和驱动登记时复用已有安装。文件缺失和驱动未登记分别提示，不自动覆盖。

## 回归与预防

在已准备构建缓存的 Windows x64 仓库根目录执行以下命令。安装器只读检查需要管理员权限。

```powershell
<# 运行路径回归和安装器预检，无需写入测试用注册表项。 #>
cargo test --offline --manifest-path apps/portbridge-web/src-tauri/Cargo.toml --lib path_tests
powershell.exe -NoProfile -File packaging/windows/Build.ps1 -Offline
powershell.exe -NoProfile -File packaging/windows/Verify.ps1
```

- [x] 路径样本覆盖 D 盘、两个注册表视图、过期记录、默认目录回退和非法路径。Rust 5 项通过，安装器记录 `PB:PATH:OK`。
- [x] 双角色、仅共享、仅接入、仅应用四种预检通过，未运行内层安装程序。本机实际安装在默认目录，双选时日志包含 `share=reuse connect=reuse`。
- [ ] 在 B 运行新版，查看“运行状态”中的“接入工具”和“已接入设备”中的端口查询结果。`PB:PATH:OK` 仅验证样本，实际安装计划以该电脑的 `PB:PLAN` 为准。
- [ ] 在可信网络按[双机联调指南](../integration/windows-windows-usbip.md)检查导入、串口、断开和停止共享。出现过滤驱动冲突时停止，保留诊断信息。
