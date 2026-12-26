---
title: LendUSB 0.8.0 候选包验收
tags: [LendUSB, USB-IP, 设备中心, 自动接入, 桌面验收]
project: LendUSB
category: verification
created: 2026-12-26
updated: 2026-12-26
source_repo: USB-IP
---

# LendUSB 0.8.0 候选包验收

本轮验证了本地构建、桌面界面、自动接入授权和模拟链路。真实 USB 跨电脑重连仍需按[双机清单](../architecture/version-roadmap.md)验收。下表区分实测范围，便于复查。

| 环境 | 已核对的结果 | 适用范围 |
| --- | --- | --- |
| Windows x64 常驻 Agent | 版本 0.8.0，实际枚举 7 台 USB，1 台共享，未接入虚拟端口。两个隔离身份在本机中继上完成认证、临时配对、关闭中继。前后设备清单与端口一致。 | 未更改原用户的配对、共享或驱动。未替换运行中的旧版。 |
| Ubuntu 24.04 WSL2 | 解包 DEB，非特权账号启动真实 Tauri、WebKit 和常驻 Agent。共享网络中端口被占用，私有网络复测加密监听成功。 | 私有虚拟显示器、临时用户目录和回环网络。没有安装系统服务，也没有物理 USB 总线。 |
| Windows 与 Ubuntu | 互换两端，直连和 Docker 中继共 4 组描述符读取通过。 | 真实进程和传输，驱动与 USB 设备由测试程序模拟。 |
| 自动接入与恢复 | 30 轮真实环回 TLS、USB/IP 导入、数据传输、异常中断和一次恢复均通过。再次恢复被拒绝，无新审批。 | 每轮创建独立会话。未拔网线或操作实物，不计入真实断网 30 轮。 |
| 旧数据 | 在磁盘结构测试中去除新版字段，重新载入后保留旧的恢复偏好，新增开关为关闭。 | 未执行覆盖安装。 |
| Docker Compose | 配置校验通过，错误密钥和越界连接数被拒绝。独立临时项目两次部署，环回端口可达，之后清理容器和网络。 | 服务端沿用 0.7 系列协议。未升级用户服务器。 |

## 回归验证

- 前端 23 个文件、164 项单测通过，类型检查及构建通过。10 组受控 IPC 回归通过，覆盖自动化选项、批量操作、诊断、中继、更新和通知。
- Windows 桌面 Rust 92 项、Ubuntu 89 项通过，两端 Clippy 无警告。Python 主套件 54 项、分发相关 20 项、Linux 打包 15 项通过。
- Windows 标准和离线安装器均通过不安装模式校验。Windows 外层安装器未签名，离线包仅限本地验收。Ubuntu 校验了包名、依赖、内嵌工具、源文件、安装器内嵌 DEB、升级模拟和 SHA-256。
- 取消恢复后，旧端口监视曾把「本轮已取消」覆盖成「需手动接入」。回归用例 `bounded_loss_and_identity` 在取消后再次轮询，确认仍显示停止，且无法重新导入。
- 同型号设备在只看可分享列表时可能被判为唯一。用例 `automation_refuses_ambiguous_model` 让第二台同型号设备处于未共享状态，验证共享端仍按完整枚举结果拒绝自动接入。

### UX 复测

首轮在 Ubuntu 候选包实际窗口发现两项误导，另有一项在受控 IPC 下复现。修复后重新构建，复测结果如下。

| 场景 | 复测方式 | 结果 |
| --- | --- | --- |
| Ubuntu 缺少 USB 总线 | 启动解包后的应用，再进入「已接入设备」中的「统一设备中心」 | 本地 Agent 仍显示已连接，提示本次仅执行只读枚举。中心指明本机列表不可用。 |
| 通知弹窗遮挡页面 | 在「已接入设备」打开「通知」，按 2、F5，再按 Esc | 实际窗口按键前后截图一致，按 Esc 可关闭。受控 IPC 同时断言没有新增发现请求。 |
| 存储类收藏 | 在受控 IPC 中打开不支持自动接入的收藏 | 四个选项均禁用，包括「允许使用中继」。未操作真实存储设备。 |

### 最小复查命令

在已装好桌面构建依赖的环境中，从仓库根目录执行。受控 IPC 脚本所需的 Playwright 配置见[桌面应用说明](../../apps/portbridge-web/README.md)。

```bash
cd apps/portbridge-web
npm test -- --run
npm run typecheck
npm run build
node tests/desktop-live.cjs
cd src-tauri
cargo test --locked --all-targets
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked --lib automation_stream_and_restore -- --nocapture
```

在隔离的 Ubuntu 24.04 桌面中解包候选 DEB，以普通用户打开窗口。复测通知时，在「已接入设备」打开顶栏「通知」，依次按数字 2 和 F5，检查背景页是否保持不变。复测空状态时，分别检查本机总线不可用与正常枚举无设备两种场景。只读错误不可提示系统写命令已生效。

```bash
work=$(mktemp -d)
dpkg-deb -x build/linux/lendusb_0.8.0-2_amd64.deb "$work"
HOME="$work" "$work/usr/bin/portbridge"
```

## 候选包指纹

以下 SHA-256 只标识本次本地构建。安装时同时核对可信来源，重新构建可能产生不同摘要。

| 文件 | SHA-256 |
| --- | --- |
| LendUSB-Setup-0.8.0-x64.exe | `3464ba88beedb86df379a9dc5943176a795beb5cdebd716aee6eb6444fcc7c69` |
| LendUSB-Setup-0.8.0-x64-Offline.exe | `4548c7716435b8da6f7a5b30894e6548232715f6abcec4ded0c8bf0ef6966f84` |
| LendUSB-Setup-0.8.0-2-amd64.run | `6907f641fff488050312fe8e3176162f34d802dc1dd5e468849bd5493b6ef9fa` |
| lendusb_0.8.0-2_amd64.deb | `c4dd7e00700047824d181c4e5d850de9f8993fc024309d05ee76114a7cac600f` |

## 仍需硬件验收

需要两台独立电脑和授权可操作的串口或游戏手柄。先验证「每次询问」与「始终允许」双向切换和撤销，再执行真实接入、读写、释放以及更换同型号实物的检查。对照 2 秒目标测量两端热插拔、占用及授权变化。另需完成跨 NAT 中继重启、休眠唤醒、地址变化、30 次物理断网恢复和 24 小时连续运行。记录清理后的驱动归属与共享状态。详细操作见[双机快速开始](../ui/quickstart-flow.md)及[接口约束](../api/desktop-0.8.md)。
