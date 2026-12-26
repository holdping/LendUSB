---
title: LendUSB 0.9 后台服务与命令行
tags: [LendUSB, USB-IP, IPC, CLI]
project: LendUSB
category: api
created: 2026-12-26
updated: 2026-12-26
source_repo: USB-IP
---

# 0.9 后台服务与命令行

桌面主窗口继续使用 `agent_control_call`，下表的三个命令均返回同一个服务快照。未启用服务的机器保留 0.8 的桌面模式。系统服务须由管理员明确启用，安装应用不会自动接管共享。

| 命令 | 必填载荷 | 行为 |
| --- | --- | --- |
| `SERVICE_STATUS` | `{}` | 只读。即使服务停止也可查看。 |
| `SERVICE_CONTROL` | `{action:"start" 或 "stop" 或 "restart"}` | 仅控制已配置的本机服务。停止、重启会中断现有连接。 |
| `SET_UNATTENDED` | `{id:string,enabled:boolean}` | 开启时使用候选的完整 id，关闭使用规则的完整 id，均为 64 位小写十六进制。开启可能立即共享，关闭只取消自动共享。 |

快照字段均必有。布尔值 `supported` 表示平台支持，`installed` 表示已为本机配置系统服务，`running` 表示本地服务响应，`managed` 表示桌面使用服务模式，`autoStart` 表示已设开机启动。`version` 与 `reason` 为字符串。`rules` 和 `candidates` 均为数组，元素为 `{id,busid,vidPid,name,state,reason}`，所有字段为字符串，状态有 `available/shared/attached/offline/paused/blocked`。只列出可选择的候选和已配置的规则。服务不可达时空数组不代表规则已删除。

系统服务与登录后打开托盘分开配置。Windows 系统服务使用单独的身份，需重新配对并授权。Linux 使用指定的非 root 账户。自动共享不替用户批准连接。

## 进程和权限

```mermaid
flowchart LR
    A["桌面主窗口"] --> B{"已有服务登记或独立实例？"}
    B -->|否| C["原桌面 Agent"]
    B -->|是| D["本机受限 IPC"]
    E["lendusb 命令行"] --> D
    D --> F["后台 Agent"]
    F --> G{"身份、端口隔离、暂停、设备策略"}
    G -->|通过| H["USB/IP 驱动与加密隧道"]
    G -->|需审批| I["等待共享端明确批准"]
    G -->|拒绝或撤销| J["停止访问"]
```

- Windows 使用本机命名管道，限管理员和 SYSTEM，调用方核对 SCM 服务进程。Linux 在身份目录使用 Unix 套接字，双方核对有效 UID。单个请求和应答各限 1 MiB，使用四字节大端长度和 UTF-8 JSON，命令行、桌面和服务版本必须一致。应用不提供远程管理端口。
- 只有系统登记的服务可从界面启停。Linux `serve` 或 Compose 实例可管理设备和规则，服务生命周期由终端或容器管理。服务不可达时保留受管模式，不切换到其他身份重试写入。
- 服务模式下退出桌面保留后台连接。停止服务会结束隧道，系统中的既有 USB 绑定可能保留。停用规则只阻止以后的自动共享。请先断开接入，再执行停止共享。若离线设备仍有同型号规则，先按完整规则 ID 移除。
- 每 5 秒检查已登记的设备，失败后按 10、30、120 秒退避。最多 64 条。仅允许有稳定身份的已验证串口或手柄，限定型号 `1a86:55d3`、`1a86:7523`、`1a86:5523`、`10c4:ea60`、`0403:6001`、`045e:028e`。同型号多台、换口、无法识别、强制绑定、暂停或隔离未就绪时不自动绑定。其他设备仍可按原有流程手动操作。
- 规则键和授权设备 ID 含义不同。Linux 的原生授权 ID 包含 USB 枚举编号，设备重插后即使自动共享成功，也可能需要重新按设备授权。恢复共享不会把旧权限转给新 ID。

## 命令行

`lendusb [--json] <命令>`。Windows 在安装目录用 `.\lendusb.exe`。除版本、帮助和服务控制外，管理命令需要同版本服务。脚本模式成功输出一行 `{"ok":true,"data":...}`，失败输出 `{"ok":false,"error":{"code":...,"message":...,"retryable":...,"detailId":...}}`。默认输出可读文本或缩进 JSON。

