"""Windows 双版本分发验收约定 v1，基线 a0ab64a，仅工作区。

保留在线默认行为、角色和升级身份。离线完整版必须校验内嵌原厂文件且无下载回退。
源码、声明、人工授权记录与实际产物绑定。只做本地预检，不运行驱动或发布。
实现范围为 Windows 打包、ci、关于页与声明文档，独立复核只读。
"""
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile


WINDOWS = Path(__file__).resolve().parents[1] / "packaging/windows"


class OfflineTests(unittest.TestCase):
    """独立验证两种安装路径、配套材料和商发检查的拒绝行为。"""

    def test_two_editions(self):
        """构建缓存开关不得隐式选择离线发行版。"""
        build = (WINDOWS / "Build.ps1").read_text(encoding="utf-8-sig")
        self.assertTrue("$Edition = 'Online'" in build)
        self.assertIn("[switch]$Offline", build)
        self.assertIn("offline-candidate", build)
        self.assertIn("x64-Offline", build)
        verify = (WINDOWS / "Verify.ps1").read_text(encoding="utf-8-sig")
        for marker in ("PB:EMBEDDED:", "PB:EXTERNAL:", "ForDistribution", "EvidenceFile"):
            self.assertTrue(marker in verify, marker)

    def test_embedded_path(self):
        """编译时隔离在线下载，预检即使已有组件也要解包并比对摘要。"""
        script = (WINDOWS / "PortBridge.iss").read_text(encoding="utf-8-sig")
        flow = script.split("procedure PrepareUpstream", 1)[1].split("function Accepted", 1)[0]
        self.assertTrue("#ifdef OfflineFull" in flow)
        offline, online = flow.split("#else", 1)
        self.assertIn("Checking or Needed", offline)
        self.assertIn("VerifyFile(Kind, Name, Expected)", offline)
        self.assertIn("PB:EMBEDDED:", offline)
        self.assertNotIn("DownloadTemporaryFile", offline)
        self.assertIn("DownloadTemporaryFile", online)

    def test_edition_is_external(self):
        """脚本正文不得重定义命令行给出的版本，包含文件不得脱离编译条件。"""
        from ci import source_audit
        specs = source_audit.installer()
        script = (WINDOWS / "PortBridge.iss").read_text(encoding="utf-8-sig")
        for directive in ("#define OfflineFull 1", " #  unDef  offlinefull", '#include "extra.iss"'):
            with self.subTest(directive=directive), self.assertRaises(ValueError):
                source_audit.check_installer(directive + "\n" + script, specs)

    def test_no_premature_success(self):
        """缺授权时先拒绝商发，不输出任何可被误读的成功标记。"""
        from ci import windows_offline as full
        log = StringIO()
        with patch("sys.argv", ["windows_offline", "distribution", "--version", "0.6.0"]), \
                patch.object(full, "companion") as assembly, redirect_stdout(log), \
                patch("sys.stderr", StringIO()), self.assertRaises(SystemExit) as error:
            full.main()
        self.assertNotEqual(error.exception.code, 0)
        assembly.assert_not_called()
        self.assertNotIn("PASS", log.getvalue())

    def test_locked_inputs(self):
        """禁止将引导程序当作完整运行时或省略独立源码。"""
        self.assertTrue((WINDOWS / "offline.json").is_file())
        from ci import windows_offline as full
        locked = full.inputs()
        self.assertEqual(locked["runtime"]["name"], "MicrosoftEdgeWebView2RuntimeInstallerX64.exe")
        self.assertEqual(locked["runtime"]["sha256"],
                         "3676000d661ef2532b384d985c4e508862f3f7c0426a9e7c66895c28d9f0c8ac")
        for key in ("virtualbox", "kernel", "udev", "musl", "dotnet", "commandline", "wx", "clientSource"):
            with self.subTest(key=key), self.assertRaises(ValueError):
                full.check_inputs({k: v for k, v in locked.items() if k != key})
        with self.assertRaises(ValueError):
            full.check_inputs({**locked, "runtime": full.installer()["webview"]})

    def test_source_archive(self):
        """丢失源码、同名替换和额外混入安装器均须拒绝。"""
        self.assertTrue((WINDOWS / "offline.json").is_file())
        from ci import windows_offline as full
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / "test.zip"
            expected = {"src.zip": full.digest(b"src")}
            for entries in ({}, {"src.zip": b"bad"}, {"src.zip": b"src", "driver.exe": b"exe"}):
                with zipfile.ZipFile(archive, "w") as output:
                    for name, data in entries.items():
                        output.writestr(name, data)
                with self.assertRaises(ValueError):
                    full.check_zip(archive, expected)

    def test_distribution_gate(self):
        """双哈希、授权依据、交付路径、验收和审批记录缺一不可。"""
        self.assertTrue((WINDOWS / "offline.json").is_file())
        from ci import windows_offline as full
        files = {"installer": "a" * 64, "sources": "b" * 64}
        fields = ("publisher", "vc_redist", "webview2", "source_review", "source_delivery",
                  "offline_test", "approved_by")
        record = {**dict.fromkeys(fields, "fixture-123"), **files, "approved": True}
        full.check_evidence(record, files)
        for marker in ("none", "TODO: wait", "无", "null", "待核实（法务）", "未批准", "TBC", "false"):
            with self.subTest(marker=marker), self.assertRaises(ValueError):
                full.check_evidence({**record, "vc_redist": marker}, files)
        for key in record:
            with self.subTest(key=key), self.assertRaises(ValueError):
                full.check_evidence({**record, key: None}, files)
        for change in ({"approved": "yes"}, {"installer": "c" * 64}, {"sources": "c" * 64},
                       {"vc_redist": "  "}, {"webview2": "TODO"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                full.check_evidence({**record, **change}, files)
