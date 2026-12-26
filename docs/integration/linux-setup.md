---
title: Ubuntu 一键安装与修复
tags: [LendUSB, Linux, Ubuntu, USB-IP]
project: LendUSB
category: integration
created: 2026-12-25
updated: 2026-12-27
source_repo: USB-IP
---

# Ubuntu 一键安装与修复

## 首选安装方式

以下步骤针对 Ubuntu 24.04 amd64。使用可信的本地构建，或在[RC1 构建记录](https://github.com/holdping/LendUSB/actions/runs/51965095818)中找到 `lendusb-ubuntu-24.04`，解压后进入安装器所在目录。ARM64 请选用对应架构的安装包，核对[无桌面依赖检查](../troubleshooting/linux-headless-cli.md)及所选版本的[工作流结果](https://github.com/holdping/LendUSB/actions/workflows/ci.yml)。

先释放设备并退出托盘。若在使用独立服务，请先停用对应实例。以普通账号运行以下命令，第一条只做检查，第二条按需请求系统授权。

```bash
python3 -I ./LendUSB-Setup-1.0.0~rc.1-2-amd64.run --check
python3 -I ./LendUSB-Setup-1.0.0~rc.1-2-amd64.run --role both
```

看到“安装完成”后从应用菜单打开 LendUSB，查看「运行状态」。双角色可用后仍需用户手动选择具体 USB 设备共享，并与接入电脑配对。安装不会自动接入、断开或共享任何 USB 设备。没有签名的本地文件仅从可信来源取得，可先与发布端提供的 SHA-256 比对。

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

桌面包和无桌面包二选一。以下命令安装桌面包（内部包名 `portbridge`），安装后请在「运行状态」配置角色。

```bash
sudo apt-get --no-remove --fix-broken install ./lendusb_1.0.0~rc.1-2_amd64.deb
```

服务器或 NAS 可选 `lendusb-server_1.0.0~rc.1-2_amd64.deb`。无桌面包不安装图形界面。请按[后台服务部署指南](../api/desktop-0.9.md#ubuntu-serverdebian-和-nas)为指定用户配置角色和 systemd 服务。切换包类型前先确认系统没有活动会话，核对包管理器拟移除的软件。

## 构建

从仓库根目录在 Ubuntu 24.04 原生构建环境执行。按[桌面构建步骤](../../apps/portbridge-web/README.md#开发与构建)生成 `portbridge` 后，回到仓库根目录运行 `bash packaging/linux/build.sh` 和 `bash packaging/linux/verify.sh`。构建与核对脚本依赖 **Python 3.11+**，产物会随包写入 `/usr/share/doc/portbridge/copyright`、`/usr/share/doc/portbridge/NOTICES.txt` 与 `/usr/share/doc/portbridge/usbip/`，许可声明生成与归档核对见[许可证清单与源码交付检查](../verification/licenses.md)与[第三方组件与许可证声明](../../THIRD_PARTY_LICENSES.md)。源码和工具版本取自当前 APT 索引，构建端需要约 350 MiB 的下载量。可通过 `PORTBRIDGE_DEB_CACHE` 指向已下载的同版 Ubuntu `linux-source-6.8.0` 和 `linux-tools-6.8.0-<ABI>` 原始 DEB 目录。即使使用缓存，构建器仍会核对本机 APT 索引中的 SHA-256。输出目录为 `build/linux/`。

`build.sh` 默认根据 `dpkg --print-architecture` 选择 Linux 目标，使用 `--no-default-features --bin lendusb` 单独构建 CLI，再将同一份 CLI 放入两种 DEB。启用 `desktop` 的普通构建产物不能替代此步骤。若显式传入桌面程序路径，请在同一目录放置同版本且独立构建的 `lendusb`。两个入口都会检查 CLI 的架构、版本及动态依赖。

## 安装约定

应用版本为 `1.0.0-rc.1`。Debian 包版本使用 `1.0.0~rc.1-2`，以便从旧版升级后仍能安装同号正式版。安装包不会自动开通具体设备的共享权限。

- DEB 必须内置同一 Ubuntu 源代码版本、当前架构的 usbip 与 usbipd、对应源码和许可。驱动代理只使用安装包的固定私有路径。依赖表不要求系统安装 usbip 或 linux-tools-generic。
- 单文件安装器以普通用户启动，支持 `--role share|connect|both|app` 和 `--check`。由用户明确选择最终角色，授权一次即可安装、检查内核、按需补装匹配的模块并配置所选角色。app 只安装程序，保留原角色。无法识别用户、工具缺失或角色未确认时不能报告配置成功。
- 不开放 TCP 3240，不自动绑定、断开或接入 USB，不自动卸载软件或更换内核。仅模拟和隔离验证，不触碰现用系统服务和 USB 设备。
- 验收使用 `python3 -B -m unittest discover -s packaging/linux`、`bash packaging/linux/build.sh`、`bash packaging/linux/verify.sh` 及 APT 旧版解包状态升级模拟。安装器要拒绝摘要损坏和错误架构，覆盖角色选择、授权取消、模块缺失和配置失败。
