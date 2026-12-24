"""P0 协议 envelope 的公共行为测试。"""

import unittest

from usb_bridge.protocol import (
    MAX_PAYLOAD_LEN,
    Envelope,
    FrameDecoder,
    MessageKind,
    ProtocolError,
)


class EnvelopeTests(unittest.TestCase):
    """验证固定头、JSON 诊断 payload 和增量解码的公共 seam。"""

    def test_round_trip_preserves_network_order_fields_and_payload(self):
        """已编码的 envelope 应恢复全部字段和非 ASCII payload。"""
        original = Envelope(
            kind=MessageKind.HELLO,
            request_id=42,
            flags=3,
            payload={"platform": "嵌入式", "modes": ["SDK", "TRANSPARENT"]},
        )

        decoded = Envelope.decode(original.encode())

        self.assertEqual(decoded, original)

    def test_frame_decoder_handles_partial_frames(self):
        """网络分片不得导致半帧被提前交给上层。"""
        frame = Envelope(MessageKind.HEARTBEAT, 7, payload={"lease_id": "L1"}).encode()
        decoder = FrameDecoder()

        self.assertEqual(decoder.feed(frame[:5]), [])
        self.assertEqual(decoder.feed(frame[5:]), [Envelope.decode(frame)])

    def test_decode_rejects_trailing_bytes(self):
        """单帧解码接口应拒绝尾随数据，避免帧边界被调用方误用。"""
        frame = Envelope(MessageKind.RELEASE, 8, payload={}).encode()

        with self.assertRaises(ProtocolError):
            Envelope.decode(frame + b"tail")

    def test_decode_rejects_unknown_message_kind(self):
        """未知消息类型必须在协议层失败，不能按已知类型猜测。"""
        frame = bytearray(Envelope(MessageKind.RELEASE, 9, payload={}).encode())
        frame[6:8] = (0x7FFF).to_bytes(2, "big")

        with self.assertRaises(ProtocolError):
            Envelope.decode(bytes(frame))

    def test_encode_rejects_payload_above_limit(self):
        """超出上限的 payload 不得触发未受控内存增长。"""
        with self.assertRaises(ProtocolError):
            Envelope(MessageKind.ERROR, 10, payload={"blob": "x" * MAX_PAYLOAD_LEN}).encode()


if __name__ == "__main__":
    unittest.main()
