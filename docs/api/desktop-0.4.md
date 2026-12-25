---
title: LendUSB 0.4.3 Windows 配对与安全共享（原 PortBridge）
tags: [LendUSB, Windows, USB-IP, TLS]
project: LendUSB
category: api
created: 2026-12-25
updated: 2026-12-25
source_repo: USB-IP
---

# Windows 安全共享

先在 A 电脑安装[共享组件并核对隔离](../integration/windows-secure-install.md)，在 B 电脑安装接入组件。以下以 0.4.3 为例。A 选择设备开始共享，B 选择 A 并申请配对。A 核对来源地址后打开六位码，B 输入该码。配对后查找设备不触发接入审批。B 选中设备并确认接入后，A 按设备授权，B 在原页面等待并自动继续本次接入。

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
    opt 每次询问
        A-->>B: 本次申请的票据
        loop 等待期间只查审批状态
            B->>A: Check
            A-->>B: Pending 或 Approved
        end
        break 取消、拒绝、失效或失联
            B->>B: 结束等待，不自动重试
        end
        B->>A: 批准后只发送一次 Resume
    end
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
| PAIR_OPEN | {host} | {code, expiresIn, expiresAtMs}，六位 ASCII 数字字符串，有效 120 秒。同时只允许一个码，同一来源可在有效期内重新生成 |
| PAIR_CANCEL | {host} | true，清除本机该地址的申请及临时码 |
| PAIR_CONNECT | {host,code} | true，最多三次尝试，成功后失效，最多 32 台电脑 |
| SET_POLICY | {peer,id,policy} | true。ask 每次询问为默认，once 仅供待处理申请在 60 秒内消费一次，always 始终允许，deny 拒绝并隐藏。每台电脑最多 256 个持久规则 |
| END_SESSION | {peer,id} | true，停止指定租约，保留授权 |
| REVOKE_PEER | {peer} | true，删除本机信任及规则，取消该电脑的连接和请求 |
| PAUSE_SHARING | {paused} | true，布尔值。暂停时清理本机临时授权与共享会话，保留长期规则，不自动 unbind |
| SET_AUTOSTART | {enabled} | true，布尔值。当前用户 Run 项，默认关闭，登录启动带 --tray |

SecurityStatus 提供 fingerprint 字符串和 guarded、listening、paused、autostart 四个布尔值。guarded 是最近一次本机隔离检查结果，listening 表示进程已监听，并不证明网络可达。peers 为 {peer,host,policies} 数组，其中 policies 按本地设备 id 映射至策略。pairing 为来源 IP 数组。pending 和 active 为 {peer,host,id,busid,name} 数组。events 按新到旧保留最近 100 项 {time,action,host,busid}，时间为 Unix 秒。原有 REMOTE_LIST 和 CLAIM 使用接入端的设备摘要，不能替代共享端授权 id。

快照还提供 `codeHost: string | null`，仅表示当前仍可输入配对码的来源。重新生成时只允许同一来源，三次尝试后需重新申请。暂停、失效或配对结束后界面抹去临时码。重复提交配对申请会更新等待时间。设备处于暂停状态时返回 SHARING_PAUSED，另一台电脑正在配对时返回 DRIVER_BUSY。

### 安全管理倒计时

0.4.2 只扩展本机 IPC 的响应。以下时间均为本机 Unix 毫秒整数，同机页面按 `max(0, ceil((expiresAtMs - Date.now()) / 1000))` 显示剩余秒数。局域网协议、远端时钟和授权规则均不参与显示计算。读取快照、切换页面或刷新不会续期。Agent 仍按单调时钟判断有效期，不接受前端回传的时间。

| 响应字段 | 类型 | 生效与清理 |
|---|---|---|
| `SECURITY_STATUS.pairingExpiresAtMs[host]` | IPv4 到整数的映射 | 收到配对申请后最多 120 秒。生成配对码或取消时移除该项 |
| `PAIR_OPEN.expiresAtMs` | 整数 | 新生成配对码的截止时间，保留原有 `expiresIn` 秒数 |
| `SECURITY_STATUS.codeExpiresAtMs` | 整数或 null | 与 `codeHost` 同时有效。快照不提供六位码，过期、完成或尝试耗尽后置空 |
| `SECURITY_STATUS.pending[].expiresAtMs` | 整数 | 每条 USB 接入申请独立等待 120 秒。撤回、决定或过期后移除 |
| `SECURITY_STATUS.peers[].onceExpiresAtMs[id]` | 共享端设备摘要到整数的映射 | 从批准「仅本次」起 60 秒，消费或过期后移除。已接入的 `active` 不设此倒计时 |

