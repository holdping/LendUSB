"""Windows Host 和原生 Client 的 USB/IP 命令适配层。

Host 侧编排 `usbipd-win` 的设备发现、共享、WSL attach、detach 和解绑。
原生 Client 侧编排兼容 USB/IP v1.1.1 的 `usbip-win2` `usbip.exe`。透明
设备枚举仍由外部 UDE 虚拟 USB 驱动负责，Python 代码不会伪造总线或自动
安装驱动。所有命令使用参数数组执行。
"""

from __future__ import annotations

from dataclasses import dataclass
import json
import re
import subprocess
from typing import Callable, Sequence


DEFAULT_COMMAND_TIMEOUT = 15.0
_BUSID_PATTERN = re.compile(r"^[0-9]+-[0-9]+(?:\.[0-9]+)*$")
_DEVICE_LINE_PATTERN = re.compile(
    r"^\s*(?P<busid>[0-9]+-[0-9]+(?:\.[0-9]+)*)\s+"
    r"(?P<vendor>[0-9A-Fa-f]{4}):(?P<product>[0-9A-Fa-f]{4})\s+"
    r"(?P<description>.*?)\s{2,}"
    r"(?P<state>Not shared|Shared|Attached)\s*$"
)
_REMOTE_DEVICE_LINE_PATTERN = re.compile(
    r"^\s*(?:-\s*)?(?:busid\s+)?"
    r"(?P<busid>[0-9]+-[0-9]+(?:\.[0-9]+)*)\s*:\s*"
    r"(?P<description>.*?)\s*"
    r"\((?P<vendor>[0-9A-Fa-f]{4}):(?P<product>[0-9A-Fa-f]{4})\)\s*$",
    re.IGNORECASE,
)
_REMOTE_PORT_LINE_PATTERN = re.compile(
    r"^\s*Port\s+(?P<port>[0-9]+):\s*<(?P<status>[^>]+)>"
)
_REMOTE_PORT_BUSID_PATTERN = re.compile(
    r"^\s*(?P<busid>[0-9]+-[0-9]+(?:\.[0-9]+)*)\s+->"
)


@dataclass(frozen=True)
class UsbIpdCommandResult:
    """一次 usbipd-win 命令的可审计结果。"""

    command: tuple[str, ...]
    returncode: int
    stdout: str
    stderr: str


class WindowsUsbIpError(RuntimeError):
    """表示 usbipd-win 命令缺失、超时或返回非零退出码。"""

    def __init__(
        self,
        message: str,
        *,
        command: Sequence[str] = (),
        returncode: int | None = None,
        stdout: str = "",
        stderr: str = "",
        timed_out: bool = False,
    ) -> None:
        """保留命令、退出码和 stderr，便于诊断权限或驱动问题。"""
        self.command = tuple(command)
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr
        self.timed_out = timed_out

        detail = message
        if self.command:
            detail = f"{detail}; command={' '.join(self.command)}"
        if returncode is not None:
            detail = f"{detail}; exit={returncode}"
        if stderr.strip():
            detail = f"{detail}; stderr={stderr.strip()}"
        super().__init__(detail)


@dataclass(frozen=True)
class UsbIpdDevice:
    """usbipd-win list 或 state 输出中的设备摘要。"""

    busid: str
    vendor_id: str
    product_id: str
    description: str
    state: str
    client_ip: str | None = None


@dataclass(frozen=True)
class WindowsUsbIpClientCommandResult:
    """一次原生 Windows Client usbip 命令的可审计结果。"""

    command: tuple[str, ...]
    returncode: int
    stdout: str
    stderr: str


class WindowsUsbIpClientError(RuntimeError):
    """表示 usbip-win2 Client 命令缺失、超时或返回非零退出码。"""

    def __init__(
        self,
        message: str,
        *,
        command: Sequence[str] = (),
        returncode: int | None = None,
        stdout: str = "",
        stderr: str = "",
        timed_out: bool = False,
    ) -> None:
        """保存命令上下文，便于诊断驱动、权限和远端连接故障。"""
        self.command = tuple(command)
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr
        self.timed_out = timed_out

        detail = message
        if self.command:
            detail = f"{detail}; command={' '.join(self.command)}"
        if returncode is not None:
            detail = f"{detail}; exit={returncode}"
        if stderr.strip():
            detail = f"{detail}; stderr={stderr.strip()}"
        super().__init__(detail)


@dataclass(frozen=True)
class WindowsUsbIpClientRemoteDevice:
    """usbip-win2 `list -r` 输出中的远程 USB 设备摘要。"""

    busid: str
    vendor_id: str
    product_id: str
    description: str


@dataclass(frozen=True)
class WindowsUsbIpClientPort:
    """usbip-win2 `port` 输出中的本机虚拟端口状态。"""

    port: int
    status: str
    busid: str | None


