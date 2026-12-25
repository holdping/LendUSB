# 第三方组件与许可证声明（Third-Party Licenses）

**LendUSB**（原名 **PortBridge / USB Bridge**）仓库自身源码采用 [**MIT License**](LICENSE) 开源（涵盖桌面前端、Rust 常驻 Agent、用户态 Rust USB SDK、控制面 Protobuf Schema / Codec、Python 模拟器与适配器、嵌入式 C99 SDK 以及打包脚本）。

桌面应用的「关于」窗口可离线阅读 MIT 全文，在「第三方组件」中按名称、版本或许可搜索并复制源码地址。清单包含所有支持的桌面目标，某个组件列在其中不代表本机已安装它。项目许可仅覆盖自研部分。独立的 USB/IP 程序通过命令行或标准 USB/IP 连接与本应用交互，保留各自的版权和许可。

Windows 安装目录包含 `LendUSB-MIT.txt` 与 `NOTICES.txt`。Ubuntu 将项目许可和第三方全文分别安装到 `/usr/share/doc/portbridge/copyright` 与 `/usr/share/doc/portbridge/NOTICES.txt`。纯文本声明末尾有组件索引和按编号引用的完整条款。分发便携版时也请附带声明。生成和验证流程见[发布检查](docs/verification/licenses.md)。

## 1. 系统组件与分发方式

Windows 在线标准版包含应用、隔离脚本和两份许可声明，按需从上游 HTTPS 地址获取缺少的安装程序。离线完整版另含两个原厂 USB/IP 安装程序和微软 WebView2 x64 独立安装程序。两版均复用已有组件，按角色安装缺少的组件，运行前核对锁定的 SHA-256。实际安装版本以本机为准。

离线完整版的源码材料单独放在同版本的 `Offline-Sources.zip`。其中 `README.txt` 说明归档、子模块和构建步骤，`SHA256SUMS` 列出原件摘要。离线版的 `NOTICES.txt` 还包含源码包摘要、.NET、System.CommandLine、wxWidgets 和 musl 的补充声明。请在二进制下载位置同时提供配套源码，或在同一交付介质上附带源码。

