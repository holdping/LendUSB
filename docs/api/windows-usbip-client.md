---
title: Windows USB/IP Client 适配器 API
tags:
  - USB/IP
  - Windows
  - API
project: LendUSB
category: api
created: 2026-12-20
updated: 2026-12-20
source_repo: USB-IP
---

# Windows USB/IP Client 适配器 API

`usb_bridge.windows_usbip.WindowsUsbIpClient` 是原生 Windows Client 的用户态命令适配器。它调用外部 `usbip.exe`，不包含 UDE 内核驱动，也不自动修改系统启动配置。

## API

```python
class WindowsUsbIpClient:
    def __init__(
        self,
        *,
        runner: Callable | None = None,
        usbip_path: str = "usbip",
        timeout: float = 15.0,
    ) -> None: ...

    def list_remote(
        self, host: str
    ) -> tuple[WindowsUsbIpClientRemoteDevice, ...]: ...

    def attach(
        self, host: str, busid: str
    ) -> WindowsUsbIpClientCommandResult: ...

    def ports(self) -> tuple[WindowsUsbIpClientPort, ...]: ...

    def detach(self, port: int) -> WindowsUsbIpClientCommandResult: ...
```

## 命令映射

| 方法 | 外部命令 |
|---|---|
| `list_remote(host)` | `usbip.exe list -r <host>` |
| `attach(host, busid)` | `usbip.exe attach -r <host> -b <busid>` |
| `ports()` | `usbip.exe port` |
| `detach(port)` | `usbip.exe detach -p <port>` |

所有命令使用参数数组和 `shell=False`。`host` 必须是非空主机名或 IP，`busid` 必须符合数字拓扑格式，例如 `7-2`，`port` 必须是非负整数。校验失败抛 `ValueError`，外部命令超时、缺失或返回非零退出码抛 `WindowsUsbIpClientError`。

## 兼容性边界

该 API 依赖 Client 机器已经安装并加载 UDE 虚拟 USB 驱动。`list_remote` 只验证 Host 的 USB/IP 发现协议，不能证明 Windows PnP 已创建虚拟设备。透明模式验收必须包含设备管理器枚举、类驱动绑定和应用读写。
