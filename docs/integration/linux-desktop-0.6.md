---
title: LendUSB 0.6 Ubuntu 桌面联调
tags: [LendUSB, Linux, USB-IP, Ubuntu, Windows]
project: LendUSB
category: integration
created: 2026-12-25
updated: 2026-12-25
source_repo: USB-IP
---

# LendUSB 0.6 Ubuntu 桌面联调

## 安装和首次连接

首测目标是两台独立的局域网电脑，至少一台使用 Ubuntu 24.04 桌面版。当前本地包适用于 amd64 / arm64、glibc 2.39 及以上。需要 systemd、图形会话、polkit 授权代理、可用的 AppIndicator 以及与运行内核匹配的 USB/IP 模块。安装依赖可能需要联网。Windows 端使用同版本的 [Windows 安装包与端口隔离](windows-secure-install.md)。

推荐使用[内置 USB/IP 工具的单文件安装器](linux-setup.md)（arm64 架构对应 `LendUSB-Setup-0.6.0-2-arm64.run`）。先释放设备并退出旧版托盘。在存放安装文件的目录用普通账号运行以下命令。开发环境可从仓库的 `build/linux/` 进入该目录。

```bash
python3 -I ./LendUSB-Setup-0.6.0-2-amd64.run --role both
```

1. 在桌面应用菜单中打开 LendUSB（内部命令兼容保留 `portbridge`），用普通账号进入诊断检查是否已就绪。如果直接安装了 DEB（`lendusb_0.6.0-2_amd64.deb` / `lendusb_0.6.0-2_arm64.deb`），需要手动选择共享、接入或两种角色，核对变更后通过系统授权。首次配置只授权这一个本机账号。切换角色前先断开接入并停止共享。
2. 在共享端选择一块闲置的 USB 串口开发板，关闭占用它的串口工具，点击共享。首轮避开系统盘、正在写入的存储介质、唯一的键鼠或联网所需的 USB 网卡。不要同时运行对外监听 TCP 3240 的 usbipd。
3. 接入端选择发现的电脑或输入对方的私网 IPv4。核对目标后配对，查找设备时无需批准。选择具体设备并接入，首次测试用「仅本次」。验证设备可用后再按需设置长期授权。
4. 检查接入端口和系统设备。Linux 从 0 号虚拟端口起算。串口可通过既有调试工具读取 115200 8N1 启动日志。串口能打开与固件支持回显是两项独立结果。
5. 完成后在接入端断开，在共享端停止共享，确认本地驱动恢复。主动断开不应触发自动恢复。托盘退出后才关闭常驻会话。

## 组件与边界

```mermaid
sequenceDiagram
    participant D as "普通用户桌面与 Agent"
    participant P as "系统授权与角色配置"
    participant C as "本机驱动服务"
    participant H as "对端加密 Agent"
    participant I as "隔离的导入服务"
    D->>P: 用户确认最终角色
    P->>C: 配置模块与 Unix 套接字
    D->>H: TCP 43241 配对、枚举及按设备申请
    H-->>D: 已核准使用
    D->>C: 提交一次本地接入
    C->>D: 环回 IMPORT
    D->>H: 验证请求后通知就绪
    H->>I: 重建目标设备的 IMPORT
    I-->>H: 私有网络内的原生 USB/IP 响应
    H-->>D: 身份复核后的加密响应
    D-->>C: 交由 vhci-hcd 枚举
```

- 发现使用 UDP 43240，安全连接使用 TCP 43241。只在可信局域网内允许必要的来源。该包不修改系统防火墙，不对外发布原生 TCP 3240。发现信息不等同于身份确认。
- 配置角色使用固定入口 `/usr/lib/portbridge/configure`。配置写入 `/etc/portbridge/roles` 和 `/etc/modules-load.d/portbridge.conf`，由 systemd 启动本机套接字。角色授权意味着该 Linux 用户的本地程序可请求相应驱动操作，不应在不受信任的共享账户中启用。
- 共享使用 `usbip-host`，每次导入启动独立网络命名空间和私有 usbipd。无法确认隔离时拒绝导入。接入使用 `vhci-hcd`，原生工具只连接本机临时代理。代理核对发起者身份，端口记录和驱动归属不一致时拒绝断开。
- 用户凭据位于 `~/.portbridge`，目录权限 0700，敏感文件 0600。密钥和密文都受本机账号权限保护，同一账号被接管时不具备独立硬件密钥保护。卸载保留用户数据。
- 旧 Linux 端需升级。USB 集线器和重复导入的虚拟设备不作为共享候选。摄像头、音频、蓝牙及复合设备的兼容性需要逐型号验证。macOS 使用[用户态 SDK](../sdk/desktop-usb-0.6.md)。

## 只读排查与卸载

```bash
uname -r
modinfo usbip_host
modinfo vhci_hcd
systemctl status portbridge-driver.socket portbridge-import.socket
ss -lnt '( sport = :3240 or sport = :43241 )'
ls -ld /sys/bus/usb/drivers/usbip-host /sys/devices/platform/vhci_hcd.0
ls -l /dev/ttyACM* /dev/ttyUSB*
```

仅接入角色无需 import 套接字。若模块缺失，先按发行版补齐对应内核模块并重启进入正确内核。自 0.6.0-1 起（含当前 `0.6.0-2`）的用户态工具位于 `/usr/lib/portbridge/tools/`，单纯检查 PATH 不能证明内核可用。若使用 WSL 镜像网络，Windows 运行中的旧版本可能已占用同一个 43241 端口。两端应优先使用独立电脑。

卸载前手动释放所有设备，关闭登录启动并退出托盘，然后执行 `sudo apt remove portbridge`（内部 DEB 包名兼容保留 `portbridge`）。卸载只停用本应用的系统单元并删除系统角色和模块加载配置，不主动卸载共享内核模块，不解绑其他程序管理的设备。
