"""Linux 内核原生 USB/IP 链路的安全命令适配层。

该模块只编排发行版提供的 ``usbip`` 和 ``usbipd`` 命令。Host 侧的
``usbip-host`` 与 Client 侧的 ``vhci-hcd`` 负责真正的 USB/IP URB 转发，
Python 代码不重复实现内核数据面。所有命令均以参数数组执行，便于测试、
审计和在具备 root 权限的 Linux 主机上直接替换为真实 runner。
"""

from __future__ import annotations

from dataclasses import dataclass
import re
import subprocess
from typing import Callable, Sequence


DEFAULT_USBIP_PORT = 3240
DEFAULT_COMMAND_TIMEOUT = 15.0

_BUSID_PATTERN = re.compile(r"^[0-9]+-[0-9]+(?:\.[0-9]+)*$")
_DEVICE_LINE_PATTERN = re.compile(
    r"^\s*-\s*(?:busid\s+)?"
    r"(?P<busid>[0-9]+-[0-9]+(?:\.[0-9]+)*)\s*"
    r"(?:\((?P<vendor>[0-9A-Fa-f]{4}):(?P<product>[0-9A-Fa-f]{4})\))?"
    r"(?P<description>.*)$"
)
_VID_PID_PATTERN = re.compile(
    r"\bVID:PID=(?P<vendor>[0-9A-Fa-f]{4}):(?P<product>[0-9A-Fa-f]{4})\b"
)
_PORT_LINE_PATTERN = re.compile(
    r"^\s*Port\s+(?P<port>[0-9]+):\s*<(?P<status>[^>]+)>"
    r"(?:\s+at\s+(?P<busid>\S+))?\s*$"
)


@dataclass(frozen=True)
class UsbIpCommandResult:
    """一次 USB/IP 命令的可审计结果。"""

    command: tuple[str, ...]
    returncode: int
    stdout: str
    stderr: str


class LinuxUsbIpError(RuntimeError):
    """表示命令缺失、超时或返回非零退出码的可诊断异常。"""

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
        """保存命令上下文，调用方可以据此显示权限和网络故障原因。"""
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
class UsbIpDevice:
    """usbip list 输出中的可导出设备摘要。"""

    busid: str
    vendor_id: str | None
    product_id: str | None
    description: str


@dataclass(frozen=True)
class UsbIpPort:
    """usbip port 输出中的 Client 虚拟端口状态。"""

    port: int
    status: str
    busid: str | None


CommandRunner = Callable[[tuple[str, ...], float | None], UsbIpCommandResult]


def _as_text(value: object) -> str:
    """把 subprocess 可能返回的 bytes、str 或 None 统一为文本。"""
    if value is None:
        return ""
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    return str(value)


def _validate_busid(busid: str) -> str:
    """校验 Linux USB 拓扑 busid，拒绝空白、路径和 shell 元字符。"""
    if not isinstance(busid, str) or not _BUSID_PATTERN.fullmatch(busid):
        raise ValueError("busid must match the Linux USB topology format, for example 1-2")
    return busid


def _validate_host(host: str) -> str:
    """校验远端主机参数，保留 IPv4、IPv6 和 DNS 名称的原样传递。"""
    if (
        not isinstance(host, str)
        or not host
        or host.startswith("-")
        or any(character.isspace() or character == "\x00" for character in host)
    ):
        raise ValueError("host must be a non-empty hostname or IP address")
    return host


def _validate_port(port: int) -> int:
    """校验 vhci 端口编号，bool 不被当作整数端口接受。"""
    if isinstance(port, bool) or not isinstance(port, int) or port < 0:
        raise ValueError("port must be a non-negative integer")
    return port


