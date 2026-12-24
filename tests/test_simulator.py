"""P0 Host 和 Client 的端到端模拟测试。"""

import unittest

from usb_bridge.lease import DeviceDescriptor
from usb_bridge.simulator import P0Client, P0Host


class P0SimulatorTests(unittest.TestCase):
    """验证控制面从认证到 claim、数据通道、心跳和 release 的完整主路径。"""

    def test_client_can_auth_list_claim_open_data_heartbeat_and_release(self):
        """一个经过认证的 client 可以独占设备、打开数据通道并安全释放。"""
        host = P0Host(auth_tokens={"client-a": "pairing-code"})
        host.add_device(
            DeviceDescriptor(
                device_id="dev-1",
                display_name="Debug UART",
                vid=0x1209,
                pid=0x0001,
                capabilities=("CONTROL", "BULK"),
            )
        )
        client = P0Client(host, client_id="client-a", auth_token="pairing-code")

        client.connect()
        devices = client.list_devices()
        lease = client.claim("dev-1", ttl_seconds=30, now=100)
        self.assertEqual(devices[0]["device_id"], "dev-1")
        self.assertEqual(lease["state"], "RESERVED")
        self.assertTrue(client.open_data(now=102))
        self.assertTrue(client.heartbeat(now=105))
        self.assertTrue(client.release(now=106))

    def test_unknown_client_cannot_enumerate_devices(self):
        """未认证 client 不能取得设备列表。"""
        host = P0Host(auth_tokens={"client-a": "pairing-code"})
        client = P0Client(host, client_id="intruder", auth_token="wrong")

        with self.assertRaises(PermissionError):
            client.connect()


if __name__ == "__main__":
    unittest.main()