CommandRunner = Callable[[tuple[str, ...], float | None], UsbIpdCommandResult]


def _as_text(value: object) -> str:
    """把 subprocess 返回值统一为文本。"""
    if value is None:
        return ""
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    return str(value)


def _validate_busid(busid: str) -> str:
    """校验 Windows USB/IP 拓扑 busid，拒绝 shell 元字符。"""
    if not isinstance(busid, str) or not _BUSID_PATTERN.fullmatch(busid):
        raise ValueError("busid must match the USB topology format, for example 7-2")
    return busid


def _validate_distribution(distribution: str | None) -> str | None:
    """校验 WSL 发行版名称，允许省略以使用 usbipd 默认选择。"""
    if distribution is None:
        return None
    if (
        not distribution
        or distribution.startswith("-")
        or any(character.isspace() for character in distribution)
    ):
        raise ValueError("distribution must be a WSL distribution name without whitespace")
    return distribution


def parse_usbipd_devices(output: str) -> tuple[UsbIpdDevice, ...]:
    """解析 ``usbipd list`` 的 Connected 表格，忽略 warning 和 Persisted 行。"""
    devices: list[UsbIpdDevice] = []
    for line in output.splitlines():
        match = _DEVICE_LINE_PATTERN.match(line)
        if match is None:
            continue
        devices.append(
            UsbIpdDevice(
                busid=match.group("busid"),
                vendor_id=match.group("vendor").lower(),
                product_id=match.group("product").lower(),
                description=match.group("description").strip(),
                state=match.group("state"),
            )
        )
    return tuple(devices)


def parse_windows_usbip_devices(
    output: str,
) -> tuple[WindowsUsbIpClientRemoteDevice, ...]:
    """解析 usbip-win2 的远程设备列表并忽略设备详情行。"""
    devices: list[WindowsUsbIpClientRemoteDevice] = []
    for line in output.splitlines():
        match = _REMOTE_DEVICE_LINE_PATTERN.match(line)
        if match is None:
            continue
        devices.append(
            WindowsUsbIpClientRemoteDevice(
                busid=match.group("busid"),
                vendor_id=match.group("vendor").lower(),
                product_id=match.group("product").lower(),
                description=match.group("description").strip(),
            )
        )
    return tuple(devices)


def parse_windows_usbip_ports(output: str) -> tuple[WindowsUsbIpClientPort, ...]:
    """解析 usbip-win2 端口列表，并把下一行的 busid 归属到当前端口。"""
    ports: list[WindowsUsbIpClientPort] = []
    current_port: int | None = None
    current_status = ""
    current_busid: str | None = None

    def flush_current() -> None:
        """将尚未写入结果的端口记录提交到列表。"""
        nonlocal current_port, current_status, current_busid
        if current_port is not None:
            ports.append(
                WindowsUsbIpClientPort(
                    port=current_port,
                    status=current_status,
                    busid=current_busid,
                )
            )
        current_port = None
        current_status = ""
        current_busid = None

    for line in output.splitlines():
        port_match = _REMOTE_PORT_LINE_PATTERN.match(line)
        if port_match is not None:
            flush_current()
            current_port = int(port_match.group("port"))
            current_status = port_match.group("status").strip()
            continue

        if current_port is None or current_busid is not None:
            continue
        busid_match = _REMOTE_PORT_BUSID_PATTERN.match(line)
        if busid_match is not None:
            current_busid = busid_match.group("busid")

    flush_current()
    return tuple(ports)


def _parse_usbipd_state(output: str) -> tuple[UsbIpdDevice, ...]:
    """解析 ``usbipd state`` 的 JSON，兼容缺失的可选字段。"""
    try:
        payload = json.loads(output)
    except json.JSONDecodeError as error:
        raise WindowsUsbIpError("usbipd state returned invalid JSON", stdout=output) from error

    devices: list[UsbIpdDevice] = []
    for item in payload.get("Devices", []):
        instance_id = str(item.get("InstanceId", ""))
        match = re.search(r"VID_([0-9A-Fa-f]{4})&PID_([0-9A-Fa-f]{4})", instance_id)
        devices.append(
            UsbIpdDevice(
                busid=str(item.get("BusId", "")),
                vendor_id=match.group(1).lower() if match else "",
                product_id=match.group(2).lower() if match else "",
                description=str(item.get("Description", "")),
                state=("Attached" if item.get("ClientIPAddress") else "Shared"),
                client_ip=(
                    str(item["ClientIPAddress"])
                    if item.get("ClientIPAddress")
                    else None
                ),
            )
        )
    return tuple(devices)


