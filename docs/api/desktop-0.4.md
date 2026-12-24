---
title: PortBridge 0.4.0 Windows 配对与安全共享
tags: [PortBridge, Windows, USB-IP, TLS]
project: USB-IP
category: api
created: 2026-12-25
updated: 2026-12-25
source_repo: USB-IP
---

# Windows 安全共享

先在 A 电脑安装[共享组件并核对隔离](../integration/windows-secure-install.md)，在 B 电脑安装接入组件。两端使用 0.4.0。A 选择设备开始共享，B 选择 A 并申请配对。A 核对来源地址后打开六位码，B 输入该码。首次申请接入时 A 还需对具体设备授权，B 在授权后再次点击接入。

> [!warning] 运行边界
> UDP 43240 仅提供发现和版本提示。Windows 不向局域网发送原生 USB/IP 枚举或导入请求。旧版、Linux 原生工具、WSL 与原型控制面不能直接接入该安全通道。关闭窗口可保留托盘，退出 Agent 会结束加密隧道，系统共享登记仍保留。暂停只影响本进程管理的共享。请使用受信任的本地电脑和专用或域网络。

```mermaid
sequenceDiagram
    participant B as 接入端
    participant A as 共享端
    participant D as 本机 usbipd
    B->>A: 申请配对
    A->>A: 用户确认地址并显示临时码
    B->>A: 输入临时码后执行 SPAKE2
    A-->>B: 双向确认并登记证书
    B->>A: TLS 1.3 双向认证后查询
    A-->>B: 可申请设备摘要
    B->>A: 申请导入指定设备
    A-->>B: 首次使用需审批
    A->>A: 用户核对并批准
    B->>A: 手动再次接入
    A->>D: 核对隔离和身份后经环回导入
    A-->>B: 同一加密连接双向传输
    A->>A: 撤销或暂停时结束转发
```

## 接口锁与分工

以 `src/services/desktopV4.ts` 和 `src-tauri/tests/secure_desktop.rs` 为桌面验收接口。界面负责 Windows 主窗口、提示、授权面板与前端测试，Agent 负责校验、状态、网络和托盘。身份模块负责 DPAPI、SPAKE2 与 TLS。安装模块负责防火墙与安装预检。界面交付后独立复核。验收通过前不提交。

## 本机调用

沿用 [Agent IPC](desktop-agent.md) 的 `agent_control_call(command, payload)`。只允许 main 窗口和本机常驻管道。所有字段必填，拒绝未知字段。host 为其他电脑的私网 IPv4 字符串，peer 为完整证书 SHA-256，id 为共享端本地设备摘要，均为 64 位小写十六进制。地址只用于寻址。IP 变更后重新配对，同一地址更换身份须先核对并移除旧记录。

| command | payload | 成功返回及约束 |
|---|---|---|
| SECURITY_STATUS | {} | SecurityStatus，不含配对码、证书、密钥或 USB 内容 |
| PAIR_REQUEST | {host} | true，申请保留 120 秒，最多 16 个来源 |
| PAIR_OPEN | {host} | {code, expiresIn}，仅对待处理申请，六位 ASCII 数字字符串，有效 120 秒。同时只允许一个码 |
| PAIR_CANCEL | {host} | true，清除本机该地址的申请及临时码 |
| PAIR_CONNECT | {host,code} | true，最多三次尝试，成功后失效，最多 32 台电脑 |
| SET_POLICY | {peer,id,policy} | true。ask 每次询问为默认，once 仅供待处理申请在 60 秒内消费一次，always 始终允许，deny 拒绝并隐藏。每台电脑最多 256 个持久规则 |
| END_SESSION | {peer,id} | true，停止指定租约，保留授权 |
| REVOKE_PEER | {peer} | true，删除本机信任及规则，取消该电脑的连接和请求 |
| PAUSE_SHARING | {paused} | true，布尔值。暂停时清理本机临时授权与共享会话，保留长期规则，不自动 unbind |
| SET_AUTOSTART | {enabled} | true，布尔值。当前用户 Run 项，默认关闭，登录启动带 --tray |

