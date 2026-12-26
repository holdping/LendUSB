<div align="center">
  <img src="apps/portbridge-web/src-tauri/icons/128x128.png" alt="LendUSB Logo" width="88" height="88" />
  <h1>LendUSB</h1>
  <p>
    <strong>设备不用拔，换台电脑接着用。</strong><br />
    在局域网中直接连接，或通过自建中继借用异地 USB 设备。
  </p>
  <p>
    <img src="https://img.shields.io/badge/version-1.0.0--rc.1-2563eb?style=flat-square" alt="Version 1.0.0-rc.1" />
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

**LendUSB**（原名 **PortBridge / USB Bridge**）是一套支持局域网直连与自建中继的跨平台加密 USB 共享桌面应用、控制面协议栈与多语言 SDK。

原生 USB/IP 协议默认通过明文 TCP 3240 暴露设备，缺少主机身份校验、设备级授权与端口隔离。LendUSB 在原生 USB/IP 驱动生态之上构建了**常驻安全 Agent、显式设备配对与审批流、TLS 1.3 加密隧道、用户态 Rust USB SDK 以及跨语言冻结控制面协议栈**，让你能够在两台局域网电脑之间更安全、可控地借用调试串口、开发板、手柄、打印机等 USB 设备。

> [!NOTE]
> **LendUSB 1.0.0-rc.1 仅供本地验收。** 「关于」页会分别核对本机下载目录内正式版的文件摘要与发布签名。本轮使用临时密钥验证流程，候选包未使用正式代码签名证书，未内置正式发布公钥。参阅[验签说明](docs/api/desktop-1.0.md)、[实测范围](docs/verification/desktop-1.0.md)与[可选后台服务部署](docs/api/desktop-0.9.md)。

## 界面预览

以下截图使用模拟设备和连接数据展示 LendUSB 0.6.0。

<table>
  <tr>
    <td width="50%">
      <img src="docs/assets/screenshots/portbridge-discovery.png" alt="跨平台局域网发现" />
      <p align="center"><sub><strong>跨平台局域网发现（v0.6.0）</strong>：自动识别 Windows / Linux / ARM / macOS 与旧版兼容警示</sub></p>
    </td>
    <td width="50%">
      <img src="docs/assets/screenshots/portbridge-security.png" alt="安全管理与设备审批" />
      <p align="center"><sub><strong>安全管理与设备审批</strong>：6 位临时配对码、按设备审批（仅本次 / 始终允许）与信任列表</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/assets/screenshots/portbridge-connected.png" alt="已接入设备与传输监控" />
      <p align="center"><sub><strong>已接入设备与传输监控</strong>：实时上/下行速率、TLS 加密状态、TCP RTT 与跨重启收藏</sub></p>
    </td>
    <td width="50%">
      <img src="docs/assets/screenshots/portbridge-status-dark.png" alt="深色模式与 Linux 角色配置" />
      <p align="center"><sub><strong>深色模式与运行状态（v0.6.0）</strong>：一键环境诊断、Linux polkit 角色配置与脱敏报告导出</sub></p>
    </td>
  </tr>
</table>

## 核心特性

- **异地电脑接入**。在双方的「安全管理 → 设置」配置同一中继地址与访问密钥。共享端生成 120 秒内有效的单次邀请，接入端粘贴邀请后从「我的电脑」查找设备。接入仍需按设备授权。应用优先尝试直连，可查看实际路径和 USB 请求延迟。参阅[部署和使用指南](docs/api/desktop-0.7.md)。

- **零明文暴露的安全共享**
  - 局域网使用 SPAKE2 配对码完成首次配对，随后使用自签证书进行双向认证与 TLS 1.3 加密转发（TCP `43241`），不对外开放原生明文 TCP `3240`。
  - 配对后仅允许查找设备列表，真正接入必须经共享端逐台审批，支持「仅本次」与「始终允许」以及倒计时续接。
  - Linux 共享端每次导入在独立网络命名空间与私有 `usbipd` 中执行；Windows 共享端通过安装器自动配置外部 TCP `3240` 防火墙隔离。
