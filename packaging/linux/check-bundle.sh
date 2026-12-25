#!/bin/bash
# 用于验证解包内容和依赖闭包。安装器与驱动检查不接触真实 USB，
# 参数是待检查的 DEB 和它的临时解包目录。
set -euo pipefail
deb=$1
stage=$2
if dpkg-deb -f "$deb" Depends | grep -Eq '(linux-tools|usbip)'; then
    echo "缺少内置 USB/IP，仍依赖外部工具包" >&2
    exit 1
fi
dpkg-deb -f "$deb" Depends | grep -w libudev1
doc="$stage/usr/share/doc/portbridge"
test -s "$doc/usbip/copyright"
test -s "$doc/usbip/GPL-2"
tar -tzf "$doc/usbip/source.tar.gz" > "$stage/source-list"
grep -q 'tools/usb/usbip/src/usbipd.c$' "$stage/source-list"
grep -q 'tools/usb/usbip/src/usbip.c$' "$stage/source-list"
tools="$stage/usr/lib/portbridge/tools"
for name in usbip usbipd; do
    test -x "$tools/$name" && test ! -L "$tools/$name" || exit 1
    ldd "$tools/$name" > "$stage/libs"
    if grep 'not found' "$stage/libs"; then exit 1; fi
done
"$tools/usbip" version | grep usbip-utils
"$tools/usbipd" --version 2>&1 | grep usbip-utils
test ! -e "$stage/usr/bin/usbip"
test ! -e "$stage/usr/sbin/usbipd"
