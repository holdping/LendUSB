---
title: LendUSB 远程电脑与自建中继
tags: [LendUSB, USB-IP, Relay]
project: LendUSB
category: api
created: 2026-12-26
updated: 2026-12-26
source_repo: USB-IP
---

# 远程电脑与自建中继

0.7.0 预览版沿用桌面 IPC v1。局域网功能无需中继。异地使用时，管理员为两台电脑配置同一自建服务地址和访问密钥，之后用户只需粘贴一次性邀请。跨网配对仍需独立的设备审批。

## 桌面 IPC

仅供本机主窗口经 `agent_control_call` 调用。命令只接受下列字段，均为必填。电脑身份 `peer` 是完整 64 位小写十六进制证书指纹。异地电脑的 `host` 可为内部引用 `240.x.y.z`，仅作为返回值传回受信操作，不可作为实际网络地址、发现目标或手输地址。界面用别名或指纹标识这种电脑。

| 命令 | payload | 成功返回 |
| --- | --- | --- |
| RELAY_CONFIGURE | `{endpoint:string,key:string}`，DNS 名或 IPv4 加冒号和端口 1–65535，密钥为 64 位小写十六进制 | true，登记状态由快照确认 |
| RELAY_DISABLE | `{}` | true，清除本机配置并取消邀请 |
| RELAY_STATUS | `{}` | `{endpoint:string\|null,registered:boolean,inviteExpiresAtMs:number\|null,computers:Computer[]}`，不回传密钥或邀请 |
| RELAY_INVITE | `{}` | `{invite:string,expiresAtMs:number}`，Unix 毫秒，120 秒内单次有效，重发替换旧码 |
| RELAY_CANCEL | `{}` | true，取消当前邀请 |
| RELAY_JOIN | `{invite:string}`，格式为 LU7、64 位路由和 32 位一次性口令，三段用短横线连接 | `{host:string,peer:string}`，仅完成配对 |
| PEER_UPDATE | `{peer:string,alias:string,favorite:boolean}`，别名最多 40 字符，无控制字符，空串清除 | true，本机保存 |
| PEER_PROBE | `{peer:string}` | `{host:string,path:"direct"\|"relay",latencyMs:number,platform:string\|null,appVersion:string\|null}`，认证后测得的查询耗时，失败不代表已撤销授权 |

`Computer` 为 `{peer:string,host:string,alias:string,favorite:boolean,relay:boolean}`，relay 表示已通过邀请开通该电脑的中继路径。在线情况按探测结果显示，未检测状态保留未知。安全管理继续使用 REVOKE_PEER。选中电脑后，使用其最新 host 调用 REMOTE_LIST、CLAIM、CHECK_APPROVAL、RESUME_CLAIM、CANCEL_CLAIM、RELEASE。DEVICE_CENTER 的活动连接增加 `path`，中继时 TCP RTT 只反映到中继的这一段。usbP95Us 无可用样本时为 null。旧端无新 IPC 时保留原局域网入口。

```mermaid
sequenceDiagram
    participant A as 共享端
    participant R as 自建中继
    participant B as 接入端
    A->>R: 出站登记
    A-->>B: 通过可信渠道发送限时邀请
    B->>R: 出站请求匹配
    B->>A: 经中继完成一次性配对
    B->>A: 优先直连或经中继建立双向认证
    B->>A: 枚举与申请设备
    A-->>B: 审批后独占使用
```

输入错误返回 INVALID_ARGUMENT，未登记或受保护存储不可用返回 SECURITY_UNAVAILABLE，邀请过期或身份不符返回 PAIR_REQUIRED，连接故障返回 TRANSPORT_UNAVAILABLE。原有设备权限、忙碌和审批错误沿用 [0.4 接口](desktop-0.4.md)。禁止把密钥、邀请写入 URL、日志、浏览器存储或诊断包。

