---
title: LendUSB 1.0 发布候选验收
tags: [LendUSB, 验收, 签名, 兼容性]
project: LendUSB
category: verification
created: 2026-12-26
updated: 2026-12-27
source_repo: USB-IP
---

# LendUSB 1.0 发布候选验收

> [!IMPORTANT]
> `1.0.0-rc.1` 的[源码基线](https://github.com/holdping/LendUSB/commit/bd5b980353b77f79f4d652589721c8e1b8a7ae42)可从 GitHub 获取。Windows 主程序、CLI 和安装器未使用正式证书，更新公钥未配置。当前只有候选构建和签名演练，离线完整版只供本地验收。

## GitHub Actions 首次运行

[运行 51965095818](https://github.com/holdping/LendUSB/actions/runs/51965095818) 对应 `bd5b980`，总体结果为失败。下列结果仅针对这次提交。[后续运行](https://github.com/holdping/LendUSB/actions/workflows/ci.yml)单独查看。

| 检查 | 通过 | 未通过或未完成 |
| --- | --- | --- |
| 桌面构建与测试 | Windows x64、Ubuntu 24.04 amd64 | [Ubuntu 24.04 ARM64](https://github.com/holdping/LendUSB/actions/runs/51965095818/job/160667059010) 在 `Verify Debian archive without installing` 步骤失败。macOS 任务被取消 |
| Protobuf 与原生编解码 | Windows、Ubuntu | macOS 任务被取消 |
| 桌面依赖许可、源码及签名工具测试 | Ubuntu | 未验证正式证书或分发授权 |

该次运行生成了 `lendusb-ubuntu-24.04` 和 `lendusb-licenses` 两份测试产物。构建产物有保留期限。Windows 工作流运行构建与测试，安装器请按[Windows 打包说明](../integration/windows-installer.md#构建和只读验证)在本机构建。ARM64 在检查 `lendusb-server` 动态依赖时发现 CLI 链接了 WebKit、GTK 和 X11，详见[复现与修复](../troubleshooting/linux-headless-cli.md)。两项 macOS 任务在等待托管运行器时被取消，没有执行测试步骤。

### 修复后复跑

[提交 30e4550 的全矩阵](https://github.com/holdping/LendUSB/actions/runs/51972548327) 中 7 项通过。[ARM64 桌面](https://github.com/holdping/LendUSB/actions/runs/51972548327/job/160690758344)通过独立 CLI 编译、两个 DEB 校验、安装模拟和服务测试，两个 Linux 架构均上传了测试产物。[Apple Silicon 编解码](https://github.com/holdping/LendUSB/actions/runs/51972548327/job/160690532807)通过，[macOS 桌面](https://github.com/holdping/LendUSB/actions/runs/51972548327/job/160690758363)通过架构检查、前端和中继步骤，在 Rust Agent 步骤返回 101。后续结果请按提交 ID 核对。

`tests/desktop_v2.rs` 的 `local_diagnostics_describe_each_role` 要求本机诊断包含四个基础角色。旧实现直接省略 macOS 的 `client` 项，导致断言失败。现在保留该项，以警告说明只支持用户态 SDK，不调用虚拟 USB 工具。复现命令为 `cargo test --locked --test desktop_v2 local_diagnostics_describe_each_role`，在 `apps/portbridge-web/src-tauri` 下执行。

## 候选包和升级顺序

| 交付物 | 本轮结果 |
| --- | --- |
| `LendUSB-Setup-1.0.0-rc.1-x64.exe` | Windows x64 标准包通过只读预检、组件组合与自定义目录检查 |
| `LendUSB-Setup-1.0.0-rc.1-x64-Offline.exe` | 通过内置组件、来源归档与声明核验。正式分发入口拒绝候选版本 |
| `LendUSB-Setup-1.0.0~rc.1-2-amd64.run` | 校验内置 DEB、安装脚本和版本说明 |
| `lendusb_1.0.0~rc.1-2_amd64.deb` | 核对桌面、CLI、来源声明、依赖和升级模拟。真实桌面窗口与独立服务通过隔离检查 |
| `lendusb-server_1.0.0~rc.1-2_amd64.deb` | 校验无桌面运行库依赖、服务身份、重复实例、暂停和重启恢复。隔离容器健康检查及重启通过 |

Windows 文件名和服务握手保留完整候选标识。Ubuntu 实测 `dpkg` 排序为 `0.9.0-2 < 1.0.0~rc.1-2 < 1.0.0-2`。局域网发现及旧版认证探测使用三段数字 `1.0.0`，只能识别数字版本，不能据此确认对端已使用正式版。

## 本机验签

- 按[更新校验与签名](../api/desktop-1.0.md)执行 `rehearse` 和 `check-rehearsal`。五个实际包均通过一次性测试密钥签名及回读。摘要和测试公钥保存在本地 `build/release/1.0.0-rc.1/rehearsal.json`。测试签名与分发文件分开存放。
- Python 生成一次性签名向量，Rust 使用内置的验证实现复核。篡改包内容并同步替换摘要、调换包名、修改说明换行、错误公钥、无签名和无发布公钥均不能显示已验证。
- 在 Windows 执行 `.\packaging\windows\Test-Publisher.ps1`。使用已锁定的上游 WebView2 引导程序验证有效证书和时间戳，错误的证书指纹被拒绝。对未签名的 Windows 标准候选包执行同一验证器，按预期拒绝。上游签名只覆盖上游文件。
- UX 在 WSL Ubuntu 24.04 私有网络、临时用户目录与 Xvfb 中运行解包的真实桌面。下载目录内放入不可执行的同号正式版样本及匹配的摘要，不提供签名。检查时识别版本升级，显示「未验证签名」，隐藏未验证说明，未执行安装程序。

### 更新提示的真实窗口复测

| 运行程序 | 隔离下载目录中的样本 | 观察结果 |
| --- | --- | --- |
| 候选 DEB | 摘要匹配，无签名 | 显示未验证并隐藏说明 |
| 候选 DEB | 摘要匹配，带临时密钥的有效签名 | 显示未配置发布公钥并隐藏说明 |
| 单独编译的测试程序 | 内置对应的临时公钥，摘要和签名匹配 | 显示发布签名已验证，展示测试说明 |
| 单独编译的测试程序 | 保持安装器和摘要不变，只修改签名后的说明 | 显示校验未通过，请勿安装，隐藏篡改后的内容 |

最后两项只使用临时开发构建，未替换候选 DEB、Windows 安装器或已安装的程序。四次验证均使用不可执行的本地样本，未实际安装更新。

## 兼容性矩阵

下表每一格均包含交换 Host 与 Client 的两次运行。两端通过回环网络、内存身份、模拟 USB/IP 驱动完成配对、加密通道、18 字节设备描述符读取和连接释放。使用 WSL 镜像网络及仅绑定环回的 Docker 中继，未接管物理 USB。

| Windows x64 | Ubuntu 24.04 amd64 | 直连 | 中继 |
| --- | --- | --- | --- |
| 1.0.0-rc.1 | 1.0.0-rc.1 | 双向通过 | 双向通过 |
| 1.0.0-rc.1 | 0.9.0 | 双向通过 | 双向通过 |
| 0.9.0 | 1.0.0-rc.1 | 双向通过 | 双向通过 |

首轮旧客户端中继探针在 `sdk/interop.rs` 把远端版本与本地版本比较，收到 `1.0.0` 时预期 `0.9.0`，在读取描述符之前失败。未据此变更产品的配对或授权逻辑。复测使用 0.9.0 源码（[公开历史中的对应版本](https://github.com/holdping/LendUSB/commit/574a518be30caa08c399e4e0d8c8c296c6aee262)），在隔离目录仅将旧客户端测试断言的期望值设为对端 `1.0.0`。新版测试程序支持通过 `LENDUSB_TEST_PEER_VERSION` 指定对端三段数字，未指定时仍严格比较同版本。

复现时在两端运行 `cargo test --lib --locked --no-run`，使用输出的测试程序执行 `--exact agent::secure::sdk::interop::desktop_interop --nocapture`。主机设 `PORTBRIDGE_TEST_ROLE=host`，客户端按主机输出的 `PB_TEST_READY` 端口设 `PORTBRIDGE_TEST_ROLE=client:端口号`。中继场景在双方设置相同的环回端口 `LENDUSB_TEST_RELAY` 和一次性测试密钥 `LENDUSB_TEST_KEY`。不要使用生产中继或生产身份。

## 本地回归和正式发布前的剩余工作

- 前端 189 项、Windows Rust 103 项、Ubuntu Rust 100 项、Python 54 项、发行与签名检查 25 项、Linux 打包测试 15 项。类型、构建、格式、Clippy 和 [0.9 验证流程](desktop-0.9.md)中的发行检查通过。仅测试入口增加跨版本对端版本参数，不影响候选程序。
- 正式发布前仍需确定发布身份和更新公钥，重建并检查正式签名，独立完成安全审计和离线分发授权。
- 独立硬件、Windows 服务无人登录、真实 NAS 启停、驱动升级及卸载、实物拔插和断网各 30 轮、72 小时持续运行仍待实测。各平台的实际构建结果以[对应提交的 CI 记录](https://github.com/holdping/LendUSB/actions/workflows/ci.yml)为准。
