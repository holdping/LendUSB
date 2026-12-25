---
title: PortBridge 0.4.3 双机安全共享联调
tags: [PortBridge, Windows, USB-IP, 验收]
project: LendUSB
category: troubleshooting
created: 2026-12-25
updated: 2026-12-26
source_repo: USB-IP
---

# 两台 Windows 电脑联调

本轮由 A 机共享，B 机接入。下文使用示例地址，请按实际环境替换 IP 和接口编号。首先用 ESP32-S3 串口验证双向操作，随后用 Xbox 手柄验证控制输入。不要使用当前唯一的键盘、鼠标、网卡或仍有写入的存储设备。

## 始终允许后仍要切页查找

**复现** 在 B 用 0.4.2 接入 A 的串口，A 选择“始终允许”。B 在“已接入设备”主动断开最后一台设备后，页面只提供返回查找的入口。

**原因** 长期授权由 A 保存。B 的 `App.tsx` 在接入成功后清除原选择，断开时只更新端口列表。`deviceMemory.ts` 刻意不存原设备身份。旧流程无法直接向 Agent 指定刚才的目标。

**排除项** 改变授权时长不能恢复原选择。单凭地址、接口、型号或别名重连可能在换机后选错目标。定时重试还会违背用户主动断开的意图。

**修复与预防** 0.4.3 在接入端内存中保留成功接入的选择，并用释放后的端口回读生成快捷项。单测最初返回空列表，现在应能处理同名设备、端口重新分配与多次断开。以下测试分别覆盖本机选择和 TLS 回环中的授权变更。桌面交互回归见[前端测试步骤](../../apps/portbridge-web/README.md#桌面交互回归)。

**区分审批超时与设备变化** 本机等待控制器超时会返回 `DEVICE_GONE · approval-timeout`，消息中带有 `APPROVAL_EXPIRED`。只按原始错误码判断时，桌面回归得到“无法确认原设备”，预期为“授权等待已超时”。现在优先采用 `describeSecurityError` 识别的审批状态。审批过期可在本页重新申请，设备失效或需要重新配对时才提供“重新查找设备”。该按钮只查询原电脑，不接入替代设备。

```powershell
npm.cmd --prefix apps/portbridge-web test -- --run src/services/reconnect.test.ts
cargo test --offline --manifest-path apps/portbridge-web/src-tauri/Cargo.toml --lib reconnect_rechecks_original_selection_and_current_policy
```

## 待处理请求显示 120 秒却没有倒计时

**复现** 在 0.4.1 中让已配对的 B 申请接入一台 USB 设备，A 打开「安全管理」。仅有接入审批的页面仍写着临时配对码显示 120 秒，审批行不显示剩余时间。

**原因** `SecurityView.tsx` 对所有请求使用同一段说明。`useSecurity.ts` 只有持有六位码时才逐秒更新时间。`policy.rs` 已记录各个请求的截止点，原来的 `SECURITY_STATUS` 只列出请求身份。新增 Rust 回归测试首次失败时，`pending[0].expiresAtMs` 为 null。

**排除项** 在页面加载时开始计 120 秒会高估已等待的时间。按钮上的 60 秒从批准时开始，不能用于计算待审批时间。只读刷新不得续期。

**修复与预防** 从 0.4.2 起，本机 Agent 在快照中按请求返回[截止时间](../api/desktop-0.4.md#安全管理倒计时)。复查时让请求先等待十几秒再打开页面，确认倒计时扣掉已等待的时间。切换页面、刷新和恢复窗口后检查数字继续递减。再生成临时配对码，核对它有独立的截止时间，配对完成或过期后码值消失。

```powershell
cargo test --offline --manifest-path apps/portbridge-web/src-tauri/Cargo.toml --lib snapshot_countdown_uses_each_live_deadline
npm.cmd --prefix apps/portbridge-web test -- --run src/components/security.test.ts src/utils/securityUx.test.ts
```

## 点击接入后又要求查找设备

**复现** 在 0.4.0 的两台已配对电脑上，将设备授权设为「每次询问」。B 查找并确认接入后出现 `APPROVAL_REQUIRED`，已选设备消失，只能点「对方同意后重新查找」。

**原因** 0.4.0 的 `network::incoming` 把首次申请作为错误返回，`App.tsx` 的 `perform` 会清空列表和选中项。错误页又加载了局域网发现组件。抓取本机测试调用序列可见，设备审批由导入触发。`List` 本身没有写入待处理项。

**排除项** 缩短扫描间隔无法继续原申请。重发 `CLAIM` 可能产生新申请，也无法区分已经取消的操作。首次配对和设备授权需要分别保留。

**修复与预防** 0.4.1 把待审批建模为可取消的临时申请。见 [[desktop-0.4#接入审批]]。旧版缺少审批查询和等待能力，两个新增回归断言曾分别报 `CHECK_APPROVAL` 和 `left: Null, right: true`。以下测试覆盖授权、单次续接、失效票据和等待期间的界面行为。回环使用模拟 USB 端点，页面回归使用模拟 IPC。每次发布仍需完成下面的双机检查。

```powershell
Set-Location apps/portbridge-web
cargo test --offline --manifest-path src-tauri/Cargo.toml approval_
cargo test --offline --manifest-path src-tauri/Cargo.toml encrypted_loopback
npm.cmd test -- --run
npm.cmd run build
node tests/desktop-live.cjs
```

## 升级与验证

1. 在 B 的旧版 PortBridge 断开设备，在 A 停止旧版共享。两边从托盘退出。使用同一个 0.4.3 安装包，A 勾选共享，B 勾选接入。若两边都要共享，两项均勾选。安装包尚未签名，先核对 [构建脚本](../../packaging/windows/Build.ps1) 生成的 SHA-256。
2. 两边打开程序，核对版本号。A 打开「安全管理」，确认监听与端口隔离均就绪。若隔离未就绪，按 [[windows-secure-install]] 处理。不要尝试关闭防火墙或放行 3240。旧版与 WSL 直连可能受影响，卸载后阻断规则仍然保留。
3. 从 B 只检查 A 的两个指定端口。预期安全监听为 True，原生直连为 False。两个均为 False 不能证明隔离生效。

```powershell
$server = '192.168.88.21'
Test-NetConnection -ComputerName $server -Port 43241 -InformationLevel Quiet
Test-NetConnection -ComputerName $server -Port 3240 -InformationLevel Quiet
```

4. A 共享单个设备。B 首次只能申请配对，不能直接取设备列表。A 核对 B 地址后同意，B 在两分钟内输入六位码。失败三次需重新申请。为重新生成配对码，先核实当前来源，旧码不可继续使用。
5. B 连续查找设备三次，A 不应收到接入申请。B 选中设备并确认接入，A 应只看到一条申请。先在 B 取消，确认 A 待处理项消失，B 没有新增端口。B 再发起一次接入，A 在 120 秒内点「仅本次」，B 无需重新查找或点击，自动接入。A 应能看到使用电脑，B 应显示原始 A 地址和接口。在系统设备管理器核对实际设备。验收时对受控测试流量抓包，确认网络侧无原生设备载荷或明文测试字符串。不保存配对码、证书、USB 载荷或设备序列号到仓库。
6. ESP32-S3 使用 115200 8N1。先核对 COM 口并读取已有输出。之前的自定义固件对 help 没有通用回显，成功写入和零字节返回不能证明双向通信。需要具备已知响应的固件或专用串口回环才能验收双向收发。本步骤不要求重启或烧录。
7. 用完后在 B 断开，在当前页点「重新接入」。上次选择「仅本次」时，应原地等待 A 批准。A 改选「始终允许」后，B 再断开，确认没有自动接回，再点一次「重新接入」。B 应直接显示新的接入结果，A 不应出现新申请。分别重启两端，核对 B 的快捷项消失、A 的长期授权仍在。A 在安全管理中断开或撤销，B 的会话应结束，撤销后不能继续读取设备列表。再验证暂停、恢复、网络中断以及登录启动后不打开窗口时的可达性。
8. 串口验证完成后换用手柄。在 B 运行 `joy.cpl` 检查轴和按键，支持震动的应用另试震动。结束后 B 断开、A 停止共享并复查设备回到本机。暂停不会取消系统绑定。

| 验收项目 | 本轮结果 |
|---|---|
| Windows 本机 usbip-win2 0.9.8.1 自定义端口 | 只读 list 收到正确 DEVLIST，未调用实机 attach |
| 配对、错误码、持久化、双向 TLS、导入和撤销 | 本机测试通过，使用临时身份、独立环回端口与模拟 USB 端点 |
| 安装器与防火墙 | 四种选项、中文含空格目录、隔离策略模拟通过，未修改本机规则 |
| 实际管理员安装、标准用户读取有效策略、双机直连阻断和抓包 | 待实机验证 |
| ESP32-S3 与 Xbox 手柄 | 待通过新版加密链路实机验证 |

## 已解决的故障

### 托盘登录后首个连接不可用

Windows 隐藏启动后，页面轮询因 document.hidden 暂停。仅依赖页面调用 SECURITY_STATUS 会漏掉启动监听，异步绑定也可能让第一次快照误报。仅在前台打开界面测试无法覆盖此路径。现在由桌面 setup 在处理窗口前主动调度常驻进程，服务在第一个快照前尝试监听和隔离检查。

### 重新生成失败、旧连接清理或重复接入误消耗许可

首次打开码会移除待处理请求，按原请求再次查找会返回 DEVICE_GONE。现按来源与有效期限允许同一地址更新，快照只给出 codeHost 和 codeExpiresAtMs，不含六位码。一次授权在主动导入前会消费，先检查本机端口以避免对已经接入的设备消耗许可。异步连接清理还需比对会话序号，撤销使用独立停止信号。错误复现曾出现 `assertion failed: other.try_recv().is_ok()` 和 `assertion failed: open(&mut s, b).is_err()`。

### 防回归检查

在 apps/portbridge-web/src-tauri 运行以下测试。第一组包含真实 TCP 和 TLS，第二组验证临时目录中的身份与进程互斥，第三组验证单帧拒绝路径。另在桌面目录运行 `node tests/desktop-live.cjs` 核对失败提示和事件顺序，需已构建前端及安装 Playwright。

```powershell
cargo test --offline --lib agent::secure::tests
cargo test --offline --lib agent::identity::tests
cargo test --offline --test secure_desktop
```

实机放行前须单独验证隐藏登录及两端系统驱动。菜单按钮、绿色提示或端口可达均不足以认定 USB 数据传输正常。接口和安全边界见 [[desktop-0.4]]。

## 已信任电脑只显示“默认每次询问”

**复现**　在 0.7.0 共享一台设备，配对电脑后进入“安全管理 → 可信电脑”。电脑没有保存的策略时只显示“撤销信任”。从“始终允许”恢复为“每次询问”也会使下拉框消失。

**原因**　Agent 的 `secure/policy.rs` 在选择 `ask` 时移除持久规则。旧版 `SecurityView.tsx` 只遍历快照中的规则。测试数据显式写入 `ask`，漏掉了真实的空规则情形。重复配对不会补齐规则，按 `allowed` 筛选也会漏掉已经共享的设备。

**修复与预防**　共享端升级至 0.7.1。界面合并当前可授权的本机设备与这台电脑已有的规则，缺少规则时按 `ask` 显示。手动刷新同时读取设备清单。回归时用空策略起步，核对同型号不同接口、两台电脑的权限隔离、改回默认及拔出后的显示。

在 `apps/portbridge-web` 执行下列命令。组件测试在修复前只返回 1 个选择框，修复后两台电脑各有 2 个。最后一项需要 Playwright 和 Chromium，通过受控 IPC 验证操作和回读。

```powershell
npm.cmd test -- src/components/security.test.ts
npm.cmd run build
node tests/desktop-live.cjs
```