- **开箱即用的桌面体验（LendUSB）**
  - 支持局域网自动发现（UDP `43240`）与私网 IPv4 直连，自动识别对端平台、架构与版本兼容性。
  - 支持设备跨重启收藏、系统托盘快捷操作、实时传输速率/累计流量/RTT 监控、主动断开后同页快速重连。
  - 支持可控的断网自动恢复（默认关闭，仅在两端均支持、设备处于「始终允许」且用户显式开启时生效）与一键脱敏诊断报告导出（`LendUSB-diagnostics-*.json`）。
- **双接入路径：透明虚拟驱动 + 用户态 SDK**
  - **透明模式（Windows / Linux）**：复用 `usbipd-win`、`usbip-win2` 与 Linux 内核 `usbip-host` / `vhci-hcd`，接入端操作系统直接加载原生设备驱动。
  - **用户态 SDK 模式（Rust，含 macOS 规划）**：通过 `portbridge_lib::sdk` 免虚拟驱动直接发送控制、批量与中断传输请求，适用于无虚拟总线驱动环境或专用业务程序集成。
- **冻结协议与多语言参考实现**
  - 冻结的 `schemas/control-plane.proto` 控制面协议，配套 Python、C99（无堆内存/非阻塞嵌入式 SDK）与 Rust 零依赖参考 Codec，并由共享 wire fixtures 与跨平台 CI 保障字节级一致。

## 平台支持与当前状态

| 平台 | 共享端（Host） | 接入端（Client） | 交付形态 | 当前验证状态 | 说明 |
| :--- | :---: | :---: | :--- | :--- | :--- |
| **Windows x64** (`10.0.18362+`) | 透明模式（`usbipd-win`） | 透明模式（`usbip-win2`） | 在线标准版 / 离线完整版（验收）/ 免安装版 | 0.5.0 已完成双机实机验收；0.6.0 模拟互通已通过 | 两版均校验原厂组件，支持端口隔离和中文路径 |
| **Ubuntu 24.04** (`amd64` / `arm64`) | 透明模式（`usbip-host`） | 透明模式（`vhci-hcd`） | `.deb` 包 / 单文件安装器 | 0.6.0 构建、包校验、隔离服务与模拟互通已通过；物理 USB 待实机验收 | 通过 `polkit` 按需配置角色，独立网络命名空间隔离 |
| **macOS** (`Apple Silicon`) | 暂不支持 | 用户态 Rust SDK（开发者预览） | 源码构建 | 已纳入 `macos-15` CI 矩阵；真机硬件待验收 | 桌面端可发现、配对与枚举；不提供透明虚拟挂载 |
| **嵌入式 / 协议栈** | — | C99 状态机 / 多语言 Codec | CMake / Cargo / Python 包 | `ubuntu` / `windows` / `macos` 三端 CI 持续验证 | 无堆内存、调用方持有缓冲区、共享 Protobuf wire fixtures |

## 系统架构

```mermaid
flowchart LR
    subgraph Host["共享端（Host 电脑）"]
        HUI["LendUSB 桌面端"]
        HAgent["常驻安全 Agent<br/>配对 / 审批 / 租约"]
        HIso["隔离导入服务<br/>Windows 防火墙隔离 / Linux 独立 netns"]
        HDrv["原生 Host 驱动<br/>usbipd-win / usbip-host"]
        HDev["物理 USB 设备"]
        HUI -->|"本地 IPC"| HAgent
        HAgent -->|"核验设备后转发"| HIso
        HIso --> HDrv
        HDrv --> HDev
    end

    subgraph LAN["可信局域网 / 私有网络"]
        Disc["UDP 43240<br/>PB-LAN3 局域网发现"]
        Tls["TCP 43241<br/>SPAKE2 配对 + 双向 TLS 1.3"]
    end

    subgraph Client["接入端（Client 电脑）"]
        CUI["LendUSB 桌面端"]
        CAgent["常驻安全 Agent<br/>收藏 / 监控 / 断网恢复"]
        CDrv["透明模式<br/>usbip-win2 / vhci-hcd"]
        CSdk["用户态 Rust SDK<br/>portbridge_lib::sdk"]
        CApp["系统应用 / 串口工具 / 业务程序"]
        CUI -->|"本地 IPC"| CAgent
        CAgent -->|"环回代理"| CDrv
        CDrv --> CApp
        CSdk --> CApp
    end

    HAgent <--> Disc
    Disc <--> CAgent
    HAgent <--> Tls
    Tls <--> CAgent
    Tls <-->|"免驱动直连"| CSdk
```

