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

    def test_relay_bound_to_notices(self):
        """中继独立构建时，变更任一锁定依赖必须使许可快照过期。"""
        from ci.licenses import inputs
        data = inputs()
        for path in ("relay/Cargo.toml", "relay/Cargo.lock"):
            self.assertIn(path, data)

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

    def test_linux_header_exception(self):
        """内核 UAPI 头文件和 COPYING 引用的系统调用例外必须随源码一起交付。"""
        from ci.source_audit import verify_linux
        folder = "tools/usb/usbip/"
        files = {folder + path: b"data" for path in (
            "Makefile.am", "configure.ac", "autogen.sh", "COPYING", "src/usbip.c", "src/usbipd.c",
            "libsrc/usbip_common.c")}
        files.update({"COPYING": b"Linux-syscall-note", "include/uapi/linux/usbip.h": b"header",
                      "LICENSES/preferred/GPL-2.0": b"GPL", folder + "src/Makefile.am": b"usbip.c",
                      folder + "libsrc/Makefile.am": b"usbip_common.c"})
        with self.assertRaisesRegex(ValueError, "Linux-syscall-note"):
            verify_linux(files)
        files["LICENSES/exceptions/Linux-syscall-note"] = b"exception"
        verify_linux(files)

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
            "packaging/windows/PortBridge.iss": ["NOTICES.txt", "VerifyFile('notices'", "PrepareUpstream('host'",
                                               "PrepareUpstream('client'", "PrepareUpstream('webview'"],
            "packaging/windows/Verify.ps1": ["PB:HASH:notices", "PB:EXTERNAL:", "PB:DOWNLOAD:"],
            "packaging/linux/build.sh": ["NOTICES.txt", "licenses.py export"],
            "packaging/linux/verify.sh": ["NOTICES.txt", "licenses.py export"],
            ".github/workflows/ci.yml": ["ci/licenses.py check", "test_licenses", "ci.test_distribution"],
        }.items():
            content = (ROOT / file).read_text(encoding="utf8")
            for word in required:
                with self.subTest(file=file, word=word):
                    self.assertTrue(word in content, word)

    def test_windows_boundary(self):
        """临时换源、空摘要和重新嵌入含驱动的 ZIP 均须在打包前被拒绝。"""
        from ci import source_audit
        folder = ROOT / "packaging/windows"
        specs = json.loads((folder / "packages.json").read_bytes())
        script = (folder / "PortBridge.iss").read_text(encoding="utf-8-sig")
        source_audit.check_installer(script, specs)
        for key, update in (("client", {"url": "https://example.org/USBip.exe"}),
                            ("host", {"sha256": ""}), ("webview", {"name": "../bad.exe"})):
            with self.subTest(key=key), self.assertRaises(ValueError):
                source_audit.check_installer(script, {**specs, key: {**specs[key], **update}})
        with self.assertRaises(ValueError):
            source_audit.check_installer(script.replace("[Files]", '[Files]\nSource: "driver.zip"; Flags: dontcopy'), specs)

    def test_check_mode_precedes_download(self):
        """所有原厂下载均须内建摘要校验且在防火墙或驱动写入前完成。"""
        script = (ROOT / "packaging/windows/PortBridge.iss").read_text(encoding="utf-8-sig")
        prepare = script.split("procedure PrepareUpstream", 1)[1].split("end;\nend;", 1)[0]
        self.assertLess(prepare.index("if Checking then"), prepare.index("DownloadTemporaryFile(Url, Name, Expected,"))
        self.assertIn("GetSHA256OfFile(Target)", prepare)
        flow = script.split("function InstallDependencies", 1)[1]
        for key in ("host", "client", "webview"):
            download = flow.index(f"PrepareUpstream('{key}'")
            self.assertLess(download, flow.index("InstallFirewall(False)"))
            self.assertLess(download, flow.index("RunPackage("))
