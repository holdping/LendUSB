"""Ubuntu 一键安装的边界测试。所有写入均为临时文件，系统命令统一模拟。"""
import hashlib
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import driver
import installer


class SetupTests(unittest.TestCase):
    """安装失败或用户取消时，不能进入后续授权步骤。"""

    def test_modules_by_role(self):
        """共享端和接入端各自仅需自己的内核驱动，程序模式不动模块。"""
        self.assertEqual(installer.modules("app"), ())
        self.assertEqual(installer.modules("share"), ("usbip-core", "usbip-host"))
        self.assertEqual(installer.modules("connect"), ("usbip-core", "vhci-hcd"))
        self.assertEqual(installer.modules("both"), ("usbip-core", "usbip-host", "vhci-hcd"))
        with self.assertRaises(ValueError):
            installer.modules("anything")

    def test_plan(self):
        """能直接使用已有模块时不引入内核工具集合，缺失时仅匹配正在运行的内核。"""
        with patch.object(installer, "available", side_effect=lambda name:name != "vhci-hcd"):
            self.assertEqual(installer.extra("share", "6.8.0-53-generic"), [])
            self.assertEqual(installer.extra("both", "6.8.0-53-generic"),
                             ["linux-modules-extra-6.8.0-53-generic"])
            with self.assertRaises(ValueError):
                installer.extra("connect", "../kernel")

    def test_integrity(self):
        """损坏的内嵌包和不匹配的系统架构都在授权前拒绝。"""
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder)/"setup.run"
            with zipfile.ZipFile(target, "w") as data:
                data.writestr("portbridge.deb", b"payload")
            expected = hashlib.sha256(b"payload").hexdigest()
            self.assertEqual(installer.payload(target, expected, "amd64", "amd64"), b"payload")
            for digest, arch in [(expected, "arm64"), ("0"*64, "amd64")]:
                with self.assertRaises(ValueError):
                    installer.payload(target, digest, "amd64", arch)

    def test_no_effect_on_cancel(self):
        """取消角色选择时不运行提权命令。"""
        with patch.object(installer, "authorize") as auth, patch.object(installer,"choose",return_value=None):
            self.assertEqual(installer.start(None), 0)
            auth.assert_not_called()

    def test_one_authorization(self):
        """一次请求携带最终角色，系统取消后不得再次提权。"""
        with patch.object(installer, "graphical", return_value=False), \
                patch.object(installer.subprocess, "run", return_value=subprocess.CompletedProcess([],126)) as invoke, \
                patch.object(installer, "notice") as notice:
            self.assertEqual(installer.start("both"), 126)
            invoke.assert_called_once()
            self.assertEqual(invoke.call_args.args[0][-3:], ["--apply","--role","both"])
            self.assertFalse(notice.call_args.args[0])

    def test_install_then_confirm(self):
        """在模拟包管理器确认目标修订号前不能配置，缺模块只补匹配的运行内核。"""
        with tempfile.TemporaryDirectory() as work, \
                patch.object(installer, "ROLE_FILE", Path(work)/"roles"), \
                patch.object(installer, "account", return_value=1000), \
                patch.object(installer, "extra", return_value=["linux-modules-extra-6.8.0-53-generic"]), \
                patch.object(installer.subprocess, "run", return_value=subprocess.CompletedProcess([],0)), \
                patch.object(installer.subprocess, "check_output",return_value="install ok unpacked 0.6.0") as state, \
                patch.object(installer, "run") as run, patch.object(installer, "configure") as configure:
            meta = {"version":"0.6.0-1"}
            with self.assertRaises(ValueError):
                installer.install(meta, b"fixture", "both")
            configure.assert_not_called()
            self.assertIn("--no-remove",run.call_args.args)
            self.assertIn("--fix-broken",run.call_args.args)
            self.assertIn("linux-modules-extra-6.8.0-53-generic", run.call_args.args)
            state.return_value = "install ok installed 0.6.0-1"
            installer.ROLE_FILE.write_text("1000 both\n")
            installer.install(meta,b"fixture","both")
            configure.assert_called_once_with("both",1000)
            installer.ROLE_FILE.write_text("1001 share\n")
            with self.assertRaises(ValueError):
                installer.install(meta,b"fixture","both")
            self.assertEqual(configure.call_count, 1)

    def test_configuration(self):
        """被选中的账号才可配置；程序模式不调用配置程序，出错必须明确中止。"""
        with patch.object(installer, "run") as run, patch.object(installer,"available",return_value=True):
            installer.configure("app", 1000)
            run.assert_not_called()
            with self.assertRaises(ValueError):
                installer.configure("both", 0)
            installer.configure("connect", 1000)
            self.assertEqual(run.call_args.args, ("/usr/lib/portbridge/configure", "connect"))
            self.assertEqual(run.call_args.kwargs["env"]["PKEXEC_UID"],"1000")
            run.side_effect = subprocess.CalledProcessError(1, "configure")
            with self.assertRaises(subprocess.CalledProcessError):
                installer.configure("share", 1000)

    def test_private_only(self):
        """私有工具缺失、符号链接、非 ELF 及可写副本都不能用外部同名程序替代。"""
        with tempfile.TemporaryDirectory() as folder, patch.object(driver,"BIN_DIR",Path(folder)):
            target = Path(folder)/"usbip"
            for value in (None, b"#!/bin/sh", b"\x7fELFbad"):
                if value is not None:
                    target.write_bytes(value)
                    target.chmod(0o777)
                with self.assertRaises((PermissionError,FileNotFoundError)):
                    driver.binary("usbip")
            target.unlink()
            target.symlink_to("/usr/bin/true")
            with self.assertRaises((PermissionError,FileNotFoundError)):
                driver.binary("usbip")
            with self.assertRaises(PermissionError):
                driver.binary("../../usr/bin/true")
