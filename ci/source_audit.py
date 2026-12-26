"""审计 Windows 原厂参考归档和 Ubuntu 随包源码，不执行归档中的程序。"""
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


def check_installer(script, specs):
    """限制共用文件白名单，额外的原厂安装输入只能在离线编译条件下引入。"""
    include = '#include "OfflineFiles.iss"'
    directives = [line.strip() for line in script.splitlines() if line.lstrip().startswith("#")]
    allowed = {include, "#ifdef OfflineFull", "#ifndef OfflineFull", "#else", "#endif"}
    if (set(directives) - allowed or directives.count(include) != 1
            or f"#ifdef OfflineFull\n{include}\n#endif" not in script):
        raise ValueError("只允许构建命令指定版本，额外安装文件必须受离线编译条件限制")
    allowed = {"Guard.ps1", "InstallFirewall.ps1", "{#AppFile}", "{#CliFile}", "{#MitFile}", "{#NoticesFile}"}
    sources = []
    section = ""
    for line in script.splitlines():
        line = line.strip()
        if line.startswith("["):
            section = line.lower()
        elif section == "[files]" and line and not line.startswith(";"):
            match = re.match(r'^Source:\s*"([^"]+)";', line)
            if not match:
                raise ValueError(f"无法核对安装输入 {line}")
            sources.append(match[1])
    if sorted(sources) != sorted(allowed):
        raise ValueError(f"Windows 安装内容未经审核 {sources}")

    # 在下载或将锁定配置传入 Inno 编译器前限制来源，避免引入任意镜像或路径。
    origins = {
        "host": "https://github.com/dorssel/usbipd-win/releases/download/v5.3.0/",
        "client": "https://github.com/vadimgrn/usbip-win2/releases/download/v.0.9.8.1/",
        "webview": "https://msedge.sf.dl.delivery.mp.microsoft.com/filestreamingservice/files/"
                   "63f5c9e2-3ccf-47c3-88cc-36a62477a1c5/",
    }
    for key, origin in origins.items():
        spec = specs[key]
        if (not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]*\.(exe|msi)", spec["name"])
                or spec["url"] != origin + spec["name"]
                or not re.fullmatch(r"[a-f0-9]{64}", spec["sha256"])
                or not spec["signer"].strip()):
            raise ValueError(f"原厂下载项不符合锁定来源 {key}")


def installer():
    """与打包脚本共用同一份锁定清单和 Inno 文件，校验成功后返回清单。"""
    folder = ROOT / "packaging/windows"
    specs = json.loads((folder / "packages.json").read_bytes())
    check_installer((folder / "PortBridge.iss").read_text(encoding="utf-8-sig"), specs)
    extra = (folder / "OfflineFiles.iss").read_text(encoding="utf-8-sig").splitlines()
    if [s.strip() for s in extra if s.strip() and not s.lstrip().startswith(";")] != [
        "[Files]", *(f'Source: "{{#{k}Path}}"; Flags: dontcopy nocompression'
                     for k in ("host", "client", "webview"))
    ]:
        raise ValueError("离线安装输入超出三个已审核原厂安装程序")
    return specs


def windows(cache):
    """参考归档只为追溯上游版本和版权，不构成对应源码交付。"""
    specs = installer()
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
            workflow = ".github/workflows/build-usbip.yml"
            require(files, ["README.md", "COPYING.md", ".gitmodules", workflow])
            if b"libudev-zero" not in files[workflow] or b"install-static" not in files[workflow]:
                raise ValueError("需重新核对 WSL 静态依赖及 ISC 声明")
        else:
            require(files, ["LICENSE", "Dockerfile", "Makefile", "src/main.c", "src/parser.c"])


def verify_linux(files):
    """依照上游 Automake 编译清单核实客户端、守护进程与公共库的源文件。"""
    base = "tools/usb/usbip/"
    require(files, [base + p for p in ("Makefile.am", "configure.ac", "autogen.sh", "COPYING",
                                       "src/usbip.c", "src/usbipd.c", "libsrc/usbip_common.c")])
    # UAPI 文件采用带系统调用例外的 GPL，不能仅交付基础许可证。
    require(files, ["include/uapi/linux/usbip.h", "COPYING", "LICENSES/preferred/GPL-2.0",
                    "LICENSES/exceptions/Linux-syscall-note"])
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
    print("PASS", sys.argv[1], "upstream references and installer inputs" if sys.argv[1] == "windows"
          else "USB/IP source audit")
