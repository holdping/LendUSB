<#
  只读检查 Windows 安装包。验证脚本只接受预检退出码与专用标记，
  并在每次运行前后比对关键文件和服务，绝不主动启动驱动安装命令。
#>
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$build = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\build\windows'))
$setup = Join-Path $build 'PortBridge-Setup-x64.exe'
if (-not (Test-Path -LiteralPath $setup -PathType Leaf)) { throw "Missing installer: $setup" }
<# 先比对构建产物和旁置摘要，防止意外运行已损坏或拿错的可执行文件。 #>
$expectedDigest = ((Get-Content -LiteralPath "$setup.sha256" -Raw) -split '\s+')[0]
if ($expectedDigest -ne (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash) { throw 'Installer digest mismatch' }

<#
  采样安装文件和服务登记。连接、设备描述和 USB 序列号都不写入日志。
#>
function Get-InstallSnapshot {
    $programs = if ($env:ProgramW6432) { $env:ProgramW6432 } else { $env:ProgramFiles }
    foreach ($file in 'PortBridge\portbridge.exe','usbipd-win\usbipd.exe','USBip\usbip.exe') {
        $path = Join-Path $programs $file
        if (Test-Path -LiteralPath $path) { (Get-FileHash -LiteralPath $path).Hash } else { 'absent' }
    }
    foreach ($name in 'usbipd','usbipd-win','usbip2_ude','usbip2_filter') {
        Test-Path -LiteralPath "HKLM:\SYSTEM\CurrentControlSet\Services\$name"
    }
}

<#
  /CHECKONLY=1 要求在 PrepareToInstall 主动中止，因此预期为 7。
  只认可本次唯一日志中包含的全部哈希、决策测试和选择结果，普通失败不得通过。
#>
function Test-InstallerChoice([string]$Tasks, [string]$Expected) {
    $log = Join-Path $build ('check-' + [guid]::NewGuid().ToString('N') + '.log')
    $argsList = @('/CHECKONLY=1','/VERYSILENT','/SP-','/SUPPRESSMSGBOXES','/NORESTART',('/LOG="' + $log + '"'))
    if ($Tasks) { $argsList += '/TASKS="' + $Tasks + '"' }
    $p = Start-Process -FilePath $setup -ArgumentList $argsList -WindowStyle Hidden -PassThru -Wait
    if ($p.ExitCode -ne 7) { throw "Expected preflight abort 7, got $($p.ExitCode). See $log" }
    $content = Get-Content -LiteralPath $log -Raw -Encoding UTF8
    foreach ($needle in @('PB:HASH:host','PB:HASH:client','PB:HASH:webview','PB:HASH:app',
                          'PB:PATH:OK', 'PB:DECISIONS:OK', 'PB:RECOVERY:OK', 'PB:PLAN:', "PB:CHECK:OK:$Expected")) {
        if (-not $content.Contains($needle)) { throw "Missing $needle in $log" }
    }
    if ($content.Contains('PB:EXEC:')) { throw 'Read-only preflight tried to launch an installer' }
    Write-Output ([regex]::Match($content, 'PB:PLAN:[^\r\n]*').Value)
    Write-Output "PASS $Expected, verified embedded files and decisions"
    Remove-Item -LiteralPath $log
}

$before = Get-InstallSnapshot
try {
    <# 全新安装默认双选，曾经安装过的机器允许沿用上一次的选择。 #>
    $reg = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine','Registry64')
    try {
        $previous = $reg.OpenSubKey('SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{4C503438-9D12-42F3-9BCE-BCFF377AA91D}_is1')
        if ($null -eq $previous) { Test-InstallerChoice '' '11' } else { $previous.Dispose() }
    } finally { $reg.Dispose() }
    Test-InstallerChoice 'share,connect' '11'
    Test-InstallerChoice 'share' '10'
    Test-InstallerChoice 'connect' '01'
    Test-InstallerChoice '!share,!connect' '00'
} finally {
    $after = Get-InstallSnapshot
    if (($before -join ',') -ne ($after -join ',')) { throw 'Machine state changed during verification' }
}
Write-Output 'PASS no application or driver change'
