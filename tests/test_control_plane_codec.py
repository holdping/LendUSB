"""控制面 Protobuf codec 的跨语言兼容契约测试。

这些测试使用仓库内固定 fixture 作为 wire source of truth。Python codec 必须
能够生成完全相同的字节，并能忽略合法未知字段，同时拒绝截断和非法 varint。
"""

from __future__ import annotations

from pathlib import Path
import unittest

from usb_bridge.control_plane import (
    Capability,
    ClaimGrant,
    CodecError,
    DeviceState,
    ErrorCode,
    ErrorMessage,
    Hello,
    Mode,
    Platform,
    decode_claim_grant,
    decode_error,
    decode_hello,
    encode_claim_grant,
    encode_error,
    encode_hello,
)


FIXTURES = Path(__file__).parent / "fixtures" / "control_plane"


class ControlPlaneCodecTests(unittest.TestCase):
    """验证固定 protobuf wire bytes 和应用层约束。"""

    def test_hello_matches_frozen_fixture(self) -> None:
        """HELLO 的 canonical encoding 必须与共享 fixture 完全一致。"""
        message = Hello(
            protocol_versions=(1,),
            agent_version="usbbridge-1.0.0",
            node_id=bytes.fromhex("00112233445566778899aabbccddeeff"),
            platform=Platform.LINUX,
            architecture="x86_64",
            modes=(Mode.SDK,),
            nonce=bytes(range(32)),
        )
        expected = (FIXTURES / "hello.bin").read_bytes()
        self.assertEqual(encode_hello(message), expected)
        self.assertEqual(decode_hello(expected), message)

    def test_claim_grant_matches_frozen_fixture(self) -> None:
        """CLAIM_GRANT 的 bytes token 和 uint64 时间戳必须跨语言稳定。"""
        message = ClaimGrant(
            device_id=bytes(range(0x10, 0x20)),
            lease_id=bytes(range(0x20, 0x30)),
            fencing_token=bytes.fromhex("0102030405060708"),
            expires_at_unix_ms=1_700_000_000_123,
            data_endpoint="tcp://host:443",
            data_token=bytes(range(0xA0, 0xB0)),
            state=DeviceState.ACTIVE,
        )
        expected = (FIXTURES / "claim_grant.bin").read_bytes()
        self.assertEqual(encode_claim_grant(message), expected)
        self.assertEqual(decode_claim_grant(expected), message)

    def test_error_matches_frozen_fixture(self) -> None:
        """ERROR 只使用稳定枚举值和机器可读 detail_id。"""
        message = ErrorMessage(
            code=ErrorCode.STALE_LEASE,
            retryable=True,
            retry_after_ms=250,
            detail_id="lease.expired",
        )
        expected = (FIXTURES / "error.bin").read_bytes()
        self.assertEqual(encode_error(message), expected)
        self.assertEqual(decode_error(expected), message)

    def test_unknown_field_is_ignored(self) -> None:
        """新版本追加未知字段时，旧 decoder 仍能读取已冻结字段。"""
        expected = (FIXTURES / "hello.bin").read_bytes()
        with_unknown = expected + bytes.fromhex("9a060178")
        self.assertEqual(decode_hello(with_unknown), decode_hello(expected))

    def test_invalid_varint_and_truncated_length_are_rejected(self) -> None:
        """非法 varint、长度溢出和截断 payload 不能进入业务层。"""
        with self.assertRaises(CodecError):
            decode_error(bytes.fromhex("088080808080808080808002"))
        with self.assertRaises(CodecError):
            decode_error(bytes.fromhex("1a05aa"))

    def test_semantic_constraints_are_enforced(self) -> None:
        """字段长度、枚举和 TTL 约束必须在 codec 边界执行。"""
        with self.assertRaises(CodecError):
            encode_hello(
                Hello(
                    protocol_versions=(),
                    agent_version="usbbridge-1.0.0",
                    node_id=bytes(16),
                    platform=Platform.LINUX,
                    architecture="x86_64",
                    modes=(Mode.SDK,),
                    nonce=bytes(32),
                )
            )
        with self.assertRaises(CodecError):
            encode_claim_grant(
                ClaimGrant(
                    device_id=bytes(16),
                    lease_id=bytes(16),
                    fencing_token=b"short",
                    expires_at_unix_ms=1,
                    data_endpoint="tcp://host:443",
                    data_token=bytes(16),
                    state=DeviceState.ACTIVE,
                )
            )


if __name__ == "__main__":
    unittest.main()
