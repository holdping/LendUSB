"""PortBridge 限权驱动代理。只由 systemd 为单个 Unix 连接启动，不接受路径、主机或自由命令。"""
import fcntl
import os
import re
import socket
import struct
import subprocess
import sys
import threading
import time
from pathlib import Path

ROLES = Path("/etc/portbridge/roles")
BIN_DIR = Path("/usr/lib/portbridge/tools")
STATE = Path("/run/portbridge")
ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"}
BUS = r"[0-9]+-[0-9]+(?:\.[0-9]+)*"


def require(condition):
    """所有边界检查失败均拒绝，不依赖可被优化关闭的 assert。"""
    if not condition:
        raise PermissionError()


def peer(conn):
    """凭据由连接建立时的内核记录提供，不从消息中接收 UID。"""
    return struct.unpack("3i", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[1]


def allowed(data, uid, role):
    """一个机器配置只授权一个非 root 账号。"""
    return uid > 0 and data.strip() in (f"{uid} both", f"{uid} {role}")


def authorize(uid, role):
    """只信任系统管理员拥有且普通用户不可写的角色配置。"""
    info = ROLES.stat()
    require(info.st_uid == 0 and not info.st_mode & 0o022)
    require(allowed(ROLES.read_text(), uid, role))


def parse(raw):
    """严格接受一行 ASCII 控制帧。客户端只能指定物理总线号和端口。"""
    require(0 < len(raw) <= 64 and raw.endswith(b"\n") and raw.isascii())
    text = raw[:-1].decode("ascii")
    args = text.split(" ")
    if re.fullmatch(r"(?:un)?bind " + BUS, text) and len(args[1]) < 32:
        return "share", args
    if text == "port" or (re.fullmatch(r"detach [0-9]{1,5}", text) and int(args[1]) <= 65535):
        return "connect", args
    if re.fullmatch(r"attach [0-9]{1,5} " + BUS, text):
        require(1024 <= int(args[1]) <= 65535 and len(args[2]) < 32)
        return "connect", args
    raise PermissionError()


def import_bus(raw):
    """只放行一次规范 IMPORT，拒绝 DEVLIST、附加数据及非零填充。"""
    require(len(raw) == 40 and raw[:8] == bytes.fromhex("0111800300000000"))
    bus = raw[8:].rstrip(b"\0")
    require(bus.isascii() and len(bus) < 32 and re.fullmatch(BUS, bus.decode("ascii")))
    return bus.decode("ascii")


def binary(name):
    """仅运行包内由 root 持有的私有 ELF。缺失或损坏时不回落到 PATH 或系统包装器。"""
    require(name in ("usbip", "usbipd"))
    path = BIN_DIR / name
    for entry in (BIN_DIR.parent, BIN_DIR, path):
        info = entry.lstat()
        require(not entry.is_symlink() and info.st_uid == 0 and not info.st_mode & 0o022)
    require(path.is_file() and os.access(path, os.X_OK))
    with path.open("rb") as source:
        require(source.read(4) == b"\x7fELF")
    return str(path)


def tool_call(*args):
    """固定工具与环境，限制执行时长，不向桌面透传原始错误。"""
    result = subprocess.run([binary("usbip"), *args], stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            timeout=1 if args == ("port",) else 7, check=True, env=ENV)
    require(len(result.stdout) < 262140)
    return result.stdout


def listeners():
    """返回当前命名空间内 TCP 监听，不查询其他机器。无法读取时不授权。"""
    for proto in ("tcp", "tcp6"):
        try:
            lines = Path("/proc/net", proto).read_text().splitlines()
        except FileNotFoundError:
            if proto == "tcp6":
                continue
            raise
        require(lines and "local_address" in lines[0])
        for line in lines[1:]:
            columns = line.split()
            if columns[3] == "0A":
                addr, port = columns[1].split(":")
                yield addr, int(port, 16), int(columns[7])


def physical(bus, shared):
    """排除根集线器、USB Hub、虚拟回环、已被其他连接占用和已热拔插的设备。"""
    path = Path("/sys/bus/usb/devices", bus).resolve(strict=True)
    require("/vhci_hcd." not in str(path) and (path / "bDeviceClass").read_text().strip() != "09")
    require((path / "driver").resolve(strict=True).name == ("usbip-host" if shared else "usb"))
    if shared:
        require((path / "usbip_status").read_text().strip() == "1")


def routes():
    """只认可原生工具从系统记录读回的环回映射，未知来源一律不可断开。"""
    port = None
    for line in tool_call("port").splitlines():
        header = re.match(rb"\s*Port (\d+):", line)
        if header:
            port = int(header[1])
        match = re.search(rb"-> usbip://127\.0\.0\.1:(\d+)/([0-9.-]+)\s*$", line)
        if port is not None and match:
            yield port, match[1].decode("ascii"), match[2].decode("ascii")
            port = None


def remember(uid, tcp, bus):
    """等待异步枚举，只重试端口读取。无法确定归属时由上层终止代理，不按猜测的端口断开。"""
    deadline = time.monotonic() + 3
    pause = 0.05
    while True:
        for port, service, remote in routes():
            if (service, remote) == (tcp, bus):
                (STATE / str(port)).write_text(f"{uid} {tcp} {bus}")
                return
        if time.monotonic() + pause >= deadline:
            break
        time.sleep(pause)
        pause = min(pause * 2, 0.4)
    raise OSError("USB port not confirmed")


def execute(uid, args):
    """调用者已校验命令语法和角色。内核状态变化后必须由桌面再次枚举确认。"""
    op = args[0]
    if op == "port":
        return tool_call("port")
    if op in ("bind", "unbind"):
        if op == "bind":
            require(all(port != 3240 for _, port, _ in listeners()))
        physical(args[1], op == "unbind")
        tool_call(op, "--busid", args[1])
    elif op == "attach":
        _, tcp, bus = args
        require(("0100007F", int(tcp), uid) in listeners())
        tool_call("--tcp-port", tcp, "attach", "-r", "127.0.0.1", "-b", bus)
        remember(uid, tcp, bus)
    else:
        require(op == "detach")
        record = STATE / str(int(args[1]))
        require(record.is_file())
        expected = record.read_text()
        require(any(port == int(args[1]) and expected == f"{uid} {tcp} {bus}"
                    for port, tcp, bus in routes()))
        tool_call("detach", "-p", args[1])
        record.unlink(missing_ok=True)
    return b""


def check_namespace(namespace, interfaces):
    """系统服务的 PrivateNetwork 丢失时拒绝启动裸 USB/IP 守护进程。"""
    require(namespace != os.readlink("/proc/1/ns/net") and interfaces == {"lo"})


def relay(source, dest):
    """任意一端结束即终止整个租约，避免半开连接长期占有设备。"""
    try:
        while block := source.recv(65536):
            dest.sendall(block)
    except OSError:
        pass
    finally:
        for stream in (source, dest):
            try:
                stream.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass


def serve_import(conn, uid):
    """每个导入独占一个私有网络。仅将已验证的请求交给其中的原生 usbipd。"""
    authorize(uid, "share")
    check_namespace(os.readlink("/proc/self/ns/net"), {name for _, name in socket.if_nameindex()})
    head = conn.recv(40, socket.MSG_WAITALL)
    while len(head) < 40:
        chunk = conn.recv(40-len(head))
        require(chunk)
        head += chunk
    bus = import_bus(head)
    physical(bus, True)
    with subprocess.Popen([binary("usbipd"), "-4"], env=ENV, stdin=subprocess.DEVNULL,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as daemon:
        try:
            end = time.monotonic() + 3
            while daemon.poll() is None and time.monotonic() < end:
                try:
                    native = socket.create_connection(("127.0.0.1", 3240), 1)
                    break
                except ConnectionRefusedError:
                    time.sleep(0.03)
            else:
                raise OSError("private daemon unavailable")
            with native:
                authorize(uid, "share")
                native.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                native.sendall(head)
                native.settimeout(None)
                conn.settimeout(None)
                writer = threading.Thread(target=relay, args=(conn, native), daemon=True)
                writer.start()
                relay(native, conn)
                writer.join(timeout=1)
        finally:
            daemon.kill()


def control(conn, uid):
    """单帧请求先鉴权再加锁，锁内复核，忙时立即返回，避免并发接管同一物理接口。"""
    with conn.makefile("rb") as stream:
        role, args = parse(stream.readline(65))
    authorize(uid, role)
    STATE.mkdir(mode=0o700, exist_ok=True)
    with (STATE / "operations.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        authorize(uid, role)
        return execute(uid, args)


def main():
    """标准输入为 systemd 传递的 Unix 连接，二进制导入错误直接关闭。"""
    with socket.socket(fileno=0) as conn:
        conn.settimeout(3)
        uid = peer(conn)
        if sys.argv[1:] == ["import"]:
            serve_import(conn, uid)
            return
        require(sys.argv[1:] == ["driver"])
        try:
            response = b"OK\n" + control(conn, uid)
        except PermissionError:
            response = b"DENIED\n"
        except BlockingIOError:
            response = b"BUSY\n"
        except (OSError, subprocess.SubprocessError, ValueError):
            response = b"ERROR\n"
        conn.sendall(response)


if __name__ == "__main__":
    main()
