---
title: PortBridge 许可证清单与源码交付检查
tags:
  - PortBridge
  - MIT
  - license
  - CI
  - verification
project: USB-IP
category: verification
created: 2026-12-25
updated: 2026-12-25
source_repo: USB-IP
---

# PortBridge 许可证清单与源码交付检查

本文记录 PortBridge 桌面发布链路的许可清单生成、只读校验、纯文本声明导出以及独立 USB/IP 源码归档审计方法，对应脚本为 [ci/licenses.py](../../ci/licenses.py)、[ci/source_audit.py](../../ci/source_audit.py)、[ci/test_licenses.py](../../ci/test_licenses.py) 与 [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) 的 `licenses` 作业。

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
    Check --> Unit["python -B -m unittest ci.test_licenses<br/>策略 / MPL / 打包接入测试"]
    Check --> Export["python ci/licenses.py export build/NOTICES.txt<br/>导出共用纯文本声明"]
    Export --> Audit["python ci/source_audit.py windows|linux<br/>只读核对外部 USB/IP 源码归档"]
```

| 命令 | 作用 | 失败条件 |
| :--- | :--- | :--- |
| `python ci/licenses.py generate` | 解析 4 个桌面目标（`x86_64-pc-windows-msvc`、`x86_64-unknown-linux-gnu`、`aarch64-unknown-linux-gnu`、`aarch64-apple-darwin`）的依赖并集，写入 `apps/portbridge-web/src/generated/licenses.json` | 依赖许可不在 `ALLOWED` 白名单、自研包非 `MIT`、来源非 `crates.io`/`registry.npmjs.org`、锁文件与已安装包不符或缺少大于 200 字符的完整条款正文 |
| `python ci/licenses.py check` | 重新解析并与已提交的 `licenses.json` 逐字节比对（只读，不自动覆盖） | 依赖或 `LICENSE` 变更后未重新生成清单导致快照漂移 |
| `python ci/licenses.py export build/NOTICES.txt` | 离线输出包含项目 `LICENSE`、`THIRD_PARTY_LICENSES.md`、全部组件索引与编号条款全文的 `NOTICES.txt` | 输入锁文件、`LICENSE`、`packaging/windows/packages.json` 或 `ci/license-data/*.txt` 摘要与 `licenses.json` 不一致 |
| `python -B -m unittest ci.test_licenses` | 校验白名单拒收、源码缺口拦截、离线清单字段、MPL 条目及双平台打包与 CI 集成 | 任一断言失败 |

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
| `gpl3.txt`、`usbip-win2.txt`、`gpl2.txt` | Windows 侧与 `packaging/windows/packages.json` 锁定 SHA-256 比对；Linux 侧在 `packaging/linux/verify.sh` 中与包内 `/usr/share/doc/portbridge/usbip/GPL-2` 逐字节比对 |

## 4. 外部源码归档核对与安装器共用声明

`ci/source_audit.py` 以只读方式核对随安装包分发的独立 USB/IP 源码归档，**不执行归档内的任何构建或安装脚本**：

- **Windows**（`python ci/source_audit.py windows build/windows/cache`）：核对 `packaging/windows/packages.json` 锁定的 `hostSource`（`usbipd-win-5.3.0`）、`wslSource`（`usbipd-win-wsl-1.3.0`）与 `autoSource`（`usbip-auto-attach-1.2`）归档摘要、关键工程/构建/许可文件、`Drivers/README.md` 中的 VirtualBox `7.2.2` 说明及 `Usbipd/WSL/` 预编译二进制指纹。
- Ubuntu 构建时，`bundle-tools.py` 用 APT 元数据分别核对工具包和源码包的 SHA-256。安装后可运行 `python ci/source_audit.py linux /usr/share/doc/portbridge/usbip`。此命令检查 `origin` 中两个包的版本是否匹配、各自摘要的格式是否有效，并按 `src/Makefile.am` 与 `libsrc/Makefile.am` 核对列出的源文件、头文件、构建脚本和许可原文是否齐全。
- **双平台安装器共用声明**：Windows 安装器（`Build.ps1` / `PortBridge.iss` / `Verify.ps1`）与 Ubuntu 打包脚本（`build.sh` / `verify.sh`）均调用 `ci/licenses.py export` 生成同一份 `NOTICES.txt`，分别安装至 Windows 应用目录（同目录含 `PortBridge-MIT.txt` 与 `ThirdParty\`）与 Ubuntu `/usr/share/doc/portbridge/`（同目录含 `copyright` 与 `usbip/`）。便携版分发亦应附带该纯文本声明。

## 5. 检查边界

> [!IMPORTANT]
> 本自动化流程仅核对已登记的依赖表达式、文件存在性、版本号与摘要一致性，**不宣称已完成正式法律审计**，也不能保证第三方上游下载链接日后长期可用。对外发布或二次分发前，仍须结合具体发行渠道独立复核适用法律与许可证条款。
