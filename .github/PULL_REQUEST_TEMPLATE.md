## 变更摘要

<!-- 简要说明本次 PR 解决的问题、实现的功能或文档调整 -->

## 关联 Issue / 文档

- 关联 Issue：#
- 对应设计或接口文档：

## 变更类型

- [ ] 新功能（`feat`）
- [ ] 缺陷修复（`fix`）
- [ ] 文档与示例（`docs`）
- [ ] 重构或性能优化（`refactor` / `perf`）
- [ ] 测试、打包或 CI（`test` / `chore` / `ci`）

## 验证记录

<!-- 请附上实际执行的本地命令与通过结果，区分模拟测试与真实硬件测试 -->

- [ ] 前端测试与构建（`npm test` / `npm run typecheck` / `npm run build`）
- [ ] Rust 格式化、测试与 Clippy（`cargo fmt --check` / `cargo test --all-targets` / `cargo clippy --all-targets -- -D warnings`）
- [ ] Python / C99 / Rust Codec 回归（如涉及协议或 SDK）
- [ ] Linux / Windows 打包脚本校验（如涉及 `packaging/`）
- [ ] 已同步更新 `docs/` 下对应的 API / SDK / 集成或验收文档

## 安全与边界自查

- [ ] 未引入明文 TCP 3240 外网/局域网暴露或静默降级回退
- [ ] 未破坏冻结的 `schemas/control-plane.proto` 兼容性（如变更已同步更新 `.desc` 与共享 fixture）
- [ ] 未包含真实私钥、本地 `~/.portbridge` 数据或未脱敏日志
