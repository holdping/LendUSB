"""只读采集 Linux USB/IP 实机联调前置条件。

预检工具只读取系统信息、执行帮助或状态查询，并尝试建立一次 TCP 连接。
它不会调用 bind、unbind、attach 或 detach，因此可以在 Host 和 Client 上先
运行并把 JSON 报告交给联调人员审核。
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
import platform
from pathlib import Path
import shutil
import socket
import subprocess
from typing import Callable, Mapping, Sequence


DEFAULT_TIMEOUT = 3.0
DEFAULT_USBIP_PORT = 3240
MAX_CAPTURED_OUTPUT = 4096


@dataclass(frozen=True)
class ProbeCommandResult:
    """预检命令的只读结果，不包含任何 USB 设备变更操作。"""

    command: tuple[str, ...]
    returncode: int | None
    stdout: str
    stderr: str
    started: bool


CommandRunner = Callable[[tuple[str, ...], float], ProbeCommandResult]
NetworkChecker = Callable[[str, int, float], tuple[bool, str]]


def _clip(text: str) -> str:
    """限制诊断输出大小，避免设备列表或帮助文本撑大共享报告。"""
    if len(text) <= MAX_CAPTURED_OUTPUT:
        return text
    return f"{text[:MAX_CAPTURED_OUTPUT]}\n...[truncated]"


def _run_command(command: tuple[str, ...], timeout: float) -> ProbeCommandResult:
    """使用 shell=False 运行只读命令，并把启动或超时失败转成结果。"""
    try:
        completed = subprocess.run(
            list(command),
            check=False,
            capture_output=True,
            shell=False,
            text=True,
            timeout=timeout,
        )
    except (FileNotFoundError, OSError) as error:
        return ProbeCommandResult(
            command=command,
            returncode=None,
            stdout="",
            stderr=str(error),
            started=False,
        )
    except subprocess.TimeoutExpired as error:
        return ProbeCommandResult(
            command=command,
            returncode=None,
            stdout=_clip(_as_text(getattr(error, "output", None))),
            stderr=_clip(_as_text(getattr(error, "stderr", None)) or "command timed out"),
            started=True,
        )
    return ProbeCommandResult(
        command=command,
        returncode=completed.returncode,
        stdout=_clip(_as_text(completed.stdout)),
        stderr=_clip(_as_text(completed.stderr)),
        started=True,
    )


def _as_text(value: object) -> str:
    """把 subprocess 的 str、bytes 或 None 统一为可序列化文本。"""
    if value is None:
        return ""
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    return str(value)


def _read_loaded_modules() -> set[str]:
    """读取 `/proc/modules`，统一 Linux 模块名中的连字符和下划线。"""
    try:
        content = Path("/proc/modules").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return set()
    return {
        line.split()[0].replace("-", "_")
        for line in content.splitlines()
        if line.split()
    }


def _read_os_release() -> str:
    """读取 Linux PRETTY_NAME，非 Linux 环境回退到 platform 描述。"""
    path = Path("/etc/os-release")
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return platform.platform()
    for line in lines:
        if line.startswith("PRETTY_NAME="):
            return line.partition("=")[2].strip().strip('"')
    return platform.platform()


def _check_network(host: str, port: int, timeout: float) -> tuple[bool, str]:
    """只建立并立即关闭 TCP 连接，验证远端 3240 端口可达性。"""
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True, "reachable"
    except OSError as error:
        return False, str(error)


def _command_report(
    *,
    name: str,
    command: tuple[str, ...],
    command_paths: Mapping[str, str | None],
    runner: CommandRunner,
    timeout: float,
) -> dict[str, object]:
    """生成单个命令的路径、退出码和截断输出报告。"""
    executable = command_paths.get(name)
    if executable is None:
        return {
            "available": False,
            "path": None,
            "command": list(command),
            "returncode": None,
            "stdout": "",
            "stderr": "command not found",
        }
    result = runner(command, timeout)
    return {
        "available": True,
        "path": executable,
        "command": list(command),
        "returncode": result.returncode,
        "stdout": _clip(result.stdout),
        "stderr": _clip(result.stderr),
    }


def _module_report(
    *,
    module: str,
    loaded_modules: set[str],
    modinfo_path: str | None,
    runner: CommandRunner,
    timeout: float,
) -> dict[str, object]:
    """报告模块是否已加载，并在可用时查询模块文件路径。"""
    normalized = module.replace("-", "_")
    loaded = normalized in loaded_modules
    report: dict[str, object] = {
        "loaded": loaded,
        "available": None,
        "path": None,
    }
    if modinfo_path is None:
        return report
    result = runner((modinfo_path, "-n", module), timeout)
    report["available"] = result.returncode == 0
    if result.returncode == 0 and result.stdout.strip():
        report["path"] = result.stdout.strip().splitlines()[0]
    return report


def _validate_inputs(role: str, peer: str | None, port: int, timeout: float) -> None:
    """验证 CLI 输入，避免生成含糊或不可执行的联调报告。"""
    if role not in {"host", "client"}:
        raise ValueError("role must be host or client")
    if peer is not None and (
        not peer or peer.startswith("-") or any(character.isspace() for character in peer)
    ):
        raise ValueError("peer must be a hostname or IP address without whitespace")
    if not 1 <= port <= 65535:
        raise ValueError("port must be between 1 and 65535")
    if timeout <= 0:
        raise ValueError("timeout must be positive")


def collect_preflight(
    *,
    role: str,
    peer: str | None = None,
    port: int = DEFAULT_USBIP_PORT,
    timeout: float = DEFAULT_TIMEOUT,
    command_runner: CommandRunner | None = None,
    command_paths: Mapping[str, str | None] | None = None,
    loaded_modules: set[str] | None = None,
    network_checker: NetworkChecker | None = None,
) -> dict[str, object]:
    """采集 Host 或 Client 的只读 USB/IP 前置条件并返回 JSON 兼容字典。

    ``command_runner``、``command_paths``、``loaded_modules`` 和 ``network_checker``
    仅用于测试或受控诊断环境注入。默认实现不会调用任何改变 USB 绑定状态的命令。
    """
    _validate_inputs(role, peer, port, timeout)
    runner = command_runner if command_runner is not None else _run_command
    resolved_paths = dict(command_paths) if command_paths is not None else {
        name: shutil.which(name) for name in ("usbip", "usbipd", "lsusb", "modinfo")
    }
    resolved_modules = (
        set(loaded_modules) if loaded_modules is not None else _read_loaded_modules()
    )
    modules = {
        module: _module_report(
            module=module,
            loaded_modules=resolved_modules,
            modinfo_path=resolved_paths.get("modinfo"),
            runner=runner,
            timeout=timeout,
        )
        for module in ("usbip_core", "usbip_host", "vhci_hcd")
    }

    commands: dict[str, dict[str, object]] = {
        "usbip": _command_report(
            name="usbip",
            command=("usbip", "--version"),
            command_paths=resolved_paths,
            runner=runner,
            timeout=timeout,
        ),
        "usbipd": _command_report(
            name="usbipd",
            command=("usbipd", "--help"),
            command_paths=resolved_paths,
            runner=runner,
            timeout=timeout,
        ),
        "lsusb": _command_report(
            name="lsusb",
            command=("lsusb", "--version"),
            command_paths=resolved_paths,
            runner=runner,
            timeout=timeout,
        ),
    }

    usb_observation: dict[str, object] = {}
    if resolved_paths.get("lsusb") is not None:
        result = runner(("lsusb",), timeout)
        usb_observation["lsusb"] = {
            "returncode": result.returncode,
            "stdout": _clip(result.stdout),
            "stderr": _clip(result.stderr),
        }
    else:
        usb_observation["lsusb"] = {
            "returncode": None,
            "stdout": "",
            "stderr": "command not found",
        }

    if role == "host":
        if resolved_paths.get("usbip") is not None:
            result = runner(("usbip", "list", "--local"), timeout)
            usb_observation["usbip_local"] = {
                "returncode": result.returncode,
                "stdout": _clip(result.stdout),
                "stderr": _clip(result.stderr),
            }
        else:
            usb_observation["usbip_local"] = {
                "returncode": None,
                "stdout": "",
                "stderr": "command not found",
            }
    else:
        if resolved_paths.get("usbip") is not None:
            result = runner(("usbip", "port"), timeout)
            usb_observation["usbip_ports"] = {
                "returncode": result.returncode,
                "stdout": _clip(result.stdout),
                "stderr": _clip(result.stderr),
            }
        else:
            usb_observation["usbip_ports"] = {
                "returncode": None,
                "stdout": "",
                "stderr": "command not found",
            }

    required_commands = ["usbip"] + (["usbipd"] if role == "host" else [])
    commands_ready = all(bool(commands[name]["available"]) for name in required_commands)
    required_modules = ["usbip_core", "usbip_host"] if role == "host" else [
        "usbip_core",
        "vhci_hcd",
    ]
    modules_ready = all(bool(modules[name]["loaded"]) for name in required_modules)

    network: dict[str, object]
    if peer is None:
        network = {"peer": None, "port": port, "reachable": None, "detail": "skipped"}
        network_ready = True
    else:
        checker = network_checker if network_checker is not None else _check_network
        reachable, detail = checker(peer, port, timeout)
        network = {
            "peer": peer,
            "port": port,
            "reachable": reachable,
            "detail": detail,
        }
        network_ready = reachable

    failures: list[str] = []
    missing_commands = [
        name for name in required_commands if not bool(commands[name]["available"])
    ]
    missing_modules = [
        name for name in required_modules if not bool(modules[name]["loaded"])
    ]
    if not commands_ready:
        failures.append(f"missing required command(s): {', '.join(missing_commands)}")
    if not modules_ready:
        failures.append(f"required kernel module(s) not loaded: {', '.join(missing_modules)}")
    if not network_ready:
        failures.append(f"TCP {port} is not reachable at peer {peer}")

    next_steps: list[str] = []
    if not commands_ready:
        next_steps.append("install the Linux usbip user-space tools and ensure usbip is on PATH")
    if not modules_ready:
        next_steps.append("load the role modules with modprobe after confirming kernel support")
    if peer is not None and not network_ready:
        next_steps.append(f"allow TCP {port} between the two machines and rerun the probe")
    if role == "host":
        next_steps.append("connect a non-storage USB device, then review usbip_local before bind")
    else:
        next_steps.append("confirm vhci_hcd is ready before running attach")

    return {
        "schema_version": 1,
        "role": role,
        "host": {
            "hostname": socket.gethostname(),
            "os": _read_os_release(),
            "kernel": platform.release(),
            "architecture": platform.machine(),
            "python": platform.python_version(),
        },
        "commands": commands,
        "modules": modules,
        "usb": usb_observation,
        "network": network,
        "required_checks": {
            "commands": commands_ready,
            "modules": modules_ready,
            "network": network_ready,
        },
        "ready": commands_ready and modules_ready and network_ready,
        "failures": failures,
        "next_steps": next_steps,
    }


def _build_parser() -> argparse.ArgumentParser:
    """创建只读预检命令行参数解析器。"""
    parser = argparse.ArgumentParser(
        description="Collect read-only Linux USB/IP hardware preflight information"
    )
    parser.add_argument("--role", choices=("host", "client"), required=True)
    parser.add_argument("--peer", help="peer hostname or IP for a TCP 3240 check")
    parser.add_argument("--port", type=int, default=DEFAULT_USBIP_PORT)
    parser.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """运行预检 CLI，报告状态并在未满足前置条件时返回 2。"""
    parser = _build_parser()
    args = parser.parse_args(argv)
    try:
        report = collect_preflight(
            role=args.role,
            peer=args.peer,
            port=args.port,
            timeout=args.timeout,
        )
    except ValueError as error:
        parser.error(str(error))
    output = json.dumps(report, ensure_ascii=False, indent=2)
    print(output)
    return 0 if bool(report["ready"]) else 2


if __name__ == "__main__":
    raise SystemExit(main())


__all__ = ["ProbeCommandResult", "collect_preflight", "main"]
