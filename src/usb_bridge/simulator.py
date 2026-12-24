"""P0 Host/Client 控制面模拟器，使用内存调用模拟网络连接。"""

from __future__ import annotations

import secrets
from typing import Any

from .lease import DeviceDescriptor, LeaseException, LeaseManager
from .protocol import Envelope, MessageKind


class P0Host:
    """实现认证、设备列表、claim、心跳和 release 的最小 Host。"""

    def __init__(
        self,
        auth_tokens: dict[str, str] | None = None,
        token_factory=None,
        data_token_factory=None,
    ) -> None:
        """创建 Host，auth_tokens 只用于 P0 本地模拟，不代表生产认证。"""
        self.lease_manager = LeaseManager(token_factory=token_factory)
        self._data_token_factory = data_token_factory or (lambda: secrets.token_hex(16))
        self._auth_tokens = dict(auth_tokens or {})
        self._authenticated: set[str] = set()
        self._sessions: dict[str, dict[str, Any]] = {}

    def add_device(self, descriptor: DeviceDescriptor) -> None:
        """把一个设备加入 Host 的可共享清单。"""
        self.lease_manager.register(descriptor)

    def handle(self, client_id: str, request: Envelope, now: int = 0) -> Envelope:
        """处理一条控制面请求并返回响应 envelope。"""
        if request.kind == MessageKind.HELLO:
            return Envelope(
                kind=MessageKind.HELLO_ACK,
                request_id=request.request_id,
                payload={
                    "selected_version": 1,
                    "server_node_id": "p0-host",
                    "requires_auth": True,
                    "limits": {"max_payload": 1 << 20, "max_inflight_urbs": 64},
                },
            )
        if request.kind == MessageKind.AUTH:
            return self._handle_auth(client_id, request)
        if client_id not in self._authenticated:
            return self._error(request, "UNAUTHENTICATED", retryable=False)
        try:
            if request.kind == MessageKind.DEVICE_LIST:
                return self._device_list(request)
            if request.kind == MessageKind.CLAIM:
                return self._claim(client_id, request, now)
            if request.kind == MessageKind.OPEN_DATA:
                return self._open_data(client_id, request, now)
            if request.kind == MessageKind.HEARTBEAT:
                return self._heartbeat(request, now)
            if request.kind == MessageKind.RELEASE:
                return self._release(request, now)
            return self._error(request, "UNSUPPORTED", retryable=False)
        except LeaseException as error:
            return self._error(request, error.code.value, retryable=False)

    def _handle_auth(self, client_id: str, request: Envelope) -> Envelope:
        """校验 P0 pairing token 并保存认证状态。"""
        expected = self._auth_tokens.get(client_id)
        if expected is None or request.payload.get("pairing_token") != expected:
            return self._error(request, "UNAUTHENTICATED", retryable=False)
        self._authenticated.add(client_id)
        return Envelope(
            kind=MessageKind.AUTH_RESULT,
            request_id=request.request_id,
            payload={"accepted": True, "principal_id": client_id, "policy_version": 1},
        )

    def _device_list(self, request: Envelope) -> Envelope:
        """返回经过 P0 模拟的设备摘要，不包含原始 payload。"""
        devices = []
        for managed in self.lease_manager.list_devices():
            devices.append(
                {
                    "device_id": managed.descriptor.device_id,
                    "display_name": managed.descriptor.display_name,
                    "vid": managed.descriptor.vid,
                    "pid": managed.descriptor.pid,
                    "capabilities": list(managed.descriptor.capabilities),
                    "state": managed.state.value,
                }
            )
        return Envelope(
            kind=MessageKind.DEVICE_LIST_RESULT,
            request_id=request.request_id,
            payload={"devices": devices},
        )

    def _claim(self, client_id: str, request: Envelope, now: int) -> Envelope:
        """创建 RESERVED 租约，等待 OPEN_DATA 完成后再进入 ACTIVE。"""
        device_id = str(request.payload["device_id"])
        ttl = int(request.payload.get("requested_ttl_sec", 60))
        mode = str(request.payload.get("mode", "SDK"))
        lease = self.lease_manager.claim(device_id, client_id, ttl, now, mode)
        data_token = self._data_token_factory()
        self._sessions[lease.lease_id] = {
            "client_id": client_id,
            "device_id": device_id,
            "data_token": data_token,
        }
        return Envelope(
            kind=MessageKind.CLAIM_GRANT,
            request_id=request.request_id,
            payload={
                "device_id": lease.device_id,
                "lease_id": lease.lease_id,
                "fencing_token": lease.fencing_token,
                "expires_at": lease.expires_at,
                "state": lease.state.value,
                "mode": lease.mode,
                "data_token": data_token,
            },
        )

    def _open_data(self, client_id: str, request: Envelope, now: int) -> Envelope:
        """校验一次性 data token，并把 RESERVED 租约激活。"""
        lease_id = str(request.payload["lease_id"])
        fencing_token = str(request.payload["fencing_token"])
        data_token = str(request.payload["data_token"])
        session = self._sessions.get(lease_id)
        if session is None or session["client_id"] != client_id:
            return self._error(request, "STALE_LEASE", retryable=False)
        if data_token != session["data_token"]:
            return self._error(request, "STALE_LEASE", retryable=False)
        lease = self.lease_manager.activate(lease_id, fencing_token, now)
        return Envelope(
            kind=MessageKind.DATA_READY,
            request_id=request.request_id,
            payload={"ready": True, "device_id": lease.device_id, "state": lease.state.value},
        )

    def _heartbeat(self, request: Envelope, now: int) -> Envelope:
        """使用 lease 和 fencing token 续租并返回新的过期时间。"""
        lease = self.lease_manager.heartbeat(
            str(request.payload["lease_id"]),
            str(request.payload["fencing_token"]),
            now,
        )
        return Envelope(
            kind=MessageKind.HEARTBEAT,
            request_id=request.request_id,
            payload={"accepted": True, "expires_at": lease.expires_at},
        )

    def _release(self, request: Envelope, now: int) -> Envelope:
        """释放设备并清理模拟 session。"""
        lease_id = str(request.payload["lease_id"])
        fencing_token = str(request.payload["fencing_token"])
        released = self.lease_manager.release(lease_id, fencing_token, now)
        self._sessions.pop(lease_id, None)
        return Envelope(
            kind=MessageKind.RELEASED,
            request_id=request.request_id,
            payload={"released": released},
        )

    @staticmethod
    def _error(request: Envelope, code: str, retryable: bool) -> Envelope:
        """生成统一错误响应，调用方不依赖自然语言错误。"""
        return Envelope(
            kind=MessageKind.ERROR,
            request_id=request.request_id,
            payload={"code": code, "retryable": retryable},
        )


