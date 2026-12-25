"""检查独立 USB/IP 组件的源码交付物，不执行归档内的构建脚本或安装程序。"""
import hashlib
import json
from pathlib import Path
import re
import sys
import tarfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def require(files, names):
    """归档里的目录项不能替代非空源文件。"""
    for name in names:
        if not files.get(name):
            raise ValueError(f"源码包缺失或为空 {name}")


def verify_windows(files):
    """校验主机工程、安装规则、驱动声明和已匹配上游发行版的 WSL 工具指纹。"""
    require(files, ["Installer/Installer.wixproj", "Installer/Drivers.wxs", "Installer/WSL.wxs",
                    "Installer/Product.wxs", "Directory.Build.props", "Directory.Build.targets",
                    "usbipd-win.slnx", "Usbipd/Usbipd.csproj", "Usbipd/Program.cs", "COPYING.md",
                    "Drivers/README.md", "Usbipd/WSL/README.md", "LICENSES/GPL-3.0-only.txt"])
    if b"7.2.2" not in files["Drivers/README.md"]:
        raise ValueError("重新核对 VirtualBox 驱动源码版本")
    for name, digest in {
        "x64/usbip": "9e6c8aee25639a1b5352e0cf9d0f8f4f6637b9114674e8bb4259624a0c4e4bb5",
        "arm64/usbip": "c7fe9894e9ad6c877ce4686e81c10071f3d3d7dcc24877bd036a4fa91d1cffad",
        "x64/usbip-auto-attach": "5186079b20fbaa68bfbf92bc7e72e9531c34e2661bf0c18c959e83e450d182de",
        "arm64/usbip-auto-attach": "04728b3ac9aa3eaf2ad78f98f3460a1055c6a9487ffb6dce29d8d7b08f77db15",
    }.items():
        if hashlib.sha256(files.get("Usbipd/WSL/" + name, b"")).hexdigest() != digest:
            raise ValueError(f"需重新匹配 WSL 上游源码 {name}")


def windows(cache):
    """只读取已锁定摘要和版本的源码包。主程序与两个辅助项目分别校验。"""
    specs = json.loads((ROOT / "packaging/windows/packages.json").read_bytes())
    for key, prefix in [("hostSource", "usbipd-win-5.3.0/"), ("wslSource", "usbipd-win-wsl-1.3.0/"),
                        ("autoSource", "usbip-auto-attach-1.2/")]:
        spec = specs[key]
        path = cache / spec["name"]
        if hashlib.sha256(path.read_bytes()).hexdigest() != spec["sha256"]:
            raise ValueError(f"源码归档摘要不符 {path.name}")
        with zipfile.ZipFile(path) as archive:
            files = {n[len(prefix):]: archive.read(n) for n in archive.namelist()
                     if n.startswith(prefix) and not n.endswith("/")}
        if key == "hostSource":
            verify_windows(files)
        elif key == "wslSource":
            require(files, ["COPYING.md", ".gitmodules", ".github/workflows/build-usbip.yml"])
        else:
            require(files, ["LICENSE", "Dockerfile", "Makefile", "src/main.c", "src/parser.c"])


def verify_linux(files):
    """依照上游 Automake 编译清单核实客户端、守护进程与公共库的源文件。"""
    base = "tools/usb/usbip/"
    require(files, [base + p for p in ("Makefile.am", "configure.ac", "autogen.sh", "COPYING",
                                       "src/usbip.c", "src/usbipd.c", "libsrc/usbip_common.c")])
    require(files, ["include/uapi/linux/usbip.h", "COPYING", "LICENSES/preferred/GPL-2.0"])
    for directory in ("src/", "libsrc/"):
        rules = files.get(base + directory + "Makefile.am", b"").decode()
        names = re.findall(r"\b[\w-]+\.[ch]\b", rules)
        if not names:
            raise ValueError(f"{directory}Makefile.am 无法读取源文件列表")
        require(files, [base + directory + n for n in names])


def linux(folder):
    """包内版本记录应具有相同源版本，源目录固定为 Ubuntu 6.8。"""
    lines = (folder / "origin").read_text(encoding="ascii").splitlines()
    meta = [line.split() for line in lines]
    if (len(meta) != 2 or any(len(row) != 3 or not re.fullmatch("[a-f0-9]{64}", row[2]) for row in meta)
            or meta[0][1] != meta[1][1] or meta[1][0] != "linux-source-6.8.0"
            or meta[0][0] != "linux-tools-" + meta[1][1].rsplit(".", 1)[0]):
        raise ValueError("Ubuntu 工具与源码记录不匹配")
    prefix = "linux-source-6.8.0/"
    with tarfile.open(folder / "source.tar.gz") as archive:
        verify_linux({m.name[len(prefix):]: archive.extractfile(m).read() for m in archive
                      if m.isfile() and m.name.startswith(prefix)})


if __name__ == "__main__":
    {"windows": windows, "linux": linux}[sys.argv[1]](Path(sys.argv[2]))
    print("PASS", sys.argv[1], "USB/IP source audit")