| 命令 | 输入、结果和约束 |
| --- | --- |
| `version`、`help` | 返回版本或帮助文本 |
| `service status` | 返回服务快照。进程退出码 0 只表示查询完成，确认运行请读取 `data.running` |
| `service install / remove / start / stop / restart` | 选其中一个动作。注册开机服务、撤销登记或启停后回读快照。需要系统管理权限。安装前完全退出桌面 |
| `serve` | Linux 非 root 前台进程，收到 SIGINT 或 SIGTERM 后退出 |
| `status`、`devices [HOST]`、`ports` | 返回 Agent 状态对象、本机或指定电脑的设备数组、当前端口数组 |
| `discover`、`doctor [HOST]`、`logs` | 返回发现列表、诊断项或最近至多 100 条安全事件。日志可能有局域网地址 |
| `share BUSID`、`unshare BUSID` | 按当前本机列表唯一匹配，再向 Agent 提交完整设备 ID，返回核验后的设备数组 |
| `connect HOST BUSID`、`disconnect PORT` | 接入或按端口归属断开，成功返回端口列表。有申请时在约 60 秒内只检查该次审批。Windows 拒绝端口 0，Linux 允许 0。端口范围 0–65535 |
| `security`、`pair request HOST`、`pair open HOST`、`pair accept HOST` | 查看安全状态、申请配对、为已有申请生成短期码，或从标准输入读取六位码。生成码仅当面核对使用，勿写入日志 |
| `policy PEER DEVICE_ID POLICY`、`revoke PEER` | 共享端从 `security` 和本机 `devices` 获取完整 64 位小写十六进制摘要。策略为 `ask`、`once`、`always`、`deny`，单次许可要求当前有待审批申请 |
| `pause`、`resume` | 暂停或恢复安全共享，不撤销系统绑定 |
| `unattended list`、`unattended on BUSID`、`unattended off RULE_ID` | 查看规则和候选、为唯一候选启用、按规则摘要关闭。写入成功返回 true，重新查看列表确认实际绑定 |
| `backup`、`restore` | 备份格式 1 仅含规则摘要和收藏开关。恢复从标准输入读最多 64 KiB，需本机设备可识别且收藏已存在。按键合并，覆盖相同收藏的启动、上线、断线恢复和中继开关。不会复制私钥、配对、授权和暂停状态。恢复规则可能重新触发共享，请先核对来源 |

HOST 为私网 IPv4。BUSID 由十进制总线号、短横线和点分接口号组成，长度少于 32 字节，例如 `7-2` 或 `1-2.3`。

| 退出码 | 含义 |
| --- | --- |
| 0 | 命令成功。`service status` 还需查看 `data.running` |
| 1 | 其他操作错误。遇到 `DRIVER_BUSY`、`TRANSFER_FAILED` 或 `DEVICE_GONE` 时先读回设备及端口，避免重复写入 |
| 2 | 参数错误 `INVALID_ARGUMENT` |
| 3 | 本机服务不可达 `SERVICE_UNAVAILABLE` 或版本不符 `VERSION_MISMATCH`。系统拒绝打开命名管道或 Unix 套接字也会返回 3，请先核对运行账户和服务状态 |
| 4 | 操作被明确拒绝 `PERMISSION_DENIED`、需配对 `PAIR_REQUIRED` 或需批准 `APPROVAL_REQUIRED` |

备份对象必须且只能包含以下三个字段。`restore` 也接受 `backup --json` 输出的 `data` 包装。

| 字段 | 类型及限制 |
| --- | --- |
| `format` | 整数，固定为 1 |
| `rules` | 字符串数组，最多 64 个规则摘要 |
| `favorites` | 对象，最多 256 个收藏。键为收藏摘要，值为依次表示启动接入、上线接入、断线恢复和允许中继的四个布尔值组成的数组 |

两类摘要均为 64 位小写十六进制字符串。空备份可用于验证格式，合并时保留已有规则和偏好。

