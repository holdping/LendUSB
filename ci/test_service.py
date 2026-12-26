"""桌面和无头发行入口必须配套交付，服务不默认启动。"""
from pathlib import Path
import subprocess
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

    def test_linux_cli_dependency_graph(self):
        """两种 Linux 目标的独立 CLI 不得传递引入 Tauri、GTK、WebKit 或 X11。"""
        manifest = ROOT / "apps/portbridge-web/src-tauri/Cargo.toml"
        for arch in ("aarch64", "x86_64"):
            with self.subTest(arch=arch):
                tree = subprocess.check_output([
                    "cargo", "tree", "--locked", "--offline", "--no-default-features",
                    "--manifest-path", str(manifest), "--target", f"{arch}-unknown-linux-gnu",
                    "--edges", "normal,build", "--prefix", "none",
                ], text=True, encoding="utf-8")
                crates = {line.split()[0] for line in tree.splitlines() if line.strip()}
                self.assertIn("tokio", crates)
                self.assertFalse(crates & {"tauri", "tauri-build", "gtk", "gtk-sys", "wry",
                                           "webkit2gtk", "webkit2gtk-sys", "x11", "x11-dl"},
                                 f"{arch} CLI 包含桌面依赖")

    def test_packaging_selects_standalone_cli(self):
        """默认打包入口应从独立目标目录取 CLI，同时保留无桌面依赖检查。"""
        folder = ROOT / "packaging/linux"
        build = (folder / "build.sh").read_text(encoding="utf-8")
        self.assertIn("--no-default-features --bin lendusb", build)
        self.assertIn('cli="$target_dir/$target/release/lendusb"', build)
        verify = (folder / "verify.sh").read_text(encoding="utf-8")
        self.assertIn('ldd "$stage/headless/usr/bin/lendusb"', verify)
        self.assertIn('cmp "$stage/headless/usr/bin/lendusb" "$stage/usr/bin/lendusb"', verify)

    def test_systemd_non_privileged(self):
        """单元使用选定数字 UID，打包时不得配置该用户的角色。"""
        folder = ROOT / "packaging/linux"
        unit = (folder / "lendusb@.service").read_text(encoding="utf-8")
        for line in ["User=%i", "NoNewPrivileges=yes", "Restart=on-failure", "UMask=0077"]:
            self.assertIn(line, unit.splitlines())
        self.assertNotIn("enable", (folder / "postinst").read_text(encoding="utf-8"))
        self.assertIn("lendusb-server_", (folder / "build.sh").read_text(encoding="utf-8"))
