---
title: 中继续期和 USB 延迟采样排障
tags: [LendUSB, USB-IP, Relay]
project: LendUSB
category: troubleshooting
created: 2026-12-26
updated: 2026-12-26
source_repo: USB-IP
---

# 中继续期和 USB 延迟采样排障

## 复现与验证

在 Windows x64 或 Ubuntu 24.04 amd64 的桌面构建环境中，从仓库根目录运行以下测试。测试使用环回连接、临时身份和构造的 USB/IP 帧，无需驱动或实体设备。

```bash
cargo test --locked --manifest-path apps/portbridge-web/src-tauri/Cargo.toml --lib relay_
```

0.7.0 修复后两端 7 项测试均通过。以下测试位于 `apps/portbridge-web/src-tauri/src/agent/secure/` 下的 `tests.rs` 和 `meter.rs`。

## 症状、根因和修复

| 测试 | 修复前现象与原因 | 修复后检查 |
| --- | --- | --- |
| `relay_regression_renewal` | `续期不得在拨号窗口内退避: Elapsed(())`。等待端把正常到期当作连接故障，退避时间超出对端等待窗口。 | 收到续期通知立即重新登记，模拟服务在 750 ms 内收到下次连接。 |
| `relay_regression_switch_during_approval` | 申请期间切换路径后原审批失效。地址改变时只按原地址查找申请。 | 同一证书、同一设备且已开通中继才允许切换。错误票据和重复消费仍被拒绝。 |
| `relay_regression_query_timer` | 人为延迟握手 450 ms，查询耗时也跟着增加。 | 从认证完成后开始计时，环回查询低于测试阈值 350 ms。 |
| `relay_regression_iso_offset` | 连续等时帧的长度计算错位，P95 采样停止。 | 从头部偏移 32 读取包数量，独立于帧号，三次提交与返回都可配对。 |
| `relay_regression_unlink_limit` | 请求取消后缺少返回帧，未完成表逐渐占满。 | 根据取消结果清理请求，连续取消 1100 次后待处理表为空。 |

## 排查顺序

1. 对照[部署指南](../api/desktop-0.7.md)检查双方登记状态。续期测试在本机即可复现，延长邀请有效期无法修复登记间隙。
2. 查看「我的电脑」中的身份及当前连接路径。局域网发现只验证直连，不能靠回退中继证明候选地址属于该电脑。用 `relay_pair_approve_import_revoke` 检查这一边界。
3. 区分电脑查询耗时、单段 TCP RTT 和 USB 请求 P95。无对应返回样本时 P95 为空。检查设备实际读写和取消记录后再判断是否断线。排查记录中不要包含访问密钥或邀请原文。
