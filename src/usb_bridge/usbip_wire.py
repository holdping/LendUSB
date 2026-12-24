"""USB/IP v1.1.1 基本 URB 帧编解码。"""

from __future__ import annotations

import struct

from .usbip import TransferType, UsbDirection, Urb, UrbCompletion, UnlinkResult


USBIP_CMD_SUBMIT = 1
USBIP_CMD_UNLINK = 2
USBIP_RET_SUBMIT = 3
USBIP_RET_UNLINK = 4
USBIP_DIR_OUT = 0
USBIP_DIR_IN = 1
USBIP_SUBMIT_HEADER_SIZE = 48
USBIP_UNLINK_FRAME_SIZE = 48
_MAX_TRANSFER_LENGTH = 1 << 20
_BASIC = struct.Struct("!5I")
_SUBMIT = struct.Struct("!5I8s")
_RET_SUBMIT = struct.Struct("!iIIII8s")


class UsbIpWireError(ValueError):
    """表示 USB/IP 基本帧的 command、长度或字段不合法。"""


def encode_submit(urb: Urb) -> bytes:
    """编码 USBIP_CMD_SUBMIT，保留控制字段、方向和 OUT payload。"""
    transfer_length = len(urb.payload) if urb.direction == UsbDirection.OUT else urb.transfer_length
    if transfer_length > _MAX_TRANSFER_LENGTH:
        raise UsbIpWireError("transfer length exceeds limit")
    direction = USBIP_DIR_OUT if urb.direction == UsbDirection.OUT else USBIP_DIR_IN
    basic = _BASIC.pack(USBIP_CMD_SUBMIT, urb.seqnum, urb.devid, direction, urb.endpoint)
    setup = urb.setup.ljust(8, b"\x00")
    details = _SUBMIT.pack(0, transfer_length, 0, 0xFFFFFFFF, 0, setup)
    payload = urb.payload if urb.direction == UsbDirection.OUT else b""
    return basic + details + payload


def decode_submit(frame: bytes) -> Urb:
    """解码 USBIP_CMD_SUBMIT，并拒绝不匹配的 OUT 长度和 IN payload。"""
    if len(frame) < USBIP_SUBMIT_HEADER_SIZE:
        raise UsbIpWireError("submit frame is too short")
    command, seqnum, devid, direction_value, endpoint = _BASIC.unpack(frame[:20])
    if command != USBIP_CMD_SUBMIT:
        raise UsbIpWireError("unexpected USB/IP command")
    if direction_value not in (USBIP_DIR_OUT, USBIP_DIR_IN):
        raise UsbIpWireError("invalid USB direction")
    _, transfer_length, start_frame, number_of_packets, interval, setup = _SUBMIT.unpack(
        frame[20:48]
    )
    if transfer_length > _MAX_TRANSFER_LENGTH:
        raise UsbIpWireError("transfer length exceeds limit")
    if start_frame != 0 or number_of_packets != 0xFFFFFFFF:
        raise UsbIpWireError("unsupported ISO submit fields")
    direction = UsbDirection.OUT if direction_value == USBIP_DIR_OUT else UsbDirection.IN
    if direction == UsbDirection.OUT:
        if len(frame) != USBIP_SUBMIT_HEADER_SIZE + transfer_length:
            raise UsbIpWireError("OUT payload length does not match transfer length")
        payload = frame[USBIP_SUBMIT_HEADER_SIZE:]
        requested_length = 0
    else:
        if len(frame) != USBIP_SUBMIT_HEADER_SIZE:
            raise UsbIpWireError("IN submit must not contain a payload")
        payload = b""
        requested_length = transfer_length
    normalized_setup = setup if any(setup) else b""
    return Urb(
        seqnum=seqnum,
        devid=devid,
        direction=direction,
        endpoint=endpoint,
        transfer_type=TransferType.BULK,
        payload=payload,
        transfer_length=requested_length,
        setup=normalized_setup,
    )


def encode_unlink(seqnum: int, unlink_seqnum: int) -> bytes:
    """编码 USBIP_CMD_UNLINK，padding 按协议填零。"""
    if seqnum < 0 or unlink_seqnum < 0:
        raise UsbIpWireError("sequence numbers must be non-negative")
    basic = _BASIC.pack(USBIP_CMD_UNLINK, seqnum, 0, 0, 0)
    return basic + struct.pack("!I", unlink_seqnum) + bytes(24)