def parse_usbip_devices(output: str) -> tuple[UsbIpDevice, ...]:
    """解析 ``usbip list --local`` 或 ``--remote`` 的设备行。

    不同发行版会把 VID/PID 放在设备标题或后续 ``USB VID:PID=`` 行中，
    因此解析器会把后续行的标识补充到最近一个设备，未知文本保持忽略。
    """
    devices: list[UsbIpDevice] = []
    for line in output.splitlines():
        match = _DEVICE_LINE_PATTERN.match(line)
        if match is not None:
            description = match.group("description").strip()
            if description.startswith(":"):
                description = description[1:].strip()
            devices.append(
                UsbIpDevice(
                    busid=match.group("busid"),
                    vendor_id=(match.group("vendor") or "").lower() or None,
                    product_id=(match.group("product") or "").lower() or None,
                    description=description,
                )
            )
            continue

        if not devices:
            continue
        vid_pid = _VID_PID_PATTERN.search(line)
        if vid_pid is None:
            continue
        current = devices[-1]
        if current.vendor_id is not None and current.product_id is not None:
            continue
        devices[-1] = UsbIpDevice(
            busid=current.busid,
            vendor_id=vid_pid.group("vendor").lower(),
            product_id=vid_pid.group("product").lower(),
            description=current.description,
        )
    return tuple(devices)


def parse_usbip_ports(output: str) -> tuple[UsbIpPort, ...]:
    """解析 ``usbip port`` 输出并保留空闲端口的无 busid 状态。"""
    ports: list[UsbIpPort] = []
    for line in output.splitlines():
        match = _PORT_LINE_PATTERN.match(line)
        if match is None:
            continue
        ports.append(
            UsbIpPort(
                port=int(match.group("port")),
                status=match.group("status").strip(),
                busid=match.group("busid"),
            )
        )
    return tuple(ports)


class LinuxUsbIpCommandRunner:
    """使用 subprocess 运行 Linux USB/IP 命令的默认 runner。"""

    def __call__(
        self, command: tuple[str, ...], timeout: float | None = None
    ) -> UsbIpCommandResult:
        """以 shell=False 执行参数数组，并把系统错误转换为统一异常。"""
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
                timeout=timeout,
            )
        except subprocess.TimeoutExpired as error:
            raise LinuxUsbIpError(
                "USB/IP command timed out",
                command=normalized,
                stdout=_as_text(getattr(error, "output", None)),
                stderr=_as_text(getattr(error, "stderr", None)),
                timed_out=True,
            ) from error
        except FileNotFoundError as error:
            raise LinuxUsbIpError(
                "USB/IP command was not found",
                command=normalized,
                stderr=str(error),
            ) from error
        except OSError as error:
            raise LinuxUsbIpError(
                "USB/IP command could not be started",
                command=normalized,
                stderr=str(error),
            ) from error

        return UsbIpCommandResult(
            command=normalized,
            returncode=completed.returncode,
            stdout=_as_text(completed.stdout),
            stderr=_as_text(completed.stderr),
        )


class _LinuxUsbIpOperations:
    """共享命令执行、超时和非零退出码处理。"""

    def __init__(
        self,
        *,
        runner: CommandRunner | None,
        usbip_path: str,
        timeout: float,
    ) -> None:
        """初始化可注入 runner，默认使用无 shell 的 subprocess 实现。"""
        if timeout <= 0:
            raise ValueError("timeout must be positive")
        if not usbip_path or usbip_path.startswith("-"):
            raise ValueError("usbip_path must be a command name or absolute path")
        self._runner = runner if runner is not None else LinuxUsbIpCommandRunner()
        self._usbip_path = usbip_path
        self._timeout = timeout

    def _execute(self, command: Sequence[str]) -> UsbIpCommandResult:
        """执行一条命令并把非零退出码转换为保留 stderr 的异常。"""
        normalized = tuple(str(part) for part in command)
        result = self._runner(normalized, self._timeout)
        if result.returncode != 0:
            raise LinuxUsbIpError(
                "USB/IP command failed",
                command=normalized,
                returncode=result.returncode,
                stdout=result.stdout,
                stderr=result.stderr,
            )
        return result