- **端口与信任边界**：UDP `43240` 仅用于私网直连子网发现，发现结果不作为信任依据；所有配对、枚举、审批与 USB 数据转发均通过 TCP `43241` 的双向认证 TLS 隧道完成。
- **最小权限原则**：桌面界面不直接调用外部驱动命令，所有硬件操作由常驻 Agent 校验身份、端口归属与用户显式确认后执行。

## 快速开始

### 1. 安装桌面应用

#### Windows x64

在两台 Windows 电脑上以管理员身份运行安装器，按本机用途选择角色。两版沿用相同的升级和卸载记录。

- **在线标准版** `LendUSB-Setup-1.0.0-rc.1-x64.exe`（同内容入口 `LendUSB-Setup-x64.exe`）按需联网获取原厂组件。
- **离线完整版** `LendUSB-Setup-1.0.0-rc.1-x64-Offline.exe` 内置两端驱动安装程序与 WebView2 x64 完整运行时。目前仅供本地验收，授权和断网实装尚待核实。

- 共享端自动安装 `usbipd-win` 并配置外部 TCP `3240` 端口隔离。
- 接入端自动安装 `usbip-win2` 虚拟 USB 驱动及运行库。
- 详细安装与升级说明参阅 [Windows 安装包](docs/integration/windows-installer.md) 与 [安全安装与端口隔离](docs/integration/windows-secure-install.md)。

> [!IMPORTANT]
> 升级已有 Windows 版本（含旧名 PortBridge）前，请先断开连接、停止共享并右键系统托盘选择「退出 LendUSB」（旧版为「退出 PortBridge」）。 Windows 服务仅支持默认安装目录，启用后须重新配对。已启用该服务的电脑请在安装目录用管理员终端执行 `.\lendusb.exe service remove`，升级后再重新启用。

#### Ubuntu 24.04（amd64 / arm64）

下载单文件安装器，先释放设备并退出旧版托盘。在下载目录用普通账号运行以下命令（arm64 替换为 `LendUSB-Setup-1.0.0~rc.1-2-arm64.run`），授权一次即可安装并配置共享和接入角色。旧版因缺少 USB/IP 工具而安装失败时也可直接运行。

```bash
python3 -I ./LendUSB-Setup-1.0.0~rc.1-2-amd64.run --role both
```

安装器已包含 USB/IP 工具。若缺少匹配的内核模块或桌面运行库，需要联网补齐。单独使用 DEB（`lendusb_1.0.0~rc.1-2_amd64.deb` / `lendusb_1.0.0~rc.1-2_arm64.deb`）时请在应用内配置角色。完整步骤参阅 [Ubuntu 桌面联调指南](docs/integration/linux-desktop-0.6.md) 与 [Ubuntu 一键安装与修复](docs/integration/linux-setup.md)。

### 2. 双机配对与共享（4 步完成）

1. **共享端开启共享**：在「共享本机设备」中选中闲置测试设备（建议先用 USB 串口开发板或手柄），核对型号与接口后点击「开始共享」。
2. **接入端发起配对**：在「接入远程设备」选择发现的主机或输入对方私网 IPv4，发起配对并在 2 分钟内输入共享端「安全管理」显示的 6 位配对码。
3. **申请并批准接入**：配对后点击查找设备，选中目标设备点击「接入」；共享端在「安全管理」核对电脑与设备后选择「仅本次」或「始终允许」。
4. **验证与安全释放**：在「已接入设备」确认虚拟端口与系统设备可用；使用完毕后先关闭占用软件，再依次点击接入端「断开连接」与共享端「停止共享」。

