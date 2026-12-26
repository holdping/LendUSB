"""检查候选和正式版的版本顺序、发布认证及文件绑定。所有签名试验只用内存临时密钥。"""
import hashlib
import io
from contextlib import redirect_stderr
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from ci import windows_offline


class PackageVersions(TestCase):
    """候选版本可生成验收文件，但不能使用离线商业分发入口。"""

    def test_rc_is_local_only(self):
        """允许候选版执行离线包预检，不放宽正式版的分发条件。"""
        for action in ("build", "verify"):
            with patch("sys.argv", ["windows_offline", action, "--version", "1.0.0-rc.1"]), \
                    patch.object(windows_offline, "companion") as write:
                windows_offline.main()
                self.assertEqual(write.call_args.args[2], "1.0.0-rc.1")
        with patch("sys.argv", ["windows_offline", "distribution", "--version", "1.0.0-rc.1",
                                "--evidence", __file__]), redirect_stderr(io.StringIO()), \
                self.assertRaises(SystemExit):
            windows_offline.main()


class Signatures(TestCase):
    """签名必须绑定同一份文件名、程序内容及说明，不能从下载目录获取信任根。"""

    def test_verify_does_not_accept_replaced_files(self):
        """只更新摘要不足以让其他文件、说明或公钥通过验证。"""
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
        from ci import release

        with TemporaryDirectory() as temp:
            target = Path(temp) / "LendUSB-Setup-1.0.0-x64.exe"
            target.write_bytes(b"abc")
            checksum = Path(str(target) + ".sha256")
            checksum.write_text(f"{hashlib.sha256(b'abc').hexdigest()}  {target.name}\n")
            notes = Path(str(target) + ".notes.txt")
            notes.write_bytes(b"v1")
            key = Ed25519PrivateKey.generate()
            public = key.public_key().public_bytes_raw().hex()
            with self.assertRaises(ValueError):
                release.verify(target, public)
            release.sign(target, key, public)
            self.assertEqual(release.verify(target, public), hashlib.sha256(b"abc").hexdigest())
            with self.assertRaises(ValueError):
                release.verify(target, "aa" * 32)
            notes.write_bytes(b"v2")
            with self.assertRaises(ValueError):
                release.verify(target, public)
            notes.write_bytes(b"v1")
            target.write_bytes(b"xyz")
            checksum.write_text(f"{hashlib.sha256(b'xyz').hexdigest()}  {target.name}\n")
            with self.assertRaises(ValueError):
                release.verify(target, public)

    def test_rehearsal_cannot_be_used_as_release(self):
        """测试报告只接受测试清单和本次包摘要，正式校验不能自动信任其中的公钥。"""
        from ci import release
        with TemporaryDirectory() as temp:
            root = Path(temp)
            target = root / "LendUSB-Setup-1.0.0-rc.1-x64.exe"
            target.write_bytes(b"abc")
            Path(str(target) + ".sha256").write_text(f"{hashlib.sha256(b'abc').hexdigest()}  {target.name}\n")
            notes = root / "packaging/desktop-notes.txt"
            notes.parent.mkdir()
            notes.write_bytes(b"LendUSB 1.0.0-rc.1 Test\n")
            Path(str(target) + ".notes.txt").write_bytes(notes.read_bytes())
            report = root / "evidence"
            with patch.object(release, "ROOT", root), patch.object(release, "packages", return_value=[target]):
                release.rehearsal("1.0.0-rc.1", "amd64", report)
                self.assertFalse(Path(str(target) + ".sig").exists())
                release.check_rehearsal("1.0.0-rc.1", "amd64", report)
                with self.assertRaises(ValueError):
                    release.rehearsal("1.0.0", "amd64", root / "stable")
                Path(str(target) + ".notes.txt").write_bytes(b"unverified text")
                with self.assertRaises(ValueError):
                    release.check_rehearsal("1.0.0-rc.1", "amd64", report)
