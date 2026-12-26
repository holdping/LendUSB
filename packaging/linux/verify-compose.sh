#!/bin/bash
# 仅使用本地已缓存的 Ubuntu 镜像。隔离网络，替换全部宿主挂载，不挂真实驱动或身份。
# Compose 2.24.4 及以上支持 !override，语法不兼容时拒绝启动测试。
set -euo pipefail
cd "$(dirname "$0")/../.."
export LENDUSB_UID=$(id -u) LENDUSB_GID=$(id -g)
dir=$(mktemp -d)
trap 'rm -rf -- "$dir"' EXIT
export LENDUSB_STATE="$dir/state"
mkdir -m700 "$LENDUSB_STATE"
dpkg-deb -x "$1" "$dir"
docker compose -f packaging/linux/compose.yaml config -q
cat >"$dir/override.yaml" <<EOF
services:
  agent:
    network_mode: none
    image: ${LENDUSB_TEST_IMAGE:-ubuntu:24.04}
    restart: "no"
    healthcheck:
      interval: 2s
    volumes: !override
      - $dir/usr/bin/lendusb:/usr/bin/lendusb:ro
      - $dir/state:/home/agent/.portbridge
EOF
compose=(docker compose -p "lendusb-qa-$RANDOM-$$" -f packaging/linux/compose.yaml -f "$dir/override.yaml")
trap '"${compose[@]}" down --timeout 6 >/dev/null; rm -rf "$dir"' EXIT
"${compose[@]}" up --pull never --no-build -d --wait --wait-timeout 30
"${compose[@]}" exec -T agent /usr/bin/lendusb status --json </dev/null
"${compose[@]}" exec -T agent /usr/bin/lendusb pause --json </dev/null
"${compose[@]}" restart --timeout 5
sleep 1
"${compose[@]}" exec -T agent /usr/bin/lendusb security --json </dev/null | python3 -c 'import sys,json; a=json.load(sys.stdin)["data"]; assert a["paused"];print("PASS container restart preserves pause")'