class WindowsUsbIpCommandRunner:
    """使用 subprocess 运行 usbipd-win 的默认命令执行器。"""

    def __call__(
        self, command: tuple[str, ...], timeout: float | None = None
    ) -> UsbIpdCommandResult:
        """以 shell=False 执行参数数组，并统一系统级错误。"""
        normalized = tuple(str(part) for part in command)
        if not normalized:
            raise ValueError("command must not be empty")
        try:
            completed = subprocess.run(
                list(normalized),
                check=False,
                capture_output=True,
                shell=False,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout,
            )
        except subprocess.TimeoutExpired as error:
            raise WindowsUsbIpError(
                "usbipd-win command timed out",
                command=normalized,
                stdout=_as_text(getattr(error, "output", None)),
                stderr=_as_text(getattr(error, "stderr", None)),
                timed_out=True,
            ) from error
        except FileNotFoundError as error:
            raise WindowsUsbIpError(
                "usbipd-win command was not found",
                command=normalized,
                stderr=str(error),
            ) from error
        except OSError as error:
            raise WindowsUsbIpError(
                "usbipd-win command could not be started",
                command=normalized,
                stderr=str(error),
            ) from error

        return UsbIpdCommandResult(
            command=normalized,
            returncode=completed.returncode,
            stdout=_as_text(completed.stdout),
            stderr=_as_text(completed.stderr),
        )


class WindowsUsbIpClientCommandRunner:
    """使用 subprocess 运行 usbip-win2 Client 命令的默认执行器。"""

    def __call__(
        self,
        command: tuple[str, ...],
        timeout: float | None = None,
    ) -> WindowsUsbIpClientCommandResult:
        """以 shell=False 执行参数数组并统一系统级错误。"""
        normalized = tuple(str(part) for part in command)
        if not normalized:
            raise ValueError("command must not be empty")
        try:
            completed = subprocess.run(
                list(normalized),
                check=False,
                capture_output=True,
                shell=False,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout,
            )
        except subprocess.TimeoutExpired as error:
            raise WindowsUsbIpClientError(
                "usbip-win2 command timed out",
                command=normalized,
                stdout=_as_text(getattr(error, "output", None)),
                stderr=_as_text(getattr(error, "stderr", None)),
                timed_out=True,
            ) from error
        except FileNotFoundError as error:
            raise WindowsUsbIpClientError(
                "usbip-win2 command was not found",
                command=normalized,
                stderr=str(error),
            ) from error
        except OSError as error:
            raise WindowsUsbIpClientError(
                "usbip-win2 command could not be started",
                command=normalized,
                stderr=str(error),
            ) from error

        return WindowsUsbIpClientCommandResult(
            command=normalized,
            returncode=completed.returncode,
            stdout=_as_text(completed.stdout),
            stderr=_as_text(completed.stderr),
        )


class WindowsUsbIpHost:
    """Windows Host 的 usbipd-win 设备共享适配器。"""

    def __init__(
        self,
        *,
        runner: CommandRunner | None = None,
        usbipd_path: str = "usbipd",
        timeout: float = DEFAULT_COMMAND_TIMEOUT,
    ) -> None:
        """创建 Host 适配器，usbipd_path 可指向安装目录中的完整 exe。"""
        if not usbipd_path or usbipd_path.startswith("-"):
            raise ValueError("usbipd_path must be a command name or absolute path")
        if timeout <= 0:
            raise ValueError("timeout must be positive")
        self._runner = runner if runner is not None else WindowsUsbIpCommandRunner()
        self._usbipd_path = usbipd_path
        self._timeout = timeout

    def _execute(self, command: Sequence[str]) -> UsbIpdCommandResult:
        """运行命令并将非零退出码转换为带 stderr 的异常。"""
        normalized = tuple(str(part) for part in command)
        result = self._runner(normalized, self._timeout)
        if result.returncode != 0:
            raise WindowsUsbIpError(
                "usbipd-win command failed",
                command=normalized,
                returncode=result.returncode,
                stdout=result.stdout,
                stderr=result.stderr,
            )
        return result

    def list_devices(self) -> tuple[UsbIpdDevice, ...]:
        """列出 Windows 当前连接的 USB 设备和共享状态。"""
        result = self._execute((self._usbipd_path, "list"))
        return parse_usbipd_devices(result.stdout)

    def state(self) -> tuple[UsbIpdDevice, ...]:
        """读取 usbipd-win 的 JSON 状态。"""
        result = self._execute((self._usbipd_path, "state"))
        return _parse_usbipd_state(result.stdout)

    def bind(self, busid: str) -> UsbIpdCommandResult:
        """注册设备供远端共享，不自动使用危险的 force 选项。"""
        return self._execute(
            (self._usbipd_path, "bind", "--busid", _validate_busid(busid))
        )

    def unbind(self, busid: str) -> UsbIpdCommandResult:
        """取消共享注册并让设备回到 Windows 本地驱动。"""
        return self._execute(
            (self._usbipd_path, "unbind", "--busid", _validate_busid(busid))
        )

    def attach_wsl(
        self, busid: str, *, distribution: str | None = None
    ) -> UsbIpdCommandResult:
        """把设备导入 WSL，Windows 原生 Client 不在此接口范围内。"""
        checked_distribution = _validate_distribution(distribution)
        command: list[str] = [self._usbipd_path, "attach", "--wsl"]
        if checked_distribution is not None:
            command.append(checked_distribution)
        command.extend(("--busid", _validate_busid(busid)))
        return self._execute(command)

    def detach(self, busid: str) -> UsbIpdCommandResult:
        """从当前 Client 分离设备，触发远端 surprise removal。"""
        return self._execute(
            (self._usbipd_path, "detach", "--busid", _validate_busid(busid))
        )


