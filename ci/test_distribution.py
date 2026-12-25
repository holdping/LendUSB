"""LendUSB 分发验收约定 v1，基线 f8ce349。

范围为 Windows 安装输入、双平台离线声明和发布检查。保持现有角色、升级标识、
Linux 随包源码和协议不变。由同一实现者负责 ci、打包、清单和配套说明，复核者只读。
验收运行 python -B -m unittest ci.test_distribution ci.test_licenses、双平台打包自检
和文档校验。不得在测试中启动驱动、向外发布产物或改动已安装服务。
"""
import json
from pathlib import Path
import tempfile
import unittest

from ci import licenses


class DistributionTests(unittest.TestCase):
    """同时检查最终用户能看到的声明、安装器实际输入和离线导出路径。"""

    def setUp(self):
        """从交付的清单获取条目，避免直接用生成器的返回值证明其自身正确。"""
        self.data = json.loads(licenses.CATALOG.read_bytes())
        self.by_name = {c["name"]: c for c in self.data["components"]}

    def notice(self, name):
        """只读到该组件直接关联的条款，不能用其他组件的同类许可代替。"""
        self.assertIn(name, self.by_name.keys(), f"缺少 {name} 的独立条目")
        return "\n".join(self.data["texts"][i] for i in self.by_name[name]["texts"])

    def test_static_udev(self):
        """WSL 工具上游的静态依赖须保留固定提交下的版权、授权和免责条款。"""
        text = self.notice("libudev-zero")
        self.assertIn("Copyright (c) 2020-2021 illiliti", text)
        self.assertIn("permission notice appear in all copies", text)
        self.assertIn("THE SOFTWARE IS PROVIDED", text)
        self.assertIn("ee32ac5f6494047b9ece26e7a5920650cdf46655", self.by_name["libudev-zero"]["source"])

    def test_nested_licenses(self):
        """Windows 原生加载器和 Rust 依赖的内嵌文件都不能被包根目录扫描漏掉。"""
        loader = self.notice("WebView2Loader")
        self.assertIn("The name of Microsoft Corporation", loader)
        self.assertIn("Antlr3.Runtime", loader)
        self.assertIn("1991-2018 Unicode", self.notice("regex-syntax"))
        self.assertIn("the fiat-crypto authors", self.notice("ring"))

    def test_installer_payload(self):
        """Windows 发布物只携带自研程序、隔离脚本和离线声明，不打入上游程序或含二进制的 ZIP。"""
        script = (licenses.WINDOWS.parent / "PortBridge.iss").read_text(encoding="utf-8-sig")
        files = script.split("[Files]", 1)[1].split("[Icons]", 1)[0]
        self.assertNotIn("CacheDir", files)
        self.assertIn("DownloadTemporaryFile(", script)
        self.assertIn("GetSHA256OfFile(", script)
        self.assertIn("PB:CHECK:OK:", script)

    def test_offline_export(self):
        """安装包中的纯文本应允许离线核对第三方依赖、专有组件及获取途径。"""
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "NOTICES.txt"
            licenses.export(dest)
            text = dest.read_text(encoding="utf-8")
            for needle in ("2020-2021 illiliti", "VC_redist.x64.exe", "WebView2Loader",
                           "14.51.36247", "1991-2018 Unicode"):
                with self.subTest(needle=needle):
                    self.assertTrue(needle in text, needle)
