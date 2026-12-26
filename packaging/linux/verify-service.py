"""在隔离网络和临时 HOME 中验证实际服务。全程不调用角色安装、USB 绑定或接入。"""
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tempfile
import time


def run(*args, code=0, data=None):
    """检查退出码与结构化结果一致性，命令行不继承桌面输入。"""
    p = subprocess.run([cli, *args, "--json"], env=env, input=data or "", timeout=10,
                       check=False, text=True, capture_output=True)
    assert p.returncode == code, (args, p.returncode, p.stderr, p.stdout)
    value = json.loads(p.stdout)
    assert value["ok"] == (code == 0)
    return value.get("data") if code == 0 else value["error"]


def start():
    """只启动解包的候选程序，身份锁和端点位于本次临时目录。"""
    process = subprocess.Popen([cli, "serve"], env=env, stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL)
    for _ in range(100):
        if process.poll() is not None:
            raise RuntimeError("服务提前退出")
        if endpoint.is_socket() and run("service", "status")["running"]:
            return process
        time.sleep(0.05)
    stop(process)
    raise RuntimeError("等待服务超时")


def stop(process):
    """仅终止本测试创建的前台进程，模拟服务重启。"""
    process.terminate()
    process.wait(timeout=5)


def malformed():
    """截断写帧和错误版本都不能解除暂停。"""
    for version in ["older", run("version")]:
        body = json.dumps({"version": version, "command": "PAUSE_SHARING",
                           "payload": {"paused": False}}).encode()
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(3)
            client.connect(str(endpoint))
            client.sendall(struct.pack("!I", len(body) + int(version != "older")) + body)
            client.shutdown(socket.SHUT_WR)
            if version == "older":
                n, = struct.unpack("!I", client.recv(4))
                result = json.loads(client.recv(n))
                assert result["Err"]["code"] == "VERSION_MISMATCH"
    assert run("security")["paused"]


if __name__ == "__main__":
    if os.geteuid() == 0 or [n for _, n in socket.if_nameindex()] != ["lo"]:
        sys.exit("请在只有 lo 的隔离网络中以非 root 身份运行")
    cli = Path(sys.argv[1]).resolve(strict=True)
    with tempfile.TemporaryDirectory() as home:
        env = dict(os.environ, HOME=home)
        endpoint = Path(home) / ".portbridge/service.sock"
        assert run("status", code=3)["code"] == "SERVICE_UNAVAILABLE"
        with socket.socket() as busy:
            busy.bind(("0.0.0.0", 43241))
            busy.listen()
            with subprocess.Popen([cli, "serve", "--json"], env=env, stdout=subprocess.PIPE,
                                  text=True, stdin=subprocess.DEVNULL) as duplicate:
                try:
                    assert duplicate.wait(timeout=2) == 1
                    assert json.loads(duplicate.stdout.read())["error"]["code"] == "DRIVER_BUSY"
                finally:
                    if duplicate.poll() is None:
                        stop(duplicate)
        agent = start()
        try:
            status = run("status")
            assert status["resident"] and status["endpoint"].startswith("unix://")
            assert run("service", "status")["managed"]
            assert not (endpoint.parent.stat().st_mode & 0o077)
            initial = run("security")
            assert initial["listening"] and not initial["peers"]
            assert run("serve", code=1)["code"] == "SECURITY_UNAVAILABLE"
            run("pause")
            malformed()
            backup = run("backup")
            assert backup == {"format": 1, "favorites": {}, "rules": []}
            run("restore", data=json.dumps(backup))
            run("restore", code=2, data=json.dumps(dict(backup, peers={})))
            assert run("unattended", "list")["rules"] == []
            assert run("logs")
            assert "43240" in json.dumps(run("doctor"), ensure_ascii=False)
        finally:
            stop(agent)
        assert not endpoint.exists(), "SIGTERM 后遗留服务套接字"
        assert not run("service", "status")["running"]
        agent = start()
        try:
            after = run("security")
            assert after["fingerprint"] == initial["fingerprint"] and after["paused"]
            run("resume")
            assert not run("security")["paused"]
        finally:
            stop(agent)
        print("PASS CLI, service IPC, ownership, malformed frames, pause, backup and restart")
