---
title: LendUSB 0.8 桌面设备自动接入与诊断
tags: [LendUSB, USB-IP, IPC, 自动接入]
project: LendUSB
category: api
created: 2026-12-26
updated: 2026-12-26
source_repo: USB-IP
---

# 0.8 桌面设备自动接入与诊断

本版扩展[设备中心](desktop-0.5.md)和[自建中继](desktop-0.7.md)，沿用桌面 IPC v1。本机主窗口通过 `agent_control_call` 操作当前用户的 Agent。自动接入仅在桌面应用运行时有效。后台系统服务和跨公网 P2P 不在本版范围。

## 接口约定

以下字段均必填，不接受额外字段。`key` 必须是已收藏设备的 64 位小写十六进制键，不能替换成 IP、端口或设备名。

| 命令 | payload | 成功结果 |
| --- | --- | --- |
| FAVORITE_AUTOMATION | `{key:string,onStartup:boolean,onOnline:boolean,autoRecover:boolean,allowRelay:boolean}` | 返回完整 DeviceCenter。分别控制应用启动、设备上线、异常断线恢复和允许中继。新增触发开关默认关闭。 |
| CANCEL_AUTOMATION | `{key:string}` | 返回完整 DeviceCenter。停止当前自动尝试，保留收藏和偏好，不断开已连接设备。 |
| RELAY_TEST | `{}` | `{latencyMs:number}`，用已配置的服务器与密钥进行独立认证，返回建连及握手耗时（毫秒），不生成邀请。 |
| CHECK_UPDATE | `{}` | 桌面壳只读检查系统下载目录，返回 `null` 或 `{version:string,filename:string,verified:boolean,notes:string}`。不接受路径，不执行安装包。 |

`DEVICE_CENTER.favorites[]` 增加下列字段。旧版缺字段时隐藏自动接入选项，保留手动接入。已有 `state`、`autoEligible`、`autoRecover` 和 `sessions` 保持兼容。

| 字段 | 类型与含义 |
| --- | --- |
| onStartup、onOnline、allowRelay | boolean。仅限局域网时 allowRelay 为 false。保存偏好本身不发起接入。 |
| automation | `off` 未开启、`watching` 等待上线、`checking` 核对、`waiting` 等待重试、`connected` 已连接、`stopped` 本轮停止、`manual` 需手动处理 |
| reason | string，用户可读的中文原因，正常时为空 |
| retryInMs | number 或 null，下一轮只读检查前的剩余毫秒 |

## 使用与边界

```mermaid
flowchart TD
    A["启动或检测到设备上线"] --> B{"用户已开启对应选项，型号受支持？"}
    B -->|否| C["保留手动操作"]
    B -->|是| D["按路径偏好核验原证书、摘要、接口和型号"]
    D -->|暂不可用| E["显示原因与取消入口"]
    E -->|定时复查| B
    D -->|身份不符| C
    D -->|一致| F{"共享端仍允许该电脑始终访问此设备？"}
    F -->|否| C
    F -->|是| G["独占租约、单次导入、回读端口"]
```

自动连接须为双方均支持的已授权设备，不能通过自动操作申请批准。用户主动断开或取消后停止本轮，撤销配对会移除收藏。已连接设备的断网恢复仍受原有恢复资格约束。手动接入保留确认和风险提示。批量操作逐项复用手动流程。

从主窗口读取设备中心并停止某个待重试的收藏，示例不会触发设备接入。

```ts
import { invoke } from "@tauri-apps/api/core";

/** 只对快照中正在等待的第一台设备取消本轮尝试。 */
const center = await invoke<{ favorites: {key: string, automation?: string}[] }>(
  "agent_control_call", {command: "DEVICE_CENTER", payload: {}}
);
const item = center.favorites.find(device => device.automation === "waiting");
if (item) {
  await invoke("agent_control_call", {command: "CANCEL_AUTOMATION", payload: {key: item.key}});
}
```

非法字段返回 INVALID_ARGUMENT，收藏失效返回 DEVICE_GONE，不支持的设备返回 UNSUPPORTED，缺少配对或设备许可返回 PAIR_REQUIRED 或 PERMISSION_DENIED，操作冲突返回 DRIVER_BUSY。中继未配置返回 SECURITY_UNAVAILABLE，无法连接返回 TRANSPORT_UNAVAILABLE。自动化遇到身份、授权或驱动错误时保留手动处理入口。

## 触发条件和兼容性

- **应用启动**。只在常驻桌面 Agent 启动后读取收藏。单独开启时，首次定位失败后最多再检查三次，间隔分别为 15、30、45 秒。保存设置不会立即导入已经在线的设备。
- **设备上线**。记录第一次探测的结果。只有观察到不可用、未共享或占用后，设备再次可用才发起接入。单个收藏的后台检查间隔至少 5 秒。多台设备按到期顺序检查。前台列表刷新和后台连接是独立操作。
- **意外断线**。只有当前会话被判定为网络中断才尝试恢复。接入端从检测到中断起在 0、15、45、90 秒安排只读检查，超过 120 秒停止。共享端的恢复资格只在内存中保存 180 秒，一次有效。共享端进程重启后原资格失效，如需重新接入请手动操作或使用下次启动接入。
- **授权与路径**。双方更新到 0.8.0 后才支持新的自动接入请求。共享端按证书和原生设备标识校验「始终允许」。没有独立标识、同型号有多台、接口或设备摘要已变化时，请手动选择。Linux 的设备摘要包含设备号，拔插后编号变化会要求重新核对。旧端继续走手动接入流程。只允许局域网时，自动定位和接入都禁止通过中继回退。
- **停止与重试**。关闭开关、主动断开、撤销信任或取消会使本轮资格失效。驱动操作一旦发出，按真实端口回读决定结果，不重放导入或 USB 写入。取消不撤销已成功建立的连接。需要立即释放时，使用「断开」。

## 中继与更新

在「安全管理」中测试已配置的中继。一次测试使用独立的短时登记，最长等待 5 秒。耗时包含连接与认证，和会话的 TCP 往返时间、USB 请求 P95 分开显示。部署和升级参阅[中继指南](desktop-0.7.md)。

在「关于」中选择「检查本地更新」。Windows x64 检查 `LendUSB-Setup-<版本>-x64.exe` 或 `LendUSB-Setup-<版本>-x64-Offline.exe`，Linux 检查 `LendUSB-Setup-<版本>-2-amd64.run` 或对应的 `arm64.run`。只检查系统下载目录第一层的普通文件，大小上限 1 GiB。只提示比当前版本高的三段数字版本。同版本优先标准版。

将安装包、同名追加 `.sha256` 的校验文件和可选的 `.notes.txt` 一并放在下载目录。两个附属文件均限 8 KiB。校验文件只含十六进制 SHA-256 与完整文件名，空白分隔。说明使用 UTF-8 纯文本。缺少校验文件、文件名不符或摘要不符时，`verified` 为 `false`。摘要匹配只能说明文件内容和清单一致，请从可信来源获取安装包和清单。应用不会联网下载、提权或执行安装包。
