---
title: Windows x64 在线标准版与离线完整版
tags: [USB, Windows, installer, LendUSB]
project: LendUSB
category: integration
created: 2026-12-24
updated: 2026-12-26
source_repo: USB-IP
---

# 安装 LendUSB 和 USB 驱动

本页适用于 [1.0.0-rc.1 候选包](../verification/desktop-1.0.md)。当前 Windows 安装器未使用正式证书，请使用可信的本机构建。原厂驱动的签名不能证明外层安装器的来源。

## 升级或卸载前

1. 先在接入端停止读写并断开设备，再在共享端停止共享。右键托盘图标选择「退出 LendUSB」。
2. 若曾注册后台服务，请在原安装目录打开管理员 PowerShell，执行 `.\lendusb.exe service remove`。安装器会阻止在服务仍登记时覆盖或卸载程序。移除登记会保留服务身份库。
3. 升级完成后如需继续开机运行，在默认安装目录执行 `.\lendusb.exe service install`，再运行 `.\lendusb.exe service status --json` 查看 `data.running`。首次从桌面模式切换到服务模式需要重新配对。

## 安装包选择

在两台 Windows x64 电脑上分别以管理员身份运行安装包。请提前保存工作并关闭串口监视器和烧录工具，安装虚拟 USB 驱动可能导致 USB 设备短暂断开。向导会先显示缺失组件的校验和安装进度，再显示应用文件的复制进度。

| 版本 | 文件 | 缺少组件时的行为 |
| --- | --- | --- |
| 在线标准版 | `LendUSB-Setup-1.0.0-rc.1-x64.exe` 或同内容的 `LendUSB-Setup-x64.exe` | 通过 HTTPS 从原厂获取选中的驱动安装程序，WebView2 使用微软联网引导程序 |
| 离线完整版 | `LendUSB-Setup-1.0.0-rc.1-x64-Offline.exe` | 从 EXE 内取出所需原厂安装程序，WebView2 使用 Evergreen x64 独立安装程序，校验失败即停止 |

离线完整版仅供本地验收，候选版本不能通过商发检查。安装时无需读取旁置 ZIP。构建时会同时生成 `LendUSB-1.0.0-rc.1-x64-Offline-Sources.zip`。正式分发需要配套交付对应版本的源码并通过[商发检查](../verification/licenses.md)。两版共用升级身份、角色选择和卸载记录。

## 选择安装位置

