"""MIT 发布验收。直接读取交付数据，避免仅验证生成器自己的中间结果。"""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "apps/portbridge-web"
DATA = WEB / "src/generated/licenses.json"


class LicenseDelivery(unittest.TestCase):
    """检查桌面离线清单、许可策略和两套安装包的共同输入。"""

    def test_policy(self):
        """未登记、缺少声明以及包含未审条款的复合表达式均需中止。"""
        from ci.licenses import check_license
        for value in (None, "", "UNKNOWN", "MIT AND GPL-3.0-only", "AGPL-3.0-only"):
            with self.assertRaises(ValueError):
                check_license("sample", value)

    def test_source_gaps(self):
        """源码压缩包仅有入口文件、缺少编译规则或混入不同版本都不能通过。"""
        from ci.source_audit import verify_linux, verify_windows
        with self.assertRaisesRegex(ValueError, "Makefile.am"):
            verify_linux({"tools/usb/usbip/src/usbip.c": b"source"})
        with self.assertRaisesRegex(ValueError, "Installer"):
            verify_windows({"Usbipd/Program.cs": b"source"})

    def test_offline_catalog(self):
        """缺失来源、正文或版本的声明不能随包发布。"""
        self.assertTrue(DATA.is_file(), "缺少应用内许可清单")
        data = json.loads(DATA.read_bytes())
        self.assertEqual(data["project"], (ROOT / "LICENSE").read_text(encoding="utf8").strip())
        self.assertIn("MIT License", data["project"])
        items = data["components"]
        self.assertEqual({c["ecosystem"] for c in items}, {"Rust", "npm", "Windows", "Ubuntu"})
        self.assertTrue({"tauri", "react", "usbipd-win", "usbip-win2", "usbip", "usbipd"} <= {c["name"] for c in items})
        for c in items:
            with self.subTest(name=c["name"]):
                self.assertTrue(c["version"] and c["license"] and c["texts"])
                self.assertTrue(c["source"].startswith("https://"))
                self.assertTrue(any(len(data["texts"][i]) > 200 for i in c["texts"]))
        mpl = {c["name"]: c for c in items if c["license"] == "MPL-2.0"}
        for name in ("cssparser", "dtoa-short", "option-ext", "selectors"):
            item = mpl[name]
            self.assertEqual(item["source"], f"https://crates.io/api/v1/crates/{name}/{item['version']}/download")
            self.assertIn("Mozilla Public License", "".join(data["texts"][i] for i in item["texts"]))

    def test_distributable(self):
        """安装目录中的纯文本副本须覆盖离线全文、源码和全部第三方组件。"""
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "NOTICES.txt"
            result = subprocess.run([sys.executable, "ci/licenses.py", "export", str(dest)], cwd=ROOT)
            self.assertEqual(result.returncode, 0)
            notices = dest.read_text(encoding="utf8")
            data = json.loads(DATA.read_bytes())
            for part in [data["project"], *data["texts"], *(c["source"] for c in data["components"])]:
                self.assertIn(part, notices)

    def test_packaging(self):
        """各系统安装和自检都要处理声明，CI 必须比对实际解析结果。"""
        for file, required in {
            "packaging/windows/PortBridge.iss": ["NOTICES.txt", "VerifyFile('notices'", "VerifyFile('hostSource'"],
            "packaging/windows/Verify.ps1": ["PB:HASH:notices", "PB:HASH:hostSource"],
            "packaging/linux/build.sh": ["NOTICES.txt", "licenses.py export"],
            "packaging/linux/verify.sh": ["NOTICES.txt", "licenses.py export"],
            ".github/workflows/ci.yml": ["ci/licenses.py check", "test_licenses"],
        }.items():
            content = (ROOT / file).read_text(encoding="utf8")
            for word in required:
                with self.subTest(file=file, word=word):
                    self.assertTrue(word in content, word)
