"""组装 Windows 离线验收材料，复核源码包与本次安装包的对应关系。

只处理经审核清单中的文件。构建可在没有分发授权记录时完成，放行检查独立执行。
不下载或运行二进制，不将授权记录写入公开材料。
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import tarfile
import tempfile
import zipfile

from ci.licenses import export
from ci.source_audit import ROOT, installer


WINDOWS = ROOT / "packaging/windows"
REFERENCE = ("hostSource", "wslSource", "autoSource")


def digest(data):
    """对内存中的声明和清单使用与打包脚本相同的 SHA-256。"""
    return hashlib.sha256(data).hexdigest()


def file_hash(path):
    """流式计算大型发行文件摘要，避免一次载入多个源码包。"""
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def check_inputs(specs):
    """锁定已核验的全套上游文件名、来源、摘要与签名主体，换版时须重新审计。"""
    canonical = json.dumps(specs, sort_keys=True).encode()
    if digest(canonical) != "5722ef28a694c3a191b27f473147b33215138bee9b4b8233a9a3f703264a5bc4":
        raise ValueError("离线输入已变更，请重新核实运行库、源码及第三方声明")


def inputs():
    """构建前绑定离线版审计过的两份清单，禁止仅升级共享驱动或换源。"""
    specs = json.loads((WINDOWS / "offline.json").read_bytes())
    check_inputs(specs)
    if digest(json.dumps(installer(), sort_keys=True).encode()) != (
            "0197f1f690c0c13a958da1cb4a4cc1fe4feb64494323f42ab6d234d5422f0e0d"):
        raise ValueError("共用安装输入发生变化，请重新匹配离线源码")
    return specs


def check_zip(path, expected):
    """拒绝多余、缺少、重名和被替换的归档成员，不解压到文件系统。"""
    with zipfile.ZipFile(path) as archive:
        if sorted(archive.namelist()) != sorted(expected):
            raise ValueError("离线源码包清单不符")
        for name, sha in expected.items():
            with archive.open(name) as stream:
                if hashlib.file_digest(stream, "sha256").hexdigest() != sha:
                    raise ValueError(f"离线源码包内容不符 {name}")


def check_evidence(record, files):
    """核对人工签批记录的必填引用与本次两份产物。记录真实性由发行主体复核。"""
    if not isinstance(record, dict) or record.get("approved") is not True:
        raise ValueError("缺少发行主体明确的商发批准记录")
    for key in ("publisher", "vc_redist", "webview2", "source_review", "source_delivery",
                "offline_test", "approved_by"):
        value = record.get(key)
        reference = value.strip().casefold() if isinstance(value, str) else ""
        if (not reference or re.match(r"(?:todo|tbd|tbc|pending|none|null|false|n/?a|unknown)\b", reference)
                or reference.startswith(("待核实", "未核实", "待补充", "未批准", "未授权", "尚未", "暂无"))
                or reference == "无" or not any(c.isalnum() for c in reference)):
            raise ValueError(f"缺少商发依据 {key}")
    for key in ("installer", "sources"):
        if not re.fullmatch("[0-9a-f]{64}", files[key]) or record.get(key) != files[key]:
            raise ValueError(f"商发批准不适用于本次产物 {key}")


def extra_terms(folder, specs):
    """从锁定源码中读取静态依赖的许可，保留第三方声明及 wxWidgets 例外全文。"""
    terms = []
    for key, names in {
        "dotnet": ["runtime-9.0.9/LICENSE.TXT", "runtime-9.0.9/THIRD-PARTY-NOTICES.TXT"],
        "wx": ["wxWidgets-3.3.3/docs/" + n for n in ("licence.txt", "lgpl.txt", "gpl.txt")],
        "musl": ["musl-1.2.3/COPYRIGHT"],
    }.items():
        found = {}
        with tarfile.open(folder / specs[key]["name"], "r|gz") as archive:
            for member in archive:
                if member.name in names and member.isfile():
                    found[member.name] = archive.extractfile(member).read().decode("utf-8-sig")
                    if len(found) == len(names):
                        break
        for name in names:
            if not found.get(name):
                raise ValueError(f"缺少许可 {name}")
            terms.extend([name, found[name]])
    with zipfile.ZipFile(folder / specs["commandline"]["name"]) as archive:
        name = "command-line-api-2.0.0-rc.1.25451.107/LICENSE.md"
        terms.extend([name, archive.read(name).decode("utf-8-sig")])
    return "\n\n".join(terms).encode()


def companion(cache, output, version, build):
    """将已校验上游原件与重建说明并列封装，安装器内的声明绑定实际源码包摘要。"""
    standard, full = installer(), inputs()
    sources = {key: standard[key] for key in REFERENCE}
    sources.update({key: spec for key, spec in full.items() if key != "runtime"})
    paths = {key: (cache if key in REFERENCE else cache / "full") / spec["name"]
             for key, spec in sources.items()}
    expected = {s["name"]: s["sha256"] for s in sources.values()}
    for key, path in paths.items():
        if file_hash(path) != expected[path.name]:
            raise ValueError(f"源码缓存不符 {key}")

    payload = {"host": standard["host"], "client": standard["client"], "webview": full["runtime"]}
    guide = (WINDOWS / "offline-sources.txt").read_text(encoding="utf-8")
    listing = "\n".join(f'{key}  {s["name"]}  {s["sha256"]}  {s["url"]}'
                        for key, s in {**payload, **sources}.items())
    metadata = {
        "README.txt": f"LendUSB {version} x64 Offline\n\n{guide}\n{listing}\n".encode(),
        "LICENSES.txt": extra_terms(cache / "full", full),
        "SHA256SUMS": "".join(f"{sha}  {name}\n" for name, sha in expected.items()).encode(),
    }
    expected.update({name: digest(data) for name, data in metadata.items()})
    path = output / f"LendUSB-{version}-x64-Offline-Sources.zip"
    if build:
        # 固定 ZIP 元数据，不随缓存下载时间变化。完整校验后才替换旧文件。
        with tempfile.TemporaryDirectory(dir=output) as tmp:
            staged = Path(tmp) / path.name
            with zipfile.ZipFile(staged, "w") as archive:
                for name, data in metadata.items():
                    archive.writestr(zipfile.ZipInfo(name), data)
                for source in paths.values():
                    with source.open("rb") as stream, archive.open(zipfile.ZipInfo(source.name), "w") as dest:
                        while chunk := stream.read(1024 * 1024):
                            dest.write(chunk)
            check_zip(staged, expected)
            staged.replace(path)
    else:
        check_zip(path, expected)
    sha = file_hash(path)
    sums = path.with_suffix(".zip.sha256")
    line = f"{sha}  {path.name}\n"
    notices = output / "NOTICES.txt"
    with tempfile.TemporaryDirectory() as tmp:
        base = Path(tmp) / "NOTICES.txt"
        export(base)
        text = (base.read_bytes() + f"\n\nWindows Offline x64\n{line}\n".encode()
                + metadata["README.txt"] + b"\n" + metadata["LICENSES.txt"])
    if build:
        sums.write_bytes(line.encode())
        notices.write_bytes(text)
    elif sums.read_text(encoding="ascii") != line or notices.read_bytes() != text:
        raise ValueError("离线源码包、摘要与安装声明不匹配")
    print(f"Source archive {path.name} {sha}")
    return sha


def main():
    """命令行只面向仓库打包和预检脚本。商发记录不会写入日志或构建目录。"""
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("inputs", "build", "verify", "distribution"))
    parser.add_argument("--version")
    parser.add_argument("--evidence", type=Path)
    args = parser.parse_args()
    if args.action == "inputs":
        inputs()
        return
    # 候选版保留完整文件名，验收检查与正式分发分开。
    # 分发记录不能用于让候选包冒充正式版。
    if args.action == "distribution" and "-rc." in (args.version or ""):
        parser.error("候选包仅供本地验收")
    if not re.fullmatch(r"\d+\.\d+\.\d+(?:\.\d+|-rc\.[1-9]\d*)?", args.version or ""):
        parser.error("需要本次应用版本")
    if args.action == "distribution" and (not args.evidence or not args.evidence.is_file()):
        parser.error("缺少商发记录，仅供本地验收")
    base = ROOT / "build/windows"
    output = base / "offline-candidate"
    sha = companion(base / "cache", output, args.version, args.action == "build")
    if args.action == "distribution":
        exe = output / f"LendUSB-Setup-{args.version}-x64-Offline.exe"
        check_evidence(json.loads(args.evidence.read_bytes()), {"installer": file_hash(exe), "sources": sha})
        print("PASS commercial evidence references and artifact hashes")
    else:
        print("PASS offline source and notice checks")


if __name__ == "__main__":
    main()