桌面模式可以自选目录。需要使用 [Windows 后台服务](../api/desktop-0.9.md#windows-服务)时，请使用默认的 `Program Files\LendUSB` 目录。可执行文件分别是桌面入口 `portbridge.exe` 和命令行工具 `lendusb.exe`。

1. 首次安装默认使用 `C:\Program Files\LendUSB`，升级沿用已有路径和 `AppId`。在“选择安装位置”页面点击“浏览”，也可以直接输入完整的本机文件夹路径，例如 `D:\应用程序\USB 工具\LendUSB`。支持中文和空格，不接受盘符根目录、网络驱动器或 UNC 共享路径。
2. 点击“下一步”选择这台电脑的用途。如果要修改目录，点“上一步”。桌面和开始菜单快捷方式会指向所选文件夹下的 `portbridge.exe`（兼容保留原可执行文件名）。随包许可证（`LendUSB-MIT.txt`、`NOTICES.txt`）也保存在该文件夹中。
3. 升级时向导会[优先使用上次安装位置](https://jrsoftware.org/inno-setup/documentation/topic_setup_usepreviousappdir.htm)。建议沿用原目录。更换目录不会自动清理旧目录，USB 驱动、WebView2 和既有 USBip 程序仍使用各自的位置。

## 选择功能

| 这台电脑的用途 | 勾选项 | 按需获取的原厂组件 |
| --- | --- | --- |
| A 插着开发板 | 共享 | [usbipd-win 5.3.0](https://github.com/dorssel/usbipd-win/releases/tag/v5.3.0) 的服务和驱动 |
| B 使用远程串口 | 接入 | [usbip-win2 0.9.8.1](https://github.com/vadimgrn/usbip-win2/releases/tag/v.0.9.8.1) 的命令行工具、虚拟 USB 驱动和配套运行库 |
| 交替承担两种角色 | 两项都选，首次安装默认值 | 以上两套组件 |
| 仅更新桌面程序 | 两项都不选 | 保留已有系统组件 |

确认角色后按向导提示继续。如果提示重启，保存工作并手动重启 Windows。安装器会创建桌面和开始菜单快捷方式。启动 LendUSB，打开“运行状态”，然后按[双机快速开始](../ui/quickstart-flow.md)连接。

> [!warning] 共享范围和系统变更
> 勾选共享时会先阻止外部 TCP 3240 直连，专用和域网络通过 TCP 43241 使用配对与加密通道。原厂 MSI 和旧绑定仍保留。此变化可能中断 WSL 和旧版原生客户端。请先停止使用旧连接，两台 Windows 都要升级。卸载时保留阻断规则，详情见[安全安装与验收](windows-secure-install.md)。
>
> 两版都在执行安装命令前校验 SHA-256。接入端原厂安装器包含微软 VC++ 运行库。用标准版断网部署时，需预装所选角色组件和机器级 [WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)。离线版不依赖 LendUSB 下载，也不承诺阻止系统证书查询、微软诊断或后续更新。请勿将构建缓存打包分发。仅支持原生 x64，Windows 版本门槛为 10.0.18362，具体设备兼容性仍取决于系统和驱动。

## 安装检查与恢复

```mermaid
flowchart TD
    A["启动安装程序并确认管理员权限"] --> P["确认或更改应用安装目录"]
    P --> B["选择共享、接入或两者"]
    B --> C["核对内嵌文件摘要和系统登记"]
    C --> D{"所选工具与服务是否完整"}
    D -->|已有| E["保留现有安装"]
    D -->|均未安装| F["下载或从包内提取缺少的组件，校验摘要后安装"]
    D -->|存在残留| G["停止并提示修复或取消该选项"]
    E --> H["安装桌面应用和快捷方式"]
    F --> I{"返回码和注册状态通过"}
    I -->|是| H
    I -->|否| G
    H --> J["按提示手动重启并检查运行状态"]
```

- **已有安装** 0.1.1 起，接入端优先使用 USBip 的机器级 `InstallLocation`，再检查默认路径。比如安装在 `D:\ExampleApps\USBip\` 时，只要 `usbip.exe` 和 `usbip2_ude` 登记均存在，就会保留原安装。共享端仍检查默认位置和 `usbipd` 登记。检测不到程序或驱动时会分别提示。登记不能证明驱动已运行。
- **旧版误报** 0.1.0 提示“已有 usbip-win2 安装记录，但缺少默认路径下的程序或驱动”时，请退出旧安装器，使用 0.1.1 或更新版本。无需移动文件或修改 PATH。若已装好所需组件，也可以直接运行新版桌面程序。详见[自定义目录排查](../troubleshooting/windows-usbip-custom-directory.md)。
- **安装失败** 按失败组件名称和返回码定位。系统组件独立安装，已经成功的部分会保留。请先检查 Windows 设备管理器、签名、已有版本和权限。不要开启测试签名或禁用安全启动。如果 A 报 `EUsbHubFilter` 冲突，先处理过滤驱动兼容性，安装器不会强制重绑。
- **卸载** 先在 B 断开，再在 A 停止共享。卸载 LendUSB 只移除应用和快捷方式。需要彻底移除时，在确认无其他依赖后通过 Windows 单独卸载 USBip 和 usbipd-win，按系统提示重启。WebView2 和 VC++ 运行库可能仍由其他程序使用。

## 构建和只读验证

在 Windows x64 上准备 [Tauri 开发工具和前端依赖](../../apps/portbridge-web/README.md)。在仓库根目录执行以下 PowerShell 命令。

```powershell
powershell.exe -NoProfile -File packaging/windows/Build.ps1
powershell.exe -NoProfile -File packaging/windows/Verify.ps1
powershell.exe -NoProfile -File packaging/windows/Build.ps1 -Edition Offline -UseExistingApp
powershell.exe -NoProfile -File packaging/windows/Verify.ps1 -Edition Offline
```

| 入口 | 参数和预期结果 |
| --- | --- |
| `Build.ps1` | `-Edition Online` 为默认值，在 `build/windows/` 输出固定名和版本名两份 EXE。`-Edition Offline` 在 `build/windows/offline-candidate/` 输出带版本的离线 EXE、配套源码 ZIP、两份 `.sha256` 和声明。成功返回 0，校验或构建失败时返回非零。 |
| `Build.ps1 -UseExistingApp -Offline` | 前者复用已构建的同版本 x64 桌面程序和 CLI，后者禁止下载打包材料。缓存齐全后加 `-Edition Offline` 即可离线重打完整版。单独使用 `-Offline` 仍生成标准版。 |
| `Verify.ps1` | 在管理员 PowerShell 中运行，默认 `-Edition Online`。`-Edition Offline` 还会核对内嵌文件、声明和源码 ZIP，需要保留本次构建缓存。核对外层摘要并执行四种选择的只读预检。未安装过 LendUSB（或旧版 PortBridge）时额外验证首次启动默认双选。全部通过返回 0，失败时保留诊断日志。检查文件、服务登记、哈希和选择逻辑，不验证真实驱动加载。 |
| `LendUSB-Setup-x64.exe /CHECKONLY=1 /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG="check.log"` | 仅解包校验并输出计划。`/TASKS="share,connect"` 可选择组件。检查在写入之前主动停止，预期为 [Inno Setup 返回码 7](https://jrsoftware.org/ishelp/topic_setupexitcodes.htm)，还必须有 `PB:CHECK:OK` 日志且无 `PB:EXEC:` 或 `PB:DOWNLOAD:`。外层静默模式只用于检查。 |

`PB:PLAN` 的 `reuse` 表示复用，`install` 表示待安装，`repair` 表示需先修复，`off` 表示未选。`PB:PATH:OK` 表示路径回归样本通过。请用 `PB:PLAN` 判断当前电脑实际探测结果。内层成功返回码只接受 0 和 3010。后者表示需要重启。驱动程序安装结束后再次检查程序和服务登记。

只读自检的 `PB:PROGRESS:OK` 覆盖仅校验、安装一项、两项和三项依赖时的步骤数。`PB:INSTANCE:OK` 核对运行事件存在与释放后的判断。交互安装会检查当前 Windows 会话的托盘实例，提示退出后再试。更新 0.2.0 或更早的版本时，请先关闭旧程序。验收真实进度显示还需要在测试电脑上交互安装。

目录回归会在只读模式下传入带中文和空格的本机目录，核对向导实际经过的选择页与最终应用目录一致，并检查目标目录没有被创建。测试日志中的 `PB:DIR:SELECTED`、`PB:DIR:RESOLVED` 只在预检中记录。对外分享日志前请隐去本地路径。

### 发布材料

[通用清单](../../packaging/windows/packages.json)和[离线清单](../../packaging/windows/offline.json)锁定来源、SHA-256 和可执行文件签名主体。构建依赖 Python 3.11+ 与便携 Inno Setup 7.1.1。首次构建会下载所需材料，离线版额外材料保存在 `build/windows/cache/full/`。更换原厂版本时，复核归档和声明，再更新[离线检查](../../ci/windows_offline.py)的清单指纹。

标准版预检记录 `PB:EXTERNAL:`。离线版即使在本机已安装全部组件，也会从 EXE 提取全部三个原厂文件，记录 `PB:HASH:` 和 `PB:EMBEDDED:`。两版均核对内嵌声明。`Verify.ps1 -Edition Offline -ForDistribution -EvidenceFile <路径>` 另查商发记录，参数见[许可证与源码交付检查](../verification/licenses.md)。

本地联调包的外层安装器未签名。原厂安装程序的 Authenticode 签名和外层程序签名是两项独立的检查。旁置摘要用于检测损坏，无法独立确认来源。对外发布前应复查再分发条件、签署最终安装器、重新生成摘要并执行验证。
