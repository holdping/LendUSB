# USB Bridge P0 模拟器

P0 当前提供 Python 标准库实现和 C99 嵌入式 SDK 参考实现。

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
