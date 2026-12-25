---
title: Windows 0.5 断开、重连与端口竞态
tags: [PortBridge, Windows, USB-IP, 恢复]
project: LendUSB
category: troubleshooting
created: 2026-12-25
updated: 2026-12-25
source_repo: USB-IP
---

# Windows 0.5 断开、重连与端口竞态

## 复现

Windows x64，PortBridge 0.5.0 开发版，双向 TLS 回环，模拟 USB/IP 驱动。进入 `apps/portbridge-web/src-tauri` 执行以下命令。

```powershell
cargo test --offline --lib -- classify_failed_writes parallel_transfer_and_restore bounded_loss_and_identity reconnect_rechecks_original_selection_and_current_policy write_covers_monitor_and_confirmation encrypted_loopback revoke_clears_session_watch prevent_writes_during_inventory_or_diagnostics
```

开发期间加入主动断开断言后，`parallel_transfer_and_restore` 报 `left: None`、`right: Some("DEVICE_GONE")`。网络写端关闭时 `classify_failed_writes` 报 `left: false`、`right: true`。关闭恢复偏好后 `bounded_loss_and_identity` 仍得到 `String("recovering")`。原端口归属暂不可读时，恢复请求得到了远端的 `DEVICE_GONE`，没有在本地被 `ALREADY_CLAIMED` 拦截。

第二轮反向验证时，`encrypted_loopback` 在共享端撤销后报 `assertion failed: !meter.lost.load(std::sync::atomic::Ordering::Acquire)`，`revoke_clears_session_watch` 报 `assertion failed: !tracker.pending(&first, 3)`。只验证接入端的主动断开和内存收藏快照会漏掉这两条路径。

## 根因与无效路径

- `secure/bridge.rs` 原先按哪个复制任务先结束来归类。双向复制各有读、写端，驱动写失败和网络读失败会落入同一分支。正常释放时直接销毁 TLS 套接字，另一端无法识别主动结束。仅删除接入端监控也无法证明共享端没有留下恢复机会。
- `secure/center.rs` 的偏好查找提前返回，遗留已启用的监视。端口回读有时还早于代理任务结束，过早读取默认故障位也可能漏掉网络中断。短时间内连续定位还可能耗尽检查次数，而对端旧会话尚未释放。
- `transport.rs` 的同步写锁曾允许交互命令等待整个后台驱动流程。等待超过 IPC 超时会丢弃常驻进程和其他连接。增加重复写入会放大故障风险。

- 共享端取消分支提前销毁转发任务，仅在正常转发返回处关闭 TLS 覆盖不到撤销路径。收藏历史与断线监控是两份独立记录，按当前 IP 清除也无法处理已换地址的旧监视。

## 修正和证据

1. 写端包装器单独标记写入和刷新错误。正常结束时限时发送 TLS 关闭通知。两条并发回环分别断开模拟驱动和中止代理，前者不能恢复，后者仅允许一次恢复。控制请求不会自动发起审批。
2. 代理退出后再判故障。忽略、主动断开、撤销或关闭恢复时取消资格。按首次丢失起算执行有限只读复查。核对端口、设备与证书，复用端口或不确定归属均停止驱动操作。
3. 同步命令短时等待监控锁后返回 `DRIVER_BUSY`。后台跨地址只读探测结束后，再核对监视和收藏。驱动写入不自动重试。
4. 将共享端正常关闭通知移到 `secure/network.rs` 取消和正常完成的公共分支。为加密连接的监视绑定配对证书摘要，撤销时一起删除活跃和断线记录，不影响另一台电脑的同型号设备。诊断导出与普通诊断共用读取锁。

上述回归与 Windows Rust 全套测试已通过。网络突然中断用销毁代理模拟，真实网线、休眠和驱动异常仍按[双机清单](../verification/windows-0.5.md)验收。

## 预防清单

- 每次修改转发都分别测试网络和设备两个方向的读写失败、正常关闭和强制中断。
- 复核一次性授权、持续授权、撤销、用户手动断开与端口复用。
- 保证监视退避不阻塞界面，测量个别设备异常时其他设备的连接是否保留。
