<div align="center">
  <img src="apps/portbridge-web/src-tauri/icons/128x128.png" alt="LendUSB Logo" width="88" height="88" />
  <h1>LendUSB</h1>
  <p>
    <strong>设备不用拔，换台电脑接着用。</strong><br />
    在局域网中直接连接，或通过自建中继借用异地 USB 设备。
  </p>
  <p>
    <img src="https://img.shields.io/badge/version-1.0.0--rc.1-2563eb?style=flat-square" alt="Version 1.0.0-rc.1" />
    <a href="https://github.com/holdping/LendUSB/actions/workflows/ci.yml"><img src="https://github.com/holdping/LendUSB/actions/workflows/ci.yml/badge.svg?branch=master" alt="LendUSB CI" /></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS-0f766e?style=flat-square" alt="Platforms" />
    <img src="https://img.shields.io/badge/desktop-Tauri%202%20%2B%20Rust%20%2B%20React%2019-ea580c?style=flat-square" alt="Desktop Stack" />
    <img src="https://img.shields.io/badge/protocol-Protobuf%20v3%20%2B%20TLS%201.3-7c3aed?style=flat-square" alt="Protocol" />
    <img src="https://img.shields.io/badge/embedded-C99%20No--Alloc-475569?style=flat-square" alt="Embedded C99" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-16a34a?style=flat-square" alt="License: MIT" /></a>
  </p>
  <p>
    <strong>简体中文</strong> · <a href="README_EN.md">English</a>
  </p>
  <p>
    <a href="#界面预览">界面预览</a> ·
    <a href="#核心特性">核心特性</a> ·
    <a href="#平台支持与当前状态">平台支持</a> ·
    <a href="#系统架构">系统架构</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#sdk-与跨语言协议栈">SDK 与协议</a> ·
    <a href="#从源码构建与验证">构建与测试</a> ·
    <a href="#文档导航">文档导航</a>
  </p>
</div>

---

**LendUSB** 让一台电脑使用插在另一台电脑上的 USB 设备。比如开发板留在实验台的 Windows 电脑上，你可以在 Ubuntu 笔记本上接入它，用本机串口工具调试。局域网内可直接连接，跨网络可使用[自建中继](docs/api/desktop-0.7.md)。