旧 Agent 可以缺少这些字段。旧版 `PAIR_OPEN` 仍可用 `expiresIn` 计时，其他缺失的截止时间不按首次查看时间推算。审批过期后不能使用旧申请授予一次性许可，Agent 返回 `DEVICE_GONE`。已批准的票据失效时续接返回 `APPROVAL_EXPIRED`。在 Windows 仓库根目录可运行以下测试，无需实际设备。

```powershell
cargo test --offline --manifest-path apps/portbridge-web/src-tauri/Cargo.toml --lib snapshot_countdown_uses_each_live_deadline
```

桌面启动时无论窗口是否可见，都会主动初始化常驻服务。服务先尝试监听并核实防火墙，再报告第一个快照。后台每次核实后等待 10 秒，创建共享和远端导入时另做核验。检测不通过则关闭受管共享会话。Windows 用户目录的独占文件锁随进程退出自动释放，防止不同进程覆盖同一套授权。

最小示例在已经退出桌面程序的 Windows 上运行。该调用会初始化当前用户密封身份和会话监听，输入结束后退出。

```powershell
'{"command":"SECURITY_STATUS","payload":{}}' | .\portbridge.exe --usbbridge-agent-resident
```

错误沿用 code、message、retryable、detailId。INVALID_ARGUMENT 要求核对参数，PAIR_REQUIRED 要求配对或核对证书，旧版 APPROVAL_REQUIRED 要求对端批准后手动继续。SECURITY_UNAVAILABLE 时核对常驻入口、保护规则和暂停状态。PERMISSION_DENIED 表示拒绝访问，DEVICE_GONE 表示申请、设备或端口失效，ALREADY_CLAIMED 表示占用或已有待处理申请，RESOURCE_EXHAUSTED 表示超出上限。TRANSPORT_UNAVAILABLE 时检查版本和网络。禁止自动重发写入操作。

## 主动断开后重新接入

0.4.3 只变更 Windows 接入端的交互，沿用原有 IPC。首次 `CLAIM` 或 `RESUME_CLAIM` 成功后，窗口在内存中将原选择绑定到回读中唯一匹配来源地址与 BUSID 的端口。用户主动 `RELEASE` 且回读确认端口和目标均已消失后，才可从“已接入设备”重新接入。最多保留 8 个已断开的快捷项，端口查询失败时暂停展示。异常掉线、外部导入和本地历史记录不生成快捷项。

每次点击都用原 `host` 和 `id` 发起新的 `CLAIM`。Agent 再次核对证书、设备摘要和占用情况，A 按当前策略处理。允许时以新端口回读为准，需要审批时使用下方流程。身份不匹配时停止操作，不能凭设备名称或相同接口替换目标。退出应用会清空快捷项，A 保存的长期授权不受影响。

## 接入审批

Windows 0.4.1 扩展了本机 `CLAIM` 的返回类型。调用方须先判断结果是否为端口数组。以下命令沿用本机管道和私网地址校验，全部字段必填。这里的 `id` 来自 B 的 `REMOTE_LIST`，绑定 A 的地址、证书指纹及设备摘要。每次请求都使用原 `host` 和 `id`。`ticket` 为 64 个小写十六进制字符，仅保留在本次操作的内存中，不能写入日志、历史记录或持久策略。

| 本机调用 | 成功返回 | 使用条件 |
|---|---|---|
| `CLAIM {host,id}` | `Port[]` 或 `{ticket:string}` | 用户确认时调用一次。返回票据表示仍待审批，本机未执行 USB 导入 |
| `CHECK_APPROVAL {host,id,ticket}` | `"waiting"` 或 `"approved"` | 桌面约每 2 秒查一次，上次返回后才安排下次。仅查共享端内存，不刷新设备、不分配租约、不续期 |
| `CANCEL_CLAIM {host,id,ticket}` | `true` | 等待时先在本地作废所有晚到结果，再通知 A 删除申请和未消费的临时许可。保留已设置的长期策略 |
| `RESUME_CLAIM {host,id,ticket}` | `Port[]` | 只有收到 approved 且仍在等待才执行一次。重新核对设备、现有端口、身份与隔离，原子消费本次申请，成功以端口回读为准 |