要预先授权，请在共享端打开「安全管理 → 可信电脑」，在「已信任电脑」中核对电脑指纹和设备接口，将「每次询问」改为「始终允许」。此设置只对选中的电脑和设备生效。

更完整的操作细节、断网恢复规则与设备类别注意事项见 [双机快速开始与安全释放](docs/ui/quickstart-flow.md)。

### 3. 原生命令行联调与预检（可选）

如果仅需排查原生 Linux / Windows USB/IP 链路，可直接运行仓库提供的 Python 预检工具与命令适配层：

```bash
# Linux 共享端预检
PYTHONPATH=src python3 -m usb_bridge.linux_usbip_preflight --role host --peer <CLIENT_IP>

# Linux 接入端预检
PYTHONPATH=src python3 -m usb_bridge.linux_usbip_preflight --role client --peer <HOST_IP>
```

相关联调文档：[Linux 原生 USB/IP 联调](docs/integration/linux-usbip.md) · [Windows Host + WSL Client](docs/integration/windows-usbip.md) · [Windows 到 Windows 原生 USB/IP](docs/integration/windows-windows-usbip.md)

## SDK 与跨语言协议栈

### 用户态 Rust USB SDK（开发者预览）

通过桌面库 `portbridge_lib::sdk`，应用可在不安装虚拟 USB 驱动的环境中直接枚举并访问已授权的远程 USB 设备（支持标准描述符读取及 Control / Bulk / Interrupt 传输；暂不支持等时传输与透明串口挂载）：

```bash
cd apps/portbridge-web/src-tauri

# 示例地址请替换为已配对主机的私网地址。
# 1. 列出该主机的共享设备
cargo run --example usb_descriptor -- 192.168.88.21

# 2. 申请设备权限并读取 18 字节标准设备描述符
cargo run --example usb_descriptor -- 192.168.88.21 <设备ID>
```

> 运行前请先用桌面端完成双机配对，并退出接入端托盘以释放当前用户的身份锁。完整 API 与错误码见 [用户态 Rust USB SDK 文档](docs/sdk/desktop-usb-0.6.md)。

### 冻结控制面协议与参考实现

仓库提供冻结的 Protobuf v3 控制面定义与三语言零外部生成器依赖的参考 Codec：

| 组件 | 路径 | 特性说明 | 对应文档 |
| :--- | :--- | :--- | :--- |
| **控制面 Schema** | [`schemas/control-plane.proto`](schemas/control-plane.proto) | 冻结字段号、枚举与 wire 约束，附带 descriptor 基线 | [Schema 说明](schemas/README.md) · [协议规范](docs/api/control-plane-v0.md) |
| **Python P0 模拟器** | [`src/usb_bridge/`](src/usb_bridge) | 24 字节 envelope、租约状态机、USB/IP wire codec 与内存模拟器 | [Codec 接口](docs/api/control-plane-codec.md) |
| **嵌入式 C99 SDK** | [`sdk/embedded/`](sdk/embedded) | 无动态内存、无线程依赖、调用方持有缓冲区的非阻塞状态机 | [嵌入式 SDK README](sdk/embedded/README.md) · [设计文档](docs/sdk/embedded-sdk-design.md) |
| **Rust 控制面 Codec** | [`sdk/rust/control_plane_codec/`](sdk/rust/control_plane_codec) | 仅依赖标准库，完整覆盖全部消息与 canonical 编码 | [Rust Codec README](sdk/rust/control_plane_codec/README.md) |

> [!CAUTION]
> **Payload 边界说明**：P0 Python 模拟器默认使用 JSON 诊断 payload，嵌入式 C SDK 默认使用固定二进制 profile，生产控制面应在握手协商后使用 Protobuf profile。严禁在同一连接中混用不同编码 profile。

