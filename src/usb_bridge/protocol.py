"""USB Bridge P0 控制面 envelope 和增量帧解码实现。

P0 使用固定 24 字节网络字节序头和 UTF-8 JSON 诊断 payload，方便在没有
Protobuf 生成工具的环境中做协议模拟和故障注入。生产版本会保留同一
envelope seam，并把 payload 编码替换为 Protobuf v3。
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import IntEnum
import json
import struct
from typing import Any, Mapping


MAGIC = b"USBX"
PROTOCOL_VERSION = 1
MAX_PAYLOAD_LEN = 1 << 20
_HEADER = struct.Struct("!4sHHIQI")
HEADER_SIZE = _HEADER.size


class ProtocolError(ValueError):
    """表示 envelope 结构、版本或 payload 不符合协议约束。"""


class MessageKind(IntEnum):
    """控制面消息类型，数值保持稳定以支持版本演进。"""

    HELLO = 1
    HELLO_ACK = 2
    AUTH = 3
    AUTH_RESULT = 4
    DEVICE_LIST = 5
    DEVICE_LIST_RESULT = 6
    CLAIM = 7
    CLAIM_GRANT = 8
    OPEN_DATA = 9
    DATA_READY = 10
    HEARTBEAT = 11
    RELEASE = 12
    RELEASED = 13
    ERROR = 14


def _encode_payload(payload: Mapping[str, Any]) -> bytes:
    """把字典编码为确定性的 UTF-8 JSON，并执行长度限制。"""
    if not isinstance(payload, Mapping):
        raise ProtocolError("payload must be a mapping")
    try:
        encoded = json.dumps(
            dict(payload),
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")
    except (TypeError, ValueError) as error:
        raise ProtocolError("payload is not JSON serializable") from error
    if len(encoded) > MAX_PAYLOAD_LEN:
        raise ProtocolError("payload exceeds maximum length")
    return encoded


def _decode_payload(payload: bytes) -> dict[str, Any]:
    """把 UTF-8 JSON payload 解析为对象，并拒绝数组和标量。"""
    try:
        value = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ProtocolError("payload is not valid UTF-8 JSON") from error
    if not isinstance(value, dict):
        raise ProtocolError("payload must decode to a JSON object")
    return value


@dataclass(frozen=True)
class Envelope:
    """控制面的一帧消息，包含固定头和一个 JSON 对象 payload。"""

    kind: MessageKind
    request_id: int
    payload: Mapping[str, Any]
    flags: int = 0
    version: int = PROTOCOL_VERSION

    def encode(self) -> bytes:
        """编码 envelope，所有整数使用 network byte order。"""
        if self.version != PROTOCOL_VERSION:
            raise ProtocolError("unsupported protocol version")
        if not 0 <= self.request_id <= 0xFFFFFFFFFFFFFFFF:
            raise ProtocolError("request_id out of range")
        if not 0 <= self.flags <= 0xFFFFFFFF:
            raise ProtocolError("flags out of range")
        try:
            kind_value = int(MessageKind(self.kind))
        except (TypeError, ValueError) as error:
            raise ProtocolError("unknown message kind") from error
        payload = _encode_payload(self.payload)
        header = _HEADER.pack(
            MAGIC,
            self.version,
            kind_value,
            self.flags,
            self.request_id,
            len(payload),
        )
        return header + payload

    @classmethod
    def decode(cls, frame: bytes) -> "Envelope":
        """严格解码一帧，尾随字节和未知消息类型都会失败。"""
        if len(frame) < HEADER_SIZE:
            raise ProtocolError("frame is shorter than header")
        magic, version, kind_value, flags, request_id, payload_len = _HEADER.unpack(
            frame[:HEADER_SIZE]
        )
        if magic != MAGIC:
            raise ProtocolError("invalid magic")
        if version != PROTOCOL_VERSION:
            raise ProtocolError("unsupported protocol version")
        if payload_len > MAX_PAYLOAD_LEN:
            raise ProtocolError("payload exceeds maximum length")
        expected_length = HEADER_SIZE + payload_len
        if len(frame) != expected_length:
            raise ProtocolError("frame length does not match payload length")
        try:
            kind = MessageKind(kind_value)
        except ValueError as error:
            raise ProtocolError("unknown message kind") from error
        payload = _decode_payload(frame[HEADER_SIZE:])
        return cls(
            kind=kind,
            request_id=request_id,
            payload=payload,
            flags=flags,
            version=version,
        )


class FrameDecoder:
    """把任意大小的网络分片组装为完整 envelope 列表。"""

    def __init__(self) -> None:
        """创建空的接收缓冲区。"""
        self._buffer = bytearray()

    def feed(self, chunk: bytes) -> list[Envelope]:
        """追加网络分片并返回本次能够完整解码的所有帧。"""
        if not isinstance(chunk, (bytes, bytearray, memoryview)):
            raise TypeError("chunk must be bytes-like")
        self._buffer.extend(chunk)
        frames: list[Envelope] = []
        while len(self._buffer) >= HEADER_SIZE:
            payload_len = int.from_bytes(self._buffer[20:24], "big")
            if payload_len > MAX_PAYLOAD_LEN:
                raise ProtocolError("payload exceeds maximum length")
            frame_length = HEADER_SIZE + payload_len
            if len(self._buffer) < frame_length:
                break
            frame = bytes(self._buffer[:frame_length])
            del self._buffer[:frame_length]
            frames.append(Envelope.decode(frame))
        return frames

    @property
    def buffered_bytes(self) -> int:
        """返回尚未组成完整帧的字节数，便于诊断网络分片。"""
        return len(self._buffer)
