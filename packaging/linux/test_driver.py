"""只测试本地服务边界。使用临时目录和模拟工具，不操作内核、真实设备或系统授权。"""
import os
import socket
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import driver


class DriverTests(unittest.TestCase):
    """覆盖入站身份、配置权限、原生参数、命名空间及端口归属。"""

    def test_local_identity(self):
        """身份来自内核，角色文件无法指定第二个用户。"""
        conn, other = socket.socketpair()
        with conn, other:
            self.assertEqual(driver.peer(conn), os.getuid())
        self.assertTrue(driver.allowed("1000 both\n", 1000, "share"))
        for roles in ("1001 both", "1000 connect", "1000 share\n1001 both", "0 both"):
            self.assertFalse(driver.allowed(roles, 1000, "share"))

    def test_request(self):
        """不接受任意路径、主机、shell 片段和特权端口。"""
        self.assertEqual(driver.parse(b"attach 61000 7-2.1\n"), ("connect", ["attach","61000","7-2.1"]))
        self.assertEqual(driver.parse(b"detach 0\n"), ("connect", ["detach","0"]))
        self.assertEqual(driver.parse(b"bind 7-2\n"), ("share", ["bind","7-2"]))
        for bad in ("detach -1","bind ../../x","unbind 1-1;id","port\nbind 1-1",
                    "attach 80 7-2","attach 65536 7-2","attach 127.0.0.1 7-2","port "):
            with self.assertRaises(PermissionError):
                driver.parse((bad+"\n").encode())

    def test_import(self):
        """拒绝枚举、截断、非法填充及非规范总线号。"""
        request = bytes.fromhex("0111800300000000") + b"7-2".ljust(32,b"\0")
        self.assertEqual(driver.import_bus(request),"7-2")
        for bad in (request[:-1], request[:-1]+b"x", request[:3]+b"\x05"+request[4:],
                    request[:8]+b"../".ljust(32,b"\0")):
            with self.assertRaises(PermissionError):
                driver.import_bus(bad)

    def test_detach_owner(self):
        """仅允许断开本机服务记录与内核工具回读一致的端口。"""
        with tempfile.TemporaryDirectory() as work, patch.object(driver, "STATE", Path(work)):
            sample = b"Port 00: <Port in Use>\n  1-1 -> usbip://127.0.0.1:45000/7-2\n"
            with patch.object(driver,"tool_call",return_value=sample) as tool:
                driver.remember(1000,"45000","7-2")
                for user, text in ((1001,sample),(1000,sample.replace(b"45000",b"45001")),
                                   (1000,sample.replace(b"127.0.0.1",b"10.0.0.10"))):
                    tool.return_value=text
                    with self.assertRaises(PermissionError):
                        driver.execute(user,["detach","0"])
                tool.return_value=sample
                driver.execute(1000,["detach","0"])
                tool.assert_called_with("detach","-p","0")

    def test_isolation(self):
        """共享端拒绝在主机网络启动原生监听。"""
        with self.assertRaises(PermissionError):
            driver.check_namespace(os.readlink("/proc/self/ns/net"), {"lo","eth0"})
        with self.assertRaises(PermissionError):
            driver.check_namespace(os.readlink("/proc/1/ns/net"), {"lo"})

    def test_optional_tcp6(self):
        """IPv6 未编入内核时缺失 tcp6 合法，权限错误和缺失 IPv4 信息必须拒绝。"""
        with patch.object(Path, "read_text", side_effect=["sl local_address", FileNotFoundError()]):
            self.assertEqual(list(driver.listeners()), [])
        with patch.object(Path, "read_text", side_effect=["sl local_address", PermissionError()]):
            with self.assertRaises(PermissionError):
                list(driver.listeners())
        with patch.object(Path, "read_text", side_effect=FileNotFoundError()):
            with self.assertRaises(FileNotFoundError):
                list(driver.listeners())

    def test_attach(self):
        """仅连接同一用户拥有的环回监听，Linux 参数不含 Windows 专用开关。"""
        with socket.socket() as listener, patch.object(driver,"tool_call") as tool, tempfile.TemporaryDirectory() as work, patch.object(driver,"STATE", Path(work)):
            listener.bind(("127.0.0.1",0))
            listener.listen()
            port=str(listener.getsockname()[1])
            tool.side_effect = [b"", b"Port 00: <Port Initializing>\n",
                f"Port 00: <Port in Use>\n  1-1 -> usbip://127.0.0.1:{port}/7-2\n".encode()]
            with self.assertRaises(PermissionError):
                driver.execute(os.getuid()+1,["attach",port,"7-2"])
            driver.execute(os.getuid(),["attach",port,"7-2"])
            self.assertEqual(tool.call_args_list[0].args, ("--tcp-port",port,"attach","-r","127.0.0.1","-b","7-2"))
            self.assertEqual([call.args for call in tool.call_args_list[1:]], [("port",), ("port",)])
            self.assertEqual((Path(work)/"0").read_text(), f"{os.getuid()} {port} 7-2")
