"""桌面和无头发行入口必须配套交付，服务不默认启动。"""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]


class ServicePackageTest(unittest.TestCase):
    """离线审查安装边界，绝不在测试机器注册服务。"""

    def test_windows_tool_is_verified(self):
        """两个安装版本都应校验和安装受控命令行程序。"""
        setup = (ROOT / "packaging/windows/PortBridge.iss").read_text(encoding="utf-8-sig")
        self.assertIn('Source: "{#CliFile}"; DestDir: "{app}"', setup)
        self.assertIn("VerifyFile('cli', 'lendusb.exe', '{#CliHash}')", setup)
        self.assertIn("InitializeUninstall", setup)
        self.assertNotIn("sc.exe create", setup)

    def test_systemd_non_privileged(self):
        """单元使用选定数字 UID，打包时不得配置该用户的角色。"""
        folder = ROOT / "packaging/linux"
        unit = (folder / "lendusb@.service").read_text(encoding="utf-8")
        for line in ["User=%i", "NoNewPrivileges=yes", "Restart=on-failure", "UMask=0077"]:
            self.assertIn(line, unit.splitlines())
        self.assertNotIn("enable", (folder / "postinst").read_text(encoding="utf-8"))
        self.assertIn("lendusb-server_", (folder / "build.sh").read_text(encoding="utf-8"))
