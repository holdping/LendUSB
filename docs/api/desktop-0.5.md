---
title: LendUSB 0.5.0 设备收藏、传输监控与恢复（原 PortBridge）
tags: [Windows, LendUSB, USB]
project: LendUSB
category: api
created: 2026-12-25
updated: 2026-12-25
source_repo: USB-IP
---

# Windows 0.5.0 桌面接口

## 验收约定 v1

基线为 `dbae3bb`。沿用 [0.4 的安全共享](desktop-0.4.md) 和本机管道。只改动 Windows 加密链路、桌面应用与验证材料。保留 0.4 手动接入和非 Windows 入口。禁止自动审批、自动配对、重放 USB 写请求和明文回退。测试采用本机回环及受控 IPC，真实设备单独记录。

| 负责范围 | 文件 | 必须通过的验证 |
|---|---|---|
| 桌面交互 | App.tsx、组件、样式、新增交互 Hook 和桌面端到端测试 | `npm.cmd test -- --run`、`npm.cmd run typecheck`、`npm.cmd run build`、`node tests/desktop-live.cjs` |
| Agent 与集成 | src-tauri、desktopV5.ts 和配套单测、版本、文档、打包 | `cargo test --offline`、`cargo clippy --offline --all-targets -- -D warnings`、安装器只读验证 |

本机与界面共用 `src/services/desktopV5.ts` 的类型。所有参数必填，禁止多余字段。仅限 Windows 常驻会话。以下四个调用均不发起接入。

| 命令 | 请求 | 返回及限制 |
|---|---|---|
| DEVICE_CENTER | `{}` | `{ favorites: SavedDevice[], sessions: TransferSession[] }`，无驱动枚举和网络扫描 |
| FAVORITE_SET | `{key:string,enabled:boolean,autoRecover:boolean}` | 返回新快照。键为 64 位小写十六进制。只允许收藏已核实的连接，最多 32 个。默认关闭自动恢复。移除时两个开关均为 false |
| FAVORITE_RESOLVE | `{key:string}` | `{host:string,device:UsbDevice}`。验证已配对电脑及原设备，仅交给用户本次发起的接入流程 |
| EXPORT_DIAGNOSTICS | `{}` | `{filename:string}`，主窗口保存到下载目录（当前默认 `LendUSB-diagnostics-*.json`），无自定义文件路径 |

托盘事件 `portbridge-device` 只携带 `{key:string,action:"connect"|"disconnect"}`，由窗口校验最新状态、复用接入或断开确认。窗口关闭到托盘后继续运行。完全退出后保留收藏，启动不会接入。

## 对象与单位

适用条件为 `STATUS.platform == "WINDOWS"`、`resident == true` 且版本至少为 0.5.0。主窗口通过 `agent_control_call(command, payload)` 调用，返回 Promise。内部管道每行一个 JSON，请求限 1 MiB，返回 `{"Ok":...}` 或 `{"Err":...}`。仅使用当前 Windows 用户的常驻 Agent。其他电脑无法通过 TCP 调用这些管理操作。

`SavedDevice` 和 `TransferSession` 共用下列必填字段。

| 字段 | 类型与含义 |
|---|---|
| `key` | string。配对证书指纹与共享端原生设备摘要派生的 64 位小写十六进制键。不能用于授权或替代接入选择 |
| `host`、`busid` | string。最近核实的私网 IPv4 地址与原 USB 接口号，示例为 `7-2` |
| `name`、`vidPid` | string。名称最多 160 个字符，型号为四位十六进制厂商和产品编号，如 `1a86:55d3` |
| `autoEligible` | boolean。是否允许设置恢复偏好。共享端当次是否允许须另外核实 |

收藏另有 `autoRecover:boolean` 和 `state:string`。状态为 `saved`（未接入）、`connected`（已接入）、`recovering`（正在定位或等待）、`manual`（需手动接入）。收藏随本机认证状态使用 DPAPI 保存。旧数据没有收藏时按空集合处理。撤销本机配对同时移除关联收藏，取消收藏不改变对端授权，不主动断开。

| 会话专属字段 | 类型与含义 |
|---|---|
| `port` | 正整数。虚拟端口，需与地址、接口三者同时匹配 |
| `elapsedMs`、`interruptions` | 非负整数。本次代理启动以来的毫秒数、本次运行中此设备曾被监控发现的异常中断次数 |
| `upBytes`、`downBytes` | 非负整数。接入端发出和收到的 USB/IP 数据流字节数，按下游写入成功量统计，排除导入握手与 TLS 封装，重接后重新计数 |
| `upBps`、`downBps` | 非负整数。最近约 1 秒的字节/秒，空闲为 0 |
| `rttUs`、`usbP95Us` | 非负整数或 null。前者来自 Windows TCP_INFO 的网络往返微秒数，查询失败为 null。当前未对真实 USB 请求配对计时，后者始终为 null |
| `encrypted` | boolean。仅显示经本机驱动回读确认且 TLS 代理仍存活的连接，最多 64 条 |

