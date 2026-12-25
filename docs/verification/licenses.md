---
title: LendUSB 许可证清单与源码交付检查
tags:
  - LendUSB
  - MIT
  - license
  - CI
  - verification
project: LendUSB
category: verification
created: 2026-12-25
updated: 2026-12-25
source_repo: USB-IP
---

# LendUSB 许可证清单与源码交付检查

本文记录 LendUSB（原名 PortBridge）桌面发布链路的许可清单生成、只读校验、纯文本声明导出以及独立 USB/IP 源码归档审计方法，对应脚本为 [ci/licenses.py](../../ci/licenses.py)、[ci/source_audit.py](../../ci/source_audit.py)、[ci/test_licenses.py](../../ci/test_licenses.py) 与 [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) 的 `licenses` 作业。

## 1. 打包端与校验端环境准备

打包端和许可校验端需要 **Python 3.11+**（`ci/licenses.py` 使用标准库 `tomllib`）。在运行 `generate` 或 `check` 前，需先按锁文件准备前端与 Rust 依赖缓存：

```bash
npm ci --prefix apps/portbridge-web --ignore-scripts
cargo fetch --locked --manifest-path apps/portbridge-web/src-tauri/Cargo.toml
```

> [!NOTE]
> `export` 模式只读取已提交的离线清单 `apps/portbridge-web/src/generated/licenses.json` 并校验输入摘要，不下载跨平台依赖，适用于 Windows / Linux 打包阶段离线导出。

## 2. 核心命令与流程

```mermaid
flowchart LR
    Prep["准备锁定依赖<br/>npm ci + cargo fetch --locked"] --> Gen["python ci/licenses.py generate<br/>生成离线 licenses.json"]
    Gen --> Check["python ci/licenses.py check<br/>CI 只读防漂移校验"]
    Check --> Unit["python -B -m unittest ci.test_licenses ci.test_distribution<br/>策略 / MPL / 打包接入测试"]
    Check --> Export["python ci/licenses.py export build/NOTICES.txt<br/>导出共用纯文本声明"]
    Export --> Audit["python ci/source_audit.py windows|linux<br/>核对 Windows 参考归档与 Ubuntu 随包源码"]
```

| 命令 | 作用 | 失败条件 |
| :--- | :--- | :--- |
| `python ci/licenses.py generate` | 解析 4 个桌面目标（`x86_64-pc-windows-msvc`、`x86_64-unknown-linux-gnu`、`aarch64-unknown-linux-gnu`、`aarch64-apple-darwin`）的依赖并集，写入 `apps/portbridge-web/src/generated/licenses.json` | 依赖许可不在 `ALLOWED` 白名单、自研包非 `MIT`、来源非 `crates.io`/`registry.npmjs.org`、锁文件与已安装包不符或缺少大于 200 字符的完整条款正文 |
| `python ci/licenses.py check` | 重新解析并与已提交的 `licenses.json` 逐字节比对（只读，不自动覆盖） | 依赖或 `LICENSE` 变更后未重新生成清单导致快照漂移 |
| `python ci/licenses.py export build/NOTICES.txt` | 离线输出包含项目 `LICENSE`、`THIRD_PARTY_LICENSES.md`、全部组件索引与编号条款全文的 `NOTICES.txt` | 输入锁文件、`LICENSE`、`packaging/windows/packages.json` 或 `ci/license-data/*.txt` 摘要与 `licenses.json` 不一致 |
| `python -B -m unittest ci.test_licenses ci.test_distribution` | 校验许可白名单、原厂 URL、安装输入、嵌套版权、离线导出、MPL 源码和打包集成 | 任一断言失败 |

## 3. 许可策略、MPL-2.0 与上游补齐依据

### 策略与阻断规则

