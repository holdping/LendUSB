"""以桌面四个构建目标的依赖并集生成离线许可清单。导出阶段无需下载跨平台依赖。"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tomllib

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "apps/portbridge-web"
RUST = WEB / "src-tauri"
DATA = ROOT / "ci/license-data"
CATALOG = WEB / "src/generated/licenses.json"
WINDOWS = ROOT / "packaging/windows/packages.json"
TARGETS = ("x86_64-pc-windows-msvc", "x86_64-unknown-linux-gnu",
           "aarch64-unknown-linux-gnu", "aarch64-apple-darwin")

# 仅接受审过的完整声明。未知组合或例外必须检查后显式加入，
# 不能因为表达式里有一个 MIT 就放行其它条款。
ALLOWED = {
    "MIT", "Apache-2.0", "ISC", "BSD-3-Clause", "Zlib", "Unicode-3.0", "MPL-2.0",
    "MIT OR Apache-2.0", "Apache-2.0 OR MIT", "MIT/Apache-2.0", "Apache-2.0/MIT",
    "Apache-2.0 / MIT", "MIT OR BSD-3-Clause", "BSD-3-Clause/MIT", "Unlicense/MIT",
    "Unlicense OR MIT", "Zlib OR Apache-2.0 OR MIT", "MIT OR Apache-2.0 OR Zlib",
    "MIT OR Zlib OR Apache-2.0",
    "CC0-1.0 OR MIT-0 OR Apache-2.0", "0BSD OR MIT OR Apache-2.0", "Apache-2.0 AND ISC",
    "Apache-2.0 OR ISC OR MIT", "Apache-2.0 AND MIT", "BSD-3-Clause AND MIT",
    "(MIT OR Apache-2.0) AND Unicode-3.0", "Apache-2.0 WITH LLVM-exception",
}


def read(path):
    """统一文本换行，拒绝不能逐字显示的许可文件。"""
    return path.read_text(encoding="utf-8-sig").strip()


def check_license(name, value):
    """按依赖的完整声明匹配，单独分发的驱动不走链接依赖规则。"""
    if value not in ALLOWED:
        raise ValueError(f"{name}: 未审核或缺失的许可证 {value!r}")


def inputs():
    """绑定锁文件、项目声明和安装器材料。快速导出也拒绝依赖已变的旧清单。"""
    paths = [ROOT / "LICENSE", WEB / "package.json", WEB / "package-lock.json",
             RUST / "Cargo.toml", RUST / "Cargo.lock", WINDOWS, *sorted(DATA.glob("*.txt"))]
    return {p.relative_to(ROOT).as_posix(): hashlib.sha256(read(p).encode()).hexdigest() for p in paths}


def license_files(folder):
    """保留同一依赖的全部许可和附加声明，包括 ring 的独立 BSD、ISC 等文件。"""
    return [read(p) for p in sorted(folder.iterdir(), key=lambda x: x.name)
            if p.is_file() and re.match(r"^(licen[cs]e|copying|copyright|notice|unlicense)", p.name, re.I)]


def rust_texts(pkg, packages):
    """部分 crate 不含工作区根许可。仅允许经核对的版本使用上游原文副本。"""
    folder = Path(pkg["manifest_path"]).parent
    texts = license_files(folder)
    if texts:
        return texts
    name, version = pkg["name"], pkg["version"]
    fallback = {
        ("alloc-stdlib", "0.3.0"): "alloc", ("dlopen2", "0.8.2"): "dlopen",
        ("webview2-com", "0.39.1"): "webview", ("webview2-com-sys", "0.39.1"): "webview",
        ("yasna", "0.5.2"): "yasna",
    }
    if (name, version) in fallback:
        return [read(DATA / (fallback[name, version] + ".txt"))]
    if pkg["repository"] == "https://github.com/madsmtm/objc2" and (
        json.loads(read(folder / ".cargo_vcs_info.json"))["git"]["sha1"] in {
            "7b1abfd750a2cacaea71d6a56ecfb83cb7de560b", "d7d2fa23ceaa5e6096c923b081040e5d81b3b9df",
            "b4167b582b2f75f9a1be75495c41b765344fd03c", "8852b424193ca41602281b3d7540d7c8ed51e49a",
            "8d214f5477365ffcbcbb7de058c86ed9a518efb7",
        }
    ):
        return [read(DATA / "objc.txt")]
    if (name, version) == ("libappindicator-sys", "0.10.0"):
        return license_files(Path(packages["libappindicator", version]["manifest_path"]).parent)
    if (name, version) == ("selectors", "0.41.0"):
        return [read(Path(packages["cssparser", "0.38.0"]["manifest_path"]).parent / "LICENSE")]
    raise ValueError(f"{name} {version}: 缺少许可原文")


def rust():
    """只收录普通依赖路径。构建脚本、开发依赖和过程宏也做许可检查，但不冒充运行库。"""
    runtime = set()
    packages = {}
    for target in TARGETS:
        meta = json.loads(subprocess.check_output([
            "cargo", "metadata", "--format-version", "1", "--locked", "--offline",
            "--features", "tauri/custom-protocol", "--filter-platform", target,
        ], cwd=RUST))
        nodes = {n["id"]: n["deps"] for n in meta["resolve"]["nodes"]}
        records = {p["id"]: p for p in meta["packages"]}
        root = meta["resolve"]["root"]
        for key, p in records.items():
            if key == root:
                continue
            check_license(p["name"], p["license"])
            if p["source"] != "registry+https://github.com/rust-lang/crates.io-index":
                raise ValueError(f"需要核实来源 {key}")
            packages[p["name"], p["version"]] = p
        todo, seen = [root], set()
        while todo:
            key = todo.pop()
            if key in seen:
                continue
            seen.add(key)
            for edge in nodes[key]:
                p = records[edge["pkg"]]
                if (any(d["kind"] is None for d in edge["dep_kinds"])
                        and not any("proc-macro" in t["kind"] for t in p["targets"])):
                    runtime.add((p["name"], p["version"]))
                    todo.append(p["id"])
    for name, version in sorted(runtime):
        p = packages[name, version]
        yield ("Rust", name, version, p["license"],
               f"https://crates.io/api/v1/crates/{name}/{version}/download", rust_texts(p, packages))


def npm():
    """检查整个 npm 锁，发布部分再对照已安装包的名称、版本、声明及许可文本。"""
    for path, entry in json.loads(read(WEB / "package-lock.json"))["packages"].items():
        check_license(path or "PortBridge", entry.get("license"))
        if not path or entry.get("dev"):
            continue
        folder = (WEB / path).resolve()
        if not folder.is_relative_to((WEB / "node_modules").resolve()):
            raise ValueError(f"意外的依赖目录 {path}")
        info = json.loads(read(folder / "package.json"))
        name = path.split("node_modules/")[-1]
        if (info["name"] != name or any(info[k] != entry[k] for k in ("version", "license"))
                or not entry["resolved"].startswith("https://registry.npmjs.org/")):
            raise ValueError(f"npm 实际安装与锁不一致 {name}")
        yield "npm", name, entry["version"], entry["license"], entry["resolved"], license_files(folder)


def tools():
    """附带工具和桌面链接依赖分别列出。Ubuntu 的精确构建号以各 DEB 的 origin 为准。"""
    packages = json.loads(read(WINDOWS))
    for key, filename in [("hostLicense", "gpl3.txt"), ("clientLicense", "usbip-win2.txt")]:
        if hashlib.sha256((DATA / filename).read_bytes()).hexdigest() != packages[key]["sha256"]:
            raise ValueError(f"{key} 原文与安装器不一致")
    if (packages["host"]["name"] != "usbipd-win_5.3.0_x64.msi"
            or packages["client"]["name"] != "USBip-0.9.8.1-x64.exe"):
        raise ValueError("请同步核对 Windows 组件的新版本与许可")
    gpl = [read(DATA / "gpl3.txt")]
    yield "Windows", "usbipd-win", "5.3.0", "GPL-3.0-only", packages["hostSource"]["url"], gpl
    yield "Windows", "usbip-win2", "0.9.8.1", "BSD-2-Clause", "https://github.com/vadimgrn/usbip-win2/tree/v.0.9.8.1", [read(DATA / "usbip-win2.txt")]
    for name, version, url in [
        ("VirtualBox USB drivers", "7.2.2", "https://download.virtualbox.org/virtualbox/7.2.2/VirtualBox-7.2.2.tar.bz2"),
        ("usbipd-win-wsl", "1.3.0", "https://github.com/dorssel/usbipd-win-wsl/tree/v1.3.0"),
        ("usbip-auto-attach", "1.2", "https://github.com/andrewleech/usbip-auto-attach/tree/v1.2"),
    ]:
        yield "Windows", name, version, "GPL-3.0-only", url, gpl
    for name in ("usbip", "usbipd"):
        yield "Ubuntu", name, "2.0 (Linux 6.8)", "GPL-2.0-only", "https://launchpad.net/ubuntu/+source/linux", [read(DATA / "gpl2.txt")]


def generate():
    """版本与 SPDX 来自锁定依赖。共用原文只存一份，按文本编号寻址。"""
    pkg = json.loads(read(WEB / "package.json"))
    if (pkg["license"] != "MIT" or tomllib.loads(read(RUST / "Cargo.toml"))["package"]["license"] != "MIT"
            or tomllib.loads(read(ROOT / "sdk/rust/control_plane_codec/Cargo.toml"))["package"]["license"] != "MIT"):
        raise ValueError("自研包 MIT 声明不一致")
    texts, components = {}, []
    for ecosystem, name, version, license_id, source, parts in [*npm(), *rust(), *tools()]:
        if not any(len(part) > 200 for part in parts):
            raise ValueError(f"{name} 缺少完整许可文本")
        components.append(dict(ecosystem=ecosystem, name=name, version=version, license=license_id,
                               source=source, texts=[texts.setdefault(p, len(texts)) for p in parts]))
    return dict(version=pkg["version"], project=read(ROOT / "LICENSE"), inputs=inputs(),
                components=components, texts=list(texts))


def export(dest):
    """离线生成可独立阅读的索引和完整条款，供两个安装器及便携版共用。"""
    data = json.loads(read(CATALOG))
    if data["inputs"] != inputs() or data["project"] != read(ROOT / "LICENSE"):
        raise ValueError("依赖或许可证已变，请重新生成许可清单")
    lines = [data["project"], read(ROOT / "THIRD_PARTY_LICENSES.md"), "PortBridge " + data["version"]]
    for c in data["components"]:
        refs = ", ".join(f"#{i+1}" for i in c["texts"])
        lines.append(f"{c['ecosystem']} / {c['name']} {c['version']} | {c['license']} | {refs}\n{c['source']}")
    lines += [f"===== #{i} =====\n{part}" for i, part in enumerate(data["texts"], 1)]
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(("\n\n".join(lines) + "\n").encode())


def main():
    """生成与只读检查分离，CI 不可通过自动刷新来掩盖快照漂移。"""
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["generate", "check", "export"])
    parser.add_argument("dest", type=Path, nargs="?")
    args = parser.parse_args()
    if args.mode == "export":
        if not args.dest:
            parser.error("需要输出文件")
        return export(args.dest)
    data = generate()
    raw = (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode()
    if args.mode == "generate":
        CATALOG.parent.mkdir(parents=True, exist_ok=True)
        CATALOG.write_bytes(raw)
    elif CATALOG.read_bytes() != raw:
        raise SystemExit("许可清单不同步，请检查依赖后运行 python ci/licenses.py generate")
    print(len(data["components"]), "components,", len(data["texts"]), "license texts")


if __name__ == "__main__":
    main()