```json
{"format":1,"rules":[],"favorites":{}}
```

```bash
lendusb service status --json
lendusb status --json
lendusb devices
lendusb ports
lendusb doctor
umask 077
lendusb backup > preferences.json
lendusb restore < preferences.json
```

## Windows 服务

在默认目录安装并确认两端驱动角色可用。退出托盘后打开管理员 PowerShell。自定义路径仍可用桌面模式，系统服务仅支持默认 Program Files 安装目录。服务模式下请以管理员身份打开桌面和 CLI。

```powershell
Set-Location "$env:ProgramFiles\LendUSB"
.\lendusb.exe service install
.\lendusb.exe service status --json
.\lendusb.exe security
```

服务使用单独的 SYSTEM 身份，首次启用需要重新配对和按设备授权。原桌面身份保留。升级或卸载前，先释放设备并执行 `.\lendusb.exe service remove`，再执行安装程序。升级后重新启用服务即可读取原服务身份。

## Ubuntu Server、Debian 和 NAS

首轮目标为 Ubuntu 24.04 amd64，要求 glibc 2.39 或更新版本、systemd、Python 3.10 或更新版本，以及匹配内核的 USB/IP 模块。其他 Debian 系、NAS 厂商内核和 arm64 需要单独验证。缺少模块或不允许 systemd 时不能直接使用本方案。桌面包和无桌面包二选一。无桌面包内置相同的 USB/IP 工具及宿主驱动代理。

以需要共享的普通用户登录，确认没有运行中的 LendUSB。以下示例使用 [1.0.0-rc.1 安装包](../integration/linux-setup.md)，只配置共享端。配置角色和开机服务需要管理员权限。

```bash
sudo apt install ./lendusb-server_1.0.0~rc.1-2_amd64.deb
sudo env PKEXEC_UID="$(id -u)" /usr/lib/portbridge/configure share
sudo systemctl enable --now "lendusb@$(id -u).service"
lendusb service status --json
lendusb doctor
```

已安装桌面包并配置角色时，直接使用普通用户执行 `lendusb service install`，由系统授权。没有图形授权代理时使用上面的 `sudo systemctl` 命令。仅 Linux 接入端把 `share` 换成 `connect`，双角色用 `both`。角色只授予指定 UID，需使用未加密锁定且可在登录前访问的主目录。另一台电脑申请配对后，主机执行 `lendusb pair open 对端私网IP`，接入端执行 `lendusb pair accept 主机私网IP` 并输入短期码。随后在主机选择设备并授权。

```bash
lendusb devices
lendusb share 7-2
lendusb unattended list
lendusb unattended on 7-2
lendusb security
```

请将示例地址和 BUSID 替换为共享主机的私网地址及设备编号。批准指定电脑和设备后，在接入端执行 `lendusb connect 192.168.88.21 7-2`，通过 `lendusb ports` 核对真实端口号。先在接入端断开，再到主机执行 `lendusb unshare 7-2`。卸载前执行 `sudo systemctl disable --now "lendusb@$(id -u).service"`，再卸载 `lendusb-server`。个人身份目录保留。

### 可选的 Linux Compose 实例

先在宿主机安装无桌面包，配置共享或双角色。停用同一用户的 systemd 实例和桌面。使用 [Compose 配置](../../packaging/linux/compose.yaml) 运行。容器使用宿主网络、非 root UID 和只读驱动套接字。它能以该账户身份管理共享，需信任镜像与管理该容器的人员。宿主机升级程序或重建套接字后重新创建容器。

```bash
export LENDUSB_UID="$(id -u)" LENDUSB_GID="$(id -g)"
export LENDUSB_STATE="$HOME/.portbridge"
install -d -m 700 "$LENDUSB_STATE"
docker compose -f packaging/linux/compose.yaml up -d
docker compose -f packaging/linux/compose.yaml exec agent lendusb status --json
docker compose -f packaging/linux/compose.yaml down
```

容器启动依赖宿主机已创建的角色文件和两个驱动套接字。未验证的 NAS 重启场景优先使用 systemd。无需映射整条 USB 总线，不要求特权容器。验收范围见[0.9 测试记录](../verification/desktop-0.9.md)。
