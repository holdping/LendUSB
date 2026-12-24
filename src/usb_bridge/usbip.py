"""USB Bridge P0 的最小 USB/IP URB 语义模拟器。"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum


ECONNRESET = 104


class UsbDirection(str, Enum):
    """USB 传输方向。"""

    OUT = "OUT"
    IN = "IN"


class TransferType(str, Enum):
    """P0 支持验证的 USB 传输类型。"""

    CONTROL = "CONTROL"
    BULK = "BULK"
    INTERRUPT = "INTERRUPT"


@dataclass(frozen=True)
class Urb:
    """一次 USB 请求，字段对应 USB/IP submit 需要的最小语义。"""

    seqnum: int
    devid: int
    direction: UsbDirection
    endpoint: int
    transfer_type: TransferType
    payload: bytes = b""
    transfer_length: int = 0
    setup: bytes = b""

    def __post_init__(self) -> None:
        """验证端点、序列号和 payload 长度，防止模拟器接受不可能的 URB。"""
        if self.seqnum < 0 or self.devid < 0:
            raise ValueError("seqnum and devid must be non-negative")
        if not 0 <= self.endpoint <= 0xFF:
            raise ValueError("endpoint must fit in one byte")
        if self.direction == UsbDirection.OUT and self.transfer_length not in (0, len(self.payload)):
            raise ValueError("OUT transfer_length must match payload length")
        if self.direction == UsbDirection.IN and self.transfer_length < 0:
            raise ValueError("IN transfer_length must be non-negative")
        if len(self.setup) not in (0, 8):
            raise ValueError("USB setup must be empty or eight bytes")


@dataclass(frozen=True)
class UrbCompletion:
    """USB/IP RET_SUBMIT 对应的完成结果。"""

    seqnum: int
    status: int
    actual_length: int
    payload: bytes = b""
    error_count: int = 0
    transfer_type: TransferType = TransferType.BULK


@dataclass(frozen=True)
class UnlinkResult:
    """USB/IP RET_UNLINK 对应的取消结果。"""

    seqnum: int
    unlink_seqnum: int
    status: int


@dataclass
class FakeUsbDevice:
    """用于 P0 的确定性设备适配器，记录 OUT 并按端点提供 IN 数据。"""

    in_payloads: dict[int, bytes] = field(default_factory=dict)
    out_payloads: dict[int, bytes] = field(default_factory=dict)

    def handle(self, urb: Urb) -> UrbCompletion:
        """执行一条请求并返回确定性 completion，不模拟真实硬件时序。"""
        if urb.direction == UsbDirection.OUT:
            self.out_payloads[urb.endpoint] = bytes(urb.payload)
            return UrbCompletion(
                seqnum=urb.seqnum,
                status=0,
                actual_length=len(urb.payload),
                transfer_type=urb.transfer_type,
            )
        available = self.in_payloads.get(urb.endpoint, b"")
        payload = available[: urb.transfer_length]
        return UrbCompletion(
            seqnum=urb.seqnum,
            status=0,
            actual_length=len(payload),
            payload=payload,
            transfer_type=urb.transfer_type,
        )


class UsbIpSession:
    """提供提交、完成和 UNLINK 的单设备 USB/IP 语义。"""

    def __init__(self, device: FakeUsbDevice, auto_complete: bool = True) -> None:
        """创建会话，auto_complete=False 用于测试取消和断线清理。"""
        self._device = device
        self._auto_complete = auto_complete
        self._pending: dict[int, Urb] = {}
        self._completed: dict[int, UrbCompletion] = {}

    def submit(self, urb: Urb) -> UrbCompletion | None:
        """提交 URB，自动完成时返回 completion，排队模式返回 None。"""
        if urb.seqnum in self._pending or urb.seqnum in self._completed:
            raise ValueError("duplicate URB sequence number")
        if self._auto_complete:
            completion = self._device.handle(urb)
            self._completed[urb.seqnum] = completion
            return completion
        self._pending[urb.seqnum] = urb
        return None

    def complete_pending(self, seqnum: int) -> UrbCompletion | None:
        """完成一个排队中的 URB，未知序列号返回 None。"""
        urb = self._pending.pop(seqnum, None)
        if urb is None:
            return None
        completion = self._device.handle(urb)
        self._completed[seqnum] = completion
        return completion

    def unlink(self, seqnum: int, unlink_seqnum: int) -> UnlinkResult:
        """取消 pending URB，成功时只返回 ECONNRESET 的 unlink 结果。"""
        pending = self._pending.pop(unlink_seqnum, None)
        if pending is not None:
            return UnlinkResult(
                seqnum=seqnum,
                unlink_seqnum=unlink_seqnum,
                status=-ECONNRESET,
            )
        return UnlinkResult(seqnum=seqnum, unlink_seqnum=unlink_seqnum, status=0)

    @property
    def pending_count(self) -> int:
        """返回当前未完成 URB 数量。"""
        return len(self._pending)

    @property
    def completed_count(self) -> int:
        """返回当前完成结果数量，便于模拟器断言和诊断。"""
        return len(self._completed)
