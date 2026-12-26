#!/bin/bash
# 从已构建的原生二进制生成 Debian 安装包。全程使用临时目录，
# 不修改构建机的服务、角色、驱动或 USB 设备。
set -euo pipefail
umask 022
cd "$(dirname "$0")/../.."
src=apps/portbridge-web/src-tauri
target_dir=${CARGO_TARGET_DIR:-$src/target}
bin=${1:-$target_dir/release/portbridge}
version=$(python3 -c 'import json; print(json.load(open("apps/portbridge-web/package.json"))["version"])')
# Debian 使用波浪号将候选版排在同号正式版之前，避免升级时被识别为降级。
# 应用版本和本机服务握手仍保留完整的语义版本。
revision="${version/-rc./~rc.}-2"
arch=$(dpkg --print-architecture)
case "$arch" in
  amd64) machine='Advanced Micro Devices X86-64'; target=x86_64-unknown-linux-gnu ;;
  arm64) machine=AArch64; target=aarch64-unknown-linux-gnu ;;
  *) exit 2 ;;
esac
export LC_ALL=C
readelf -h "$bin" | grep -F "$machine" >/dev/null
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
# 显式传入预构建程序时仍读取其同目录的配套 CLI。
# 默认用独立目标目录构建，避免拿到启用 Tauri 特性的同名二进制。
if [[ -n ${1:-} ]]; then
    cli="$(dirname "$bin")/lendusb"
else
    cargo build --manifest-path "$src/Cargo.toml" --release --locked \
        --target-dir "$target_dir" --target "$target" --no-default-features --bin lendusb
    cli="$target_dir/$target/release/lendusb"
fi
readelf -h "$cli" | grep -F "$machine" >/dev/null
# 两个安装包共用一个 CLI，发现缺库或图形依赖时在生成归档之前失败。
ldd "$cli" > "$stage/cli-libs"
if grep -Ei 'not found|webkit|gtk|libX11' "$stage/cli-libs"; then
    echo "CLI 依赖异常，请使用 --no-default-features --bin lendusb 重新构建" >&2
    exit 1
fi
test "$("$cli" --version)" = "$version"
install -Dm755 "$cli" "$stage/usr/bin/lendusb"
strip --strip-unneeded "$stage/usr/bin/lendusb"
install -Dm755 "$bin" "$stage/usr/bin/portbridge"
strip --strip-unneeded "$stage/usr/bin/portbridge"
install -Dm644 "$src/icons/128x128.png" "$stage/usr/share/icons/hicolor/128x128/apps/portbridge.png"
install -Dm644 packaging/linux/portbridge.desktop "$stage/usr/share/applications/portbridge.desktop"
install -Dm755 packaging/linux/configure "$stage/usr/lib/portbridge/configure"
install -Dm644 packaging/linux/driver.py "$stage/usr/lib/portbridge/driver.py"
python3 -I packaging/linux/bundle-tools.py "$stage" "$arch"
# 两种安装入口使用同一 DEB，声明放在系统文档目录。
# 校验随包源码成功后才允许生成归档。
doc="$stage/usr/share/doc/portbridge"
python3 -I ci/source_audit.py linux "$doc/usbip"
install -Dm644 LICENSE "$doc/copyright"
python3 -I ci/licenses.py export "$doc/NOTICES.txt"
chmod 0644 "$doc/NOTICES.txt"
install -Dm644 -t "$stage/lib/systemd/system" packaging/linux/*.service packaging/linux/*.socket
install -Dm755 -t "$stage/DEBIAN" packaging/linux/{postinst,prerm,postrm}
cat >"$stage/DEBIAN/control" <<EOF
Package: portbridge
Version: $revision
Architecture: $arch
Section: utils
Priority: optional
Maintainer: LendUSB Project <lendusb@localhost>
Depends: libc6 (>= 2.39), libudev1, libwebkit2gtk-4.1-0, libgtk-3-0t64 | libgtk-3-0, libayatana-appindicator3-1, libssl3t64 | libssl3, python3 (>= 3.10), pkexec, kmod, systemd
Description: LendUSB encrypted USB desktop
 Share and connect USB devices on paired computers.
EOF
mkdir -p build/linux
file=build/linux/lendusb_${revision}_${arch}.deb
setup=build/linux/LendUSB-Setup-${revision}-${arch}.run
dpkg-deb --root-owner-group --build "$stage" "$file"
dpkg-deb --info "$file"
# 无图形包沿用同一套限权代理、私有 USB/IP 工具和源代码声明。
# 仅从打包暂存区移除桌面文件，不改动已生成的桌面 DEB。
server=build/linux/lendusb-server_${revision}_${arch}.deb
rm "$stage/usr/bin/portbridge" "$stage/usr/share/applications/portbridge.desktop" "$stage/usr/share/icons/hicolor/128x128/apps/portbridge.png"
sed -i -e 's/^Package: portbridge$/Package: lendusb-server\nConflicts: portbridge/' \
    -e 's/^Depends:.*/Depends: libc6 (>= 2.39), libudev1, python3 (>= 3.10), kmod, systemd/' \
    -e 's/^Description:.*/Description: LendUSB headless service and command line/' "$stage/DEBIAN/control"
dpkg-deb --root-owner-group --build "$stage" "$server"
# 归档仅包含安装程序、完整 DEB 和内嵌校验信息。
# 单独复制 .run 即可使用，无需并排存放其他文件。
python3 -I - "$file" "$setup" "$arch" "$revision" <<'PY'
"""使用标准 zipapp 格式，避免 Shell 解压和执行拼接出来的命令。"""
import hashlib
import json
from pathlib import Path
import sys
import zipfile

deb, output, arch, version = sys.argv[1:]
data = Path(deb).read_bytes()
meta = {"arch": arch, "version": version, "sha256": hashlib.sha256(data).hexdigest()}
with Path(output).open("wb") as stream:
    stream.write(b"#!/usr/bin/python3 -I\n")
    with zipfile.ZipFile(stream, mode="w") as bundle:
        bundle.write("packaging/linux/installer.py", "__main__.py")
        bundle.writestr("manifest.json", json.dumps(meta))
        bundle.writestr("portbridge.deb", data)
PY
chmod 0755 "$setup"
# 安装器与本地更新检查使用相同的说明文件，禁止携带上一版说明。
notes=packaging/desktop-notes.txt
[[ "$(head -n 1 "$notes")" == "LendUSB $version "* && $(wc -c < "$notes") -le 8192 ]]
# 三种 Linux 交付物各自携带版本说明，签名同时绑定文件和说明。
for path in "$file" "$setup" "$server"; do
    cp "$notes" "$path.notes.txt"
    name=$(basename "$path")
    (cd build/linux && sha256sum "$name" > "$name.sha256")
done
