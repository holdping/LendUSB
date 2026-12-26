#!/usr/bin/env bash
# LendUSB 自建中继的部署和升级入口。默认只验证当前目录的 Compose 配置。
# 仅 apply 构建并替换中继容器，不删除卷、不轮换密钥，不打印包含凭据的渲染配置。
set -euo pipefail
cd -- "$(dirname -- "$0")"
mode=${1:-check}
if [[ $# -gt 1 || ! "$mode" =~ ^(check|apply|status)$ ]]; then
    printf '%s\n' '用法: bash deploy.sh [check|apply|status]' >&2
    exit 2
fi

# 固定 Compose 文件，检查渲染后的值以覆盖 .env 和宿主环境变量两种配置来源。
# 将配置直接传给校验进程，避免 docker compose config 把密钥输出到终端或临时文件。
compose=(docker compose -f compose.yaml)
"${compose[@]}" config --format json | python3 -I -c '
import json, re, sys
env = json.load(sys.stdin)["services"]["relay"]["environment"]
if not re.fullmatch("[0-9a-f]{64}", env.get("LENDUSB_KEY", "")):
    sys.exit("中继密钥应为 64 位小写十六进制。")
for key, low, high in [
    ("LENDUSB_CONNECTIONS", 4, 16384),
    ("LENDUSB_BYTES_PER_SEC", 0, 10000000000),
    ("LENDUSB_IDLE_SECONDS", 10, 86400)
]:
    value = env.get(key, "")
    if not re.fullmatch("[0-9]{1,20}", value) or not low <= int(value) <= high:
        sys.exit(f"{key} 超出有效范围。")
print("LendUSB Relay 配置检查通过")
'
case "$mode" in
    check) exit 0 ;;
    apply)
        # 构建成功才允许切换。单独更新 relay 服务，保留管理员已配置的项目名及端口。
        "${compose[@]}" build relay
        "${compose[@]}" up --detach --no-build --no-deps --wait --wait-timeout 45 relay
        ;;
esac
"${compose[@]}" ps relay