> [!IMPORTANT]
> **当前版本为 1.0.0-rc.1，供测试使用。** [GitHub 仓库](https://github.com/holdping/LendUSB)已提供源码，尚未发布正式签名安装包。RC1 未内置正式更新公钥。请核对[更新校验与签名](docs/api/desktop-1.0.md)和[验收范围](docs/verification/desktop-1.0.md)。

**第一次使用**　[双机图解](docs/ui/quickstart-flow.md) · [Windows 安装](docs/integration/windows-installer.md) · [Ubuntu 安装](docs/integration/linux-setup.md) · [后台服务与 CLI](docs/api/desktop-0.9.md)

## 界面预览

下图用同一块模拟串口开发板演示操作。电脑 A 是共享端，电脑 B 是接入端。示例地址、接口号和型号可用于对照步骤，指纹已遮盖。点击图片可查看大图。

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>1　A 选择共享设备</strong>
      <p>核对型号和接口，点击「开始共享」。</p>
      <a href="docs/assets/screenshots/portbridge-share.png"><img src="docs/assets/screenshots/portbridge-share.png" alt="共享本机设备页面选中 USB 串口开发板 CH340，右侧显示开始共享按钮" /></a>
    </td>
    <td width="50%" valign="top">
      <strong>2　B 查找并接入</strong>
      <p>首次配对后，选择设备并点击「接入到本机」。</p>
      <a href="docs/assets/screenshots/portbridge-discovery.png"><img src="docs/assets/screenshots/portbridge-discovery.png" alt="接入端找到三台远程设备并选中接口 3-2 的开发板" /></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>3　A 审批本次申请</strong>
      <p>核对申请电脑和设备，选择「仅本次」或「始终允许」。</p>
      <a href="docs/assets/screenshots/portbridge-security.png"><img src="docs/assets/screenshots/portbridge-security.png" alt="安全管理页面显示接入审批、倒计时和已遮盖的电脑指纹" /></a>
    </td>
    <td width="50%" valign="top">
      <strong>4　B 检查连接</strong>
      <p>查看虚拟端口、传输速率、连接路径和延迟。</p>
      <a href="docs/assets/screenshots/portbridge-connected.png"><img src="docs/assets/screenshots/portbridge-connected.png" alt="开发板已通过加密直连接入，详情显示流量与断线恢复设置" /></a>
    </td>
  </tr>
</table>

## 核心特性

- **按设备授权**。配对后可以反复查找设备。接入时由共享端按「电脑 + 设备」判断权限，可设为每次询问、始终允许或拒绝。
- **统一设备中心**。查看本地、远程、收藏及已接入设备，支持别名、置顶和批量操作。断开后可在原页重新接入。
- **可选自动化**。共享端可为可识别的设备设置[无人值守共享](docs/api/desktop-0.9.md)。接入端可为合资格的收藏启用[启动接入、上线接入和断线恢复](docs/api/desktop-0.8.md)。两端的设置相互独立。
- **运行诊断**。在「运行状态」核对工具、驱动、隔离和服务状态，按需导出脱敏报告。「关于」可以检查下载目录中的正式版安装器，不会自动下载或安装。

## 平台支持与当前状态

| 平台 | 可用方式 | 当前验证范围 |
| --- | --- | --- |
| Windows x64，10.0.18362 起 | 共享端 `usbipd-win`，接入端 `usbip-win2`，可选 Windows 服务 | 桌面构建及安装器只读预检通过。RC1 的服务注册和物理设备长测待完成 |
| Ubuntu 24.04 amd64 | 共享端 `usbip-host`，接入端 `vhci-hcd`，可选 systemd 服务 | 桌面包、无桌面包、隔离进程和模拟互通已验证 |
| Ubuntu 24.04 arm64 | 构建脚本支持此架构 | [首次 CI 的 Debian 包校验失败](https://github.com/holdping/LendUSB/actions/runs/51965095818/job/160667059010)，待复验 |
| macOS Apple Silicon | 发现、配对、枚举和用户态 Rust SDK 预览 | 不提供系统级虚拟 USB 挂载，真机兼容性待验证 |
| Linux NAS | 可选无桌面包或 Compose，宿主机需支持 USB/IP | 已验证隔离容器启停与状态恢复，未验证实际 NAS 驱动 |

Windows 与 Ubuntu 互换角色的 12 组直连和中继测试使用了模拟 USB 设备，覆盖 RC1 与 0.9.0。具体设备能否使用，还取决于两端驱动和网络条件。详见[兼容性矩阵](docs/verification/desktop-1.0.md#兼容性矩阵)。

## 系统架构

[![LendUSB 架构，A 通过共享驱动访问物理设备，B 通过虚拟 USB 总线供应用使用，中间是发现、加密直连和可选的中继](docs/assets/lendusb-architecture.png)](docs/architecture/usb-bridge-architecture.html)

[查看原图](docs/assets/lendusb-architecture.png) · [可导出的 HTML 架构图](docs/architecture/usb-bridge-architecture.html) · [架构设计](docs/architecture/usb-bridge-design.md)

将 HTML 文件下载到本地并用浏览器打开，点击右上角「⋯」可复制图片或导出 PNG、PDF。查看主图无需网络，导出功能需要加载外部脚本。

| 通道 | 用途 |
| --- | --- |
| UDP `43240` | 发现同一子网中的候选电脑。身份由配对和后续认证确认 |
| TCP `43241` | 局域网配对和加密直连。配对后，两端通过双向认证的 TLS 1.3 隧道传输 USB 数据 |
| TCP `43242` | 可选自建中继的默认端口。两端主动连接中继，设备授权仍由共享端决定 |
| TCP `3240` | 原生 USB/IP 端口，保持对外隔离。Windows 使用防火墙，Linux 使用独立网络命名空间 |

## 快速开始

### 1. 准备两台电脑

在插着设备的电脑 **A** 启用共享，在使用设备的电脑 **B** 启用接入。两台电脑可以使用不同的操作系统。先用一块空闲的 USB 串口板或手柄做测试。

**Windows x64**　按[Windows 安装指南](docs/integration/windows-installer.md)构建或取得可信的 `LendUSB-Setup-1.0.0-rc.1-x64.exe`。在安装向导中选择角色，并按提示重启。离线完整版只供本地验收。

**Ubuntu 24.04 amd64**　按[Ubuntu 安装指南](docs/integration/linux-setup.md)准备单文件安装器，或在[本次 CI](https://github.com/holdping/LendUSB/actions/runs/51965095818)的 `lendusb-ubuntu-24.04` 构建产物可用时取用测试包。在安装器所在目录以普通用户执行。

```bash
python3 -I ./LendUSB-Setup-1.0.0~rc.1-2-amd64.run --check
python3 -I ./LendUSB-Setup-1.0.0~rc.1-2-amd64.run --role both
```

仅共享或仅接入时将 `both` 分别改为 `share` 或 `connect`。安装后打开「运行状态」，点「一键诊断」检查所选角色。

### 2. 配对、连接与释放

1. **A 开始共享。** 关闭占用设备的程序，在「共享本机设备」核对名称和接口后确认共享。
2. **B 首次配对。** 在「接入远程设备」选择 A 或输入它的私网 IPv4。A 在「安全管理」同意配对，B 在两分钟内输入 A 显示的六位码。
3. **B 申请设备。** 选中目标并点击「接入到本机」。如需审批，A 核对请求并批准，B 会继续本次接入，无需再次查找。
4. **B 验证并断开。** 在「已接入设备」核对虚拟端口，再用本机应用测试。用完先停止读写并安全弹出存储卷，再在 B 断开。若不再提供该设备，在 A 停止共享。

### 3. 可选的后台运行与命令行

默认使用桌面模式。需要在无人登录时共享设备，请先阅读[后台服务与 CLI](docs/api/desktop-0.9.md)。Windows 服务需要默认安装目录和单独配对。启用服务模式后，退出桌面仍可保留后台连接。

```bash
lendusb service status --json
lendusb status --json
lendusb devices
lendusb ports
```

第一条查询在服务停机时仍可使用。其余命令需要服务正在运行。Windows 在安装目录的管理员 PowerShell 中使用 `.\lendusb.exe`。升级前先释放设备并退出托盘。若已注册 Windows 服务，执行 `.\lendusb.exe service remove`，升级后按需重新启用。

## SDK 与跨语言协议栈

### 用户态 Rust USB SDK（开发者预览）

应用可通过 `portbridge_lib::sdk` 枚举并访问已授权的远程 USB 设备，无需虚拟 USB 驱动。支持读取标准描述符，以及 Control、Bulk 和 Interrupt 传输。暂不支持等时传输或系统级虚拟串口。

```bash
cd apps/portbridge-web/src-tauri

# 示例地址请替换为已配对主机的私网地址。
# 1. 列出该主机的共享设备
cargo run --example usb_descriptor -- 10.80.0.11

# 2. 将“设备ID”替换为列表中实际的完整 ID，再读 18 字节描述符
cargo run --example usb_descriptor -- 10.80.0.11 "设备ID"
```

> 运行前请先用桌面端完成双机配对，退出接入端托盘，并停止占用同一身份库的服务以释放身份锁。完整 API 与错误码见 [用户态 Rust USB SDK 文档](docs/sdk/desktop-usb-0.6.md)。

### 冻结控制面协议与参考实现

仓库提供 Protobuf v3 控制面定义，以及 Python、C99 和 Rust 参考编解码器。三种实现共用二进制样本。

| 组件 | 路径 | 特性说明 | 对应文档 |
| :--- | :--- | :--- | :--- |
| **控制面 Schema** | [`schemas/control-plane.proto`](schemas/control-plane.proto) | 冻结字段号、枚举与 wire 约束，附带 descriptor 基线 | [Schema 说明](schemas/README.md) · [协议规范](docs/api/control-plane-v0.md) |
| **Python P0 模拟器** | [`src/usb_bridge/`](src/usb_bridge) | 24 字节 envelope、租约状态机、USB/IP wire codec 与内存模拟器 | [Codec 接口](docs/api/control-plane-codec.md) |
| **嵌入式 C99 SDK** | [`sdk/embedded/`](sdk/embedded) | 无动态内存、无线程依赖、调用方持有缓冲区的非阻塞状态机 | [嵌入式 SDK README](sdk/embedded/README.md) · [设计文档](docs/sdk/embedded-sdk-design.md) |
| **Rust 控制面 Codec** | [`sdk/rust/control_plane_codec/`](sdk/rust/control_plane_codec) | 仅依赖标准库，完整覆盖全部消息与 canonical 编码 | [Rust Codec README](sdk/rust/control_plane_codec/README.md) |

> [!CAUTION]
> Python P0 模拟器默认使用 JSON，嵌入式 C SDK 默认使用固定二进制格式。Protobuf 编解码器使用独立的线格式。每条连接的两端必须选择相同的编码方式。

## 从源码构建与验证

```bash
git clone https://github.com/holdping/LendUSB.git
cd LendUSB
```

### 环境要求

- **桌面应用**使用 Node.js 24 和 Rust 稳定版（含 `clippy` 与 `rustfmt`）。Windows 另需 Visual Studio C++ 生成工具与 WebView2。Ubuntu 另需 `libwebkit2gtk-4.1-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`libssl-dev`、`build-essential`、`pkg-config`。
- **协议与嵌入式测试**需要 Python 3.11+、CMake 与 C99 编译器（GCC、Clang 或 MSVC）。

### 桌面应用（LendUSB）

```bash
cd apps/portbridge-web

# 前端依赖、测试、类型检查与构建
npm ci
npm test
npm run typecheck
npm run build

# Rust Agent / 安全会话 / SDK 检查与发布构建
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --manifest-path src-tauri/Cargo.toml --locked --all-targets
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo build --manifest-path src-tauri/Cargo.toml --locked --release --features tauri/custom-protocol
cd ../..
```

打包脚本位于 `packaging/windows/`（`Build.ps1` / `Verify.ps1`）和 `packaging/linux/`（`build.sh` / `verify.sh`）。本地开发调试与 Playwright 交互回归详见 [apps/portbridge-web/README.md](apps/portbridge-web/README.md)。

### Python 模拟器与适配器回归

```bash
# Linux / macOS
PYTHONPATH=src python3 -m unittest discover -s tests -v
PYTHONPATH=src python3 -m usb_bridge
```

```powershell
# Windows PowerShell
$env:PYTHONPATH = "src"
python -m unittest discover -s tests -v
python -m usb_bridge
```

### 嵌入式 C99 SDK 与 Rust 控制面 Codec

```bash
# C99 状态机与跨语言 Protobuf fixture 测试
cmake -S sdk/embedded -B build/embedded
cmake --build build/embedded --config Release
ctest --test-dir build/embedded --output-on-failure -C Release

# Rust 控制面 Codec 测试
cargo test --manifest-path sdk/rust/control_plane_codec/Cargo.toml --all-targets
```

### 持续集成（CI）

[GitHub Actions](https://github.com/holdping/LendUSB/actions/workflows/ci.yml) 按[工作流配置](.github/workflows/ci.yml)检查依赖声明、签名工具、生成代码与两个平台矩阵。

- **桌面构建矩阵**：在 `windows-2025`、`ubuntu-24.04`、`ubuntu-24.04-arm` 与 `macos-15` 上运行前端测试、Rust 测试、Clippy 与发布构建，并在 Linux 上额外构建并模拟校验 `.deb` 包。
- **跨语言协议兼容矩阵**：在 `ubuntu-24.04`、`windows-2025` 与 `macos-15` 上验证 schema descriptor 一致性、Python / Rust / C99（含 `protobuf-c`）生成代码与手写 Codec 的字节级互通。

## 仓库结构

| 目录 | 职责 |
| :--- | :--- |
| [`relay/`](relay) | 独立 Rust 中继及 Docker Compose 部署文件 |
| [`apps/portbridge-web/`](apps/portbridge-web) | LendUSB 桌面应用（React 19 + TypeScript 前端与 Tauri 2 / Rust 常驻 Agent、加密隧道及用户态 SDK；保留原仓库目录名） |
| [`packaging/`](packaging) | Windows（Inno Setup 双版本安装包、防火墙隔离）与 Linux（`.deb`、systemd 套接字与 polkit 角色配置）打包脚本 |
| [`schemas/`](schemas) | 冻结的 Protobuf v3 控制面定义（`control-plane.proto`）与 descriptor 基线 |
| [`sdk/embedded/`](sdk/embedded) | 无堆内存 C99 嵌入式客户端状态机与 Protobuf wire codec |
| [`sdk/rust/control_plane_codec/`](sdk/rust/control_plane_codec) | Rust 标准库控制面 Protobuf codec crate |
| [`src/usb_bridge/`](src/usb_bridge) | Python P0 协议模拟器、租约状态机及 Linux / Windows USB/IP 命令适配与预检工具 |
| [`tests/`](tests) | Python 单元测试与跨语言共享 wire fixtures（`tests/fixtures/control_plane/`） |
| [`ci/`](ci) | Schema descriptor 差异校验与多语言生成代码兼容性探针 |
| [`docs/`](docs) | 架构设计、各版本桌面接口、安装集成、SDK、排障与验收文档 |

## 文档导航

[完整文档索引](docs/README.md)按使用场景归类。

| 场景 | 推荐文档 |
| --- | --- |
| 首次接入 | [双机快速开始](docs/ui/quickstart-flow.md) · [Windows 安装](docs/integration/windows-installer.md) · [Ubuntu 安装](docs/integration/linux-setup.md) |
| 常用操作 | [中继与邀请](docs/api/desktop-0.7.md) · [自动接入](docs/api/desktop-0.8.md) · [后台服务与 CLI](docs/api/desktop-0.9.md) |
| 开发集成 | [架构设计](docs/architecture/usb-bridge-design.md) · [协议规范](docs/api/control-plane-v0.md) · [Rust SDK](docs/sdk/desktop-usb-0.6.md) · [嵌入式 C99 SDK](docs/sdk/embedded-sdk-design.md) |
| 维护与验证 | [更新校验](docs/api/desktop-1.0.md) · [RC1 验收](docs/verification/desktop-1.0.md) · [服务排障](docs/troubleshooting/service-0.9.md) · [原生链路排查](docs/integration/linux-usbip.md) |

## 安全与使用边界

- **异地访问**只对外提供专用中继端口，桌面监听和原生 USB/IP 保留在本地受信网络。
- **谨慎操作关键设备**：请勿共享系统启动盘、正在写入数据的存储设备、唯一的键鼠或当前远程控制所依赖的网络设备；拔出或断开存储设备前务必先在接入端安全弹出。
- **手动共享的兼容性**取决于两端驱动。自动共享和自动接入只适用于可识别的部分串口和手柄。摄像头、声卡、蓝牙及复合设备需逐型号验证。
- **第三方组件**：Windows 标准版按需下载组件。离线版须随附同版本源码包并通过[商发检查](docs/verification/licenses.md)。Ubuntu 安装包随附 USB/IP 工具及对应源码。两端均提供离线许可声明。

## 参与贡献与安全反馈

- **参与贡献**：欢迎提交 Issue、实机硬件兼容性报告或 Pull Request，构建与提交流程请参阅 [CONTRIBUTING.md](CONTRIBUTING.md)。
- **安全边界与漏洞上报**：有关信任模型、端口隔离边界及安全问题反馈方式，请参阅 [SECURITY.md](SECURITY.md)。
- LendUSB 自研部分使用 [MIT License](LICENSE)，允许商用。再分发时须保留版权和许可声明。在应用中打开「关于 → 开源许可证」可离线阅读条款。切换到「第三方组件」可按名称或许可搜索并复制源码地址。再分发请保留 [第三方声明](THIRD_PARTY_LICENSES.md)，并按[发布检查](docs/verification/licenses.md)核对随包材料。