共享端内存最多保存 128 个临时审批项，待处理 120 秒过期，决定后最多保留 60 秒。接入端等待上限为 120 秒，进入续接后不再允许取消等待。拒绝、网络错误、暂停或超时均终止流程。`APPROVAL_EXPIRED` 表示申请已过期、取消、消费或与原选择不匹配。撤销信任、暂停、隔离失效与退出清除共享端临时申请。没有跨重启自动恢复。取消通知遇到断网时，A 可能仍显示申请直至过期。

在 Windows 仓库根目录运行以下示例。测试用临时证书和替身驱动，经真实回环 TCP 与 TLS 验证查询、取消及一次性续接。

```powershell
cargo test --offline --manifest-path apps/portbridge-web/src-tauri/Cargo.toml approval_
```

**兼容性** 0.4.0 接入端忽略设备摘要中的新增字段，继续使用 Import。0.4.1 接入端在旧共享端未声明支持时也使用 Import，收到 `APPROVAL_REQUIRED` 后保留列表与选择，须在对方同意后手动再点接入。新式续接失败不会转为 Import 或明文 USB/IP。Linux 原生模式不使用这三个新命令。

## 局域网与本机驱动

TCP 43241 是桌面专用协议。PB4? 只登记来源地址，PB4+ 使用 SPAKE2 和双向密钥确认绑定双方公开证书，配对码与私钥不在网络上传输。证书与信任策略分别使用当前用户 Windows DPAPI 保护。配对时会交换公开证书，勿将发现地址当成身份证明。任一方保存失败均需核对两端信任记录。

PB4T 后使用 TLS 1.3、ALPN portbridge/4，双方验证登记的完整证书。每条连接仅允许一次请求。控制帧为四字节大端长度及 UTF-8 JSON，最大 256 KiB。失败返回 `{"Error":"错误码"}`。下表的 id 是共享端摘要，selection 是接入端 id。授权依据为经过双向认证的对端、共享端设备和当前许可。

| 请求示例 | 成功响应 |
|---|---|
| `"List"` | `{"Devices":[{"id":"摘要","busid":"7-2","product":"1a86:55d3","name":"串口","approval":true}]}`。approval 是支持等待的能力标志，缺省 false |
| `{"Import":{"id":"摘要"}}` | `"Ready"`，旧版手动路径 |
| `{"Begin":{"id":"摘要","selection":"选择摘要"}}` | `"Ready"` 或 `{"Waiting":"票据"}` |
| `{"Check":{"selection":"选择摘要","ticket":"票据"}}` | `"Pending"` 或 `"Approved"` |
| `{"Cancel":{"selection":"选择摘要","ticket":"票据"}}` | `"Cancelled"` |
| `{"Resume":{"id":"摘要","selection":"选择摘要","ticket":"票据"}}` | `"Ready"`，不会生成新审批 |

Ready 后接入端校验驱动请求并发送单字节 1。共享端重新生成固定目标的 OP_REQ_IMPORT，校验原生响应和设备身份后经同一 TLS 连接转发。TLS 终止、取消或撤销时释放连接。TCP 空闲 20 秒后由内核发起保活，间隔 5 秒，断网检测时长取决于系统。此版本没有采用 [Protobuf 模拟器](control-plane-v0.md) 的跨网络报文格式。

接入端使用一次性环回端口和 usbip-win2 --once。共享端仅连接 127.0.0.1 的 3240。设备标识依赖操作系统提供的实例信息，不能证明物理设备真伪。本机同权限进程、管理员、恶意驱动、移除防火墙策略或另设代理不属于本协议的防护范围。设备读写时撤销可能造成数据丢失，先正常卸载存储设备。

## 发布验收

在桌面目录运行 `npm.cmd test -- --run`、`npm.cmd run typecheck`、`npm.cmd run build`。在 src-tauri 下运行 `cargo test --offline` 和 `cargo clippy --offline --all-targets -- -D warnings`。防火墙脚本测试和安装器只读预检见[安装验收](../integration/windows-secure-install.md)。双机还须验证未配对拒绝、旧客户端直连被阻断、错误码过期、重启保留授权、断网和撤销、抓包无明文负载、ESP32-S3 串口和 Xbox 手柄实际功能。回环仿真只验证软件边界。
