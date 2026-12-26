"""本地发行包校验。候选验签使用一次性密钥，只在独立测试目录写入签名。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

ROOT = Path(__file__).resolve().parents[1]
VERSION = re.compile(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-rc\.[1-9][0-9]*)?")


def digest(path):
    """逐块读取不超过 1 GiB 的普通文件，拒绝空文件、符号链接及读取期间的大小变化。"""
    if path.is_symlink() or not path.is_file():
        raise ValueError("缺少普通文件")
    size = path.stat().st_size
    if not 0 < size <= 1 << 30:
        raise ValueError("文件大小不在验收范围")
    result = hashlib.sha256()
    with path.open("rb") as stream:
        while block := stream.read(1024 * 1024):
            result.update(block)
        if stream.tell() != size:
            raise ValueError("读取期间文件发生变化")
    return result.hexdigest()


def read_small(path, limit=8192):
    """限制旁置文件大小，保留原始换行符，和客户端使用同一份字节。"""
    if path.is_symlink() or not path.is_file():
        raise ValueError("缺少旁置文件")
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    if not 0 < len(data) <= limit:
        raise ValueError("旁置文件长度错误")
    return data


def payload(path):
    """校验同名摘要和 UTF-8 说明，签名消息使用固定域、文件名与两个小写十六进制摘要。"""
    if not re.fullmatch(r"[A-Za-z0-9._~-]+", path.name):
        raise ValueError("安装包文件名不规范")
    sha = digest(path)
    fields = read_small(Path(f"{path}.sha256")).decode("ascii").split()
    if len(fields) != 2 or fields[0].lower() != sha or fields[1] != path.name:
        raise ValueError("包名或摘要不匹配")
    notes = read_small(Path(f"{path}.notes.txt"))
    notes.decode("utf8")
    message = f"LendUSB-Update-v1\n{path.name}\n{sha}\n{hashlib.sha256(notes).hexdigest()}\n"
    return sha, message.encode("ascii")


def validate(public, message, signature):
    """公钥由发布环境独立提供。只接受 32 字节公钥、64 字节 Ed25519 签名。"""
    if not re.fullmatch(r"[0-9a-fA-F]{64}", public) or public == "0"*64 or len(signature) != 64:
        raise ValueError("公钥或签名格式错误")
    try:
        Ed25519PublicKey.from_public_bytes(bytes.fromhex(public)).verify(signature, message)
    except InvalidSignature as error:
        raise ValueError("发布者签名不匹配") from error


def sign(path, key, public, output=None):
    """对已回读的软件包生成独立签名。写入前确认密钥配对且禁止覆盖旧签名。"""
    _, message = payload(path)
    signature = key.sign(message)
    validate(public, message, signature)
    with (output or Path(f"{path}.sig")).open("xb") as stream:
        stream.write(signature)


def verify(path, public, signature_path=None):
    """按外部指定的可信公钥重新读取并验证全部材料，返回实际包摘要。"""
    sha, message = payload(path)
    signature = read_small(signature_path or Path(f"{path}.sig"), 64)
    validate(public, message, signature)
    return sha


def packages(version, arch):
    """固定验收清单，不扫描历史安装包或把缓存内容作为发行附件。"""
    if not VERSION.fullmatch(version) or arch not in ("amd64", "arm64"):
        raise ValueError("不支持的版本或架构")
    rev = version.replace("-rc.", "~rc.") + "-2"
    windows = ROOT / "build/windows"
    linux = ROOT / "build/linux"
    return [
        windows / f"LendUSB-Setup-{version}-x64.exe",
        windows / "offline-candidate" / f"LendUSB-Setup-{version}-x64-Offline.exe",
        linux / f"LendUSB-Setup-{rev}-{arch}.run",
        linux / f"lendusb_{rev}_{arch}.deb",
        linux / f"lendusb-server_{rev}_{arch}.deb",
    ]


def rehearsal(version, arch, output):
    """一次性密钥只在进程内存在。测试文件与实际安装包分开，不能作为正式发行凭据。"""
    if "-rc." not in version:
        raise ValueError("演练只接受候选版本")
    paths = packages(version, arch)
    notes = read_small(ROOT / "packaging/desktop-notes.txt")
    if not notes.startswith(f"LendUSB {version} ".encode()):
        raise ValueError("版本说明不匹配")
    output.mkdir(parents=True, exist_ok=False)
    key = Ed25519PrivateKey.generate()
    public = key.public_key().public_bytes_raw().hex()
    report = {"version": version, "mode": "test-only", "publisherTrusted": False,
              "testPublicKey": public, "files": {}}
    for path in paths:
        sig = output / f"{path.name}.test.sig"
        if read_small(Path(f"{path}.notes.txt")) != notes:
            raise ValueError("说明不属于本次版本")
        sign(path, key, public, sig)
        sha = verify(path, public, sig)
        report["files"][path.name] = sha
        print("PASS test-only", path.name, sha)
    (output / "rehearsal.json").write_text(json.dumps(report, indent=2)+"\n", encoding="utf8")


def check_rehearsal(version, arch, output):
    """只在测试模式重放完整清单，明确标记测试公钥不代表发布者。"""
    receipt = json.loads(read_small(output / "rehearsal.json"))
    paths = packages(version, arch)
    if ("-rc." not in version or not isinstance(receipt, dict)
            or receipt.get("version") != version or receipt.get("mode") != "test-only"
            or receipt.get("publisherTrusted") is not False
            or not isinstance(receipt.get("testPublicKey"), str)
            or not isinstance(receipt.get("files"), dict)
            or set(receipt["files"]) != {p.name for p in paths}):
        raise ValueError("候选包测试清单无效")
    for path in paths:
        sha = verify(path, receipt["testPublicKey"], output / f"{path.name}.test.sig")
        if receipt["files"][path.name] != sha:
            raise ValueError("验签记录与本次候选包不一致")
    print(f"PASS test-only {version} ({len(paths)} packages), publisher not verified")


def main():
    """演练和正式材料验证严格分开，本工具不访问证书库或执行发布。"""
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(required=True, dest="action")
    for action in ("rehearse", "check-rehearsal"):
        test = commands.add_parser(action)
        test.add_argument("--output", type=Path, required=True)
        test.add_argument("--arch", choices=["amd64", "arm64"], default="amd64")
    check = commands.add_parser("verify")
    check.add_argument("files", type=Path, nargs="+")
    args = parser.parse_args()
    if args.action in ("rehearse", "check-rehearsal"):
        version = json.loads((ROOT / "apps/portbridge-web/package.json").read_bytes())["version"]
        operation = rehearsal if args.action == "rehearse" else check_rehearsal
        operation(version, args.arch, args.output)
    else:
        public = os.environ.get("LENDUSB_UPDATE_PUBLIC_KEY", "")
        if not public:
            raise ValueError("缺少独立提供的发布公钥")
        for path in args.files:
            print("PASS", path.name, verify(path, public))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as error:
        print("FAIL", error, file=sys.stderr)
        sys.exit(1)
