---
title: Linux 无桌面包意外链接图形库
tags: [LendUSB, Linux, ARM64, 打包]
project: LendUSB
category: troubleshooting
created: 2026-12-27
updated: 2026-12-27
source_repo: USB-IP
---

# Linux 无桌面包意外链接图形库

## 现象和复现

[首次 ARM64 任务](https://github.com/holdping/LendUSB/actions/runs/51965095818/job/160667059010) 在 Ubuntu 24.04 ARM64 上编译完成，两个 DEB、单文件安装器和 15 个打包测试均通过，但 `packaging/linux/verify.sh` 解出 `lendusb-server` 后检查 `ldd` 输出，发现 `libwebkit2gtk-4.1.so.0`、`libgtk-3.so.0`、`libjavascriptcoregtk-4.1.so.0` 和 `libX11.so.6`，以退出码 1 停止。

在与包架构一致的 Linux 主机上，针对可信的本地构建检查已打包的程序。以下命令从仓库根目录执行，不安装软件包。

```bash
set -eu
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
arch=$(dpkg --print-architecture)
dpkg-deb -x "build/linux/lendusb-server_1.0.0~rc.1-2_${arch}.deb" "$stage"
readelf -d "$stage/usr/bin/lendusb" | grep NEEDED
ldd "$stage/usr/bin/lendusb"
```

## 根因和排除项

`lendusb` 与图形入口共用 `portbridge_lib`。旧版 Cargo 清单无条件启用了 Tauri，打包脚本又直接选取桌面程序旁的 CLI。原先即使指定 `--no-default-features`，两个 Linux 目标的依赖树仍包含 GTK、WebKit 和 X11。amd64 当时的链接结果不包含这些库，未复现 ARM64 成品的问题。

同一任务已回读两个 USB/IP 工具的版本并通过源码审计，失败点在 CLI 依赖检查。向无桌面包补装 WebKit 或取消依赖检查都会失去无桌面部署能力。

## 修复和验证

- 默认 `desktop` 特性保留完整桌面和测试。无桌面构建不编译 Tauri、窗口、托盘和桌面子进程管道，继续复用 Agent、安全会话和 CLI。
- `packaging/linux/build.sh` 按架构在单独的目标目录构建 CLI，打包前检查实际依赖。`verify.sh` 解包后比对桌面包和无桌面包中的 CLI 字节，并再次验证动态库。
- Linux CI 分开记录无桌面构建测试、生成安装包、解包校验、APT 安装模拟和隔离服务测试。服务测试使用解包后的 CLI。
- 本地 amd64 执行完整打包与安装模拟。交叉编译的 AArch64 程序经 `readelf` 核对，仅依赖 libgcc、libm、libc 和动态加载器。QEMU 在隔离网络内通过 `verify-service.py` 的身份、暂停、备份和重启检查。原生 ARM64 结果见[对应工作流](https://github.com/holdping/LendUSB/actions/workflows/ci.yml)。

## 回归检查

在已按[桌面指南](../../apps/portbridge-web/README.md)准备依赖的 Ubuntu 24.04 主机执行。依赖树测试需要 Cargo 本地缓存，因此先获取锁文件中的依赖。

```bash
cargo fetch --locked --manifest-path apps/portbridge-web/src-tauri/Cargo.toml
python3 -B -m unittest ci.test_service
cargo test --locked --manifest-path apps/portbridge-web/src-tauri/Cargo.toml --no-default-features --all-targets
bash packaging/linux/build.sh
bash packaging/linux/verify.sh
```

发布前应同时核对两种架构的打包任务。单独运行桌面测试或仅检查依赖树，都不能代替对最终 DEB 的检查。
