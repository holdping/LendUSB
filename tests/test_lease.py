"""设备租约状态机的公共行为测试。"""

import unittest

from usb_bridge.lease import (
    DeviceDescriptor,
    DeviceState,
    LeaseErrorCode,
    LeaseException,
    LeaseManager,
)


class LeaseManagerTests(unittest.TestCase):
    """验证独占租约、fencing token、心跳和过期回收。"""

    def setUp(self):
        """为每个测试创建确定性 token 生成器和一个可共享设备。"""
        self.token_values = iter(
            [
                "lease-1",
                "fence-1",
                "lease-2",
                "fence-2",
            ]
        )
        self.manager = LeaseManager(token_factory=lambda: next(self.token_values))
        self.device = DeviceDescriptor(
            device_id="dev-1",
            display_name="UART probe",
            vid=0x1209,
            pid=0x0001,
            capabilities=("CONTROL", "BULK"),
        )
        self.manager.register(self.device)

    def test_claim_is_exclusive_and_activation_is_explicit(self):
        """同一设备只允许一个 client claim，激活前状态保持 RESERVED。"""
        lease = self.manager.claim("dev-1", "client-a", ttl_seconds=30, now=100)

        self.assertEqual(lease.state, DeviceState.RESERVED)
        self.assertEqual(self.manager.get_device("dev-1").state, DeviceState.RESERVED)
        with self.assertRaises(LeaseException) as context:
            self.manager.claim("dev-1", "client-b", ttl_seconds=30, now=101)
        self.assertEqual(context.exception.code, LeaseErrorCode.ALREADY_CLAIMED)

        active = self.manager.activate(lease.lease_id, lease.fencing_token, now=102)
        self.assertEqual(active.state, DeviceState.ACTIVE)

    def test_wrong_fencing_token_is_rejected(self):
        """旧 session 不能使用新的 fencing token 操作当前租约。"""
        lease = self.manager.claim("dev-1", "client-a", ttl_seconds=30, now=100)

        with self.assertRaises(LeaseException) as context:
            self.manager.heartbeat(lease.lease_id, "stale", now=105)
        self.assertEqual(context.exception.code, LeaseErrorCode.STALE_LEASE)

    def test_expired_lease_returns_device_to_shareable(self):
        """租约超过 TTL 后设备回到可共享状态并返回回收的 lease id。"""
        lease = self.manager.claim("dev-1", "client-a", ttl_seconds=10, now=100)
        self.manager.activate(lease.lease_id, lease.fencing_token, now=100)

        expired = self.manager.expire(now=111)

        self.assertEqual(expired, [lease.lease_id])
        self.assertEqual(self.manager.get_device("dev-1").state, DeviceState.SHAREABLE)

    def test_release_is_idempotent_for_same_fencing_token(self):
        """主动 release 后重复释放返回已释放结果，不保留设备占用。"""
        lease = self.manager.claim("dev-1", "client-a", ttl_seconds=30, now=100)
        self.manager.activate(lease.lease_id, lease.fencing_token, now=100)

        self.assertTrue(self.manager.release(lease.lease_id, lease.fencing_token, now=101))
        self.assertFalse(self.manager.release(lease.lease_id, lease.fencing_token, now=102))
        self.assertEqual(self.manager.get_device("dev-1").state, DeviceState.SHAREABLE)


if __name__ == "__main__":
    unittest.main()
