---
title: LendUSB 1.0 更新校验与签名
tags: [LendUSB, IPC, 更新, 发布]
project: LendUSB
category: api
created: 2026-12-26
updated: 2026-12-26
source_repo: USB-IP
---

# LendUSB 1.0 更新校验与签名

主窗口继续使用 `CHECK_UPDATE {}`，只读系统下载目录，不联网或启动安装器。无较新正式版时返回 null。当前版本为 `1.0.0-rc.1` 时，正式版 `1.0.0` 也算更新，自动发现只接受数字正式版文件名。局域网发现包仍只携带三个数值分段。

返回 `{filename:string,version:string,verified:boolean,notes:string,signature:string}`。`verified` 只表示同名 SHA-256 清单匹配。新增的 `signature` 有四种取值。只有 `verified=true` 且 `signature="valid"` 时才能显示「发布签名已验证」并展示更新说明。

| 值 | 含义 |
| --- | --- |
| `valid` | 发布公钥验证通过，文件名、包和说明均匹配 |
| `invalid` | 签名格式、内容或完整性校验失败，勿安装 |
| `missing` | 找不到签名。旧端缺少该字段时也按未验证处理 |
| `unconfigured` | 当前构建未配置发布公钥，无法确认发布者 |

## 文件与信任边界

```mermaid
flowchart TD
    A["主窗口检查本地更新"] --> B{"有本平台更新的正式版？"}
    B -->|否| C["返回 null"]
    B -->|是| D["核对文件名、安装包和同名摘要"]
    D --> E{"摘要匹配且发布签名有效？"}
    E -->|否| F["标明未验证原因并隐藏说明"]
    E -->|是| G["显示已验证状态和纯文本说明"]
```

- 只有主窗口可请求。传入路径等额外参数会收到 `INVALID_ARGUMENT`，读取失败返回 `TRANSFER_FAILED`，权限不足返回 `PERMISSION_DENIED`。缺少下载目录按无可用更新处理。
- 识别 Windows x64 的 `LendUSB-Setup-X.Y.Z-x64.exe` 和 `LendUSB-Setup-X.Y.Z-x64-Offline.exe`、Linux 的 `LendUSB-Setup-X.Y.Z-2-amd64.run` 及对应 arm64 文件。同版本优先 Windows 标准包。DEB 由包管理器处理。界面不把 RC 文件当成正式更新。
- 主文件上限 1 GiB。完整文件名后附加 `.sha256`、`.notes.txt` 和 `.sig`，分别存放十六进制 SHA-256 与文件名、UTF-8 说明、64 字节二进制 Ed25519 签名。前两个旁置文件各自上限 8192 字节。缺签名、旧版仅有摘要、配置为空时都不能确认发布者。
- 以 LF 拼接五行，依次为固定字符串 `LendUSB-Update-v1`、完整文件名、安装包 SHA-256、说明原始字节的 SHA-256、空行。两个摘要均为 64 位小写十六进制。签名输入为 UTF-8 字节，末尾恰有一个 LF。修改文件名、安装包、说明或说明中的换行均需重新签名。
- `LENDUSB_UPDATE_PUBLIC_KEY` 为构建时提供的 32 字节公钥，编码为 64 位十六进制字符串。可用 `lendusb update-key --json` 只读查询已编译的 CLI，返回 `{"ok":true,"data":null}` 表示没有内置公钥。程序运行时设置环境变量不会改变已编译的信任根。桌面和 CLI 必须从同一配置构建。
- 本轮未配置正式公钥。要让后续程序识别正式签名，需要先通过可信渠道交付内置正式公钥的新构建。检查结果仅针对本次读取的文件。程序不会自动安装，也不会将下载目录中的公钥加入信任。

## 本地签名演练

构建工具需要 Python 3.11 和 `cryptography`。在仓库根目录运行，输入为本版本的两个 Windows 安装包和同架构的三个 Linux 包。输出目录必须尚不存在。复核已有结果时只运行最后一条命令。

```bash
python -m pip install --only-binary=:all: "cryptography>=44,<50"
python -B -m ci.release rehearse --output build/release/1.0.0-rc.1
python -B -m ci.release check-rehearsal --output build/release/1.0.0-rc.1
```

`--arch` 默认为 `amd64`，也可选 `arm64`。演练只在内存生成一次性签名私钥，生成的 `.test.sig` 与 `rehearsal.json` 放在单独的目录中。重新检查会逐包读取内容、摘要和说明。测试报告带有测试公钥，仅用于重现演练，不能证明正式发布身份。

## 正式验签入口

Windows 使用独立的 Authenticode 证书核对程序和安装包。先签署桌面程序与 CLI，再封装、签署最终安装器并重新生成摘要。使用可信渠道提供的证书 SHA-256 指纹，在 PowerShell 中调用以下只读检查。脚本使用 [Microsoft SignTool](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool) 核验证书链和时间戳，不安装证书。

```powershell
$files = @(
    "apps/portbridge-web/src-tauri/target/release/portbridge.exe"
    "apps/portbridge-web/src-tauri/target/release/lendusb.exe"
    "build/windows/LendUSB-Setup-1.0.0-x64.exe"
)
.\packaging\windows\Verify-Publisher.ps1 -Path $files -CertificateSha256 $env:LENDUSB_CERT_SHA256
```

更新文件的 Ed25519 签名和 Windows 系统代码签名分别验证。最终文件确定后由发布方签署更新材料。为校验进程单独设置可信的 `LENDUSB_UPDATE_PUBLIC_KEY` 后执行以下命令。验签工具只读取该环境提供的公钥，不会自动采用测试报告中的公钥。

```bash
python -B -m ci.release verify build/windows/LendUSB-Setup-1.0.0-x64.exe
```

工具成功退出 0，文件、摘要、公钥或签名校验失败退出 1，用法错误退出 2。离线完整版还须满足[单独的分发检查](../verification/licenses.md)。本轮候选包没有经过正式签发，具体结果见[验收记录](../verification/desktop-1.0.md)。