| 组件 | 本版使用方式 | 适用许可与获取途径 |
| --- | --- | --- |
| [usbipd-win 5.3.0](https://github.com/dorssel/usbipd-win/releases/tag/v5.3.0) | Windows 共享端通过子进程调用原厂 MSI | GPL-3.0-only，见 [主工程](https://github.com/dorssel/usbipd-win/tree/v5.3.0) 及下方独立构建输入 |
| [usbip-win2 0.9.8.1](https://github.com/vadimgrn/usbip-win2/releases/tag/v.0.9.8.1) | Windows 接入端通过子进程调用原厂安装器 | BSD-2-Clause 适用于该项目，内含的微软运行库有单独条款 |
| Microsoft Visual C++ v14 Redistributable x64 | 上述接入端安装器内含 `VC_redist.x64.exe` 14.51.36247，安装接入端时可能安装它 | [Microsoft 再分发说明](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files?view=msvc-170)，LendUSB 不授予其再分发权 |
| [WebView2 Runtime](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) | 标准版按需获取引导程序，离线版内置 Evergreen x64 独立安装程序 | [Microsoft 条款入口](https://developer.microsoft.com/en-us/microsoft-edge/webview2/)，与下列 SDK 加载器分开处理 |
| [WebView2Loader 1.0.3800.47](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47) | Windows x64 程序链接的原生加载器 | BSD-3-Clause，微软 SDK 的 LICENSE 与 NOTICE 均收入离线清单 |
| Ubuntu `usbip`、`usbipd` | Ubuntu 24.04 amd64/arm64 安装包自带原生工具，独立子进程运行 | GPL-2.0-only。DEB 与内嵌同一 DEB 的安装器均含 `/usr/share/doc/portbridge/usbip/` 下的 `GPL-2`、`copyright`、`origin` 和 `source.tar.gz` |

WebView2 可能向微软发送诊断数据。如运行环境启用 Microsoft Defender SmartScreen，该功能也会向微软发送相关信息。参阅 [WebView2 数据与隐私](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/data-privacy) 和 [Microsoft 隐私声明](https://aka.ms/privacy)。

### Windows 上游组件追溯

以下材料用于核对原厂版本。离线版对外分发前必须复核完整对应源码、实际静态依赖、微软再分发授权与告知义务。上游归档可能包含二进制。不要单独分发不完整的归档或发布构建缓存。

- [VirtualBox 7.2.2 源码](https://download.virtualbox.org/virtualbox/7.2.2/VirtualBox-7.2.2.tar.bz2)对应 Oracle 的 VBoxUSB 与 VBoxUSBMon 驱动。上游版本声明位于 usbipd-win 源码中的 `Drivers/README.md`。发布方提供的 SHA-256 为 `b0e63bfb855327aecf1122cda33390c33734e5ffed72f123f5edf786a8ce1393`。离线版配套源码包包含这份原件。
- [usbipd-win-wsl v1.3.0](https://github.com/dorssel/usbipd-win-wsl/tree/v1.3.0) 对应 `usbipd-win-wsl-v1.3.0-source.zip`，内含构建工作流。GitHub 归档会省略子模块内容，重建时需同时取得 [WSL2-Linux-Kernel 固定提交](https://github.com/microsoft/WSL2-Linux-Kernel/tree/427645e3db3a8896714f22a3d3fe0c3f7b317ad4/tools/usb/usbip) 和 [libudev-zero 固定提交](https://github.com/illiliti/libudev-zero/tree/ee32ac5f6494047b9ece26e7a5920650cdf46655)。其中静态链接的 libudev-zero 适用 [ISC 许可](https://github.com/illiliti/libudev-zero/blob/ee32ac5f6494047b9ece26e7a5920650cdf46655/LICENSE)，版权及全文收入清单。上游还使用 [musl libc](https://musl.libc.org/)，详见其 README 与构建工作流。
- [usbip-auto-attach v1.2](https://github.com/andrewleech/usbip-auto-attach/tree/v1.2) 对应 `usbip-auto-attach-v1.2-source.zip`，含源文件、Makefile 和 Dockerfile。
- Windows 安装程序由 [Inno Setup](https://jrsoftware.org/isinfo.php) 生成。分发时保留安装引擎自带的作者和站点声明。

## 2. 核心编译与运行依赖摘要

| 模块 | 主要依赖 | 许可证类型 |
| :--- | :--- | :--- |
| 桌面后端（Rust / Tauri 2） | `tauri`、`tokio`、`tokio-rustls`、`ring`、`spake2`、`rcgen`、`serde`、`windows-sys`、`libc` 等 | `MIT`、`Apache-2.0`、`BSD-3-Clause`、`ISC`、`Unicode-3.0`、`Zlib`；少量 Tauri 传递依赖（`cssparser`、`selectors`、`dtoa-short`、`option-ext`）适用文件级 `MPL-2.0`（未修改其源码） |
| 桌面前端（React / Vite） | `react`、`react-dom`、`@tauri-apps/api`、`typescript`、`vite`、`vitest` | `MIT`、`Apache-2.0` |
| Python 模块（`src/usb_bridge/`） | 仅 Python 标准库 | PSF License（运行环境提供） |
| 嵌入式 C99 SDK（`sdk/embedded/`） | 仅 C99 标准头文件（`stddef.h`、`stdint.h`、`string.h`） | 无第三方依赖 |
| Rust 控制面 Codec（`sdk/rust/control_plane_codec/`） | 仅 Rust 标准库 | `MIT`（无第三方依赖） |

## 3. MPL-2.0 对应源码

下表指向当前锁定版本的原始 crate 下载。应用没有修改这些文件。具体权利见 [Mozilla Public License 2.0](https://www.mozilla.org/en-US/MPL/2.0/)。许可全文随应用提供。

| Rust 组件 | 对应版本源码 |
| --- | --- |
| cssparser | [0.38.0](https://crates.io/api/v1/crates/cssparser/0.38.0/download) |
| dtoa-short | [0.3.5](https://crates.io/api/v1/crates/dtoa-short/0.3.5/download) |
| option-ext | [0.2.0](https://crates.io/api/v1/crates/option-ext/0.2.0/download) |
| selectors | [0.41.0](https://crates.io/api/v1/crates/selectors/0.41.0/download) |

补充声明包括 `regex-syntax` 的 Unicode 数据条款，以及 `ring` 中 fiat 和 once_cell 的许可。它们均附在对应组件的条款列表中。

## 4. 二次分发提示

自研部分允许商业使用和再分发，请保留 patrik 的版权行和 MIT 许可。完整安装包请原样保留声明及对应源码。单独分发便携版时，应将 MIT 和 NOTICES 与程序放在一起。

请勿将旧版内嵌驱动的安装器当作新版分发。如已向外部交付旧包，应按实际版本清点并为原接收者补齐声明和对应源码，另核实当时的微软授权。对于网络分发，采用 GPLv3 第 6(d) 节时，应在二进制旁提供清晰、免费且持续可用的对应源码入口。仅列出缺少子模块的工程 ZIP 不能证明源码交付完整。

Ubuntu 工具按 GPLv2 分发，源码中的单个文件仍沿用各自的 SPDX 标记。完整对应源码的要求见 [GPLv2 第 3 节](https://spdx.org/licenses/GPL-2.0-only.html) 和 [GPLv3 第 6 节](https://spdx.org/licenses/GPL-3.0-only.html)。自动检查只验证列明的文件、版本和摘要，无法保证外部下载点日后持续可用。
