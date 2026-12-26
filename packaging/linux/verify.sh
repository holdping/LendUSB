#!/bin/bash
# 仅解包检查，所有凭据和状态写入隔离目录。
# 不调用安装钩子、系统授权和真实设备读写，也不改动现有监听。
set -euo pipefail
cd "$(dirname "$0")/../.."
python3 -B -m unittest discover -s packaging/linux
version=$(python3 -c 'import json; print(json.load(open("apps/portbridge-web/package.json"))["version"])')
# 独立核对从旧版到候选、再到同号正式版的实际 dpkg 排序。
# 检查不能依赖文件名字典序。
revision="${version/-rc./~rc.}-2"
if [[ $version == *-rc.* ]]; then
    dpkg --compare-versions "$revision" gt 0.9.0-2
    dpkg --compare-versions "$revision" lt "${version%-rc.*}-2"
fi
arch=$(dpkg --print-architecture)
name=lendusb_${revision}_${arch}.deb
setup=LendUSB-Setup-${revision}-${arch}.run
(cd build/linux && sha256sum -c "$name.sha256" "$setup.sha256")
# 升级提示与安装包同名，必须和打包时使用的 UTF-8 说明一致。
cmp packaging/desktop-notes.txt "build/linux/$setup.notes.txt"
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
app=./build/linux/$name
dpkg-deb -R "$app" "$stage"
systemd-analyze verify "$stage"/lib/systemd/system/*
# 无头包使用完全相同的协议二进制、受限驱动代理和来源声明。
server=lendusb-server_${revision}_${arch}.deb
(cd build/linux && sha256sum -c "$server.sha256")
cmp packaging/desktop-notes.txt "build/linux/$name.notes.txt"
cmp packaging/desktop-notes.txt "build/linux/$server.notes.txt"
dpkg-deb -x "build/linux/$server" "$stage/headless"
test ! -e "$stage/headless/usr/bin/portbridge"
test -f "$stage/headless/lib/systemd/system/lendusb@.service"
cmp "$stage/headless/usr/bin/lendusb" "$stage/usr/bin/lendusb"
test "$("$stage/usr/bin/lendusb" version)" = "$version"
bash packaging/linux/check-bundle.sh "build/linux/$server" "$stage/headless"
ldd "$stage/headless/usr/bin/lendusb" > "$stage/headless-libs"
if grep -Ei 'not found|webkit|gtk|libX11' "$stage/headless-libs"; then exit 1; fi
for s in "$stage"/DEBIAN/{postinst,prerm,postrm}; do sh -n "$s"; done
test -x "$stage/usr/lib/portbridge/configure"
test -f "$stage/usr/lib/portbridge/driver.py"
# 对外下载文件使用新品牌，dpkg 仍须认作同一个应用，避免升级后保留两套代理。
test "$(dpkg-deb -f "$app" Package)" = portbridge
grep -Fxq 'Name=LendUSB' "$stage/usr/share/applications/portbridge.desktop"
dpkg --compare-versions "$revision" gt 0.6.0-1
test "$(dpkg-deb -f "$app" Version)" = "$revision"
bash packaging/linux/check-bundle.sh "$app" "$stage"
# 比较解包后的实际字节，拒绝同版本下遗留的旧声明。
# 验证时不信任安装包中附带的任何脚本。
doc="$stage/usr/share/doc/portbridge"
python3 -I ci/source_audit.py linux "$doc/usbip"
python3 -I ci/licenses.py export "$stage/reference.txt"
cmp "$stage/reference.txt" "$doc/NOTICES.txt"
cmp LICENSE "$doc/copyright"
cmp ci/license-data/gpl2.txt "$doc/usbip/GPL-2"
python3 -I "build/linux/$setup" --check | tee "$stage/check"
grep -qF "LendUSB $revision $arch SHA256 OK" "$stage/check"
grep -qF "$(sha256sum "$app" | cut -d' ' -f1)" "$stage/check"
python3 -I - "build/linux/$setup" "$app" <<'PY'
"""防止安装器脚本修复后只验证了旧的归档。"""
from pathlib import Path
import sys
import zipfile

with zipfile.ZipFile(sys.argv[1]) as bundle:
    if bundle.read("__main__.py") != Path("packaging/linux/installer.py").read_bytes():
        sys.exit("请使用当前安装器代码重新打包")
    if bundle.read("portbridge.deb") != Path(sys.argv[2]).read_bytes():
        sys.exit("安装器内嵌的 DEB 与被验证的包不一致")
PY
# 重建用户旧包因缺失工具而未配置的状态。APT 仅读临时状态并模拟，
# 新安装必须覆盖旧版，不能删除软件或先拉取过时的工具依赖。
cp /var/lib/dpkg/status "$stage/apt-status"
if ! grep -qx 'Package: portbridge' "$stage/apt-status"; then
    printf '\n' >> "$stage/apt-status"
    dpkg-deb -f "$app" | sed -e '/^Package:/a Status: install ok unpacked' \
        -e 's/^Version:.*/Version: 0.6.0/' -e 's/^Depends:.*/Depends: usbip | linux-tools-generic/' >> "$stage/apt-status"
    printf '\n' >> "$stage/apt-status"
    LC_ALL=C apt-get -s -o "Dir::State::status=$stage/apt-status" --no-remove --fix-broken \
        --no-install-recommends install "$app" > "$stage/upgrade"
    grep -F "Conf portbridge ($revision " "$stage/upgrade"
    if grep -E '^Inst (linux-tools|usbip)|^Remv ' "$stage/upgrade"; then exit 1; fi
fi
export HOME="$stage"
ldd "$stage/usr/bin/portbridge" >"$stage/libs"
if grep 'not found' "$stage/libs"; then exit 1; fi
printf '%s\n' '{"command":"STATUS","payload":{}}' '{"command":"SECURITY_STATUS","payload":{}}' '{"command":"DIAGNOSE","payload":{}}' '{"command":"EXPORT_DIAGNOSTICS","payload":{}}' | timeout 20 "$stage/usr/bin/portbridge" --usbbridge-agent-resident > "$stage/out"
python3 - "$stage/out" "$version" <<'PY'
"""同时验证普通用户常驻 Agent 的版本、平台、加密和聚合诊断字段。"""
import json
import sys

with open(sys.argv[1], encoding="utf-8") as data:
    status, security, checks, report = [json.loads(line)["Ok"] for line in data]
assert status["platform"] == report["platform"] == "LINUX"
assert status["resident"] and status["secureAgent"] and status["appVersion"] == sys.argv[2]
assert checks and isinstance(security["listening"], bool)
print("PASS", status["platform"], status["appVersion"], status["arch"], "listening", security["listening"])
PY
