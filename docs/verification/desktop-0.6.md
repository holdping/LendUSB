---
title: LendUSB 0.6.0 桌面验收记录
tags: [LendUSB, Linux, USB-IP, Windows, macOS, CI]
project: LendUSB
category: verification
created: 2026-12-25
updated: 2026-12-26
source_repo: USB-IP
---

# LendUSB 0.6.0 桌面验收记录

> [!NOTE]
> **品牌更名与产物命名边界**：本项目已统一对外命名为 **LendUSB**（原名 PortBridge / USB Bridge），应用版本保持 `0.6.0`。在线标准版与 Linux 安装文件名为 Windows `LendUSB-Setup-x64.exe`（版本副本 `LendUSB-Setup-0.6.0-x64.exe`、`LendUSB-MIT.txt`）及 Linux `LendUSB-Setup-0.6.0-2-amd64.run` / `lendusb_0.6.0-2_amd64.deb`（arm64 同规则），内部兼容标识（如 `portbridge.exe`、DEB 内部包名 `portbridge`、systemd 单元及 `/usr/lib/portbridge/`）保持不变。下方保留更名前各阶段历史构建事实与旧 SHA-256 备查，均属历史产物，不作为更名后新产物的校验值。

## 2026-12-26 Windows 双版本本地验收

本轮复用了同一份重新编译的 Windows x64 应用。两版均保留原升级身份，外层 EXE 尚未签名。下列值只识别这一次本地构建，不能作为发布许可。

| 产物 | 字节 | SHA-256 |
| --- | ---: | --- |
| `LendUSB-Setup-0.6.0-x64.exe` | 5908638 | `dc489586c987c6517d5ed8bdc1bde85ca4988eebf23b65e57d1d0767181634ff` |
| `LendUSB-Setup-0.6.0-x64-Offline.exe` | 331708546 | `8c56145c71c41cd85a573454d7d84e70117f88aaad1a2d7a5e73c152cb5c7c83` |
| `LendUSB-0.6.0-x64-Offline-Sources.zip` | 555359700 | `2cb238aa27275082d648fdb6ca4741f50080fdf9f43868cf8a5eb539a3fc8dc7` |

- [构建与预检](../integration/windows-installer.md)中，两版各通过四种手选角色和带空格的中文目录预检。未触发安装程序或下载，受检文件、服务登记与防火墙快照一致。本机已有旧版安装记录，未触发首次安装默认选择分支。
- 标准版只记录三个上游摘要。离线版逐项提取并校验两套驱动安装器与 WebView2 x64 独立安装器。另对 EXE 中连续存储的三个原件逐字节计算 SHA-256，均命中对应清单，未命中联网引导程序。
- 配套归档和内嵌声明比对通过。未提供私有商发记录时，`Verify.ps1 -Edition Offline -ForDistribution` 返回 1。尚未核实微软再分发资格、实际静态依赖及完整源码交付，也未在全新断网机运行驱动安装。见[商发检查](licenses.md)。
- 此次只重打 Windows 包。历史 Linux 摘要与当时的共用声明仍列在下方，离线 Windows 声明另有源码包摘要和依赖条款。

## 历史分发整改验证

以下哈希仅对应 2026-12-25 本地复测的构建。重新编译或签名后，请重新生成摘要。旧版同名安装器可能仍内含驱动，不能只凭文件名选包。

| 本地文件 | SHA-256 |
| --- | --- |
| `LendUSB-Setup-0.6.0-x64.exe` | `2e1ba720d6e15b7a062d7543903ca1ad54bbc65f468c12d37915e1ff6682dc17` |
| `LendUSB-0.6.0-portable-x64.zip` | `15ebadd1102d12b004f837cf4b5b0d2aa6dd8b9e1a6fd6caccd81d85f12cd418` |
| `LendUSB-0.6.0-MPL-sources.zip` | `9863e0c00c054a686748c016659e69ea69f1230fbd678573b9729f182e8b8629` |
| `LendUSB-Setup-0.6.0-2-amd64.run` | `26b09aaa2183a8f0cd6c0a8d696ab470d3446de9c277fa89435a289cd8771917` |
| `lendusb_0.6.0-2_amd64.deb` | `d031843ea850e88a9f4a3960852d01334282ef4905e40c2e2f36dec3542bac0d` |
| 两平台共用的 `NOTICES.txt` | `9679e4a54c4cbd44cbab6a35e261d2ab106d8330fffc76e0bee22386ab3b41e9` |

