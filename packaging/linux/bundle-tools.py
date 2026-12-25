"""从构建机的 Ubuntu 24.04 APT 索引获取同源工具和源代码，只把 USB/IP 子集写入打包目录。"""
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

SOURCE = "linux-source-6.8.0"


def info(name):
    """拒绝未知来源、错误包名以及缺少可校验摘要的元数据。"""
    raw = subprocess.check_output(["apt-cache", "--no-all-versions", "show", name], text=True)
    data = dict(line.split(": ", 1) for line in raw.split("\n\n")[0].splitlines()
                if not line.startswith(" ") and ": " in line)
    if (data["Package"] != name or data["Source"].split()[0] != "linux"
            or not data["Filename"].startswith("pool/main/l/linux/")
            or not re.fullmatch(r"[a-f0-9]{64}", data["SHA256"])):
        raise ValueError(f"无法确认工具来源 {name}")
    return data


def fetch(meta, work):
    """可使用只读下载缓存。无论是否命中，在解包前均与 APT 索引核对 SHA-256。"""
    filename = Path(meta["Filename"]).name
    cache = os.environ.get("PORTBRIDGE_DEB_CACHE")
    archive = Path(cache)/filename if cache else work/filename
    if not archive.is_file():
        subprocess.run(["apt-get", "download", meta["Package"] + "=" + meta["Version"]],
                       cwd=work, check=True)
        archive = work/filename
    with archive.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    if digest != meta["SHA256"]:
        raise ValueError(f"工具包校验失败 {filename}")
    subprocess.run(["dpkg-deb", "-x", archive, work], check=True)


def collect(stage, arch, work):
    """两个运行文件与对应源代码必须来自同一版 Ubuntu linux 源包，不能打入包装脚本。"""
    source = info(SOURCE)
    version = source["Version"]
    if not re.fullmatch(r"6\.8\.0-\d+\.\d+", version):
        raise ValueError(f"无法解析内核工具版本 {version}")
    abi = version.rsplit(".", 1)[0]
    tools = info("linux-tools-" + abi)
    if tools["Version"] != version or tools["Architecture"] != arch:
        raise ValueError("工具与源码版本或架构不匹配")
    fetch(tools, work)
    dest = stage/"usr/lib/portbridge/tools"
    dest.mkdir(parents=True, mode=0o755)
    for name in ("usbip", "usbipd"):
        binary = work/"usr/lib"/tools["Package"]/name
        if binary.is_symlink() or binary.read_bytes()[:4] != b"\x7fELF":
            raise ValueError(f"工具不是原生 ELF {name}")
        shutil.copyfile(binary, dest/name)
        (dest/name).chmod(0o755)

    fetch(source, work)
    doc = stage/"usr/share/doc/portbridge/usbip"
    doc.mkdir(parents=True)
    shutil.copyfile(work/"usr/share/doc"/tools["Package"]/"copyright", doc/"copyright")
    shutil.copyfile("/usr/share/common-licenses/GPL-2", doc/"GPL-2")
    (doc/"origin").write_text("".join(f"{m['Package']} {version} {m['SHA256']}\n"
                                      for m in (tools, source)), encoding="ascii")
    src = work/"usr/src"/(SOURCE + ".tar.bz2")
    # 内核 COPYING 和 UAPI 头文件引用 Linux-syscall-note，必须保留同版原文。
    paths = [SOURCE + "/" + part for part in ("tools/usb/usbip", "include/uapi/linux/usbip.h",
                                               "COPYING", "LICENSES/preferred/GPL-2.0",
                                               "LICENSES/exceptions/Linux-syscall-note")]
    subprocess.run(["tar", "-xjf", src, "-C", work, *paths], check=True)
    subprocess.run(["tar", "--sort=name", "--owner=0", "--group=0", "-czf",
                    doc/"source.tar.gz", "-C", work, *paths], check=True)
    print("Ubuntu USB/IP", version, arch, flush=True)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as scratch:
        collect(Path(sys.argv[1]), sys.argv[2], Path(scratch))