class LinuxUsbIpHost(_LinuxUsbIpOperations):
    """Host 侧 usbip-host 设备导出和 usbipd 守护进程适配器。"""

    def __init__(
        self,
        *,
        runner: CommandRunner | None = None,
        usbip_path: str = "usbip",
        usbipd_path: str = "usbipd",
        timeout: float = DEFAULT_COMMAND_TIMEOUT,
        daemon_args: Sequence[str] = ("-D",),
    ) -> None:
        """创建 Host 适配器，daemon_args 可按目标发行版替换。"""
        super().__init__(runner=runner, usbip_path=usbip_path, timeout=timeout)
        if not usbipd_path or usbipd_path.startswith("-"):
            raise ValueError("usbipd_path must be a command name or absolute path")
        self._usbipd_path = usbipd_path
        self._daemon_args = tuple(str(argument) for argument in daemon_args)

    def list_local(self) -> tuple[UsbIpDevice, ...]:
        """列出 Host 上可被 usbip-host 导出的物理 USB 设备。"""
        result = self._execute((self._usbip_path, "list", "--local"))
        return parse_usbip_devices(result.stdout)

    def bind(self, busid: str) -> UsbIpCommandResult:
        """把指定物理设备绑定到 usbip-host，通常需要 root 权限。"""
        checked_busid = _validate_busid(busid)
        return self._execute((self._usbip_path, "bind", "--busid", checked_busid))

    def unbind(self, busid: str) -> UsbIpCommandResult:
        """解除 usbip-host 绑定，让本地驱动重新竞争设备。"""
        checked_busid = _validate_busid(busid)
        return self._execute((self._usbip_path, "unbind", "--busid", checked_busid))

    def start_daemon(self) -> UsbIpCommandResult:
        """启动 usbipd 监听 TCP 3240，参数按构造函数中的 daemon_args 传递。"""
        return self._execute((self._usbipd_path, *self._daemon_args))


class LinuxUsbIpClient(_LinuxUsbIpOperations):
    """Client 侧 usbip list、attach、port 和 detach 适配器。"""

    def __init__(
        self,
        *,
        runner: CommandRunner | None = None,
        usbip_path: str = "usbip",
        timeout: float = DEFAULT_COMMAND_TIMEOUT,
    ) -> None:
        """创建 Client 适配器，调用方负责预先加载 vhci-hcd 内核模块。"""
        super().__init__(runner=runner, usbip_path=usbip_path, timeout=timeout)

    def list_remote(self, host: str) -> tuple[UsbIpDevice, ...]:
        """列出远端 usbipd 导出的设备。"""
        checked_host = _validate_host(host)
        result = self._execute((self._usbip_path, "list", "--remote", checked_host))
        return parse_usbip_devices(result.stdout)

    def attach(self, host: str, busid: str) -> UsbIpCommandResult:
        """把远端 busid 导入本机 vhci-hcd，通常需要 root 权限。"""
        checked_host = _validate_host(host)
        checked_busid = _validate_busid(busid)
        return self._execute(
            (
                self._usbip_path,
                "attach",
                "--remote",
                checked_host,
                "--busid",
                checked_busid,
            )
        )

    def ports(self) -> tuple[UsbIpPort, ...]:
        """返回本机 vhci-hcd 的虚拟端口状态。"""
        result = self._execute((self._usbip_path, "port"))
        return parse_usbip_ports(result.stdout)

    def detach(self, port: int) -> UsbIpCommandResult:
        """从本机 vhci-hcd 释放指定虚拟端口。"""
        checked_port = _validate_port(port)
        return self._execute((self._usbip_path, "detach", "--port", str(checked_port)))


__all__ = [
    "DEFAULT_COMMAND_TIMEOUT",
    "DEFAULT_USBIP_PORT",
    "LinuxUsbIpClient",
    "LinuxUsbIpCommandRunner",
    "LinuxUsbIpError",
    "LinuxUsbIpHost",
    "UsbIpCommandResult",
    "UsbIpDevice",
    "UsbIpPort",
    "parse_usbip_devices",
    "parse_usbip_ports",
]
