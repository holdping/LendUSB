"""usbipd-win Windows Host 适配层的行为测试。"""

from __future__ import annotations

import subprocess
import unittest
from unittest.mock import patch

from usb_bridge.windows_usbip import (
    UsbIpdCommandResult,
    UsbIpdDevice,
    WindowsUsbIpClient,
    WindowsUsbIpClientCommandResult,
    WindowsUsbIpClientError,
    WindowsUsbIpClientPort,
    WindowsUsbIpClientRemoteDevice,
    WindowsUsbIpClientCommandRunner,
    WindowsUsbIpCommandRunner,
    WindowsUsbIpError,
    WindowsUsbIpHost,
    parse_usbipd_devices,
    parse_windows_usbip_devices,
    parse_windows_usbip_ports,
)


class FakeCommandRunner:
    """记录 usbipd 参数并返回预置结果。"""

    def __init__(self, result: UsbIpdCommandResult) -> None:
        """初始化结果和调用记录。"""
        self.result = result
        self.calls: list[tuple[tuple[str, ...], float | None]] = []

    def __call__(
        self, command: tuple[str, ...], timeout: float | None
    ) -> UsbIpdCommandResult:
        """记录命令，模拟 Windows subprocess runner。"""
        self.calls.append((command, timeout))
        return self.result


class WindowsUsbIpParsingTests(unittest.TestCase):
    """验证 usbipd-win 文本列表和状态字段。"""

    def test_parse_connected_devices(self) -> None:
        """列表应保留 BUSID、VID/PID、描述和共享状态。"""
        output = """Connected:
BUSID  VID:PID    DEVICE                                      STATE
7-2    1a86:55d3  USB-Enhanced-SERIAL CH343 (COM6)            Attached
7-3    045e:028e  Xbox Controller                             Not shared
"""

        self.assertEqual(
            parse_usbipd_devices(output),
            (
                UsbIpdDevice(
                    busid="7-2",
                    vendor_id="1a86",
                    product_id="55d3",
                    description="USB-Enhanced-SERIAL CH343 (COM6)",
                    state="Attached",
                ),
                UsbIpdDevice(
                    busid="7-3",
                    vendor_id="045e",
                    product_id="028e",
                    description="Xbox Controller",
                    state="Not shared",
                ),
            ),
        )


class WindowsUsbIpCommandTests(unittest.TestCase):
    """验证 Windows Host 命令参数、校验和错误诊断。"""

    def test_host_commands_use_usbipd_argument_vectors(self) -> None:
        """list、state、bind、WSL attach、detach 和 unbind 参数必须稳定。"""
        runner = FakeCommandRunner(
            UsbIpdCommandResult(
                command=(), returncode=0, stdout='{"Devices": []}', stderr=""
            )
        )
        host = WindowsUsbIpHost(runner=runner, timeout=4.0)

        host.list_devices()
        host.state()
        host.bind("7-2")
        host.attach_wsl("7-2", distribution="Ubuntu-24.04")
        host.detach("7-2")
        host.unbind("7-2")

        self.assertEqual(
            [call[0] for call in runner.calls],
            [
                ("usbipd", "list"),
                ("usbipd", "state"),
                ("usbipd", "bind", "--busid", "7-2"),
                ("usbipd", "attach", "--wsl", "Ubuntu-24.04", "--busid", "7-2"),
                ("usbipd", "detach", "--busid", "7-2"),
                ("usbipd", "unbind", "--busid", "7-2"),
            ],
        )
        self.assertTrue(all(call[1] == 4.0 for call in runner.calls))

    def test_invalid_busid_is_rejected_before_execution(self) -> None:
        """Windows USB topology busid 不能携带 shell 元字符。"""
        runner = FakeCommandRunner(
            UsbIpdCommandResult(command=(), returncode=0, stdout="", stderr="")
        )
        host = WindowsUsbIpHost(runner=runner)

        with self.assertRaises(ValueError):
            host.bind("7-2; shutdown")
        self.assertEqual(runner.calls, [])

    def test_state_parses_attached_client_ip_from_json(self) -> None:
        """state JSON 应保留 ClientIPAddress，便于确认 WSL 或远端连接。"""
        runner = FakeCommandRunner(
            UsbIpdCommandResult(
                command=(),
                returncode=0,
                stdout=(
                    '{"Devices":[{"BusId":"7-2",'
                    '"ClientIPAddress":"127.0.0.1",'
                    '"Description":"CDC",'
                    '"InstanceId":"USB\\\\VID_1A86&PID_55D3\\\\serial"}]}'
                ),
                stderr="",
            )
        )

        devices = WindowsUsbIpHost(runner=runner).state()

        self.assertEqual(
            devices,
            (
                UsbIpdDevice(
                    busid="7-2",
                    vendor_id="1a86",
                    product_id="55d3",
                    description="CDC",
                    state="Attached",
                    client_ip="127.0.0.1",
                ),
            ),
        )

    def test_nonzero_exit_is_exposed_as_diagnostic_error(self) -> None:
        """usbipd 失败时保留退出码和 stderr。"""
        runner = FakeCommandRunner(
            UsbIpdCommandResult(
                command=("usbipd", "bind", "--busid", "7-2"),
                returncode=1,
                stdout="",
                stderr="Access denied",
            )
        )

        with self.assertRaises(WindowsUsbIpError) as raised:
            WindowsUsbIpHost(runner=runner).bind("7-2")

        self.assertEqual(raised.exception.returncode, 1)
        self.assertEqual(raised.exception.stderr, "Access denied")
        self.assertIn("Access denied", str(raised.exception))

    @patch("usb_bridge.windows_usbip.subprocess.run")
    def test_runner_uses_shell_false(self, run) -> None:
        """默认 runner 必须使用参数数组执行 usbipd。"""
        run.return_value = subprocess.CompletedProcess(
            args=["usbipd", "list"], returncode=0, stdout="ok", stderr=""
        )

        result = WindowsUsbIpCommandRunner()(("usbipd", "list"), 2.0)

        self.assertEqual(result.stdout, "ok")
        run.assert_called_once_with(
            ["usbipd", "list"],
            check=False,
            capture_output=True,
            shell=False,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=2.0,
        )


