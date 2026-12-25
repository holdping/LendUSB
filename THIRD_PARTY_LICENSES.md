# 第三方组件与许可证声明（Third-Party Licenses）

**USB Bridge / PortBridge** 仓库自身源码采用 [**MIT License**](LICENSE) 开源（涵盖桌面前端、Rust 常驻 Agent、用户态 Rust USB SDK、控制面 Protobuf Schema / Codec、Python 模拟器与适配器、嵌入式 C99 SDK 以及打包脚本）。

桌面应用的「关于」窗口可离线阅读 MIT 全文，在「第三方组件」中按名称、版本或许可搜索并复制源码地址。清单包含所有支持的桌面目标，某个组件列在其中不代表本机已安装它。项目许可仅覆盖自研部分。独立的 USB/IP 程序通过命令行或标准 USB/IP 连接与本应用交互，保留各自的版权和许可。

Windows 安装目录包含 `PortBridge-MIT.txt` 与 `NOTICES.txt`。Ubuntu 将项目许可和第三方全文分别安装到 `/usr/share/doc/portbridge/copyright` 与 `/usr/share/doc/portbridge/NOTICES.txt`。纯文本声明末尾有组件索引和按编号引用的完整条款。分发便携版时也请附带声明。生成和验证流程见[发布检查](docs/verification/licenses.md)。

## 1. 随安装包分发的上游系统与驱动组件

| 组件 | 平台 | 许可证 | 交互与分发边界 | 随包许可与源码位置 |
| :--- | :--- | :--- | :--- | :--- |
| [usbipd-win](https://github.com/dorssel/usbipd-win) (`5.3.0`) | Windows x64（共享端） | **GPL-3.0-only** | 原厂签名 MSI 独立安装，通过子进程调用 `usbipd.exe` | 安装目录 `ThirdParty\usbipd-win\GPL-3.0-only.txt` 与 `usbipd-win-5.3.0-source.zip` |
| [usbip-win2](https://github.com/vadimgrn/usbip-win2) (`0.9.8.1`) | Windows x64（接入端） | **BSD-2-Clause** | 原厂签名安装器独立安装，通过子进程调用 `usbip.exe` | 安装目录 `ThirdParty\usbip-win2\LICENSE.txt` |
| Ubuntu Linux USB/IP 工具（`usbip` / `usbipd`） | Ubuntu 24.04（`amd64` / `arm64`） | **GPL-2.0-only** | 从对应 Ubuntu `linux-tools` 源包提取原生 ELF，通过隔离服务子进程调用 | `/usr/share/doc/portbridge/usbip/`（含 `GPL-2`、`copyright`、`origin` 与对应 `source.tar.gz`） |
| [Microsoft Edge WebView2 Runtime Bootstrapper](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) | Windows x64（可选） | Microsoft 专有许可 | 仅在系统缺失机器级 WebView2 时引导系统安装 | 遵循微软官方分发条款 |

### Windows 主机安装包中的上游组件

`ThirdParty\usbipd-win` 下还包含两份辅助工程归档。以下链接提供与本版匹配的源码和构建输入。重新发布时请维持这些源码的可得性，在二进制下载处提供相应的源码入口。

- [VirtualBox 7.2.2 源码](https://download.virtualbox.org/virtualbox/7.2.2/VirtualBox-7.2.2.tar.bz2)对应 Oracle 的 VBoxUSB 与 VBoxUSBMon 驱动。上游版本声明位于 usbipd-win 源码中的 `Drivers/README.md`。发布方提供的 SHA-256 为 `b0e63bfb855327aecf1122cda33390c33734e5ffed72f123f5edf786a8ce1393`。此完整上游归档须另行下载。
- [usbipd-win-wsl v1.3.0](https://github.com/dorssel/usbipd-win-wsl/tree/v1.3.0) 对应 `usbipd-win-wsl-v1.3.0-source.zip`，内含构建工作流。GitHub 归档会省略子模块内容，重建时需同时取得 [WSL2-Linux-Kernel 固定提交](https://github.com/microsoft/WSL2-Linux-Kernel/tree/427645e3db3a8896714f22a3d3fe0c3f7b317ad4/tools/usb/usbip) 和 [libudev-zero 固定提交](https://github.com/illiliti/libudev-zero/tree/ee32ac5f6494047b9ece26e7a5920650cdf46655)。上游还使用 [musl libc](https://musl.libc.org/)，详见其 README 与构建工作流。
- [usbip-auto-attach v1.2](https://github.com/andrewleech/usbip-auto-attach/tree/v1.2) 对应 `usbip-auto-attach-v1.2-source.zip`，含源文件、Makefile 和 Dockerfile。
- Windows 安装程序由 [Inno Setup](https://jrsoftware.org/isinfo.php) 生成。分发时保留安装引擎自带的作者和站点声明。

## 2. 核心编译与运行依赖摘要

| 模块 | 主要依赖 | 许可证类型 |
| :--- | :--- | :--- |
| 桌面后端（Rust / Tauri 2） | `tauri`、`tokio`、`tokio-rustls`、`ring`、`spake2`、`rcgen`、`serde`、`windows-sys`、`libc` 等 | `MIT`、`Apache-2.0`、`BSD-3-Clause`、`ISC`、`Unicode-3.0`、`Zlib`；少量 Tauri 传递依赖（`cssparser`、`selectors`、`dtoa-short`、`option-ext`）为文件级弱传染 `MPL-2.0`（未修改其源码） |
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

## 4. 二次分发提示

发布前应核实实际二进制、补丁、构建规则与对应源码，并保留组件原始声明。Ubuntu 工具按 GPLv2 分发，源码中的单个文件仍沿用各自的 SPDX 标记。完整对应源码的要求见 [GPLv2 第 3 节](https://spdx.org/licenses/GPL-2.0-only.html) 和 [GPLv3 第 6 节](https://spdx.org/licenses/GPL-3.0-only.html)。自动检查只验证列明的文件、版本和摘要，无法保证外部下载点日后持续可用。