- **本地交付目录** 位于 `build/distribution/LendUSB-0.6.0/`。本轮单独整理的便携 ZIP 包含应用和两份声明。MPL 源码 ZIP 包含四个按 Cargo.lock 校验的原始 crate 及许可全文。目录内的 `SHA256SUMS` 还覆盖项目许可和共用声明。常规打包脚本只生成各平台的安装文件。
- **Windows x64** 已验证原厂文件签名、四种选择和自定义目录的离线预检。另在独立 Inno 探针中使用相同下载函数，实测三项原厂下载及哈希校验成功，未启动上游安装器。外层 EXE 未签名。
- **Ubuntu 24.04 amd64** 在 WSL 中通过 15 项测试、打包自检和升级模拟。随包源码含 `Linux-syscall-note`。从 DEB 取出的源码可编译出 `usbip`、`usbipd`，版本均为 `usbip-utils 2.0`。未验证逐字节重现。
- **声明与界面** 许可清单含 280 个组件和 185 份去重文本。12 项许可检查、131 项前端单测和 7 组受控 IPC 场景通过。真实驱动安装、硬件接入、ARM64 构建及远程 CI 不在这次复测内。复查方法见[分发检查](licenses.md)。

## 更名与升级验证

应用版本保持 0.6.0。Windows 沿用安装器 AppId 和原安装位置，首次安装默认使用 `LendUSB` 目录。Linux 的桌面菜单显示 LendUSB，命令和包名仍为 `portbridge`。设备身份目录、配对协议、SDK 接口和防火墙规则标识保持不变。

| 检查 | 更名验证结果 |
|---|---|
| 桌面与文档 | 前端 131 项测试和 7 组受控 IPC 场景通过。中英文首页使用相同的四张模拟界面截图。 |
| Windows x64 | 发布程序的产品名和文件描述均为 LendUSB。安装前只读检查覆盖四种角色组合、中文和空格路径、旧快捷方式归属判断。 |
| Ubuntu 24.04 amd64（WSL） | APT 隔离模拟确认 `portbridge` 从 `0.6.0-1` 升至 `0.6.0-2`。启动项回归验证原条目可识别和关闭，新条目显示 LendUSB，自定义命令保持不变。 |
| 接口兼容 | 诊断文件使用 `LendUSB-diagnostics-` 前缀，客户端可识别新旧权限提示。Protobuf 描述符与冻结基线一致。 |

更名检查可在仓库根目录执行 `python -m unittest discover -s tests -p test_branding.py`。原生回归使用 `cargo test --locked --all-targets --manifest-path apps/portbridge-web/src-tauri/Cargo.toml`。上述检查仅覆盖更名时的构建，未执行真实覆盖安装或双机硬件复测。分发包内容变更后须重新执行打包和安装器自检。

## 历史记录：MIT 重打包结果（更名前旧名构建）

本轮集成 MIT 许可声明、离线第三方清单与源码归档审计（详见[许可证清单与源码交付检查](licenses.md)）后重新打包并复测。以下摘要对应更名前（原名 PortBridge）的 MIT 重打包构建，取代下方更早修订版与首版联调中的同名旧哈希。

- **本轮已通过**：前端 131 项单测、7 组受控无头回归、Linux 15 项驱动与安装器单测、Windows 只读安装自检、Ubuntu 打包与升级模拟校验，以及 Windows / Ubuntu 两端 `NOTICES.txt` 一致性核对。
- **未覆盖边界**：未运行远程 GitHub Actions，未在独立目标机实装程序或接入物理 USB 设备；Windows 外层安装器仍未签名。

| 历史产物（更名前 MIT 重打包，旧值） | SHA-256 |
| --- | --- |
| `build/windows/PortBridge-Setup-x64.exe` | `7d3aac99c94b093f76886c4f1b1819b366f927f1c8cf83b7ffe8014d6957f369` |
| `build/linux/PortBridge-Setup-0.6.0-1-amd64.run` | `fa08419f2a87d8a74b43fc86a101d23e63ac1d60ff8dbccc8eba858b22f307cb` |
| `build/linux/portbridge_0.6.0-1_amd64.deb` | `b503bcb307d2001e1fd77af637f080db1a09478d6a2781b724b53200265f6df5` |