def _validate_client_host(host: str) -> str:
    """校验远端 Windows Host 参数，拒绝选项注入、空白和 NUL。"""
    if (
        not isinstance(host, str)
        or not host
        or host.startswith("-")
        or any(character.isspace() or character == "\x00" for character in host)
    ):
        raise ValueError("host must be a non-empty hostname or IP address")
    return host


def _validate_client_port(port: int) -> int:
    """校验 usbip-win2 虚拟端口编号，拒绝负数和 bool。"""
    if isinstance(port, bool) or not isinstance(port, int) or port < 0:
        raise ValueError("port must be a non-negative integer")
    return port


class WindowsUsbIpClient:
    """调用 usbip-win2 UDE Client 导入远端 Windows Host 的 USB 设备。"""

    def __init__(
        self,
        *,
        runner: Callable[
            [tuple[str, ...], float | None], WindowsUsbIpClientCommandResult
        ]
        | None = None,
        usbip_path: str = "usbip",
        timeout: float = DEFAULT_COMMAND_TIMEOUT,
    ) -> None:
        """创建原生 Windows Client 适配器，驱动安装由部署流程负责。"""
        if not usbip_path or usbip_path.startswith("-"):
            raise ValueError("usbip_path must be a command name or absolute path")
        if timeout <= 0:
            raise ValueError("timeout must be positive")
        self._runner = runner if runner is not None else WindowsUsbIpClientCommandRunner()
        self._usbip_path = usbip_path
        self._timeout = timeout

    def _execute(self, command: Sequence[str]) -> WindowsUsbIpClientCommandResult:
        """运行 Client 命令并将非零退出码转换为可诊断异常。"""
        normalized = tuple(str(part) for part in command)
        result = self._runner(normalized, self._timeout)
        if result.returncode != 0:
            raise WindowsUsbIpClientError(
                "usbip-win2 command failed",
                command=normalized,
                returncode=result.returncode,
                stdout=result.stdout,
                stderr=result.stderr,
            )
        return result

    def list_remote(self, host: str) -> tuple[WindowsUsbIpClientRemoteDevice, ...]:
        """列出远端 Windows Host 导出的 USB 设备。"""
        checked_host = _validate_client_host(host)
        result = self._execute((self._usbip_path, "list", "-r", checked_host))
        return parse_windows_usbip_devices(result.stdout)

    def attach(self, host: str, busid: str) -> WindowsUsbIpClientCommandResult:
        """通过 UDE 驱动把远端 USB 设备导入本机。"""
        checked_host = _validate_client_host(host)
        checked_busid = _validate_busid(busid)
        return self._execute(
            (self._usbip_path, "attach", "-r", checked_host, "-b", checked_busid)
        )

    def ports(self) -> tuple[WindowsUsbIpClientPort, ...]:
        """返回 usbip-win2 当前的虚拟 USB 端口状态。"""
        result = self._execute((self._usbip_path, "port"))
        return parse_windows_usbip_ports(result.stdout)

    def detach(self, port: int) -> WindowsUsbIpClientCommandResult:
        """通过虚拟端口号释放远端 USB 设备。"""
        checked_port = _validate_client_port(port)
        return self._execute((self._usbip_path, "detach", "-p", str(checked_port)))


__all__ = [
    "DEFAULT_COMMAND_TIMEOUT",
    "UsbIpdCommandResult",
    "UsbIpdDevice",
    "WindowsUsbIpClient",
    "WindowsUsbIpClientCommandResult",
    "WindowsUsbIpClientCommandRunner",
    "WindowsUsbIpClientError",
    "WindowsUsbIpClientPort",
    "WindowsUsbIpClientRemoteDevice",
    "WindowsUsbIpCommandRunner",
    "WindowsUsbIpError",
    "WindowsUsbIpHost",
    "parse_usbipd_devices",
    "parse_windows_usbip_devices",
    "parse_windows_usbip_ports",
]
