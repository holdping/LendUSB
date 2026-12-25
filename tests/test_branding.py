"""交叉核对用户看到的品牌和升级必须保留的应用标识，不运行安装器。"""
import configparser
import json
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]


class BrandingTests(unittest.TestCase):
    """显示名和下载文件统一采用 LendUSB，安装、启动与数据目录仍可沿用。"""

    def test_desktop(self):
        """Web 和原生窗口使用同一标题，Tauri 应用标识决定旧配置的归属。"""
        web = ROOT / "apps/portbridge-web"
        config = json.loads((web / "src-tauri/tauri.conf.json").read_bytes())
        self.assertEqual(config["identifier"], "io.usbbridge.portbridge")
        self.assertEqual(config["productName"], "LendUSB")
        self.assertEqual(config["app"]["windows"][0]["title"], "LendUSB")
        self.assertIn("<title>LendUSB</title>", (web / "index.html").read_text(encoding="utf-8"))

    def test_windows_upgrade(self):
        """从 Inno 的实际设置检查覆盖安装、目录继承、品牌和快捷方式。"""
        script = (ROOT / "packaging/windows/PortBridge.iss").read_text(encoding="utf-8-sig")
        settings = configparser.ConfigParser(interpolation=None)
        settings.read_string(script[script.index("[Setup]"):script.index("[Languages]")])
        setup = settings["Setup"]
        self.assertEqual(setup["AppId"], "{{4C503438-9D12-42F3-9BCE-BCFF377AA91D}")
        self.assertEqual(setup["UsePreviousAppDir"], "yes")
        self.assertEqual(setup["AppName"], "LendUSB")
        self.assertEqual(setup["OutputBaseFilename"], "LendUSB-Setup-x64")
        for folder in ("commonprograms", "commondesktop"):
            self.assertIn(rf'Name: "{{{folder}}}\LendUSB"; Filename: "{{app}}\portbridge.exe"', script)
            self.assertIn(rf'Name: "{{{folder}}}\PortBridge.lnk"; Check: IsLegacyShortcut', script)

    def test_linux_launcher(self):
        """保留原桌面项 ID、固定程序路径和图标，避免升级生成第二个桌面入口。"""
        entry = configparser.ConfigParser()
        entry.read(ROOT / "packaging/linux/portbridge.desktop", encoding="utf-8")
        desktop = entry["Desktop Entry"]
        self.assertEqual(desktop["Exec"], "/usr/bin/portbridge")
        self.assertEqual(desktop["Icon"], "portbridge")
        self.assertEqual(desktop["Name"], "LendUSB")