## 历史记录：Linux 安装修订版 0.6.0-1（重打包前旧值）

见[安装步骤与角色参数](../integration/linux-setup.md)。桌面程序仍为 0.6.0，DEB 修订号升级到 1。原始 0.6.0 安装包仅作为升级测试基线。

- Ubuntu 24.04.4 x86_64 下完成构建。打包的 usbip、usbipd 均来自 Ubuntu linux-tools-6.8.0-155，版本 6.8.0-155.155。对应源码摘取自同版 linux-source-6.8.0。已验证两份输入包的 APT SHA-256、ELF 类型、动态依赖、私有路径与工具运行输出。
- APT 分别模拟新装、旧版未配置和已装旧版升级。三项均计划配置 0.6.0-1，未要求系统安装 usbip 或 linux-tools，未移除软件。另在隔离用户和挂载命名空间的临时根目录中，用 dpkg 先后解包旧版及修订版，确认实际覆盖成功，并从驱动代理验证的私有目录运行两个工具。
- 校验脚本核对单文件安装器内的 DEB 与发布的独立 DEB 逐字节一致，并核对脚本源码、systemd 单元和常驻 Agent。实际桌面系统授权、系统服务启用和真实设备接入仍需目标机验证。
- 15 项驱动与安装器测试通过。隔离根目录测试使用包内实际安装入口和角色配置程序，模拟授权后的 UID、APT、systemctl 与 modprobe，依次选择双角色、仅共享、仅接入、仅安装应用。前三次写入预期的角色，最后一次保留原有接入角色。损坏的内嵌 DEB 被拒绝。

| 历史 Ubuntu 24.04 x64 文件（旧值，非当前） | 历史 SHA-256（已由上方 MIT 重打包取代） |
|---|---|
| `PortBridge-Setup-0.6.0-1-amd64.run` | `bcaee8599a37f853767460ef1b4ac8a9fe2e02dfe9877c416a8a812645e60052` |
| `portbridge_0.6.0-1_amd64.deb` | `e3d96c03041fe914fe84de45f0635c99906eb9fbfdb2ca7297e8c42b5c7c4d19` |

## 历史记录：首版联调基线（旧值，非当前）

基线 `cdccfac`，本地 Windows x64 与 WSL Ubuntu 24.04.4 x86_64，镜像网络。版本标记为联调版。两端实测使用独立测试进程与内存证书，USB 设备由受控程序模拟，未改动在用的 Windows 程序、驱动或防火墙。

## 已执行

| 范围 | 本地结果 | 覆盖边界 |
|---|---|---|
| Windows Rust | 77 项通过 | 69 个库测试及 8 个集成测试，Clippy 严格检查和发布构建通过 |
| Ubuntu Rust | 73 项通过 | 65 个库测试及 8 个集成测试，Clippy 严格检查和发布构建通过 |
| 跨系统互通 | 两种方向均通过 | Windows 主机和 Linux 主机分别监听临时环回端口，对端配对、加密枚举、导入、读取 18 字节设备描述符并关闭 |
| Ubuntu 工具 | 真实工具请求匹配 | 发行版 linux-tools 的 usbip 向测试监听器发送的 40 字节 IMPORT 完整匹配，测试监听器拒绝实际挂载 |
| Python | 51 项通过 | 仓库模拟器、适配器等原有回归 |
| Linux 服务 | 7 项通过 | 对端 UID、参数、IMPORT、端口归属、隔离、IPv6 缺失、接入异步枚举 |
| 前端 | 19 个文件共 131 项通过 | 类型检查、生产构建、7 组受控无头流程通过 |
| UI 与 UX | 二次复核通过 | Linux 角色勾选与移除提示、端口 0、旧版刷新、macOS SDK、Windows、900×620、390×844 和深色 |
| Windows 安装 | 通过离线打包及安装决策检查 | 四种角色组合、内嵌材料摘要、空格与中文路径、无系统改动。未实际安装 |
| Ubuntu 安装 | 通过构建和校验 | apt 模拟安装、systemd 单元、文件权限、脚本语法、依赖、解包运行常驻 Agent、导出平台与校验值。未在系统启用角色 |

