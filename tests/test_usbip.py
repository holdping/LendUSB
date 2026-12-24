"""USB/IP URB 模拟传输的公共行为测试。"""

import unittest

from usb_bridge.usbip import (
    ECONNRESET,
    FakeUsbDevice,
    TransferType,
    UsbDirection,
    UsbIpSession,
    Urb,
)


class UsbIpSessionTests(unittest.TestCase):
    """验证 control、bulk、interrupt 和 unlink 的最小语义。"""

    def test_bulk_out_is_recorded_and_in_reads_registered_payload(self):
        """bulk OUT 写入设备，随后 bulk IN 能读取设备准备的 payload。"""
        device = FakeUsbDevice(in_payloads={0x81: b"reply"})
        session = UsbIpSession(device, auto_complete=True)

        out = session.submit(
            Urb(
                seqnum=1,
                devid=1,
                direction=UsbDirection.OUT,
                endpoint=1,
                transfer_type=TransferType.BULK,
                payload=b"request",
            )
        )
        incoming = session.submit(
            Urb(
                seqnum=2,
                devid=1,
                direction=UsbDirection.IN,
                endpoint=0x81,
                transfer_type=TransferType.BULK,
                transfer_length=5,
            )
        )

        self.assertEqual(out.status, 0)
        self.assertEqual(device.out_payloads[1], b"request")
        self.assertEqual(incoming.payload, b"reply")
        self.assertEqual(incoming.actual_length, 5)

    def test_interrupt_transfer_uses_endpoint_specific_payload(self):
        """interrupt IN 应保留端点和数据长度语义。"""
        device = FakeUsbDevice(in_payloads={0x82: b"key"})
        session = UsbIpSession(device, auto_complete=True)

        completion = session.submit(
            Urb(
                seqnum=3,
                devid=1,
                direction=UsbDirection.IN,
                endpoint=0x82,
                transfer_type=TransferType.INTERRUPT,
                transfer_length=16,
            )
        )

        self.assertEqual(completion.transfer_type, TransferType.INTERRUPT)
        self.assertEqual(completion.payload, b"key")

    def test_unlink_cancels_pending_request_without_submit_completion(self):
        """UNLINK 成功时返回 ECONNRESET，并移除原始 pending request。"""
        session = UsbIpSession(FakeUsbDevice(), auto_complete=False)
        session.submit(
            Urb(
                seqnum=9,
                devid=1,
                direction=UsbDirection.OUT,
                endpoint=1,
                transfer_type=TransferType.CONTROL,
                payload=b"pending",
            )
        )

        result = session.unlink(seqnum=10, unlink_seqnum=9)

        self.assertEqual(result.status, -ECONNRESET)
        self.assertIsNone(session.complete_pending(9))


if __name__ == "__main__":
    unittest.main()