界面常规采样间隔为已接入页 2 秒、其他可见页 6 秒，隐藏或忙碌时暂停。网络延迟提示按 TCP RTT 分级，10 ms 以内为低，超过 10 ms 且不超过 50 ms 为一般，超过 50 ms 为高，空值为待测。该分级只作排障参考。托盘每 5 秒读取内存快照，优先列出活动连接，最多展示 8 台，更多设备在主窗口操作。托盘接入和断开都必须确认，过期事件不能直接操作驱动。

## 接入与恢复

```mermaid
sequenceDiagram
    participant U as 用户
    participant B as 接入端常驻 Agent
    participant A as 已配对共享端
    participant D as Windows 驱动
    U->>B: 接入成功后收藏，按需开启自动恢复
    alt 手动断开
        U->>B: RELEASE
        B->>B: 取消本次监视
        B->>D: 仅断开已核对的单个端口
        B->>A: 正常结束 TLS
    else 连接异常并且虚拟端口消失
        B->>A: 使用已配对证书定位并核对原设备
        B->>A: 专用 Restore 请求
        alt 原授权和中断资格仍有效
            A-->>B: Ready
            B->>D: 单次导入并回读端口
        else 失效、拒绝或版本不支持
            B-->>U: 停止恢复，保留手动接入入口
        end
    end
```

手动解析先验证旧地址。连接失败时最多核对 6 个本地发现候选，每个探测限 4 秒。只有原配对证书、设备摘要、接口和型号全部一致才允许更新地址。`device` 沿用 [UsbDevice](desktop-agent.md)，包含 `id/name/busid/vidPid/state:string`、`allowed/forced:boolean`、`client:string|null`。手动接入使用本次解析返回的 `host` 和 `device.id` 调用 `CLAIM`，审批流程与 0.4.1 相同。无法区分的同型号无唯一序列号设备仍需人工核对。

自动恢复仅支持两端 0.5.0 及以上。当前型号为 `1a86:55d3`、`1a86:7523`、`1a86:5523`、`10c4:ea60`、`0403:6001`、`045e:028e`。偏好默认关闭，不从收藏或对端「始终允许」自动推断。未接入时打开开关仅对下一次成功连接生效。

- 监控约每 5 秒轮询一次，只有经确认的本机端口消失且代理已经报告网络错误时才开始。端口读取失败不算断开。只读定位最早在首次检测后的 0、15、45、90 秒进行，超过 120 秒停止。设备仍占用或暂时不可达可等下一次探测，明确身份不符则停止。
- 在既有 TCP 43241 双向 TLS 内增加 `{"Restore":{"id":"<原生设备摘要>"}}`。共享端只给异常中断的原电脑与原设备保留 180 秒内的一次恢复机会，要求中断时及恢复时均为「始终允许」。撤销、暂停、变更策略、主动结束或新租约均使旧机会失效。返回 `Ready` 后仅提交一次 `attach --once`，不会重放 USB 请求。旧端不识别此操作时停止并提示手动接入。
- 忽略失联、关闭偏好、撤销配对和主动断开均终止当前恢复。驱动事务已经开始时，冲突写入会返回忙碌，需核对最新状态后操作。完全退出会清除活动监视与临时恢复资格。

## 诊断和错误处理

`EXPORT_DIAGNOSTICS` 在内部管道返回聚合 JSON，包含 `appVersion/platform:string`、`sessionCount:number`、`guarded/listening/paused:boolean`、`checks:{check:string,state:string}[]` 和 `streams`。后者只保留每条会话的 `elapsedMs/upBytes/downBytes/interruptions/rttUs`。Tauri 主窗口将其写为系统下载目录中的 `LendUSB-diagnostics-<16位随机十六进制>.json`，返回文件名。旧版使用 `PortBridge-diagnostics-` 前缀，调用方应使用实际返回的文件名。文件只新建，不覆盖，不输出地址、端口、设备名称、唯一标识、证书、授权、底层日志或 USB 载荷。

| 错误码 | 处理 |
|---|---|
| `INVALID_ARGUMENT`、`UNSUPPORTED` | 检查字段、版本、型号和是否为 Windows 常驻会话 |
| `DEVICE_GONE`、`ALREADY_CLAIMED` | 重新核对设备、占用和当前端口，不能按同型号自动替换 |
| `DRIVER_BUSY`、`RESOURCE_EXHAUSTED` | 等待当前操作完成再刷新，或移除不用的收藏 |
| `PAIR_REQUIRED`、`PERMISSION_DENIED`、`SECURITY_UNAVAILABLE` | 检查原配对、授权和本机安全组件。导出时还需检查主窗口和下载目录 |
| `TRANSPORT_UNAVAILABLE`、`TRANSFER_FAILED` | 核对网络、版本和驱动状态，导出失败时检查磁盘与写权限 |

## 本机示例

仅在退出桌面托盘后，用安装目录内的可执行文件运行。下面的调用启动当前用户的常驻入口，查询内存快照，输入结束后退出。没有建立会话时 `sessions` 为空。

```powershell
'{"command":"DEVICE_CENTER","payload":{}}' | .\portbridge.exe --usbbridge-agent-resident
```

可直接通过 `cargo test --manifest-path apps/portbridge-web/src-tauri/Cargo.toml --offline --lib favorite_persistence_and_redaction` 验证收藏和报告字段，不访问真实设备。硬件联调见[验收记录](../verification/windows-0.5.md)。