class WindowsUsbIpClientParsingTests(unittest.TestCase):
    """验证 usbip-win2 Client 的远程设备和虚拟端口输出解析。"""

    def test_parse_remote_devices(self) -> None:
        """用虚构实例号验证 Client 只提取 BUSID、VID/PID 和描述，不收集设备序列号。"""
        output = """Exportable USB devices
======================
 - 192.168.88.21

        7-2: unknown vendor : unknown product (1a86:55d3)
           : USB\\VID_1A86&PID_55D3\\DEMO-SERIAL-001
           : (02/00/00)
"""

        self.assertEqual(
            parse_windows_usbip_devices(output),
            (
                WindowsUsbIpClientRemoteDevice(
                    busid="7-2",
                    vendor_id="1a86",
                    product_id="55d3",
                    description="unknown vendor : unknown product",
                ),
            ),
        )

    def test_parse_imported_ports(self) -> None:
        """端口解析应保留端口号、状态和远端 busid。"""
        output = """Imported USB devices
====================
Port 00: <Port in Use> at Full Speed(12Mbps)
       unknown vendor : unknown product (1a86:55d3)
       1-1 -> unknown host, remote port and remote busid
           -> remote bus/dev 007/002
Port 01: <Port Available>
"""

        self.assertEqual(
            parse_windows_usbip_ports(output),
            (
                WindowsUsbIpClientPort(
                    port=0, status="Port in Use", busid="1-1"
                ),
                WindowsUsbIpClientPort(port=1, status="Port Available", busid=None),
            ),
        )


class WindowsUsbIpClientCommandTests(unittest.TestCase):
    """验证原生 Windows Client 的参数数组、校验和错误诊断。"""

    def test_client_commands_use_usbip_win2_argument_vectors(self) -> None:
        """list、attach、port 和 detach 必须使用 usbip-win2 的稳定参数。"""
        runner = FakeCommandRunner(
            WindowsUsbIpClientCommandResult(
                command=(), returncode=0, stdout="", stderr=""
            )
        )
        client = WindowsUsbIpClient(runner=runner, timeout=4.0)

        client.list_remote("192.168.88.21")
        client.attach("192.168.88.21", "7-2")
        client.ports()
        client.detach(0)

        self.assertEqual(
            [call[0] for call in runner.calls],
            [
                ("usbip", "list", "-r", "192.168.88.21"),
                ("usbip", "attach", "-r", "192.168.88.21", "-b", "7-2"),
                ("usbip", "port"),
                ("usbip", "detach", "-p", "0"),
            ],
        )
        self.assertTrue(all(call[1] == 4.0 for call in runner.calls))

    def test_invalid_client_arguments_are_rejected_before_execution(self) -> None:
        """Host、BUSID 和端口不能携带 shell 元字符或非法值。"""
        runner = FakeCommandRunner(
            WindowsUsbIpClientCommandResult(
                command=(), returncode=0, stdout="", stderr=""
            )
        )
        client = WindowsUsbIpClient(runner=runner)

        with self.assertRaises(ValueError):
            client.list_remote("192.168.88.21; shutdown")
        with self.assertRaises(ValueError):
            client.attach("192.168.88.21", "7-2; shutdown")
        with self.assertRaises(ValueError):
            client.detach(-1)
        self.assertEqual(runner.calls, [])

    def test_nonzero_client_exit_is_exposed_as_diagnostic_error(self) -> None:
        """usbip-win2 失败时应保留退出码和 stderr。"""
        runner = FakeCommandRunner(
            WindowsUsbIpClientCommandResult(
                command=("usbip", "attach"),
                returncode=1,
                stdout="",
                stderr="driver unavailable",
            )
        )

        with self.assertRaises(WindowsUsbIpClientError) as raised:
            WindowsUsbIpClient(runner=runner).attach("192.168.88.21", "7-2")

        self.assertEqual(raised.exception.returncode, 1)
        self.assertEqual(raised.exception.stderr, "driver unavailable")
        self.assertIn("driver unavailable", str(raised.exception))

    @patch("usb_bridge.windows_usbip.subprocess.run")
    def test_client_runner_uses_shell_false(self, run) -> None:
        """默认 Client runner 必须使用参数数组执行 usbip.exe。"""
        run.return_value = subprocess.CompletedProcess(
            args=["usbip", "port"], returncode=0, stdout="ok", stderr=""
        )

        result = WindowsUsbIpClientCommandRunner()(('usbip', "port"), 2.0)

        self.assertEqual(result.stdout, "ok")
        run.assert_called_once_with(
            ["usbip", "port"],
            check=False,
            capture_output=True,
            shell=False,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=2.0,
        )


if __name__ == "__main__":
    unittest.main()