## 从源码构建与验证

### 环境要求

- **桌面应用**：Node.js 24+、Rust 1.77+（含 `clippy` 与 `rustfmt`）；Windows 另需 Visual Studio C++ 生成工具与 WebView2；Ubuntu 另需 `libwebkit2gtk-4.1-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`libssl-dev`、`build-essential`、`pkg-config`。
- **协议与嵌入式组件**：Python 3.11+、CMake 与 C99 编译器（GCC / Clang / MSVC）。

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
cargo test --manifest-path src-tauri/Cargo.toml --all-targets
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
npm run tauri:build -- --no-bundle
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

GitHub Actions 工作流位于 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)，包含两组矩阵：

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

完整索引请访问 [**docs/README.md**](docs/README.md)，以下为常用入口：

| 类别 | 推荐文档 |
| :--- | :--- |
| **安装与上手** | [双机快速开始](docs/ui/quickstart-flow.md) · [Windows 安装包](docs/integration/windows-installer.md) · [Ubuntu 0.6 桌面联调](docs/integration/linux-desktop-0.6.md) · [Ubuntu 一键安装](docs/integration/linux-setup.md) |
| **架构与协议** | [跨平台架构设计](docs/architecture/usb-bridge-design.md) · [实施路线](docs/architecture/implementation-roadmap.md) · [控制面协议 v1](docs/api/control-plane-v0.md) · [Protobuf Codec 接口](docs/api/control-plane-codec.md) |
| **桌面 API 与 SDK** | [桌面接口 0.6](docs/api/desktop-0.6.md) · [桌面接口 0.5](docs/api/desktop-0.5.md) · [安全共享边界 0.4](docs/api/desktop-0.4.md) · [本地 Agent 契约](docs/api/desktop-agent.md) · [用户态 Rust USB SDK](docs/sdk/desktop-usb-0.6.md) · [嵌入式 C99 SDK](docs/sdk/embedded-sdk-design.md) |
| **验证与排障** | [0.6.0 桌面验收记录](docs/verification/desktop-0.6.md) · [0.5.0 Windows 双机验收](docs/verification/windows-0.5.md) · [Linux 0.6 排障](docs/troubleshooting/desktop-linux-0.6.md) · [从源码构建桌面版](apps/portbridge-web/README.md) |

## 安全与使用边界

- **异地访问**只对外提供专用中继端口，桌面监听和原生 USB/IP 保留在本地受信网络。
- **谨慎操作关键设备**：请勿共享系统启动盘、正在写入数据的存储设备、唯一的键鼠或当前远程控制所依赖的网络设备；拔出或断开存储设备前务必先在接入端安全弹出。
- **不按设备类型强行限制，但依赖驱动兼容性**：LendUSB（自原 PortBridge 0.1.2 起）不对 USB 类别或型号做白名单拦截，实际可用性取决于两端 USB/IP 驱动与接入端系统驱动（摄像头、声卡、蓝牙及复合设备需逐型号验证）。
- **第三方组件**：Windows 标准版按需下载组件。离线版须随附同版本源码包并通过[商发检查](docs/verification/licenses.md)。Ubuntu 安装包随附 USB/IP 工具及对应源码。两端均提供离线许可声明。

## 参与贡献与安全反馈

- **参与贡献**：欢迎提交 Issue、实机硬件兼容性报告或 Pull Request，构建与提交流程请参阅 [CONTRIBUTING.md](CONTRIBUTING.md)。
- **安全边界与漏洞上报**：有关信任模型、端口隔离边界及安全问题反馈方式，请参阅 [SECURITY.md](SECURITY.md)。
- LendUSB 自研部分使用 [MIT License](LICENSE)，允许商用。再分发时须保留版权和许可声明。在应用中打开「关于 → 开源许可证」可离线阅读条款。切换到「第三方组件」可按名称或许可搜索并复制源码地址。再分发请保留 [第三方声明](THIRD_PARTY_LICENSES.md)，并按[发布检查](docs/verification/licenses.md)核对随包材料。
