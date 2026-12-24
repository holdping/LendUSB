"""无运行时依赖的 USB Bridge 控制面 Protobuf codec。

本模块只实现冻结 schema 的 canonical wire encoding。它刻意不依赖
``google.protobuf``，让桌面模拟器和小型固件可以共享同一组 fixture。未知
字段会被安全跳过，已知字段则在进入业务状态机前执行长度、枚举和范围校验。
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import IntEnum
from typing import Iterable, Iterator, Sequence


MAX_PROTOBUF_BYTES = 1 << 20
MAX_STRING_BYTES = 256
MAX_TOKEN_BYTES = 64
MAX_REPEATED_VALUES = 8


class CodecError(ValueError):
    """表示 Protobuf wire bytes 或业务约束无效。"""


class Platform(IntEnum):
    """控制面对端平台枚举，数值与 proto 文件永久对应。"""

    UNSPECIFIED = 0
    LINUX = 1
    WINDOWS = 2
    MACOS = 3
    EMBEDDED = 4


class Mode(IntEnum):
    """设备共享模式枚举。"""

    UNSPECIFIED = 0
    TRANSPARENT = 1
    SDK = 2


class DeviceState(IntEnum):
    """设备租约状态枚举。"""

    UNSPECIFIED = 0
    SHAREABLE = 1
    RESERVED = 2
    ACTIVE = 3
    BLOCKED = 4
    OFFLINE = 5


class Capability(IntEnum):
    """USB 端点能力枚举。"""

    UNSPECIFIED = 0
    CONTROL = 1
    BULK = 2
    INTERRUPT = 3
    ISOCHRONOUS = 4


class ErrorCode(IntEnum):
    """机器可读错误码，编号一旦发布不得重新解释。"""

    UNSPECIFIED = 0
    UNAUTHENTICATED = 1
    PERMISSION_DENIED = 2
    NOT_FOUND = 3
    ALREADY_CLAIMED = 4
    STALE_LEASE = 5
    UNSUPPORTED = 6
    INVALID_ARGUMENT = 7
    RESOURCE_EXHAUSTED = 8
    DEVICE_GONE = 9
    DRIVER_BUSY = 10
    TRANSFER_FAILED = 11
    TRANSPORT_UNAVAILABLE = 12
    INTERNAL = 13


@dataclass(frozen=True)
class Hello:
    """HELLO 请求的冻结字段。"""

    protocol_versions: tuple[int, ...]
    agent_version: str
    node_id: bytes
    platform: Platform
    architecture: str
    modes: tuple[Mode, ...]
    nonce: bytes


@dataclass(frozen=True)
class ClaimGrant:
    """CLAIM_GRANT 响应的冻结字段。"""

    device_id: bytes
    lease_id: bytes
    fencing_token: bytes
    expires_at_unix_ms: int
    data_endpoint: str
    data_token: bytes
    state: DeviceState


@dataclass(frozen=True)
class ErrorMessage:
    """ERROR 响应的冻结字段。"""

    code: ErrorCode
    retryable: bool = False
    retry_after_ms: int = 0
    detail_id: str = ""


def _encode_varint(value: int) -> bytes:
    """编码一个无符号、最短形式的 64 位 varint。"""
    if not isinstance(value, int) or isinstance(value, bool) or not 0 <= value <= 0xFFFFFFFFFFFFFFFF:
        raise CodecError("varint value out of range")
    output = bytearray()
    while value >= 0x80:
        output.append((value & 0x7F) | 0x80)
        value >>= 7
    output.append(value)
    return bytes(output)


def _decode_varint(data: bytes, offset: int) -> tuple[int, int]:
    """读取一个 canonical varint，拒绝截断、溢出和过长表示。"""
    start = offset
    value = 0
    for shift in range(0, 70, 7):
        if offset >= len(data):
            raise CodecError("truncated varint")
        current = data[offset]
        offset += 1
        if shift == 63 and current > 1:
            raise CodecError("varint exceeds uint64")
        value |= (current & 0x7F) << shift
        if current < 0x80:
            encoded = _encode_varint(value)
            if data[start:offset] != encoded:
                raise CodecError("non-canonical varint")
            return value, offset
    raise CodecError("varint is too long")


def _encode_key(field_number: int, wire_type: int) -> bytes:
    """编码字段 key，并限制到 Protobuf 合法字段号和 wire type。"""
    if not 1 <= field_number <= 0x1FFFFFFF:
        raise CodecError("field number out of range")
    if wire_type not in (0, 1, 2, 5):
        raise CodecError("unsupported wire type")
    return _encode_varint((field_number << 3) | wire_type)


def _field_varint(field_number: int, value: int) -> bytes:
    """构造 varint 字段。"""
    return _encode_key(field_number, 0) + _encode_varint(value)


def _field_bytes(field_number: int, value: bytes) -> bytes:
    """构造 length-delimited bytes 字段。"""
    if len(value) > MAX_PROTOBUF_BYTES:
        raise CodecError("bytes field exceeds maximum length")
    return _encode_key(field_number, 2) + _encode_varint(len(value)) + value


def _field_string(field_number: int, value: str) -> bytes:
    """构造 UTF-8 字符串字段并检查长度。"""
    try:
        encoded = value.encode("utf-8")
    except UnicodeEncodeError as error:
        raise CodecError("string is not valid UTF-8") from error
    if len(encoded) > MAX_STRING_BYTES:
        raise CodecError("string field exceeds maximum length")
    return _field_bytes(field_number, encoded)


def _field_packed_varints(field_number: int, values: Sequence[int]) -> bytes:
    """以 proto3 默认 packed 形式编码 repeated uint32/enum 字段。"""
    payload = b"".join(_encode_varint(value) for value in values)
    return _field_bytes(field_number, payload)


def _iter_fields(data: bytes) -> Iterator[tuple[int, int, int | bytes]]:
    """遍历字段并跳过未知字段，同时严格检查边界。"""
    if len(data) > MAX_PROTOBUF_BYTES:
        raise CodecError("message exceeds maximum length")
    offset = 0
    while offset < len(data):
        key, offset = _decode_varint(data, offset)
        field_number = key >> 3
        wire_type = key & 0x07
        if field_number == 0:
            raise CodecError("field number zero is invalid")
        if wire_type == 0:
            value, offset = _decode_varint(data, offset)
        elif wire_type == 1:
            if len(data) - offset < 8:
                raise CodecError("truncated fixed64 field")
            value = data[offset : offset + 8]
            offset += 8
        elif wire_type == 2:
            length, offset = _decode_varint(data, offset)
            if length > MAX_PROTOBUF_BYTES or length > len(data) - offset:
                raise CodecError("length-delimited field is truncated")
            value = data[offset : offset + length]
            offset += length
        elif wire_type == 5:
            if len(data) - offset < 4:
                raise CodecError("truncated fixed32 field")
            value = data[offset : offset + 4]
            offset += 4
        else:
            raise CodecError("groups and unknown wire types are unsupported")
        yield field_number, wire_type, value


def _require_bytes(value: bytes, length: int, name: str) -> bytes:
    """检查固定长度 bytes 字段。"""
    if not isinstance(value, (bytes, bytearray, memoryview)):
        raise CodecError(f"{name} must be bytes")
    if len(value) != length:
        raise CodecError(f"{name} must be {length} bytes")
    return bytes(value)


def _require_string(value: str, name: str, maximum: int = MAX_STRING_BYTES) -> str:
    """检查非空 UTF-8 字符串的编码长度。"""
    if not isinstance(value, str):
        raise CodecError(f"{name} must be a string")
    encoded_length = len(value.encode("utf-8"))
    if not 1 <= encoded_length <= maximum:
        raise CodecError(f"{name} length is out of range")
    return value


def _enum_value(enum_type: type[IntEnum], value: int, name: str) -> IntEnum:
    """把 wire enum 转为强类型并拒绝未知业务值。"""
    try:
        result = enum_type(value)
    except (TypeError, ValueError) as error:
        raise CodecError(f"{name} has unknown enum value") from error
    if result.value == 0:
        raise CodecError(f"{name} must not be unspecified")
    return result


def _decode_packed_varints(payload: bytes) -> list[int]:
    """读取 packed repeated 数字字段并确保 payload 无尾随字节。"""
    values: list[int] = []
    offset = 0
    while offset < len(payload):
        value, offset = _decode_varint(payload, offset)
        values.append(value)
    return values


def _validate_hello(message: Hello) -> Hello:
    """执行 HELLO 的必填字段、顺序和长度约束。"""
    if not message.protocol_versions or len(message.protocol_versions) > MAX_REPEATED_VALUES or any(
        not isinstance(version, int) or isinstance(version, bool) or not 1 <= version <= 0xFFFFFFFF
        for version in message.protocol_versions
    ):
        raise CodecError("protocol_versions must contain positive uint32 values")
    if tuple(message.protocol_versions) != tuple(sorted(message.protocol_versions, reverse=True)):
        raise CodecError("protocol_versions must be sorted descending")
    _require_string(message.agent_version, "agent_version", 64)
    _require_bytes(message.node_id, len(message.node_id), "node_id")
    if not 16 <= len(message.node_id) <= 32:
        raise CodecError("node_id must be between 16 and 32 bytes")
    platform = _enum_value(Platform, message.platform, "platform")
    _require_string(message.architecture, "architecture", 32)
    if not message.modes or len(message.modes) > MAX_REPEATED_VALUES:
        raise CodecError("modes must not be empty")
    modes = tuple(_enum_value(Mode, mode, "mode") for mode in message.modes)
    _require_bytes(message.nonce, 32, "nonce")
    return Hello(
        protocol_versions=tuple(message.protocol_versions),
        agent_version=message.agent_version,
        node_id=bytes(message.node_id),
        platform=Platform(platform),
        architecture=message.architecture,
        modes=tuple(Mode(mode) for mode in modes),
        nonce=bytes(message.nonce),
    )


def encode_hello(message: Hello) -> bytes:
    """以 canonical field order编码 HELLO。"""
    message = _validate_hello(message)
    output = bytearray()
    output.extend(_field_packed_varints(1, message.protocol_versions))
    output.extend(_field_string(2, message.agent_version))
    output.extend(_field_bytes(3, message.node_id))
    output.extend(_field_varint(4, int(message.platform)))
    output.extend(_field_string(5, message.architecture))
    output.extend(_field_packed_varints(6, [int(mode) for mode in message.modes]))
    output.extend(_field_bytes(7, message.nonce))
    return bytes(output)


def decode_hello(data: bytes) -> Hello:
    """解码 HELLO，未知字段按 Protobuf 规则忽略。"""
    values: dict[int, object] = {}
    versions: list[int] = []
    modes: list[int] = []
    for field, wire, value in _iter_fields(data):
        if field == 1:
            if wire == 2:
                versions.extend(_decode_packed_varints(value if isinstance(value, bytes) else b""))
            elif wire == 0:
                versions.append(int(value))
            else:
                raise CodecError("protocol_versions has invalid wire type")
        elif field == 2:
            if wire != 2:
                raise CodecError("agent_version has invalid wire type")
            try:
                values[field] = value.decode("utf-8")
            except UnicodeDecodeError as error:
                raise CodecError("agent_version is not valid UTF-8") from error
        elif field == 3:
            if wire != 2:
                raise CodecError("node_id has invalid wire type")
            values[field] = value
        elif field == 4:
            if wire != 0:
                raise CodecError("platform has invalid wire type")
            values[field] = value
        elif field == 5:
            if wire != 2:
                raise CodecError("architecture has invalid wire type")
            try:
                values[field] = value.decode("utf-8")
            except UnicodeDecodeError as error:
                raise CodecError("architecture is not valid UTF-8") from error
        elif field == 6:
            if wire == 2:
                modes.extend(_decode_packed_varints(value if isinstance(value, bytes) else b""))
            elif wire == 0:
                modes.append(int(value))
            else:
                raise CodecError("modes has invalid wire type")
        elif field == 7:
            if wire != 2:
                raise CodecError("nonce has invalid wire type")
            values[field] = value
    try:
        return _validate_hello(
            Hello(
                protocol_versions=tuple(versions),
                agent_version=values[2],
                node_id=values[3],
                platform=Platform(values[4]),
                architecture=values[5],
                modes=tuple(Mode(mode) for mode in modes),
                nonce=values[7],
            )
        )
    except KeyError as error:
        raise CodecError(f"HELLO missing field {error.args[0]}") from error
    except (TypeError, ValueError) as error:
        raise CodecError("HELLO contains an invalid field") from error


def _validate_claim_grant(message: ClaimGrant) -> ClaimGrant:
    """执行 CLAIM_GRANT 的身份、token、时间戳和状态约束。"""
    _require_bytes(message.device_id, 16, "device_id")
    _require_bytes(message.lease_id, 16, "lease_id")
    _require_bytes(message.fencing_token, 8, "fencing_token")
    if not isinstance(message.expires_at_unix_ms, int) or isinstance(message.expires_at_unix_ms, bool):
        raise CodecError("expires_at_unix_ms must be uint64")
    if not 0 <= message.expires_at_unix_ms <= 0xFFFFFFFFFFFFFFFF:
        raise CodecError("expires_at_unix_ms out of range")
    _require_string(message.data_endpoint, "data_endpoint", 256)
    if not isinstance(message.data_token, (bytes, bytearray, memoryview)):
        raise CodecError("data_token must be bytes")
    if not 1 <= len(message.data_token) <= MAX_TOKEN_BYTES:
        raise CodecError("data_token length is out of range")
    state = _enum_value(DeviceState, message.state, "state")
    return ClaimGrant(
        device_id=bytes(message.device_id),
        lease_id=bytes(message.lease_id),
        fencing_token=bytes(message.fencing_token),
        expires_at_unix_ms=message.expires_at_unix_ms,
        data_endpoint=message.data_endpoint,
        data_token=bytes(message.data_token),
        state=DeviceState(state),
    )


def encode_claim_grant(message: ClaimGrant) -> bytes:
    """以 canonical field order编码 CLAIM_GRANT。"""
    message = _validate_claim_grant(message)
    output = bytearray()
    output.extend(_field_bytes(1, message.device_id))
    output.extend(_field_bytes(2, message.lease_id))
    output.extend(_field_bytes(3, message.fencing_token))
    output.extend(_field_varint(4, message.expires_at_unix_ms))
    output.extend(_field_string(5, message.data_endpoint))
    output.extend(_field_bytes(6, message.data_token))
    output.extend(_field_varint(7, int(message.state)))
    return bytes(output)


def decode_claim_grant(data: bytes) -> ClaimGrant:
    """解码 CLAIM_GRANT 并忽略未知字段。"""
    values: dict[int, object] = {}
    for field, wire, value in _iter_fields(data):
        if field in (1, 2, 3, 6):
            if wire != 2:
                raise CodecError(f"CLAIM_GRANT field {field} has invalid wire type")
            values[field] = value
        elif field == 4:
            if wire != 0:
                raise CodecError("expires_at_unix_ms has invalid wire type")
            values[field] = value
        elif field == 5:
            if wire != 2:
                raise CodecError("data_endpoint has invalid wire type")
            try:
                values[field] = value.decode("utf-8")
            except UnicodeDecodeError as error:
                raise CodecError("data_endpoint is not valid UTF-8") from error
        elif field == 7:
            if wire != 0:
                raise CodecError("state has invalid wire type")
            values[field] = value
    try:
        return _validate_claim_grant(
            ClaimGrant(
                device_id=values[1],
                lease_id=values[2],
                fencing_token=values[3],
                expires_at_unix_ms=values[4],
                data_endpoint=values[5],
                data_token=values[6],
                state=DeviceState(values[7]),
            )
        )
    except KeyError as error:
        raise CodecError(f"CLAIM_GRANT missing field {error.args[0]}") from error
    except (TypeError, ValueError) as error:
        raise CodecError("CLAIM_GRANT contains an invalid field") from error


def _validate_error(message: ErrorMessage) -> ErrorMessage:
    """执行 ERROR 的枚举、重试时间和 detail ID 约束。"""
    code = _enum_value(ErrorCode, message.code, "code")
    if not isinstance(message.retryable, bool):
        raise CodecError("retryable must be bool")
    if not isinstance(message.retry_after_ms, int) or isinstance(message.retry_after_ms, bool):
        raise CodecError("retry_after_ms must be uint32")
    if not 0 <= message.retry_after_ms <= 0xFFFFFFFF:
        raise CodecError("retry_after_ms out of range")
    if message.retry_after_ms and not message.retryable:
        raise CodecError("retry_after_ms requires retryable")
    if not isinstance(message.detail_id, str):
        raise CodecError("detail_id must be a string")
    if message.detail_id:
        _require_string(message.detail_id, "detail_id", 128)
    return ErrorMessage(
        code=ErrorCode(code),
        retryable=message.retryable,
        retry_after_ms=message.retry_after_ms,
        detail_id=message.detail_id,
    )


def encode_error(message: ErrorMessage) -> bytes:
    """以 canonical field order编码 ERROR，并省略 proto3 默认值。"""
    message = _validate_error(message)
    output = bytearray(_field_varint(1, int(message.code)))
    if message.retryable:
        output.extend(_field_varint(2, 1))
    if message.retry_after_ms:
        output.extend(_field_varint(3, message.retry_after_ms))
    if message.detail_id:
        output.extend(_field_string(4, message.detail_id))
    return bytes(output)


def decode_error(data: bytes) -> ErrorMessage:
    """解码 ERROR 并忽略未知字段。"""
    values: dict[int, object] = {}
    for field, wire, value in _iter_fields(data):
        if field in (1, 2, 3):
            if wire != 0:
                raise CodecError(f"ERROR field {field} has invalid wire type")
            values[field] = value
        elif field == 4:
            if wire != 2:
                raise CodecError("detail_id has invalid wire type")
            try:
                values[field] = value.decode("utf-8")
            except UnicodeDecodeError as error:
                raise CodecError("detail_id is not valid UTF-8") from error
    try:
        code = values.get(1, 0)
        retryable = bool(values.get(2, 0))
        retry_after_ms = values.get(3, 0)
        detail_id = values.get(4, "")
        return _validate_error(
            ErrorMessage(
                code=ErrorCode(code),
                retryable=retryable,
                retry_after_ms=retry_after_ms,
                detail_id=detail_id,
            )
        )
    except (TypeError, ValueError) as error:
        raise CodecError("ERROR contains an invalid field") from error


def encode_message(kind: int, message: object) -> bytes:
    """按固定 message kind 编码共享控制面 payload。"""
    if kind == 1 and isinstance(message, Hello):
        return encode_hello(message)
    if kind == 8 and isinstance(message, ClaimGrant):
        return encode_claim_grant(message)
    if kind == 14 and isinstance(message, ErrorMessage):
        return encode_error(message)
    raise CodecError("unsupported message kind or message type")


def decode_message(kind: int, data: bytes) -> Hello | ClaimGrant | ErrorMessage:
    """按固定 message kind 解码共享控制面 payload。"""
    if kind == 1:
        return decode_hello(data)
    if kind == 8:
        return decode_claim_grant(data)
    if kind == 14:
        return decode_error(data)
    raise CodecError("unsupported message kind")


def encode_packed_values(values: Iterable[int]) -> bytes:
    """暴露测试所需的 packed 数字 helper，确保 fixture 生成可复现。"""
    return b"".join(_encode_varint(value) for value in values)
