---
title: 安装包嵌套依赖的声明缺口
tags: [LendUSB, licensing, Windows, Ubuntu]
project: LendUSB
category: troubleshooting
created: 2026-12-25
updated: 2026-12-26
source_repo: USB-IP
---

# 安装包嵌套依赖的声明缺口

## 症状与复现

在 Windows x64、Python 3.11.9 和 Ubuntu 24.04 的本地构建中，旧版清单检查和 5 项单测均能通过。将[分发验收测试](../../ci/test_distribution.py)用于整改前的工作区，执行 `python -B -m unittest ci.test_distribution`，4 个用例共报告 `FAILED (failures=8)`。针对 Ubuntu 头文件例外补充的测试最初报告 `AssertionError: ValueError not raised`。

用以下命令检查本地原厂缓存。执行前请按[打包流程](../integration/windows-installer.md)核实签名和摘要。检查只读取 ZIP 和 MSI。

```powershell
7z l build/windows/cache/usbipd-win_5.3.0_x64.msi
7z l build/windows/cache/usbipd-win-5.3.0-source.zip
7z l build/windows/cache/usbipd-win-wsl-v1.3.0-source.zip
Select-String -LiteralPath build/windows/NOTICES.txt -Pattern '2020-2021 illiliti','VC_redist.x64.exe','WebView2Loader'
```

## 误判原因

| 原先的判断 | 核对结果 |
| --- | --- |
| 上游工程 ZIP 可以作为纯源码发布 | `usbipd-win` 归档含驱动和 WSL ELF。WSL 工程 ZIP 的子模块目录为空，[上游构建流程](https://github.com/dorssel/usbipd-win-wsl/blob/v1.3.0/.github/workflows/build-usbip.yml)还要取得 libudev-zero 并静态链接。 |
| 原厂签名和 BSD 声明覆盖整个接入端安装器 | USBip 0.9.8.1 安装器内含微软 VC++ 14.51.36247。签名证明来源，运行库再分发另有条件。 |
| 读取 Cargo 元数据和根目录 LICENSE 就能覆盖所有声明 | WebView2 Rust 绑定携带微软原生库。x64 静态库 SHA-256 为 `89c6b872783b8f6c3cedbff618adb42082d455c615453ae10cfc753f1e8f25d8`，与微软 NuGet 1.0.3800.47 一致。另有 Unicode 数据和 ring 内部代码的许可文件。 |
| 内核根目录 COPYING 加 GPL 即可覆盖所选文件 | `include/uapi/linux/usbip.h` 和内核 COPYING 还引用 `LICENSES/exceptions/Linux-syscall-note`。 |

## 修复与回归

[打包脚本](../../packaging/windows/Build.ps1)默认仅传入原厂下载配置。选择 `-Edition Offline` 时才额外打入三份锁定的原厂安装文件。离线版的[源码组装脚本](../../ci/windows_offline.py)额外收集 VirtualBox、WSL 子模块及依赖材料，并把 ZIP 摘要写入安装声明。[来源检查](../../ci/source_audit.py)限制允许嵌入的文件、审核来源并检查 Ubuntu 源码及例外原文。[许可生成器](../../ci/licenses.py)按固定提交或库摘要核对上游材料。仅给二进制改扩展名、只移除 MSI 却保留含二进制的归档、或直接重新生成旧清单都会漏掉实际交付内容。

```bash
python -B -m unittest ci.test_distribution ci.test_licenses ci.test_offline
python -B ci/licenses.py check
python -B ci/source_audit.py windows build/windows/cache
```

原有 12 项许可测试和新增双版本测试均通过。双平台复测摘要见[验收记录](../verification/desktop-0.6.md)。Ubuntu 源码的编译验证与只读归档检查分开执行，步骤见[发布检查](../verification/licenses.md)。

若离线版预检通过，但带 `-ForDistribution` 时报告 `Offline distribution blocked: missing private approval record`，说明未提供人工签批记录。普通预检只验证产物。按[发布检查](../verification/licenses.md)核对两份摘要、主体授权、完整源码和断网实装记录。不得使用测试数据代替批准。

## 发布前复核

- 更新依赖时检查静态库、数据表、二次安装器和压缩包内容，保留原始版权与例外。
- 核对发行文件哈希，在新目录中只收集本轮通过检查的文件，排除缓存和历史构建。
- 若旧包曾对外提供，按实际版本保留证据，与接收者和授权方处理补交事项。新包的自检结果只适用于新包。
