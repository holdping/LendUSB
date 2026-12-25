---
title: Ubuntu 一键安装与修复
tags: [LendUSB, Linux, Ubuntu, USB-IP]
project: LendUSB
category: integration
created: 2026-12-25
updated: 2026-12-25
source_repo: USB-IP
---

# Ubuntu 一键安装与修复

## 首选安装方式

在 Ubuntu 24.04 电脑上，只需复制 `LendUSB-Setup-0.6.0-2-amd64.run`（arm64 架构对应 `LendUSB-Setup-0.6.0-2-arm64.run`）。先断开设备并退出旧版托盘。在下载目录以普通账号执行下方命令，按系统提示输入一次管理员密码。已用旧版 `dpkg -i` 安装失败的电脑也使用相同命令。

```bash
python3 -I ./LendUSB-Setup-0.6.0-2-amd64.run --role both
```

看到“安装完成”后从应用菜单打开 LendUSB，查看诊断页。双角色可用后仍需用户手动选择具体 USB 设备共享，并与接入电脑配对。安装不会自动接入、断开或共享任何 USB 设备。没有签名的本地文件仅从可信来源取得，可先与发布端提供的 SHA-256 比对。

### 其他选择

| 参数 | 结果 |
|---|---|
| 省略参数 | 在终端选择最终角色。图形会话有 Zenity 时，直接运行可执行文件可使用系统对话框 |
| `--role both` | 启用共享和接入 |
| `--role share` | 仅共享本机设备 |
| `--role connect` | 仅接入远程设备 |
| `--role app` | 仅安装或更新应用，保留原有角色 |
| `--check` | 只核对发行版、架构、内嵌文件摘要，查询当前内核需要补充的模块包，不提权 |

登录账号需要具有系统安装授权。终端使用 sudo，图形对话框优先使用 pkexec。请勿使用 root 直接运行桌面或安装器。设置角色时使用提交系统授权的普通用户身份，已配置给其他用户的角色不会被接管。正在使用的设备需先释放。

### 安装范围

安装器包含完整 DEB。应用使用位于 `/usr/lib/portbridge/tools/` 的 usbip 和 usbipd，系统 PATH 不会改变。工具来自 Ubuntu 的 [linux-tools](https://launchpad.net/ubuntu/+source/linux) 软件包。版本、源包摘要、对应的 USB/IP 源文件、GPL 与内核系统调用例外原文随安装写入 `/usr/share/doc/portbridge/usbip/`。

如果现有系统已具备桌面依赖与所选角色需要的内核模块，安装无需另外下载 USB/IP 工具。缺少 WebKit、GTK、polkit 或匹配的内核模块时，需要可用的 Ubuntu 软件源。安装器只尝试补充当前运行内核的 `linux-modules-extra-$(uname -r)`。专用内核没有匹配包时，请先安装供应商的模块，或选择仅安装应用。程序不自行更换内核。

```mermaid
flowchart TD
    Check["核对系统与内嵌包"] --> Choice["选择最终角色"]
    Choice --> Auth["系统授权"]
    Auth -->|"取消"| Stop["结束，不安装"]
    Auth -->|"同意"| Apt["模拟依赖解析，再安装或修复本地 DEB"]
    Apt --> Verify["核对安装版本及配置状态"]
    Verify -->|"仅应用"| Done["从应用菜单打开"]
    Verify -->|"配置角色"| Setup["检查模块并启用本机服务"]
    Setup -->|"回读成功"| Done
    Setup -->|"未确认"| Diagnose["打开诊断页继续配置"]
```

返回 0 表示完成或在选择阶段主动取消。系统授权取消可返回 126。返回 20 表示应用已安装但未确认角色，先查诊断页再重试。其他非零值表示安装未完成，检查终端输出及系统软件源。重新执行不会静默删除软件或降级。

## 仅使用 DEB

直接安装 DEB 时，请在应用诊断页手动选择角色。DEB 与单文件安装器任选其一（arm64 对应 `lendusb_0.6.0-2_arm64.deb`；内部包名兼容保留 `portbridge`）。

```bash
sudo apt-get --no-remove --fix-broken install ./lendusb_0.6.0-2_amd64.deb
```

## 构建

从仓库根目录在 Ubuntu 24.04 原生构建环境执行。准备桌面发布程序后运行 `bash packaging/linux/build.sh` 和 `bash packaging/linux/verify.sh`。构建与核对脚本依赖 **Python 3.11+**，产物会随包写入 `/usr/share/doc/portbridge/copyright`、`/usr/share/doc/portbridge/NOTICES.txt` 与 `/usr/share/doc/portbridge/usbip/`，许可声明生成与归档核对见[许可证清单与源码交付检查](../verification/licenses.md)与[第三方组件与许可证声明](../../THIRD_PARTY_LICENSES.md)。源码和工具版本取自当前 APT 索引，构建端需要约 350 MiB 的下载量。可通过 `PORTBRIDGE_DEB_CACHE` 指向已下载的同版 Ubuntu `linux-source-6.8.0` 和 `linux-tools-6.8.0-<ABI>` 原始 DEB 目录。即使使用缓存，构建器仍会核对本机 APT 索引中的 SHA-256。输出目录为 `build/linux/`。

## 安装约定 v1

适用于 Ubuntu 24.04 桌面。应用版本 0.6.0，当前更名后 Debian 修订号为 2（内部包名仍兼容保留 `portbridge`，允许直接覆盖旧版未配置包与 `0.6.0-1`）。以 `c4049eb` 及 0.6.0 联调工作区为基线，不自动开通设备共享权限。

- DEB 必须内置同一 Ubuntu 源代码版本、当前架构的 usbip 与 usbipd、对应源码和许可。驱动代理只使用安装包的固定私有路径。依赖表不要求系统安装 usbip 或 linux-tools-generic。
- 单文件安装器以普通用户启动，支持 `--role share|connect|both|app` 和 `--check`。由用户明确选择最终角色，授权一次即可安装、检查内核、按需补装匹配的模块并配置所选角色。app 只安装程序，保留原角色。无法识别用户、工具缺失或角色未确认时不能报告配置成功。
- 不开放 TCP 3240，不自动绑定、断开或接入 USB，不自动卸载软件或更换内核。仅模拟和隔离验证，不触碰现用系统服务和 USB 设备。
- 验收使用 `python3 -B -m unittest discover -s packaging/linux`、`bash packaging/linux/build.sh`、`bash packaging/linux/verify.sh` 及 APT 旧版解包状态升级模拟。安装器要拒绝摘要损坏和错误架构，覆盖角色选择、授权取消、模块缺失和配置失败。