SecurityStatus 提供 fingerprint 字符串和 guarded、listening、paused、autostart 四个布尔值。guarded 是最近一次本机隔离检查结果，listening 表示进程已监听，并不证明网络可达。peers 为 {peer,host,policies} 数组，其中 policies 按本地设备 id 映射至策略。pairing 为来源 IP 数组。pending 和 active 为 {peer,host,id,busid,name} 数组。events 按新到旧保留最近 100 项 {time,action,host,busid}，时间为 Unix 秒。原有 REMOTE_LIST 和 CLAIM 使用接入端的设备摘要，不能替代共享端授权 id。

快照还提供 `codeHost: string | null`，仅表示当前仍可输入配对码的来源。重新生成时只允许同一来源，三次尝试后需重新申请。暂停、失效或配对结束后界面抹去临时码。重复申请会更新等待时间。设备处于暂停状态时返回 SHARING_PAUSED，另一台电脑正在配对时返回 DRIVER_BUSY。

桌面启动时无论窗口是否可见，都会主动初始化常驻服务。服务先尝试监听并核实防火墙，再报告第一个快照。后台每次核实后等待 10 秒，创建共享和远端导入时另做核验。检测不通过则关闭受管共享会话。Windows 用户目录的独占文件锁随进程退出自动释放，防止不同进程覆盖同一套授权。

最小示例在已经退出桌面程序的 Windows 上运行。该调用会初始化当前用户密封身份和会话监听，输入结束后退出。

```powershell
'{"command":"SECURITY_STATUS","payload":{}}' | .\portbridge.exe --usbbridge-agent-resident
```

错误沿用 code、message、retryable、detailId。INVALID_ARGUMENT 要求核对参数，PAIR_REQUIRED 要求配对或核对证书，APPROVAL_REQUIRED 要求对端批准后手动重试。SECURITY_UNAVAILABLE 时核对常驻入口、保护规则和暂停状态。PERMISSION_DENIED 表示拒绝访问，DEVICE_GONE 表示申请、设备或端口失效，ALREADY_CLAIMED 表示占用，RESOURCE_EXHAUSTED 表示超出上限。TRANSPORT_UNAVAILABLE 时检查版本和网络。禁止自动重发写入操作。

## 局域网与本机驱动

TCP 43241 是桌面专用协议。PB4? 只登记来源地址，PB4+ 使用 SPAKE2 和双向密钥确认绑定双方公开证书，配对码与私钥不在网络上传输。证书与信任策略分别使用当前用户 Windows DPAPI 保护。配对时会交换公开证书，勿将发现地址当成身份证明。任一方保存失败均需核对两端信任记录。

PB4T 后使用 TLS 1.3、ALPN portbridge/4，双方验证登记的完整证书。每条连接仅允许一次请求。控制帧为四字节大端长度及 UTF-8 JSON，最大 256 KiB。请求为 `"List"` 或 `{"Import":{"id":"共享端摘要"}}`，响应为 `{"Devices":[{"id":"摘要","busid":"7-2","product":"1a86:55d3","name":"串口"}]}`、`"Ready"` 或 `{"Error":"错误码"}`。Ready 后接入端校验驱动请求并发送单字节 1。共享端重新生成固定目标的 OP_REQ_IMPORT，校验原生响应和设备身份后经同一 TLS 连接转发。TLS 终止、取消或撤销时释放连接。TCP 空闲 20 秒后由内核发起保活，间隔 5 秒，断网检测时长取决于系统。此版本没有采用 [Protobuf 模拟器](control-plane-v0.md) 的跨网络报文格式。

接入端使用一次性环回端口和 usbip-win2 --once。共享端仅连接 127.0.0.1 的 3240。设备标识依赖操作系统提供的实例信息，不能证明物理设备真伪。本机同权限进程、管理员、恶意驱动、移除防火墙策略或另设代理不属于本协议的防护范围。设备读写时撤销可能造成数据丢失，先正常卸载存储设备。

## 发布验收

在桌面目录运行 `npm.cmd test -- --run`、`npm.cmd run typecheck`、`npm.cmd run build`。在 src-tauri 下运行 `cargo test --offline` 和 `cargo clippy --offline --all-targets -- -D warnings`。防火墙脚本测试和安装器只读预检见[安装验收](../integration/windows-secure-install.md)。双机还须验证未配对拒绝、旧客户端直连被阻断、错误码过期、重启保留授权、断网和撤销、抓包无明文负载、ESP32-S3 串口和 Xbox 手柄实际功能。回环仿真只验证软件边界。
