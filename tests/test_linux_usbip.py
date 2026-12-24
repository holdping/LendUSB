"""Linux 原生 USB/IP 命令适配层的行为测试。

测试通过注入命令 runner 验证参数向量、输出解析和错误边界，不要求当前开发机
具备 USB 控制器、内核模块或真实 USB 设备。
"""

from __future__ import annotations

import subprocess
import unittest
from unittest.mock import patch

from usb_bridge.linux_usbip import (
    LinuxUsbIpClient,
    LinuxUsbIpCommandRunner,
    LinuxUsbIpError,
    LinuxUsbIpHost,
    UsbIpCommandResult,
    UsbIpDevice,
    UsbIpPort,
    parse_usbip_devices,
    parse_usbip_ports,
)


class FakeCommandRunner:
    """记录参数向量并返回预置结果的命令执行器。"""

    def __init__(self, result: UsbIpCommandResult) -> None:
        """保存一次调用要返回的结果，并初始化调用记录。"""
        self.result = result
        self.calls: list[tuple[tuple[str, ...], float | None]] = []

    def __call__(
        self, command: tuple[str, ...], timeout: float | None
    ) -> UsbIpCommandResult:
        """记录命令和超时，模拟 subprocess runner 的调用约定。"""
        self.calls.append((tuple(command), timeout))
        return self.result


class LinuxUsbIpParsingTests(unittest.TestCase):
    """验证发行版 usbip 输出中的设备和端口信息能够稳定解析。"""

    def test_parse_local_devices_with_busid_and_vid_pid(self) -> None:
        """本地列表应识别 busid、VID、PID 和可选描述。"""
        output = """Local USB devices
==================
 - busid 1-2 (0424:2744)
   1-2:1.0 -> hub
 - busid 2-1.3 (0403:6001)
   2-1.3:1.0 -> ftdi_sio
"""

        self.assertEqual(
            parse_usbip_devices(output),
            (
                UsbIpDevice(
                    busid="1-2",
                    vendor_id="0424",
                    product_id="2744",
                    description="",
                ),
                UsbIpDevice(
                    busid="2-1.3",
                    vendor_id="0403",
                    product_id="6001",
                    description="",
                ),
            ),
        )

    def test_parse_remote_devices_with_description(self) -> None:
        """远程列表的 busid 后缀描述和 VID/PID 都应保留。"""
        output = """Exportable USB devices
======================
 - 1-4: USB Serial Adapter
   : USB VID:PID=1a86:7523
 - busid 1-5 (abcd:1234): Vendor Sensor
"""

        self.assertEqual(
            parse_usbip_devices(output),
            (
                UsbIpDevice(
                    busid="1-4",
                    vendor_id="1a86",
                    product_id="7523",
                    description="USB Serial Adapter",
                ),
                UsbIpDevice(
                    busid="1-5",
                    vendor_id="abcd",
                    product_id="1234",
                    description="Vendor Sensor",
                ),
            ),
        )

    def test_parse_ports_keeps_unused_port_without_busid(self) -> None:
        """端口列表应同时支持正在使用和空闲端口。"""
        output = """Imported USB devices
====================
Port 00: <Port in Use> at 1-4
Port 01: <Port is not in use>
"""

        self.assertEqual(
            parse_usbip_ports(output),
            (
                UsbIpPort(port=0, status="Port in Use", busid="1-4"),
                UsbIpPort(port=1, status="Port is not in use", busid=None),
            ),
        )


