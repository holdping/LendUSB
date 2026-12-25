"""Ubuntu 单文件安装器。普通用户先核对内嵌包和最终角色，确认后一次系统授权完成安装。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import pwd
import re
import subprocess
import sys
import tempfile
import zipfile

ROLES = {"both": "共享本机设备并接入远程设备", "share": "仅共享本机设备",
         "connect": "仅接入远程设备", "app": "仅安装应用，保留原角色"}
ROLE_FILE = Path("/etc/portbridge/roles")
ZENITY = "/usr/bin/zenity"
PKEXEC = "/usr/bin/pkexec"
ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C.UTF-8", "HOME": "/root",
       "DEBIAN_FRONTEND": "noninteractive"}


def run(*argv, env=None):
    """系统命令使用绝对路径和固定环境。错误直接上报，不屏蔽包管理器的失败。"""
    subprocess.run(argv, check=True, env=env or ENV, stdin=subprocess.DEVNULL)


def modules(role):
    """每个角色只检查必要模块。应用模式不改变当前机器配置。"""
    if role not in ROLES:
        raise ValueError("未知安装角色")
    if role == "app":
        return ()
    return (("usbip-core",) + (("usbip-host",) if role != "connect" else ())
            + (("vhci-hcd",) if role != "share" else ()))


def available(name):
    """先识别已加载或内置的驱动，再以 dry-run 检查当前内核能否找到模块。"""
    if Path("/sys/module", name.replace("-", "_")).is_dir():
        return True
    cmd = "/usr/sbin/modprobe"
    return Path(cmd).is_file() and subprocess.run(
        [cmd, "--dry-run", name], env=ENV, stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL).returncode == 0


def extra(role, release):
    """只补当前运行内核对应的模块包，绝不安装其他版本的内核。"""
    if not any(not available(name) for name in modules(role)):
        return []
    if not re.fullmatch(r"[0-9][a-z0-9.+-]{1,100}", release):
        raise ValueError("无法确认当前内核版本，请先核对内核模块")
    return ["linux-modules-extra-" + release]


def payload(path, expected, arch, system_arch):
    """读取唯一的内置 DEB。不能跨架构安装或使用损坏的载荷。"""
    if arch != system_arch or arch not in ("amd64", "arm64"):
        raise ValueError(f"安装包架构 {arch} 与本机 {system_arch} 不匹配")
    with zipfile.ZipFile(path) as archive:
        data = archive.read("portbridge.deb")
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError("安装包校验失败，请重新获取安装包")
    return data


def inspect_bundle(path):
    """安装前和提权后分别重新读取归档，不接收其他本地 DEB 或外部下载地址。"""
    distro = platform.freedesktop_os_release()
    if distro.get("ID") != "ubuntu" or distro.get("VERSION_ID") != "24.04":
        raise ValueError("此安装器适用于 Ubuntu 24.04")
    with zipfile.ZipFile(path) as archive:
        meta = json.loads(archive.read("manifest.json"))
    arch = subprocess.check_output(["/usr/bin/dpkg", "--print-architecture"], text=True).strip()
    return meta, payload(path, meta["sha256"], meta["arch"], arch)


def configure(role, uid):
    """调用已安装的固定入口。UID 来自系统授权程序，不接受命令行传递的用户编号。"""
    if not modules(role):
        return
    if uid <= 0:
        raise ValueError("请由普通桌面用户启动安装器")
    missing = [m for m in modules(role) if not available(m)]
    if missing:
        raise ValueError("当前内核仍缺少模块 " + ", ".join(missing))
    run("/usr/lib/portbridge/configure", role, env=dict(ENV, PKEXEC_UID=str(uid)))


def account():
    """授权后只采用 pkexec 或 sudo 记录的原账号，禁止把本机权限授予 root。"""
    uid = int(os.environ.get("PKEXEC_UID", os.environ.get("SUDO_UID", "0")))
    if os.geteuid() != 0 or uid <= 0:
        raise ValueError("请从普通桌面账号启动安装器")
    pwd.getpwuid(uid)
    return uid


def install(meta, data, role):
    """先模拟依赖解析，再执行一次安装。不能移除其他软件，配置失败时可从诊断页继续。"""
    uid = account()
    if role != "app" and ROLE_FILE.exists():
        previous = ROLE_FILE.read_text().split()
        if not previous or previous[0] != str(uid):
            raise ValueError("此电脑的 USB 角色属于其他账号，请选择仅安装应用")
    deps = extra(role, os.uname().release)
    with tempfile.TemporaryDirectory(dir="/var/tmp", prefix="portbridge-") as folder:
        deb = Path(folder)/"portbridge.deb"
        deb.write_bytes(data)
        deb.chmod(0o644)
        Path(folder).chmod(0o755)
        # dpkg -i 失败后旧包可能停留在 unpacked。
        # 将修复与本地升级放进同一事务，避免 APT 先去安装旧包的 linux-tools 依赖。
        args = ["--no-remove", "--fix-broken", "--no-install-recommends", "install", str(deb), *deps]
        apt = "/usr/bin/apt-get"
        simulation = [apt, "-s", *args]
        print("正在检查依赖", *deps, flush=True)
        if subprocess.run(simulation, env=ENV, stdout=subprocess.DEVNULL).returncode:
            run(apt, "update")
            run(*simulation)
        run(apt, "-y", *args)
    state = subprocess.check_output(
        ["/usr/bin/dpkg-query", "-W", "-f=${Status} ${Version}", "portbridge"],
        env=ENV, text=True).strip()
    if state != "install ok installed " + meta["version"]:
        raise ValueError("安装版本或配置状态不符，请检查系统包管理器")
    try:
        configure(role, uid)
        if role != "app" and ROLE_FILE.read_text().strip() != f"{uid} {role}":
            raise ValueError("未确认最终角色")
    except (subprocess.CalledProcessError, OSError, ValueError) as error:
        print("应用已安装，角色未完成。请在诊断页核对内核、服务及设备占用情况。", file=sys.stderr)
        raise SystemExit(20) from error


def graphical():
    """图形会话可使用系统原生对话框。纯终端不依赖图形组件。"""
    return bool((os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))
                and Path(ZENITY).is_file() and not sys.stdin.isatty())


def choose():
    """明确提示角色变更与联网范围。首次推荐双角色，升级默认保留既有角色。"""
    preferred = "both"
    if ROLE_FILE.is_file():
        preferred = "app"
        parts = ROLE_FILE.read_text().split()
        if len(parts) == 2 and parts[0] == str(os.getuid()) and parts[1] in ROLES:
            preferred = parts[1]
    note = ("请选择本机最终角色。安装会补齐缺少的系统依赖，可能需要联网。"
            "请先释放设备并退出旧版托盘。安装不会自动共享设备。")
    if graphical():
        args = [ZENITY, "--list", "--radiolist", "--title=安装 PortBridge",
                "--width=520", "--height=365", "--text=" + note,
                "--column=选择", "--column=角色", "--column=本机用途",
                "--hide-column=2", "--print-column=2", "--ok-label=安装"]
        for key, label in ROLES.items():
            args.extend(["TRUE" if key == preferred else "FALSE", key, label])
        result = subprocess.run(args, text=True, stdout=subprocess.PIPE)
        return result.stdout.strip() if result.returncode == 0 else None
    if not sys.stdin.isatty():
        raise ValueError("请在终端运行并指定 --role both、share、connect 或 app")
    keys = list(ROLES)
    print(note)
    for index, label in enumerate(ROLES.values(), 1):
        print(f"  {index}  {label}")
    selected = input(f"输入编号继续，回车选择 {keys.index(preferred)+1}，输入 q 取消  ").strip()
    if selected.lower() == "q":
        return None
    if selected == "":
        return preferred
    if selected not in ("1", "2", "3", "4"):
        raise ValueError("选项无效，已取消安装")
    return keys[int(selected)-1]


def authorize(role):
    """只为当前安装归档请求一次授权。应用本身始终由普通账号启动。"""
    command = ["/usr/bin/python3", "-I", str(Path(sys.argv[0]).resolve()), "--apply", "--role", role]
    prefix = [PKEXEC] if graphical() and Path(PKEXEC).is_file() else ["/usr/bin/sudo", "--"]
    return subprocess.run(prefix + command).returncode


def notice(ok, text):
    """安装和角色配置分别反馈，取消或失败不显示成功。"""
    print(text, file=sys.stdout if ok else sys.stderr)
    if graphical() and os.geteuid() != 0:
        subprocess.run([ZENITY, "--info" if ok else "--error", "--title=PortBridge", "--text", text])


def start(selection):
    """传入明确角色时略过选择框。任何取消均不重试，也不会启动应用。"""
    role = selection or choose()
    if role is None:
        return 0
    modules(role)
    result = authorize(role)
    if result == 0:
        notice(True, "安装完成。请从应用菜单打开 PortBridge。\n" + ROLES[role])
    elif result == 20:
        notice(False, "应用已安装，角色未完成。请打开 PortBridge 的诊断页继续配置。")
    elif result == 126:
        notice(False, "已取消系统授权。")
    else:
        notice(False, "安装未完成。请检查授权、软件源和当前内核的 USB/IP 模块。")
    return result


def main():
    """检查模式不提权、不安装、不加载模块，便于用户和 CI 在部署前验证。"""
    parser = argparse.ArgumentParser(description="PortBridge 单文件安装器")
    parser.add_argument("--role", choices=ROLES, help="最终角色。app 仅安装应用")
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--check", action="store_true", help="仅核对安装包和内核模块")
    action.add_argument("--apply", action="store_true", help=argparse.SUPPRESS)
    cli = parser.parse_args()
    meta, data = inspect_bundle(Path(sys.argv[0]))
    if cli.check:
        print("PortBridge", meta["version"], meta["arch"], "SHA256 OK", meta["sha256"])
        print("待补内核包", ", ".join(extra(cli.role or "both", os.uname().release)) or "无")
        return 0
    if cli.apply and cli.role:
        install(meta, data, cli.role)
        return 0
    if cli.apply or os.geteuid() == 0:
        raise ValueError("请用普通账号运行，安装器将在确认后请求系统授权")
    return start(cli.role)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, EOFError, ValueError, KeyError, subprocess.CalledProcessError, zipfile.BadZipFile) as exc:
        notice(False, f"未能完成安装，请核对系统环境及安装文件。{exc}")
        sys.exit(1)
