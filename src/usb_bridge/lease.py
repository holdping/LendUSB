"""USB Bridge P0 设备身份和独占租约状态机。"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from enum import Enum
import secrets
from typing import Callable


class DeviceState(str, Enum):
    """设备生命周期状态。"""

    SHAREABLE = "SHAREABLE"
    RESERVED = "RESERVED"
    ACTIVE = "ACTIVE"
    BLOCKED = "BLOCKED"
    OFFLINE = "OFFLINE"


class LeaseErrorCode(str, Enum):
    """租约失败的机器可读错误码。"""

    NOT_FOUND = "NOT_FOUND"
    ALREADY_CLAIMED = "ALREADY_CLAIMED"
    STALE_LEASE = "STALE_LEASE"
    DEVICE_OFFLINE = "DEVICE_OFFLINE"
    INVALID_STATE = "INVALID_STATE"


class LeaseException(RuntimeError):
    """表示租约操作违反设备所有权或生命周期约束。"""

    def __init__(self, code: LeaseErrorCode, message: str) -> None:
        """保存稳定错误码，并保留适合本地诊断的消息。"""
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class DeviceDescriptor:
    """设备稳定身份和策略所需的最小描述符摘要。"""

    device_id: str
    display_name: str
    vid: int
    pid: int
    capabilities: tuple[str, ...]
    descriptor_hash: str = ""


@dataclass(frozen=True)
class Lease:
    """设备租约，fencing token 用于拒绝旧 session。"""

    lease_id: str
    device_id: str
    client_id: str
    fencing_token: str
    expires_at: int
    ttl_seconds: int
    mode: str = "SDK"
    state: DeviceState = DeviceState.RESERVED


@dataclass
class ManagedDevice:
    """内部保存设备状态和当前租约的记录。"""

    descriptor: DeviceDescriptor
    state: DeviceState = DeviceState.SHAREABLE
    lease: Lease | None = None
    metadata: dict[str, str] = field(default_factory=dict)


class LeaseManager:
    """为设备提供单一 owner、fencing 和租约超时回收。"""

    def __init__(self, token_factory: Callable[[], str] | None = None) -> None:
        """创建管理器，token_factory 允许测试使用确定性 token。"""
        self._devices: dict[str, ManagedDevice] = {}
        self._token_factory = token_factory or (lambda: secrets.token_hex(16))

    def register(self, descriptor: DeviceDescriptor) -> None:
        """注册设备，重复 device_id 会被拒绝以防身份碰撞。"""
        if descriptor.device_id in self._devices:
            raise LeaseException(LeaseErrorCode.INVALID_STATE, "device already registered")
        self._devices[descriptor.device_id] = ManagedDevice(descriptor=descriptor)

    def get_device(self, device_id: str) -> ManagedDevice:
        """返回设备当前状态，未知设备返回稳定 NOT_FOUND 错误。"""
        device = self._devices.get(device_id)
        if device is None:
            raise LeaseException(LeaseErrorCode.NOT_FOUND, "device does not exist")
        return device

    def list_devices(self) -> list[ManagedDevice]:
        """返回按 device_id 排序的设备视图，避免调用方依赖字典顺序。"""
        return [self._devices[key] for key in sorted(self._devices)]

    def claim(
        self,
        device_id: str,
        client_id: str,
        ttl_seconds: int,
        now: int,
        mode: str = "SDK",
    ) -> Lease:
        """为 client 创建 RESERVED 租约，并保证设备级独占。"""
        if ttl_seconds <= 0:
            raise LeaseException(LeaseErrorCode.INVALID_STATE, "ttl must be positive")
        device = self.get_device(device_id)
        if device.state == DeviceState.OFFLINE:
            raise LeaseException(LeaseErrorCode.DEVICE_OFFLINE, "device is offline")
        if device.state != DeviceState.SHAREABLE or device.lease is not None:
            raise LeaseException(LeaseErrorCode.ALREADY_CLAIMED, "device is already claimed")
        lease = Lease(
            lease_id=self._token_factory(),
            device_id=device_id,
            client_id=client_id,
            fencing_token=self._token_factory(),
            expires_at=now + ttl_seconds,
            ttl_seconds=ttl_seconds,
            mode=mode,
        )
        device.lease = lease
        device.state = DeviceState.RESERVED
        return lease

    def _require_lease(self, lease_id: str, fencing_token: str, now: int) -> ManagedDevice:
        """校验 lease、fencing 和到期时间，集中保持所有操作的一致性。"""
        for device in self._devices.values():
            if device.lease and device.lease.lease_id == lease_id:
                if device.lease.fencing_token != fencing_token:
                    raise LeaseException(LeaseErrorCode.STALE_LEASE, "fencing token is stale")
                if now >= device.lease.expires_at:
                    self._release_internal(device)
                    raise LeaseException(LeaseErrorCode.STALE_LEASE, "lease has expired")
                return device
        raise LeaseException(LeaseErrorCode.STALE_LEASE, "lease does not exist")

    def activate(self, lease_id: str, fencing_token: str, now: int) -> Lease:
        """把已准备好的 RESERVED 租约转换成 ACTIVE。"""
        device = self._require_lease(lease_id, fencing_token, now)
        if device.state != DeviceState.RESERVED or device.lease is None:
            raise LeaseException(LeaseErrorCode.INVALID_STATE, "lease is not reservable")
        device.state = DeviceState.ACTIVE
        device.lease = replace(device.lease, state=DeviceState.ACTIVE)
        return device.lease

    def heartbeat(self, lease_id: str, fencing_token: str, now: int) -> Lease:
        """续租并返回新的到期时间，旧 fencing token 永远不能续租。"""
        device = self._require_lease(lease_id, fencing_token, now)
        if device.lease is None:
            raise LeaseException(LeaseErrorCode.STALE_LEASE, "lease does not exist")
        device.lease = replace(
            device.lease,
            expires_at=now + device.lease.ttl_seconds,
        )
        return device.lease

    def release(self, lease_id: str, fencing_token: str, now: int) -> bool:
        """释放当前租约，重复释放同一 lease 返回 False 保持幂等。"""
        for device in self._devices.values():
            if device.lease and device.lease.lease_id == lease_id:
                self._require_lease(lease_id, fencing_token, now)
                self._release_internal(device)
                return True
        return False

    def expire(self, now: int) -> list[str]:
        """回收所有到期租约并返回按 device_id 排序的 lease id 列表。"""
        expired: list[str] = []
        for device_id in sorted(self._devices):
            device = self._devices[device_id]
            if device.lease and now >= device.lease.expires_at:
                expired.append(device.lease.lease_id)
                self._release_internal(device)
        return expired

    def mark_offline(self, device_id: str) -> Lease | None:
        """标记物理拔出并取消当前租约，返回被取消的 lease。"""
        device = self.get_device(device_id)
        cancelled = device.lease
        device.lease = None
        device.state = DeviceState.OFFLINE
        return cancelled

    def mark_shareable(self, device_id: str) -> None:
        """在物理设备重新枚举并通过策略检查后恢复可共享状态。"""
        device = self.get_device(device_id)
        if device.lease is not None:
            raise LeaseException(LeaseErrorCode.INVALID_STATE, "cannot restore a leased device")
        device.state = DeviceState.SHAREABLE

    @staticmethod
    def _release_internal(device: ManagedDevice) -> None:
        """清理内部租约并恢复设备的可共享状态。"""
        device.lease = None
        device.state = DeviceState.SHAREABLE
