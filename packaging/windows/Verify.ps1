<#
  只读检查 Windows 安装包。验证脚本只接受预检退出码与专用标记，
  并在每次运行前后比对关键文件和服务，绝不主动启动驱动安装命令。
#>
[CmdletBinding()]
param(
    [ValidateSet('Online','Offline')][string]$Edition = 'Online',
    [switch]$ForDistribution,
    [string]$EvidenceFile
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$build = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\build\windows'))
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$version = (Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'apps\portbridge-web\package.json') | ConvertFrom-Json).version
$full = $Edition -eq 'Offline'
$setup = Join-Path $build 'LendUSB-Setup-x64.exe'
<# 商发检查只适用于离线版，不能静默忽略或把两种验证模式混用。 #>
if ($ForDistribution) {
    if (-not $full) { throw 'Use -Edition Offline for the embedded driver distribution check.' }
    if (-not $EvidenceFile -or -not (Test-Path -LiteralPath $EvidenceFile -PathType Leaf)) {
        throw 'Offline distribution blocked: missing private approval record. Local acceptance only.'
    }
    $EvidenceFile = (Resolve-Path -LiteralPath $EvidenceFile).Path
} elseif ($EvidenceFile) { throw 'EvidenceFile requires -ForDistribution' }
$spec = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'packages.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($full) {
    $build = Join-Path $build 'offline-candidate'
    $setup = Join-Path $build "LendUSB-Setup-$version-x64-Offline.exe"
    $spec.webview = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'offline.json') -Raw -Encoding UTF8 | ConvertFrom-Json).runtime
}
if (-not (Test-Path -LiteralPath $setup -PathType Leaf)) { throw "Missing installer: $setup" }
<# 先比对构建产物和旁置摘要，防止意外运行已损坏或拿错的可执行文件。 #>
<# 说明和摘要必须与本次构建一起生成，防止升级提示误读旧版内容。 #>
$notes = Join-Path $root 'packaging\desktop-notes.txt'
if ((Get-FileHash -LiteralPath "$setup.notes.txt").Hash -ne (Get-FileHash -LiteralPath $notes).Hash) {
    throw 'Installer notes mismatch'
}
$expectedDigest = ((Get-Content -LiteralPath "$setup.sha256" -Raw) -split '\s+')[0]
if ($expectedDigest -ne (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash) { throw 'Installer digest mismatch' }
$noticeHash = (Get-FileHash -LiteralPath (Join-Path $build 'NOTICES.txt') -Algorithm SHA256).Hash
if (-not $full) {
    $release = Join-Path $build "LendUSB-Setup-$version-x64.exe"
    if ((Get-FileHash -LiteralPath "$release.notes.txt").Hash -ne (Get-FileHash -LiteralPath $notes).Hash -or
        (Get-FileHash -LiteralPath $release).Hash -ne $expectedDigest -or
        ((Get-Content -LiteralPath "$release.sha256" -Raw) -split '\s+')[0] -ne $expectedDigest) {
        throw 'Versioned online installer mismatch'
    }
}

<#
  采样安装文件和服务登记。连接、设备描述和 USB 序列号都不写入日志。
#>
function Get-InstallSnapshot {
    <# 检查模式不能创建或删除隔离及放行规则，同时检查现有规则的开关。 #>
    Get-NetFirewallRule -Name 'PortBridge.*' -PolicyStore PersistentStore |
        Sort-Object Name | ForEach-Object { "$($_.Name)/$($_.Enabled)/$($_.Action)" }
    $programs = if ($env:ProgramW6432) { $env:ProgramW6432 } else { $env:ProgramFiles }
    foreach ($file in 'PortBridge\portbridge.exe','LendUSB\portbridge.exe','usbipd-win\usbipd.exe','USBip\usbip.exe') {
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
function Test-InstallerChoice([string]$Tasks, [string]$Expected, [string]$Directory = '') {
    $log = Join-Path $build ('check-' + [guid]::NewGuid().ToString('N') + '.log')
    $argsList = @('/CHECKONLY=1','/VERYSILENT','/SP-','/SUPPRESSMSGBOXES','/NORESTART',('/LOG="' + $log + '"'))
    if ($Tasks) { $argsList += '/TASKS="' + $Tasks + '"' }
    if ($Directory) { $argsList += '/DIR="' + $Directory + '"' }
    $p = Start-Process -FilePath $setup -ArgumentList $argsList -WindowStyle Hidden -PassThru -Wait
    if ($p.ExitCode -ne 7) { throw "Expected preflight abort 7, got $($p.ExitCode). See $log" }
    $content = Get-Content -LiteralPath $log -Raw -Encoding UTF8
    <# 预检必须离线且无安装行为。逐一比对实际编译进安装器的原厂摘要。 #>
    foreach ($name in 'host','client','webview') {
        $marker = if ($full) { "PB:EMBEDDED:$($name):" } else { "PB:EXTERNAL:$($name):" }
        if (-not $content.Contains($marker + $spec.$name.sha256)) { throw "Missing $marker" }
        if ($full -and -not $content.Contains("PB:HASH:$name")) {
            throw "Missing embedded file verification for $name"
        }
    }
    $unexpected = if ($full) { 'PB:EXTERNAL:' } else { 'PB:EMBEDDED:' }
    if ($content.Contains($unexpected)) { throw 'Installer edition mismatch' }
    if (-not $content.Contains("PB:NOTICES:$noticeHash")) { throw 'Embedded notice mismatch' }
    if ($content.Contains('PB:DOWNLOAD:')) { throw 'Read-only preflight tried to download a package' }
    foreach ($needle in @('PB:HASH:app','PB:HASH:cli','PB:HASH:guard','PB:HASH:firewall','PB:HASH:notices','PB:HASH:mit',
                          'PB:PATH:OK', 'PB:SHAREPATH:OK', 'PB:DECISIONS:OK', 'PB:RECOVERY:OK', 'PB:PROGRESS:OK', 'PB:PLAN:', "PB:CHECK:OK:$Expected")) {
        if (-not $content.Contains($needle)) { throw "Missing $needle in $log" }
    }
    if (-not $content.Contains('PB:INSTANCE:OK')) { throw 'Missing running-instance check' }
    <# 升级只识别原安装器生成的两个快捷方式，不处理用户编辑过的启动命令。 #>
    if (-not $content.Contains('PB:LEGACYLINK:OK')) { throw 'Missing upgrade shortcut check' }
    <#
      只有真实安装目录页被访问才写入第一条记录。最终的 {app} 必须与输入一致，
      防止只接受命令行参数、向导仍然隐藏，或在后续步骤偷偷退回默认目录。
    #>
    $selected = [regex]::Match($content, 'PB:DIR:SELECTED:([^\r\n]+)').Groups[1].Value
    $resolved = [regex]::Match($content, 'PB:DIR:RESOLVED:([^\r\n]+)').Groups[1].Value
    if (-not $selected -or $selected -ne $resolved) { throw "Missing or inconsistent directory selection in $log" }
    if ($Directory -and ($resolved -ne $Directory -or (Test-Path -LiteralPath $Directory))) {
        throw "Custom directory mismatch or unexpected file creation in $log"
    }
    if ($Directory) { Write-Output 'PASS custom application path with spaces and Unicode, no directory created' }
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
    <# 独立路径使用中文和空格，不创建实际目录、不触发安装。 #>
    $custom = Join-Path $build ('自定义 目录 ' + [guid]::NewGuid().ToString('N') + '\LendUSB')
    Test-InstallerChoice 'share,connect' '11' $custom
} finally {
    $after = Get-InstallSnapshot
    if (($before -join ',') -ne ($after -join ',')) { throw 'Machine state changed during verification' }
}
Write-Output 'PASS no application or driver change'
if ($full) {
    <# 校验实际归档和内嵌声明，再绑定人工记录。只读预检不会生成或批准授权。 #>
    $action = @('verify', '--version', $version)
    if ($ForDistribution) { $action = @('distribution', '--version', $version, '--evidence', $EvidenceFile) }
    Push-Location $root
    try {
        python -B -m ci.windows_offline @action
        if ($LASTEXITCODE -ne 0) { throw 'Offline source or distribution verification failed' }
    } finally { Pop-Location }
    if ($expectedDigest -ne (Get-FileHash -LiteralPath $setup).Hash) { throw 'Installer changed during verification' }
    if (-not $ForDistribution) { Write-Warning 'Local acceptance only. Distribution approval was not checked.' }
}
