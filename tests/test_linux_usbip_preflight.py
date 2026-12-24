"""Linux USB/IP 预检报告的只读行为测试。

测试注入命令、内核模块和 TCP 检查器，确保报告生成不会触发 bind、attach、
detach 或其他改变设备状态的操作。
"""

from __future__ import annotations

import unittest

from usb_bridge.linux_usbip_preflight import (
    ProbeCommandResult,
    collect_preflight,
)


class LinuxUsbIpPreflightTests(unittest.TestCase):
    """验证 Host/Client 预检输出可以直接作为硬件联调输入。"""

    def test_host_report_marks_missing_tools_and_modules(self) -> None:
        """Host 缺少工具或模块时应给出失败项和下一步建议。"""

        def runner(command: tuple[str, ...], timeout: float) -> ProbeCommandResult:
            """模拟所有命令不可执行的本机环境。"""
            return ProbeCommandResult(
                command=command,
                returncode=None,
                stdout="",
                stderr="command not found",
                started=False,
            )

        report = collect_preflight(
            role="host",
            command_runner=runner,
            command_paths={},
            loaded_modules=set(),
        )

        self.assertFalse(report["required_checks"]["commands"])
        self.assertFalse(report["required_checks"]["modules"])
        self.assertFalse(report["ready"])
        self.assertIn("usbip", " ".join(report["failures"]))
        self.assertTrue(report["next_steps"])

    def test_client_report_checks_peer_without_mutating_usb_state(self) -> None:
        """Client 预检可以检查 TCP 3240，但不会生成 attach/detach 命令。"""

        commands: list[tuple[str, ...]] = []

        def runner(command: tuple[str, ...], timeout: float) -> ProbeCommandResult:
            """记录只读命令并返回成功的帮助或状态输出。"""
            commands.append(command)
            return ProbeCommandResult(
                command=command,
                returncode=0,
                stdout="ok",
                stderr="",
                started=True,
            )

        def network_checker(host: str, port: int, timeout: float) -> tuple[bool, str]:
            """模拟 Host TCP 3240 可达。"""
            self.assertEqual((host, port), ("192.0.2.10", 3240))
            return True, "reachable"

        report = collect_preflight(
            role="client",
            peer="192.0.2.10",
            command_runner=runner,
            command_paths={
                "usbip": "/usr/bin/usbip",
                "lsusb": "/usr/bin/lsusb",
                "modinfo": "/usr/sbin/modinfo",
            },
            loaded_modules={"usbip_core", "vhci_hcd"},
            network_checker=network_checker,
        )

        self.assertTrue(report["required_checks"]["commands"])
        self.assertTrue(report["required_checks"]["modules"])
        self.assertTrue(report["network"]["reachable"])
        self.assertTrue(report["ready"])
        self.assertTrue(
            all(len(command) < 2 or command[1] not in {"attach", "detach"} for command in commands)
        )

    def test_invalid_role_is_rejected(self) -> None:
        """预检角色只能是 host 或 client，避免生成错误联调结论。"""
        with self.assertRaises(ValueError):
            collect_preflight(role="relay")


if __name__ == "__main__":
    unittest.main()
