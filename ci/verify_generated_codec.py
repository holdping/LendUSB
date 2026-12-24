"""验证 protoc 生成的 Python message class 与手写 codec 的 wire 兼容性。

脚本只读取 CI 临时目录中的生成文件和仓库内冻结 fixture，不把生成产物
写回源码目录。每个 fixture 都执行生成代码编码、生成代码解码和手写 codec
解码三条路径，确保字段编号、packed 约定和默认值处理保持一致。
"""

from __future__ import annotations

import argparse
import importlib.util
from pathlib import Path
import sys
from types import ModuleType


REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
SOURCE_ROOT = REPOSITORY_ROOT / "src"
FIXTURE_ROOT = REPOSITORY_ROOT / "tests" / "fixtures" / "control_plane"

if str(SOURCE_ROOT) not in sys.path:
    sys.path.insert(0, str(SOURCE_ROOT))

from usb_bridge.control_plane import (
    ClaimGrant,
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


def load_generated_module(generated_root: Path) -> ModuleType:
    """从 protoc 输出目录中加载唯一的 control_plane_pb2 模块。"""
    candidates = sorted(generated_root.rglob("control_plane_pb2.py"))
    if len(candidates) != 1:
        raise AssertionError(
            "expected exactly one generated control_plane_pb2.py, "
            f"found {len(candidates)} under {generated_root}"
        )
    spec = importlib.util.spec_from_file_location(
        "usbbridge_control_v1_generated", candidates[0]
    )
    if spec is None or spec.loader is None:
        raise AssertionError(f"cannot load generated module {candidates[0]}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def parse_generated(message_type: type, payload: bytes):
    """用生成 message class 解析单个完整 payload。"""
    message = message_type()
    message.ParseFromString(payload)
    return message


def verify_hello(generated: ModuleType) -> None:
    """验证 HELLO 的生成编码、生成解码和手写 codec 解码。"""
    expected = (FIXTURE_ROOT / "hello.bin").read_bytes()
    message = generated.Hello(
        protocol_versions=[1],
        agent_version="usbbridge-1.0.0",
        node_id=bytes.fromhex("00112233445566778899aabbccddeeff"),
        platform=1,
        architecture="x86_64",
        modes=[2],
        nonce=bytes(range(32)),
    )
    generated_wire = message.SerializeToString(deterministic=True)
    if generated_wire != expected:
        raise AssertionError("generated HELLO bytes differ from hello.bin")

    hand_written = Hello(
        protocol_versions=(1,),
        agent_version="usbbridge-1.0.0",
        node_id=bytes.fromhex("00112233445566778899aabbccddeeff"),
        platform=Platform.LINUX,
        architecture="x86_64",
        modes=(Mode.SDK,),
        nonce=bytes(range(32)),
    )
    hand_written_wire = encode_hello(hand_written)
    if hand_written_wire != expected:
        raise AssertionError("handwritten HELLO bytes differ from hello.bin")

    parsed = parse_generated(generated.Hello, hand_written_wire)
    decoded = decode_hello(expected)
    if tuple(parsed.protocol_versions) != decoded.protocol_versions:
        raise AssertionError("generated HELLO decoder changed protocol_versions")
    if parsed.agent_version != decoded.agent_version:
        raise AssertionError("generated HELLO decoder changed agent_version")
    if bytes(parsed.node_id) != decoded.node_id:
        raise AssertionError("generated HELLO decoder changed node_id")
    if parsed.platform != int(decoded.platform):
        raise AssertionError("generated HELLO decoder changed platform")
    if parsed.architecture != decoded.architecture:
        raise AssertionError("generated HELLO decoder changed architecture")
    if tuple(parsed.modes) != tuple(int(mode) for mode in decoded.modes):
        raise AssertionError("generated HELLO decoder changed modes")
    if bytes(parsed.nonce) != decoded.nonce:
        raise AssertionError("generated HELLO decoder changed nonce")


def verify_claim_grant(generated: ModuleType) -> None:
    """验证 CLAIM_GRANT 的 bytes、uint64 和 enum 字段。"""
    expected = (FIXTURE_ROOT / "claim_grant.bin").read_bytes()
    message = generated.ClaimGrant(
        device_id=bytes(range(0x10, 0x20)),
        lease_id=bytes(range(0x20, 0x30)),
        fencing_token=bytes.fromhex("0102030405060708"),
        expires_at_unix_ms=1_700_000_000_123,
        data_endpoint="tcp://host:443",
        data_token=bytes(range(0xA0, 0xB0)),
        state=3,
    )
    generated_wire = message.SerializeToString(deterministic=True)
    if generated_wire != expected:
        raise AssertionError("generated CLAIM_GRANT bytes differ from claim_grant.bin")

    hand_written = ClaimGrant(
        device_id=bytes(range(0x10, 0x20)),
        lease_id=bytes(range(0x20, 0x30)),
        fencing_token=bytes.fromhex("0102030405060708"),
        expires_at_unix_ms=1_700_000_000_123,
        data_endpoint="tcp://host:443",
        data_token=bytes(range(0xA0, 0xB0)),
        state=DeviceState.ACTIVE,
    )
    hand_written_wire = encode_claim_grant(hand_written)
    if hand_written_wire != expected:
        raise AssertionError("handwritten CLAIM_GRANT bytes differ from claim_grant.bin")

    parsed = parse_generated(generated.ClaimGrant, hand_written_wire)
    decoded = decode_claim_grant(expected)
    if bytes(parsed.device_id) != decoded.device_id:
        raise AssertionError("generated CLAIM_GRANT decoder changed device_id")
    if bytes(parsed.lease_id) != decoded.lease_id:
        raise AssertionError("generated CLAIM_GRANT decoder changed lease_id")
    if bytes(parsed.fencing_token) != decoded.fencing_token:
        raise AssertionError("generated CLAIM_GRANT decoder changed fencing_token")
    if parsed.expires_at_unix_ms != decoded.expires_at_unix_ms:
        raise AssertionError("generated CLAIM_GRANT decoder changed uint64 timestamp")
    if parsed.data_endpoint != decoded.data_endpoint:
        raise AssertionError("generated CLAIM_GRANT decoder changed data_endpoint")
    if bytes(parsed.data_token) != decoded.data_token:
        raise AssertionError("generated CLAIM_GRANT decoder changed data_token")
    if parsed.state != int(decoded.state):
        raise AssertionError("generated CLAIM_GRANT decoder changed state")


def verify_error(generated: ModuleType) -> None:
    """验证嵌套 Error.Code、bool 和 retry_after_ms 字段。"""
    expected = (FIXTURE_ROOT / "error.bin").read_bytes()
    message = generated.Error(
        code=5,
        retryable=True,
        retry_after_ms=250,
        detail_id="lease.expired",
    )
    generated_wire = message.SerializeToString(deterministic=True)
    if generated_wire != expected:
        raise AssertionError("generated ERROR bytes differ from error.bin")

    hand_written = ErrorMessage(
        code=ErrorCode.STALE_LEASE,
        retryable=True,
        retry_after_ms=250,
        detail_id="lease.expired",
    )
    hand_written_wire = encode_error(hand_written)
    if hand_written_wire != expected:
        raise AssertionError("handwritten ERROR bytes differ from error.bin")

    parsed = parse_generated(generated.Error, hand_written_wire)
    decoded = decode_error(expected)
    if parsed.code != int(decoded.code):
        raise AssertionError("generated ERROR decoder changed code")
    if parsed.retryable != decoded.retryable:
        raise AssertionError("generated ERROR decoder changed retryable")
    if parsed.retry_after_ms != decoded.retry_after_ms:
        raise AssertionError("generated ERROR decoder changed retry_after_ms")
    if parsed.detail_id != decoded.detail_id:
        raise AssertionError("generated ERROR decoder changed detail_id")


def verify_generated_compatibility(generated_root: Path) -> None:
    """执行全部冻结 fixture 的生成代码与手写 codec 兼容性检查。"""
    generated = load_generated_module(generated_root)
    if generated.DESCRIPTOR.package != "usbbridge.control.v1":
        raise AssertionError("generated module has an unexpected protobuf package")
    expected_messages = {
        "Limits",
        "Hello",
        "HelloAck",
        "Auth",
        "AuthResult",
        "DeviceSummary",
        "DeviceListResult",
        "Claim",
        "ClaimGrant",
        "OpenData",
        "DataReady",
        "Heartbeat",
        "HeartbeatAck",
        "Release",
        "Released",
        "Error",
    }
    generated_messages = set(generated.DESCRIPTOR.message_types_by_name)
    if generated_messages != expected_messages:
        raise AssertionError(
            "generated module does not cover the frozen message set: "
            f"{sorted(generated_messages)}"
        )
    verify_hello(generated)
    verify_claim_grant(generated)
    verify_error(generated)


def parse_arguments() -> argparse.Namespace:
    """解析 CI 传入的 protoc 输出目录。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--generated-dir",
        type=Path,
        required=True,
        help="protoc --python_out 生成文件所在目录",
    )
    return parser.parse_args()


def main() -> int:
    """运行验证并返回适合 CI 的退出码。"""
    arguments = parse_arguments()
    verify_generated_compatibility(arguments.generated_dir)
    print("generated protobuf code matches handwritten codec fixtures")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