class P0Client:
    """封装 P0 Host 的内存 transport，暴露接近真实 Agent 的调用接口。"""

    def __init__(self, host: P0Host, client_id: str, auth_token: str) -> None:
        """创建 client，request_id 从 1 开始递增且只在当前连接内有效。"""
        self._host = host
        self.client_id = client_id
        self.auth_token = auth_token
        self._request_id = 0
        self._connected = False
        self._lease: dict[str, Any] | None = None

    def _call(self, kind: MessageKind, payload: dict[str, Any], now: int = 0) -> Envelope:
        """构造请求并把响应交给统一错误检查。"""
        self._request_id += 1
        request = Envelope(kind=kind, request_id=self._request_id, payload=payload)
        response = self._host.handle(self.client_id, request, now=now)
        if response.kind == MessageKind.ERROR:
            code = str(response.payload.get("code", "INTERNAL"))
            if code == "UNAUTHENTICATED":
                raise PermissionError(code)
            raise RuntimeError(code)
        return response

    def connect(self) -> None:
        """执行 HELLO 和 AUTH，失败时不进入 connected 状态。"""
        self._call(MessageKind.HELLO, {"protocol_versions": [1], "platform": "simulator"})
        response = self._call(MessageKind.AUTH, {"pairing_token": self.auth_token})
        if response.payload.get("accepted") is not True:
            raise PermissionError("UNAUTHENTICATED")
        self._connected = True

    def list_devices(self) -> list[dict[str, Any]]:
        """获取当前 Host 的设备摘要列表。"""
        self._require_connected()
        return list(self._call(MessageKind.DEVICE_LIST, {}).payload["devices"])

    def claim(self, device_id: str, ttl_seconds: int = 60, now: int = 0) -> dict[str, Any]:
        """申请设备租约并保存 lease/fencing 信息供后续操作使用。"""
        self._require_connected()
        response = self._call(
            MessageKind.CLAIM,
            {"device_id": device_id, "requested_ttl_sec": ttl_seconds, "mode": "SDK"},
            now=now,
        )
        self._lease = dict(response.payload)
        return dict(self._lease)

    def open_data(self, now: int = 0) -> bool:
        """使用 claim 返回的一次性 token 打开模拟数据通道。"""
        self._require_connected()
        if self._lease is None:
            return False
        response = self._call(
            MessageKind.OPEN_DATA,
            {
                "lease_id": self._lease["lease_id"],
                "fencing_token": self._lease["fencing_token"],
                "data_token": self._lease["data_token"],
            },
            now=now,
        )
        self._lease["state"] = response.payload["state"]
        return bool(response.payload.get("ready"))

    def heartbeat(self, now: int = 0) -> bool:
        """续租当前设备，未 claim 时直接返回 False。"""
        self._require_connected()
        if self._lease is None:
            return False
        response = self._call(
            MessageKind.HEARTBEAT,
            {
                "lease_id": self._lease["lease_id"],
                "fencing_token": self._lease["fencing_token"],
            },
            now=now,
        )
        self._lease["expires_at"] = response.payload["expires_at"]
        return bool(response.payload.get("accepted"))

    def release(self, now: int = 0) -> bool:
        """释放当前租约，释放完成后清除本地 session。"""
        self._require_connected()
        if self._lease is None:
            return False
        response = self._call(
            MessageKind.RELEASE,
            {
                "lease_id": self._lease["lease_id"],
                "fencing_token": self._lease["fencing_token"],
            },
            now=now,
        )
        self._lease = None
        return bool(response.payload.get("released"))

    def _require_connected(self) -> None:
        """拒绝在认证前访问设备控制面。"""
        if not self._connected:
            raise RuntimeError("client is not connected")