def decode_unlink(frame: bytes) -> tuple[int, int]:
    """解码 USBIP_CMD_UNLINK 并返回当前 seqnum 和目标 seqnum。"""
    if len(frame) != USBIP_UNLINK_FRAME_SIZE:
        raise UsbIpWireError("unlink frame must be exactly 48 bytes")
    command, seqnum, _, direction, endpoint = _BASIC.unpack(frame[:20])
    if command != USBIP_CMD_UNLINK or direction != 0 or endpoint != 0:
        raise UsbIpWireError("invalid unlink header")
    unlink_seqnum = struct.unpack("!I", frame[20:24])[0]
    return seqnum, unlink_seqnum


def encode_ret_submit(completion: UrbCompletion, direction: UsbDirection) -> bytes:
    """编码 USBIP_RET_SUBMIT，IN 响应附带实际 payload。"""
    if direction not in (UsbDirection.IN, UsbDirection.OUT):
        raise UsbIpWireError("invalid USB direction")
    if completion.actual_length < 0 or completion.actual_length > _MAX_TRANSFER_LENGTH:
        raise UsbIpWireError("actual length exceeds limit")
    if completion.actual_length != len(completion.payload):
        raise UsbIpWireError("actual length does not match payload")
    basic = _BASIC.pack(USBIP_RET_SUBMIT, completion.seqnum, 0, 0, 0)
    details = _RET_SUBMIT.pack(
        completion.status,
        completion.actual_length,
        0,
        0xFFFFFFFF,
        completion.error_count,
        bytes(8),
    )
    payload = completion.payload if direction == UsbDirection.IN else b""
    if direction == UsbDirection.OUT and payload:
        raise UsbIpWireError("OUT completion must not contain payload")
    return basic + details + payload


def decode_ret_submit(frame: bytes, direction: UsbDirection) -> UrbCompletion:
    """解码 USBIP_RET_SUBMIT，并根据原始方向校验响应 payload。"""
    if direction not in (UsbDirection.IN, UsbDirection.OUT):
        raise UsbIpWireError("invalid USB direction")
    if len(frame) < USBIP_SUBMIT_HEADER_SIZE:
        raise UsbIpWireError("ret submit frame is too short")
    command, seqnum, _, basic_direction, endpoint = _BASIC.unpack(frame[:20])
    if command != USBIP_RET_SUBMIT or basic_direction != 0 or endpoint != 0:
        raise UsbIpWireError("invalid ret submit header")
    status, actual_length, start_frame, number_of_packets, error_count, padding = _RET_SUBMIT.unpack(
        frame[20:48]
    )
    if actual_length > _MAX_TRANSFER_LENGTH:
        raise UsbIpWireError("actual length exceeds limit")
    if start_frame != 0 or number_of_packets != 0xFFFFFFFF or padding != bytes(8):
        raise UsbIpWireError("unsupported ret submit fields")
    expected_length = USBIP_SUBMIT_HEADER_SIZE + (actual_length if direction == UsbDirection.IN else 0)
    if len(frame) != expected_length:
        raise UsbIpWireError("ret submit payload length does not match actual length")
    payload = frame[USBIP_SUBMIT_HEADER_SIZE:] if direction == UsbDirection.IN else b""
    return UrbCompletion(
        seqnum=seqnum,
        status=status,
        actual_length=actual_length,
        payload=payload,
        error_count=error_count,
    )


def encode_ret_unlink(result: UnlinkResult) -> bytes:
    """编码 USBIP_RET_UNLINK，保留有符号取消状态。"""
    basic = _BASIC.pack(USBIP_RET_UNLINK, result.seqnum, 0, 0, 0)
    return basic + struct.pack("!i", result.status) + bytes(24)


def decode_ret_unlink(frame: bytes, unlink_seqnum: int = 0) -> UnlinkResult:
    """解码 USBIP_RET_UNLINK，目标 seqnum 由本地 pending 表提供。"""
    if len(frame) != USBIP_UNLINK_FRAME_SIZE:
        raise UsbIpWireError("ret unlink frame must be exactly 48 bytes")
    command, seqnum, _, direction, endpoint = _BASIC.unpack(frame[:20])
    if command != USBIP_RET_UNLINK or direction != 0 or endpoint != 0:
        raise UsbIpWireError("invalid ret unlink header")
    status = struct.unpack("!i", frame[20:24])[0]
    if frame[24:] != bytes(24):
        raise UsbIpWireError("ret unlink padding must be zero")
    return UnlinkResult(seqnum=seqnum, unlink_seqnum=unlink_seqnum, status=status)
