# USB Bridge

## PortBridge 桌面应用

PortBridge 0.5.0 Windows 联调版支持[跨重启收藏、托盘操作、传输监控、断网恢复与脱敏诊断](docs/api/desktop-0.5.md)。自动恢复默认关闭，需两端均升级、原设备仍获「始终允许」且本机显式开启。见[双机验收与实测范围](docs/verification/windows-0.5.md)。应用支持电脑配对、按设备授权、双向认证和加密传输。配对后可直接查找设备，点击接入才申请授权。主动断开后，可在「已接入设备」页[重新接入原设备](docs/ui/quickstart-flow.md#连接与释放)。共享端的「安全管理」会分别显示配对和接入审批的剩余时间。两端都使用 0.4.1 或更新版本时，共享端同意即可继续本次接入。共享端需要运行[带端口隔离的安装器](docs/integration/windows-secure-install.md)。原有设备绑定不会自动撤销，升级前请先断开旧连接，停止共享并退出托盘。详见[安全共享接口和边界](docs/api/desktop-0.4.md)。

Windows x64 可以用[驱动集成安装包](docs/integration/windows-installer.md)在两台电脑上安装桌面版及对应驱动。两端均使用 0.1.2 或更新版本时，PortBridge 不按型号或 USB 类别限制共享和接入。请在可信网络内[逐台选择并确认](docs/ui/quickstart-flow.md)。实际可用性取决于两端的 USB/IP 驱动和接入端的设备驱动。

- [双机快速开始与安全释放](docs/ui/quickstart-flow.md)
- [从源码构建桌面版](apps/portbridge-web/README.md)
- [本地 Agent 接口与只读检查](docs/api/desktop-agent.md)

### Ubuntu 24.04（amd64）

下载单文件安装器，先释放设备并退出旧版托盘。在下载目录用普通账号运行以下命令，授权一次即可安装并配置共享和接入角色。旧版因缺少 USB/IP 工具而安装失败时也可直接运行。

```bash
python3 -I ./PortBridge-Setup-0.6.0-1-amd64.run --role both
```

安装器已包含 USB/IP 工具。若缺少匹配的内核模块或桌面运行库，需要联网补齐。单独使用 DEB 时请在应用内配置角色。完整步骤参阅 [Ubuntu 桌面联调指南](docs/integration/linux-desktop-0.6.md) 与 [Ubuntu 一键安装与修复](docs/integration/linux-setup.md)。

下面的 P0 模拟器和嵌入式 SDK 可单独使用。

## Python P0

```powershell
$env:PYTHONPATH = "src"
python -m unittest discover -s tests -v
python -m usb_bridge
```

Python 模块包含固定 24 字节 envelope、增量帧解码、租约状态机、USB/IP URB 语义模拟、基本 USB/IP wire codec，以及内存 Host/Client 控制面模拟。

## 嵌入式 SDK

```powershell
gcc -std=c99 -Wall -Wextra -Werror -Isdk/embedded/include `
  sdk/embedded/src/usb_bridge_embedded.c `
  sdk/embedded/tests/test_embedded_sdk.c `
  -o sdk/embedded/tests/test_embedded_sdk.exe
./sdk/embedded/tests/test_embedded_sdk.exe
```

SDK 使用 caller-owned buffers、transport callback 和显式状态机，不调用动态内存或线程 API。

## 重要范围说明

P0 Python 模拟器使用 JSON 诊断 payload，嵌入式 SDK 默认使用固定二进制 profile。仓库同时提供冻结的 `schemas/control-plane.proto`、Python/C/Rust Protobuf codec 参考实现和共享 wire fixtures。生产控制面应在协商后使用 Protobuf profile，不能把 JSON、固定 profile 和 Protobuf payload 混在同一连接中。

仓库的 GitHub Actions 工作流位于 `.github/workflows/ci.yml`。CI 使用 `ubuntu-24.04`、`windows-2025` 和 `macos-15` 矩阵运行。三个 runner 都会执行 Python、descriptor、C99/CMake 和 Rust 回归，Ubuntu runner 额外生成 protobuf-c C 并运行 C 兼容性探针。

详细文档从 [docs/README.md](docs/README.md) 开始。

Linux 透明模式的 Host/Client 原生链路已经提供命令适配层。使用前请阅读 [Linux USB/IP 联调指南](docs/integration/linux-usbip.md)，真实链路要求 Linux 内核模块、root 权限和物理 USB 设备。

联调前可以在两台机器上分别运行 `PYTHONPATH=src python3 -m usb_bridge.linux_usbip_preflight --role host --peer <CLIENT_IP>` 和 `PYTHONPATH=src python3 -m usb_bridge.linux_usbip_preflight --role client --peer <HOST_IP>`，把生成的 JSON 预检报告连同 `lsusb`、`usbip list` 和 `usbip port` 结果交给联调人员。

Windows Host 的 `usbipd-win` 说明见 [Windows USB/IP 联调指南](docs/integration/windows-usbip.md)。当前官方工具支持 WSL Client，Windows 原生 Client 仍需要额外虚拟 USB 驱动。

两台 Windows 的透明模式现在提供 `WindowsUsbIpClient` 命令适配器，Client 侧需要另外安装带 UDE 驱动的 `usbip-win2` 或兼容实现。请阅读 [Windows 到 Windows 原生 USB/IP 指南](docs/integration/windows-windows-usbip.md)，不要把命令适配器当作驱动安装器。