```ts
import { invoke } from "@tauri-apps/api/core";

/** 只读获取电脑列表。实际接入必须由用户单独选择设备。 */
const status = await invoke<{computers: {peer: string}[]}>("agent_control_call", {
  command: "RELAY_STATUS", payload: {}
});
```

## 自建 Relay

中继只接收两台电脑主动建立的 TCP 流。无需映射桌面端的 TCP 3240 或 43241。先在可信环境生成独立的随机访问密钥，两端通过可信渠道分别配置。不要把密钥和邀请一起公开。部署者能看到路由标识、来源地址、连接时间和流量大小。初次配对交换公开证书，后续设备列表、审批和 USB 内容在两台电脑间使用双向 TLS 1.3。

### Docker Compose

从仓库或中继压缩包的解压根目录进入 `relay/`。以下命令用 Linux 随机源初始化密钥。已有配置时沿用原文件。仅将服务器选定的端口开放给两台电脑所需的网络。

```bash
cd relay
umask 077
if [ ! -e .env ]; then
  printf 'LENDUSB_KEY=%s\n' "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')" > .env
fi
docker compose config --quiet
docker compose up -d --build
docker compose ps
```

用本机编辑器读取 `.env` 中的值，分别交给两端。该文件不应上传。停止用 `docker compose down`。Compose 使用环境变量，能管理 Docker 的用户可读取它。需要文件注入时可单独运行二进制并使用下表的密钥文件选项。

### 检查配置与升级

在含有 `deploy.sh` 的 `relay/` 源码目录使用 Bash、Python 3、Docker Compose v2 和原有的 `.env`。保持原 Compose 项目名。先释放通过本中继接入的设备，再切换版本。替换容器会中断活动连接。

```bash
bash deploy.sh check
bash deploy.sh apply
bash deploy.sh status
```

默认操作 `check` 只检查配置，校验密钥格式及连接数、速率和空闲超时范围。`apply` 先构建，成功后只更新 relay 服务。`status` 列出服务状态。参数错误返回 2，配置无效、构建或启动失败返回非零。密钥保留在原配置中。若新容器无法启动，恢复上一版源码后使用相同配置重新执行 `apply`。

在两端「安全管理」中核对登记状态并运行连通性测试。最后检查一次真实接入的路径和数据收发。容器运行或认证成功只能证明对应环节可用。

### 独立进程

解压中继包即可使用 `linux-amd64/lendusb-relay` 或 `windows-x64/lendusb-relay.exe`。Linux 版本在 Ubuntu 24.04 构建，解压工具未保留执行权限时可运行 `chmod +x linux-amd64/lendusb-relay`。也可从源码运行 `cargo build --release --locked --manifest-path relay/Cargo.toml`，自行构建时将下例的程序路径替换为 `relay/target/release/lendusb-relay`，Windows 加 `.exe`。

下例在 Linux 使用专用账号首次启动，密钥文件只能由该账号读取。

```bash
umask 077
bin=./linux-amd64/lendusb-relay
if [ ! -e "$HOME/.lendusb-relay-key" ]; then
  "$bin" keygen > "$HOME/.lendusb-relay-key"
fi
LENDUSB_KEY_FILE="$HOME/.lendusb-relay-key" LENDUSB_LISTEN=0.0.0.0:43242 "$bin"
```

Windows PowerShell 本地测试可用以下命令。两台电脑使用时，将访问密钥通过私密渠道分发，设置服务器的实际监听地址。停止进程用 Ctrl+C。新生成密钥后须重新配置两端。

```powershell
$bin = ".\windows-x64\lendusb-relay.exe"
$env:LENDUSB_KEY = & $bin keygen
$env:LENDUSB_LISTEN = "127.0.0.1:43242"
& $bin
```

