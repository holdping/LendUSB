"""USB/IP RET_SUBMIT 和 RET_UNLINK 响应帧测试。"""

import unittest

from usb_bridge.usbip import TransferType, UsbDirection, UrbCompletion, UnlinkResult
from usb_bridge.usbip_wire import (
    UsbIpWireError,
    decode_ret_submit,
    decode_ret_unlink,
    encode_ret_submit,
    encode_ret_unlink,
)


class UsbIpResponseWireTests(unittest.TestCase):
    """验证服务端返回帧中的状态、实际长度和取消语义。"""

    def test_ret_submit_in_round_trip_preserves_payload_and_status(self):
        """IN completion 的 payload 和 status 应完整往返。"""
        completion = UrbCompletion(
            seqnum=21,
            status=0,
            actual_length=5,
            payload=b"reply",
            transfer_type=TransferType.BULK,
        )

        decoded = decode_ret_submit(encode_ret_submit(completion, UsbDirection.IN), UsbDirection.IN)

        self.assertEqual(decoded, completion)

    def test_ret_submit_out_rejects_unexpected_payload(self):
        """OUT completion 不应携带服务端 payload。"""
        completion = UrbCompletion(seqnum=22, status=0, actual_length=0)
        frame = bytearray(encode_ret_submit(completion, UsbDirection.OUT))
        frame.extend(b"unexpected")

        with self.assertRaises(UsbIpWireError):
            decode_ret_submit(bytes(frame), UsbDirection.OUT)

    def test_ret_unlink_round_trip_preserves_negative_status(self):
        """取消成功时的 -ECONNRESET 必须保留有符号状态。"""
        result = UnlinkResult(seqnum=23, unlink_seqnum=21, status=-104)

        self.assertEqual(decode_ret_unlink(encode_ret_unlink(result), unlink_seqnum=21), result)


if __name__ == "__main__":
    unittest.main()
