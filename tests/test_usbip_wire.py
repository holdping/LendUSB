"""USB/IP v1.1.1 基本帧编解码的公共行为测试。"""

import unittest

from usb_bridge.usbip import TransferType, UsbDirection, Urb
from usb_bridge.usbip_wire import (
    USBIP_CMD_SUBMIT,
    USBIP_CMD_UNLINK,
    UsbIpWireError,
    decode_submit,
    decode_unlink,
    encode_submit,
    encode_unlink,
)


class UsbIpWireTests(unittest.TestCase):
    """验证 URB 基本头、payload 方向和 unlink 字段。"""

    def test_submit_out_round_trip_preserves_payload(self):
        """OUT submit 的 transfer buffer 应出现在 wire payload 中。"""
        urb = Urb(
            seqnum=11,
            devid=0x00010002,
            direction=UsbDirection.OUT,
            endpoint=2,
            transfer_type=TransferType.BULK,
            payload=b"hello",
        )

        encoded = encode_submit(urb)
        decoded = decode_submit(encoded)

        self.assertEqual(int.from_bytes(encoded[:4], "big"), USBIP_CMD_SUBMIT)
        self.assertEqual(decoded, urb)

    def test_submit_in_round_trip_has_declared_length_without_payload(self):
        """IN submit 只声明 transfer length，数据由 RET_SUBMIT 返回。"""
        urb = Urb(
            seqnum=12,
            devid=3,
            direction=UsbDirection.IN,
            endpoint=0x81,
            transfer_type=TransferType.INTERRUPT,
            transfer_length=64,
        )

        decoded = decode_submit(encode_submit(urb))

        self.assertEqual(decoded.direction, UsbDirection.IN)
        self.assertEqual(decoded.transfer_length, 64)
        self.assertEqual(decoded.payload, b"")

    def test_unlink_round_trip_and_unknown_command_rejected(self):
        """UNLINK 必须保留目标 seqnum，未知 command 不能被接受。"""
        encoded = encode_unlink(seqnum=13, unlink_seqnum=12)
        self.assertEqual(decode_unlink(encoded), (13, 12))
        corrupted = bytearray(encoded)
        corrupted[0:4] = (0x7FFF).to_bytes(4, "big")
        with self.assertRaises(UsbIpWireError):
            decode_unlink(bytes(corrupted))


if __name__ == "__main__":
    unittest.main()