class LinuxUsbIpCommandTests(unittest.TestCase):
    """验证 Host/Client 只生成参数数组并把命令错误转换为诊断异常。"""

    def test_host_commands_use_expected_argument_vectors(self) -> None:
        """Host 的 list、bind、unbind 和 daemon 命令应可被直接审计。"""
        runner = FakeCommandRunner(
            UsbIpCommandResult(command=(), returncode=0, stdout="", stderr="")
        )
        host = LinuxUsbIpHost(runner=runner, timeout=7.5)

        host.list_local()
        host.bind("1-2")
        host.unbind("1-2")
        host.start_daemon()

        self.assertEqual(
            [call[0] for call in runner.calls],
            [
                ("usbip", "list", "--local"),
                ("usbip", "bind", "--busid", "1-2"),
                ("usbip", "unbind", "--busid", "1-2"),
                ("usbipd", "-D"),
            ],
        )
        self.assertTrue(all(call[1] == 7.5 for call in runner.calls))

    def test_client_commands_use_expected_argument_vectors(self) -> None:
        """Client 的 remote、attach、port 和 detach 命令应保持参数边界。"""
        runner = FakeCommandRunner(
            UsbIpCommandResult(command=(), returncode=0, stdout="", stderr="")
        )
        client = LinuxUsbIpClient(runner=runner)

        client.list_remote("host.example")
        client.attach("host.example", "1-2")
        client.ports()
        client.detach(3)

        self.assertEqual(
            [call[0] for call in runner.calls],
            [
                ("usbip", "list", "--remote", "host.example"),
                ("usbip", "attach", "--remote", "host.example", "--busid", "1-2"),
                ("usbip", "port"),
                ("usbip", "detach", "--port", "3"),
            ],
        )

    def test_invalid_busid_and_port_are_rejected_before_execution(self) -> None:
        """非法 busid 或端口不能进入 subprocess，避免参数注入和误操作。"""
        runner = FakeCommandRunner(
            UsbIpCommandResult(command=(), returncode=0, stdout="", stderr="")
        )
        host = LinuxUsbIpHost(runner=runner)
        client = LinuxUsbIpClient(runner=runner)

        with self.assertRaises(ValueError):
            host.bind("1-2; shutdown")
        with self.assertRaises(ValueError):
            client.attach("host.example", "--busid")
        with self.assertRaises(ValueError):
            client.detach(-1)
        self.assertEqual(runner.calls, [])

    def test_nonzero_exit_is_exposed_as_diagnostic_error(self) -> None:
        """usbip 返回非零时应保留退出码、stderr 和完整命令。"""
        runner = FakeCommandRunner(
            UsbIpCommandResult(
                command=("usbip", "bind", "--busid", "1-2"),
                returncode=1,
                stdout="",
                stderr="Operation not permitted",
            )
        )
        with self.assertRaises(LinuxUsbIpError) as raised:
            LinuxUsbIpHost(runner=runner).bind("1-2")

        self.assertEqual(raised.exception.returncode, 1)
        self.assertEqual(raised.exception.stderr, "Operation not permitted")
        self.assertEqual(
            raised.exception.command,
            ("usbip", "bind", "--busid", "1-2"),
        )
        self.assertIn("Operation not permitted", str(raised.exception))

    @patch("usb_bridge.linux_usbip.subprocess.run")
    def test_subprocess_runner_never_uses_shell(self, run) -> None:
        """默认 runner 必须用参数数组和 shell=False 执行原生命令。"""
        run.return_value = subprocess.CompletedProcess(
            args=["usbip", "list", "--local"],
            returncode=0,
            stdout="ok",
            stderr="",
        )

        result = LinuxUsbIpCommandRunner()(("usbip", "list", "--local"), 3.0)

        self.assertEqual(result.stdout, "ok")
        run.assert_called_once_with(
            ["usbip", "list", "--local"],
            check=False,
            capture_output=True,
            shell=False,
            text=True,
            timeout=3.0,
        )

    @patch("usb_bridge.linux_usbip.subprocess.run")
    def test_subprocess_timeout_is_converted_to_diagnostic_error(self, run) -> None:
        """命令超时应转换成带 timed_out 标记的 LinuxUsbIpError。"""
        run.side_effect = subprocess.TimeoutExpired(
            cmd=["usbip", "list", "--local"], timeout=2.0, output="partial"
        )

        with self.assertRaises(LinuxUsbIpError) as raised:
            LinuxUsbIpCommandRunner()(("usbip", "list", "--local"), 2.0)

        self.assertTrue(raised.exception.timed_out)
        self.assertEqual(raised.exception.command, ("usbip", "list", "--local"))

    @patch("usb_bridge.linux_usbip.subprocess.run")
    def test_missing_command_is_converted_to_diagnostic_error(self, run) -> None:
        """系统找不到 usbip 时应保留命令向量，便于提示安装缺失工具。"""
        run.side_effect = FileNotFoundError("usbip not found")

        with self.assertRaises(LinuxUsbIpError) as raised:
            LinuxUsbIpCommandRunner()(("usbip", "list", "--local"), 2.0)

        self.assertFalse(raised.exception.timed_out)
        self.assertEqual(raised.exception.command, ("usbip", "list", "--local"))
        self.assertIn("usbip not found", raised.exception.stderr)