同一主机的 Windows 0.5.0 正占用 TCP 43241，WSL 的解包实例正确报告 `listening=false`。使用 `unshare --user --map-current-user --net` 在独立网络命名空间内以同一普通账号再次启动包内常驻 Agent，实测默认端口 `listening=true`。跨系统互通另用临时端口，默认端口的跨机可达性仍需实测。

## 再现

前端在 `apps/portbridge-web` 运行 `npm ci`、`npm test`、`npm run typecheck`、`npm run build`。已提供 Playwright 和 Chromium 时运行 `node tests/desktop-live.cjs`。从 `src-tauri` 运行以下检查。

```bash
cargo fmt --check
cargo test --all-targets
cargo clippy --all-targets -- -D warnings
cargo build --release --features tauri/custom-protocol
```

从仓库根目录执行对应平台的打包命令。Windows 离线开关要求已缓存锁定材料。

```powershell
powershell.exe -NoProfile -File packaging/windows/Build.ps1 -Offline
powershell.exe -NoProfile -File packaging/windows/Verify.ps1
```

```bash
bash packaging/linux/build.sh
bash packaging/linux/verify.sh
apt-get -s --no-remove --fix-broken --no-install-recommends install ./build/linux/lendusb_0.6.0-2_amd64.deb
```

跨系统测试先在两端编译 `cargo test --lib desktop_interop --no-run`。使用可互通的镜像环回网络，在其中一端设置环境变量 `PORTBRIDGE_TEST_ROLE=host`，运行 `cargo test --lib desktop_interop -- --nocapture`。另一端在 30 秒内设置 `PORTBRIDGE_TEST_ROLE=client:端口号`，端口值来自首个进程的 `PB_TEST_READY`，执行相同命令。两端都应返回 0。互换角色再测，结束后删除该环境变量。测试身份与虚拟设备只存在于测试二进制中。

## 历史首版联调包校验（旧值，非当前）

| 首版联调文件（非当前构建） | 历史 SHA-256 |
|---|---|
| Windows 安装包 `PortBridge-Setup-0.6.0-x64.exe` | `f68330d9aa6ad41c61300578e6a9a878fb605a30a3e20f22dfcd89406fddc752` |
| 仅应用 `PortBridge-0.6.0-x64.exe` | `f374182e896d986714d212caec4b91171dc201b70d79b23013e705c7fac3f250` |
| Ubuntu 包 `portbridge_0.6.0_amd64.deb` | `271274bf601afdb89a73cb1b993ce87aba9d968f83ca06ef343bf5a67f964c35` |

以上为更名前与 MIT 重打包前的首版联调记录（Windows 安装包未签名），当前更名后的 LendUSB 产物名请见顶部说明。

## 实机放行条件

使用[联调指南](../integration/linux-desktop-0.6.md)，分别记录 Windows 共享给 Ubuntu、Ubuntu 共享给 Windows、Ubuntu 共享给 Ubuntu 的结果。每组保留系统版本、架构、驱动版本、设备型号、时间、实际读写结果与释放后状态。首轮用闲置 CDC ACM 设备，不在生产磁盘或唯一键鼠上测试。

- [ ] 两台独立电脑安装后，普通用户可选角色，取消授权不改变原角色，重新登录及再次启动可唤醒托盘。
- [ ] 默认端口 43241 可用，局域网内无原生 3240 暴露。旧 Linux 警示有效，未配对被拒绝，配对后查找免批准。
- [ ] 仅本次批准可接入指定设备，第二台接入端不能同时占用。真实驱动完成枚举并读写，端口 0 可断开。
- [ ] 允许长期授权和收藏后，网络中断按设置恢复。主动断开、撤销授权、同一接口换设备后不得自动接入。
- [ ] 对同一设备与负载分别记录往返时延、吞吐、CPU、内存和掉线情况。模拟流量结果不能替代真实 USB 性能。
- [ ] 断开、停止共享、退出托盘、卸载，确认原有驱动、用户配置与其他 USB 服务不受影响。

CI 已新增 Windows、Ubuntu x64 / ARM64 与 macOS 15 Apple Silicon 桌面构建检查。本轮未推送或运行 GitHub Actions，未生成 macOS 应用包或验证 Apple Silicon 真机。Ubuntu 22.04 与 Debian 12 / 13 未纳入本次本地验收，旧系统需独立构建与依赖验证。
