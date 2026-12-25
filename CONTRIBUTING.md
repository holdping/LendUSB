# 参与贡献（Contributing Guide）

感谢关注 **LendUSB**（原名 PortBridge / USB Bridge）！欢迎提交缺陷报告、真实 USB 硬件兼容性实测记录、文档改进以及代码 Pull Request。

## 贡献方式

- **提交缺陷报告**：使用 Issue 模板附上系统版本、架构、复现步骤以及 LendUSB 诊断页导出的**脱敏诊断报告**（`LendUSB-diagnostics-*.json`）。
- **提交实机硬件验证记录**：不同 USB 芯片（串口、开发板、手柄、声卡、摄像头、复合设备）在 Windows / Ubuntu / macOS 上的兼容性差异较大，非常欢迎记录 `VID:PID`、驱动版本与读写结果。
- **提交文档或代码变更**：遵循下方的分支、验证与接口规范提交 Pull Request。

## 仓库模块与修改边界

| 模块路径 | 技术栈 | 修改注意点 |
| --- | --- | --- |
| `apps/portbridge-web/src/` | React 19 + TypeScript + Vite | 前端不直接调用外部驱动或指定工具路径，所有状态走 `tauriClient` / 本地 IPC |
| `apps/portbridge-web/src-tauri/` | Rust + Tauri 2 + Tokio + Rustls | 硬件写入与角色配置必须由用户显式确认；严禁自动回退明文直连 |
| `schemas/` | Protobuf v3 | 已冻结字段号与枚举不可复用；变更必须同步更新 `control-plane.desc` 与跨语言 fixture |
| `sdk/embedded/` | C99（无堆内存） | 禁止引入动态内存分配与线程 API；保持 `-Wall -Wextra -Werror -pedantic` 零告警 |
| `sdk/rust/control_plane_codec/` | Rust std | 不引入 `prost` 等外部运行时依赖，保持 canonical 编码与共享 fixture 一致 |
| `src/usb_bridge/` & `tests/` | Python 3.11+ | 保持与控制面 schema 与 USB/IP 适配层测试通过 |
| `packaging/` | PowerShell / Bash / systemd / polkit | 验证脚本默认在隔离或模拟环境中运行，不得破坏宿主机现有驱动与服务 |
| `docs/` | Markdown + Mermaid | 使用 Mermaid 绘图（避免 ASCII 框图）；修改公开 API / SDK 时同步更新对应文档 |

## 开发流程

```mermaid
flowchart LR
    A["Fork 并创建特性分支"] --> B["编写最小复现测试 / 实现改动"]
    B --> C["运行对应模块本地校验"]
    C --> D["同步更新 API / SDK / 验收文档"]
    D --> E["提交 Pull Request 并通过 CI 矩阵"]
```

1. 从默认分支切出语义清晰的工作分支（例如 `feat/linux-arm64-packaging`、`fix/port-zero-detach`、`docs/sdk-examples`）。
2. 修复 Bug 时优先补充最小失败复现用例，再提交修复并确认原用例转绿。
3. 变更公开 IPC、桌面 API、Rust SDK、C99 SDK 或控制面协议时，必须在同一次 PR 中更新 `docs/` 下对应文档。
4. 提交信息建议使用清晰前缀（如 `feat:`、`fix:`、`docs:`、`refactor:`、`test:`、`chore:`）。

## 提交前必跑检查

请按修改范围运行对应检查（与 [`.github/workflows/ci.yml`](.github/workflows/ci.yml) 保持一致）：

### 桌面前端与 Rust Agent（`apps/portbridge-web`）

```bash
cd apps/portbridge-web
npm ci
npm test
npm run typecheck
npm run build

cd src-tauri
cargo fmt --check
cargo test --all-targets
cargo clippy --all-targets -- -D warnings
```

### 控制面协议与多语言 SDK（仓库根目录）

```bash
# Python 回归
PYTHONPATH=src python3 -m unittest discover -s tests -v
python3 -m compileall -q src tests ci

# C99 嵌入式 SDK 与跨语言 fixture 测试
cmake -S sdk/embedded -B build/embedded
cmake --build build/embedded --config Release
ctest --test-dir build/embedded --output-on-failure -C Release

# Rust 控制面 Codec 测试
cargo test --manifest-path sdk/rust/control_plane_codec/Cargo.toml --all-targets
```

### Linux / Windows 打包脚本校验

- **Linux**：在 Ubuntu 24.04 环境中运行 `python3 -B -m unittest discover -s packaging/linux`、`bash packaging/linux/build.sh` 与 `bash packaging/linux/verify.sh`。
- **Windows**：在 Windows x64 环境中运行 `packaging/windows/Verify.ps1`。

## 协议变更红线（`schemas/control-plane.proto`）

- 不得修改或复用已发布字段编号与枚举值。
- 新增错误码只能向 `Error.Code` 末尾追加。
- 涉及 schema 变更时必须重新生成 `schemas/control-plane.desc`，并在 `tests/fixtures/control_plane/` 补充共享测试样本，确保 Python、C99、Rust 与 `protoc` 生成代码全部通过交叉校验。

## 贡献的权属和第三方材料

请确认有权按照本项目的 [MIT 许可](LICENSE) 提交自研代码、文档和图标。引入第三方材料时，请列明来源、版本、许可和修改情况，保留原始声明。更新原生库、静态依赖或驱动时，请同步维护[第三方声明](THIRD_PARTY_LICENSES.md)并执行[发布检查](docs/verification/licenses.md)。请勿把上游安装器或构建缓存作为附件提交。

## 提交安全与隐私要求

- 严禁提交真实密钥、证书私钥、本地 `~/.portbridge` 数据目录、设备序列号明文或未脱敏的用户环境日志。
- 若涉及安全漏洞，请先阅读 [SECURITY.md](SECURITY.md)，不要在公开 Issue 中直接披露可利用细节。