- **完整表达式白名单**：`ci/licenses.py` 仅接受 `ALLOWED` 中经逐项审核的完整 SPDX 表达式，直接拒绝 `None`、空串、`UNKNOWN` 及包含未审条款的复合表达式（如 `MIT AND GPL-3.0-only`、`AGPL-3.0-only`），不因表达式中含 `MIT` 而放行其他条款。
- **范围区分**：Rust 构建脚本、开发依赖与过程宏同样执行许可检查，但仅将普通运行时依赖收入最终组件清单；npm 校验完整 `package-lock.json`，仅将非 `dev` 发布依赖收入清单。
- **4 个 MPL-2.0 Rust 组件**：`cssparser 0.38.0`、`dtoa-short 0.3.5`、`option-ext 0.2.0`、`selectors 0.41.0` 均未修改源码，清单与 [THIRD_PARTY_LICENSES.md](../../THIRD_PARTY_LICENSES.md) 固定记录对应的 `crates.io` 源码下载地址与完整 MPL-2.0 条款。

### `ci/license-data/` 上游补齐依据

部分上游 crate 发布包省略了工作区根许可文件，脚本仅对锁定版本（或提交哈希）允许使用经核对的原文补齐：

| 组件 / 文件 | 补齐依据 |
| :--- | :--- |
| `alloc-stdlib 0.3.0`、`dlopen2 0.8.2`、`yasna 0.5.2`、`webview2-com` / `webview2-com-sys 0.39.1` | 命中锁定名称与版本后，使用 `ci/license-data/` 对应上游工作区许可原文（`alloc.txt`、`dlopen.txt`、`yasna.txt`、`webview.txt`） |
| `objc2` 工作区各 crate | 校验 `repository` 为 `https://github.com/madsmtm/objc2` 且 `.cargo_vcs_info.json` 命中锁定 `git.sha1` 集合后使用 `objc.txt` |
| `selectors 0.41.0` | 复用同工作区已锁定 `cssparser 0.38.0` 包内的同版 MPL-2.0 `LICENSE` 正文 |
| `libappindicator-sys 0.10.0` | 直接复用同源同版 `libappindicator 0.10.0` 的许可文件 |
| `gpl3.txt`、`usbip-win2.txt`、`gpl2.txt` | Windows 上游声明与 `packaging/windows/packages.json` 锁定 SHA-256 比对；Linux 侧在 `packaging/linux/verify.sh` 中与包内 `/usr/share/doc/portbridge/usbip/GPL-2` 逐字节比对 |
| `libudev-zero.txt` | [固定提交的 ISC 原文](https://github.com/illiliti/libudev-zero/blob/ee32ac5f6494047b9ece26e7a5920650cdf46655/LICENSE)，随 Windows 外部工具的说明提供 |
| `webview2-loader.txt`、`webview2-notice.txt` | [微软 SDK 1.0.3800.47](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47) 的 `LICENSE.txt`、`NOTICE.txt`。生成时核对 `webview2-com-sys` 中的 x64 静态库与 SDK `build/native/x64/WebView2LoaderStatic.lib` 的 SHA-256 |

生成器还读取 `regex-syntax/src/unicode_tables/LICENSE-UNICODE` 和 `ring` 内的 `third_party/fiat/LICENSE`、`src/polyfill/once_cell/LICENSE-*`。依赖升级后，请核对新增的第三方代码、静态库和数据表。仅比较 Cargo 或 npm 的包级声明会漏掉这些文件。

## 4. 在发布前核对交付物

### Windows x64

在有开发工具和管理员权限的 Windows 机器上，从仓库根目录执行以下命令。全新构建请省略 `-UseExistingApp`。缓存齐备后可用 `-Offline` 复用打包材料。

```powershell
powershell.exe -NoProfile -File packaging/windows/Build.ps1
python -B ci/source_audit.py windows build/windows/cache
powershell.exe -NoProfile -File packaging/windows/Verify.ps1
```

- **构建机**用原厂文件验证 SHA-256 和签名。脚本仅允许应用、两份隔离脚本、MIT 与 NOTICES 进入 Inno 文件列表。审核用的 MSI、EXE 和三个工程 ZIP 留在缓存中，禁止将缓存一起发布。上游主工程归档包含预编译驱动，WSL 归档又省略了子模块。参考归档校验只能确认来源和锁定版本。
- **安装机**复用现有组件，仅在交互安装时按所选角色从上游获取缺少的文件。下载完成后校验锁定摘要，任何失败都会在执行系统安装命令之前中止。接入端上游安装器包含 VC++ 运行库。只读预检逐项核对 `PB:EXTERNAL:` 和内嵌声明摘要，不能出现 `PB:DOWNLOAD:` 或 `PB:EXEC:`。
- **交付**时选用本次构建的 `LendUSB-Setup-x64.exe` 或其版本副本。仅分发便携版时，程序旁必须包含当前 MIT 和 `NOTICES.txt`。完整安装流程、外层签名与校验见 [Windows 安装说明](../integration/windows-installer.md)。

### Ubuntu 24.04

在对应架构的构建机上先生成桌面发布程序，再从仓库根目录执行以下命令。

```bash
bash packaging/linux/build.sh
bash packaging/linux/verify.sh
```

构建脚本通过 APT 校验两份同版本输入的 SHA-256。检查脚本解包 `.deb`，比对 `.run` 内嵌的 DEB 和 `NOTICES.txt`，验证工具可运行、构建规则列出的源文件齐全，以及 `origin` 中两个包的版本和摘要格式。安装后也可执行 `python3 ci/source_audit.py linux /usr/share/doc/portbridge/usbip`。保留该目录及上层的 `copyright` 和 `NOTICES.txt`。不要只取出两个 ELF 进行二次分发。

如需验证源码可用性，先核对发行包来源和摘要，在装有 Autoconf、Automake、Libtool、M4、GCC、Make、autotools-dev 与 libudev-dev 的隔离 Ubuntu 环境中，从仓库根目录运行下列命令。此操作会执行解出的构建脚本，仅用于可信来源的包。构建结果用于检查源码是否可编译，不要求与 Ubuntu 编译产物逐字节相同。

```bash
set -eu
work=$(mktemp -d)
dpkg-deb -x build/linux/lendusb_0.6.0-2_amd64.deb "$work"
cd "$work"
tar -xzf usr/share/doc/portbridge/usbip/source.tar.gz
test -s linux-source-6.8.0/LICENSES/exceptions/Linux-syscall-note
cd linux-source-6.8.0/tools/usb/usbip
sh autogen.sh
./configure --disable-shared --enable-static
make -j2
src/usbip version
src/usbipd --version
```

## 5. 开源与商业发行清单

1. 维护者已确认有权按 MIT 发布自研代码、图标及文档，允许商业使用。保留 [MIT 版权及许可](../../LICENSE)。新增贡献和第三方素材按[贡献指南](../../CONTRIBUTING.md)核验。
2. 在销售页或下载页同时提供[第三方声明](../../THIRD_PARTY_LICENSES.md)，核实 MPL 对应源码链接和 Ubuntu 随包源码。商业条款应明确保留接收者依据各第三方许可享有的权利。
3. 仅发布核验后的文件和对应摘要。委托镜像、改为离线合包或另行提供 Windows 上游组件时，重新审查每个组件的授权与源码交付方式。特别注意 [Microsoft VC++ 再分发条件](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files?view=msvc-170) 和 [GPLv3 第 6 节](https://spdx.org/licenses/GPL-3.0-only.html)。
4. 若历史合包已外发，追溯接收范围、版本和渠道，向既有接收者补交遗漏声明与匹配源码，并核实当时的授权。参见[嵌套依赖排查](../troubleshooting/distribution-notices.md)。

> [!IMPORTANT]
> 检查覆盖锁定依赖和指定安装路径，不能证明第三方外链持续可用、具体渠道拥有再分发权或历史交付已经补正。涉及不同司法辖区、客户合同或硬件预装时，请按实际场景复核。