| 环境变量 | 类型与默认值 |
| --- | --- |
| LENDUSB_KEY_FILE / LENDUSB_KEY | 独立进程必选其一，文件优先。密钥为 32 随机字节的小写十六进制表示。keygen 将新密钥输出到标准输出，不要收集到日志。 |
| LENDUSB_LISTEN | 独立进程默认 127.0.0.1:43242。Compose 容器内固定 0.0.0.0:43242，宿主端口用 LENDUSB_PORT 覆盖。 |
| LENDUSB_CONNECTIONS | 4–16384，默认 256，按 TCP 连接计数，包括登记、拨号和握手中的连接。匹配后每对占两个名额。 |
| LENDUSB_BYTES_PER_SEC | 0–10000000000，每个配对流每方向字节/秒，默认 0 表示不限速。 |
| LENDUSB_IDLE_SECONDS | 10–86400，已匹配流双向空闲秒数，默认 900。无流量的设备也会超时，按使用场景调整。 |

部署密钥格式错误、数值越界或绑定失败时进程以非零状态退出。握手最长 5 秒，登记等待 60 秒到期后立即续登，拨号为等待下一次登记最多轮询约 1 秒。接入握手通过 HMAC-SHA256 认证两端随机挑战、方向和路由，仅证明部署成员身份。匹配成功后的邀请采用独立的 SPAKE2 角色域。中继无设备管理命令。

### 桌面操作与故障恢复

1. 双方更新后，在「安全管理 → 设置 → 中继服务与跨网邀请」填写同一服务器和访问密钥。密钥由本机 Agent 随当前用户的策略保存。确认双方都显示「已登记」。
2. 共享端选中闲置设备开始共享，生成限时邀请。邀请最多尝试三次，重发、取消、暂停共享和改配都会使旧邀请失效。
3. 接入端在「接入远程设备 → 通过邀请配对」粘贴邀请。在「我的电脑」选择对应电脑，查找设备并发起接入。共享端按设备批准。已有局域网配对需要另外邀请才能开通中继。别名与星标只属于本机。
4. 密钥相同仍需配对。接入授权与证书和设备绑定。连接优先尝试直连，仅对已邀请的身份使用中继。保留原有收藏和自动恢复条件。意外断线后用新的连接核实原设备，主动断开或撤销不会自动恢复，不重放 USB 请求。停用或改配会中止本机中继会话。
5. 「已接入设备」显示实际路径。探测耗时只统计双向认证后发出查询至收到响应的时间。USB P95 取最近至多 128 个 SUBMIT 请求头发出至对应返回头写入接入端的时间，单位为微秒。无法关联时停止采样，转发继续。此指标含设备处理与排队时间。

### 可复现验证

从仓库根目录执行以下命令。中继集成测试使用临时身份、真实环回 TCP 和模拟设备，覆盖邀请过期、重放、设备审批、双向传输、撤销、续期、路径切换和指标。不会操作真实 USB 驱动。

```bash
cargo test --locked --manifest-path relay/Cargo.toml
cargo test --locked --manifest-path apps/portbridge-web/src-tauri/Cargo.toml --lib relay
cargo test --locked --manifest-path apps/portbridge-web/src-tauri/Cargo.toml --lib desktop_interop
```

按 [0.6 互通测试](../verification/desktop-0.6.md) 指定两个进程的 PORTBRIDGE_TEST_ROLE。对同一台机器的 Windows 和 WSL，可再为两端同时指定 LENDUSB_TEST_RELAY（本机环回中继端口号）和 LENDUSB_TEST_KEY（该测试中继的临时密钥）。此时测试控制端口只用于交接邀请，认证和 USB 描述符读取必须通过中继。该探针仅在测试程序内可用。

本次在 Windows x64 与 WSL Ubuntu 24.04 amd64 验证了两种角色方向的直连及 Docker 中继，使用模拟设备。发布前仍需在两地网络验证真实串口和手柄、暂停与断线恢复、24 小时稳定性、升级后收藏与配对保留，并按 [实机清单](../verification/desktop-0.6.md) 核实独立 Ubuntu 主机。macOS 只保留开发者预览能力。
