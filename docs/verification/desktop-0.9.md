---
title: LendUSB 0.9.0 后台服务候选包验收
tags: [LendUSB, 服务, CLI, 验收]
project: LendUSB
category: verification
created: 2026-12-26
updated: 2026-12-26
source_repo: USB-IP
---

# LendUSB 0.9.0 后台服务候选包验收

本轮仅在隔离环境验证候选程序，未覆盖现有 Windows 安装、驱动、信任库或物理 USB 状态。安装、退出码和角色配置见[后台服务与命令行](../api/desktop-0.9.md)。

## 本地覆盖

| 项目 | 复核结果 |
| --- | --- |
| Windows x64 | Rust 99 项，格式和 Clippy 通过。标准包、离线包的文件摘要、四种组件选择与自定义目录预检通过。验证器确认已有应用及驱动无变化。离线包仅限本地验收 |
| WSL Ubuntu 24.04 amd64 | Rust 96 项，Clippy 通过。桌面 DEB、单文件安装器和无桌面 DEB 校验通过。15 项 Linux 打包测试、systemd 单元静态检查、APT 安装模拟通过 |
| 本机 IPC | 解包真实服务二进制，使用独立网络和临时 HOME。覆盖端口占用、重复实例、截断帧、错版本、暂停、匿名备份恢复、诊断项、停止清理及重启后身份一致 |
| Docker Compose | 配置解析通过。实际使用本机缓存的 Ubuntu Noble 工具镜像、无网络、非 root、只读根目录，无宿主 USB 套接字。健康检查和容器重启后保留暂停状态通过 |
| 既有协议和发行检查 | Python 54 项，许可、分发、安装与服务边界 22 项。依赖清单 280 项，许可原文 185 份 |
| 前端 | 25 个文件、183 项测试，类型检查、生产构建和受控 IPC 交互回归通过 |
| 窗口与交互 | 真实 DEB 解包后在专用 Xvfb 显示中运行，独立服务模式下桌面进程退出后 CLI 继续响应。交互测试使用受控 IPC，不能替代真实硬件验证 |

UX 复测覆盖了独立服务、默认桌面和已登记但不可达三种状态。实测时服务登记由私有挂载空间模拟，未点击系统服务启动按钮。首轮发现的管理入口消失、独立模式隐藏规则、退出说明冲突等问题已修复，见[服务排障](../troubleshooting/service-0.9.md)。

## 复现

使用匹配版本的桌面构建环境。先在 `apps/portbridge-web` 运行前端检查，然后在其 `src-tauri` 目录构建两个程序。

```bash
npm test -- --run
npm run typecheck
npm run build
cd src-tauri
cargo fmt --check
cargo test --locked --all-targets
cargo clippy --locked --all-targets -- -D warnings
cargo build --locked --release --features tauri/custom-protocol
```

在仓库根目录执行 Linux 归档验证。后两项使用隔离环境，要求允许创建用户与网络命名空间、本机已有 Docker Compose 和缓存的测试镜像。可用 `LENDUSB_TEST_IMAGE` 选择本机 Ubuntu 24.04 测试镜像。容器脚本替换所有生产挂载，退出后回收测试容器。

```bash
bash packaging/linux/build.sh
bash packaging/linux/verify.sh
unshare -Urn bash -ec 'ip link set lo up; exec unshare --map-user=1000 --map-group=1000 python3 -B packaging/linux/verify-service.py apps/portbridge-web/src-tauri/target/release/lendusb'
bash packaging/linux/verify-compose.sh build/linux/lendusb-server_0.9.0-2_amd64.deb
```

在 Windows 仓库根目录使用已核验的本地打包缓存，分别检查两个版本。验证程序仅运行安装器预检。

```powershell
foreach ($edition in 'Online', 'Offline') {
    .\packaging\windows\Build.ps1 -UseExistingApp -Offline -Edition $edition
    .\packaging\windows\Verify.ps1 -Edition $edition
}
```

## 仍需实机验收

- 在干净 Windows 主机注册服务，验证重启后无人登录、普通用户拒绝、管理员接管、注销、异常恢复、升级和移除。复核 Windows 服务独立身份和原用户授权隔离。
- 在真实 Ubuntu Server 或兼容 NAS 配置角色，检查启动顺序、用户主目录和端口隔离。验证 systemd 服务与桌面同时使用时只有一个监听和一个驱动操作。
- 选用可识别的非存储测试设备，核验首次配对、每次询问、仅一次、始终允许、撤销、暂停、主动断开与同型号替换。对实物拔插和网络中断各执行 30 轮，核对连接与设备读写，记录异常及恢复时间。
- 连续运行 72 小时，检查资源增长、残留端口、误接入、审批状态和退出后重启。尚无跨公网、ARM64、Debian 实机或 Windows 驱动服务长测结论。
