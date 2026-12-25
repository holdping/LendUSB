<#
  生成 Windows x64 单文件安装包。默认先编译正式应用，再从固定来源取得依赖。
  -UseExistingApp 只用于已生成的发布版。-Offline 禁止下载打包材料。
  此脚本仅使用本地便携编译器，不运行 USB 驱动或修改系统启动策略。
#>
[CmdletBinding()]
param([switch]$UseExistingApp, [switch]$Offline)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$web = Join-Path $root 'apps\portbridge-web'
$app = Join-Path $web 'src-tauri\target\release\portbridge.exe'
$build = Join-Path $root 'build\windows'
$cache = (New-Item -ItemType Directory -Path (Join-Path $build 'cache') -Force).FullName
$packages = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'packages.json') -Raw -Encoding UTF8 | ConvertFrom-Json

<#
  校验缓存与下载文件的完整性。可执行文件和 MSI 同时要求可信的 Authenticode 签名。
  摘要锁定具体发行物，发布者名称只做附加检查。任何一项不符均中止打包。
#>
function Assert-Package([string]$Path, $Spec) {
    if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Spec.sha256) {
        throw "SHA256 mismatch: $Path"
    }
    if ($Spec.name -match '\.(exe|msi)$') {
        $signature = Get-AuthenticodeSignature -LiteralPath $Path
        if ($signature.Status -ne 'Valid' -or -not $signature.SignerCertificate.Subject.Contains($Spec.signer)) {
            throw "Untrusted Authenticode signature: $Path ($($signature.Status))"
        }
    }
}

<#
  下载到子目录以保留原始扩展名。只允许 HTTPS，保留未下载完的文件以便续传。
  已缓存但摘要失配时必须人工排查，不自动替换来源或接受新版本。
#>
function Get-PackageFile($Spec) {
    $path = Join-Path $cache $Spec.name
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        if ($Offline) { throw "Offline cache miss: $path" }
        $stage = (New-Item -ItemType Directory -Path (Join-Path $cache 'partial') -Force).FullName
        $part = Join-Path $stage $Spec.name
        curl.exe --fail --location --proto '=https' --proto-redir '=https' --connect-timeout 15 --max-time 1200 --retry 2 --continue-at - --output $part $Spec.url
        if ($LASTEXITCODE -ne 0) { throw "Failed downloading $($Spec.name)" }
        <# 网络中断保留断点，已完整传输但验证失败的临时文件不能再当成断点。 #>
        try { Assert-Package $part $Spec } catch {
            Remove-Item -LiteralPath $part -Force
            throw
        }
        Move-Item -LiteralPath $part -Destination $path
    }
    Assert-Package $path $Spec
    Write-Host "Verified $($Spec.name)"
}

<#
  只允许 x64 发布程序。检查 PE 机器类型，以免将 ARM64 或 x86 应用与 x64 驱动混装。
#>
function Assert-X64App([string]$Path) {
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($Path))
    try {
        if ($reader.ReadUInt16() -ne 0x5a4d) { throw 'Missing DOS header' }
        $reader.BaseStream.Position = 0x3c
        $reader.BaseStream.Position = $reader.ReadUInt32()
        if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne 0x8664) { throw 'Expected x64 PE' }
    } finally { $reader.Dispose() }
}

if (-not $UseExistingApp) {
    Push-Location $web
    try {
        npm.cmd run tauri:build -- --no-bundle
        if ($LASTEXITCODE -ne 0) { throw 'Tauri build failed' }
    } finally { Pop-Location }
}
Assert-X64App $app
<# 在下载或执行原厂工具前验证发行边界。仅允许使用锁定地址，不接受镜像覆盖。 #>
Push-Location $root
try {
    python -B -c "from ci.source_audit import installer; installer()"
    if ($LASTEXITCODE -ne 0) { throw 'Unexpected Windows distribution inputs' }
} finally { Pop-Location }
foreach ($entry in $packages.PSObject.Properties) { Get-PackageFile $entry.Value }

<#
  独立核实上游来源。缓存仅供审计，任何外部程序及其源码归档均不得编入安装包。
  便携版可直接携带同目录下的两份声明，安装版使用相同字节。
#>
python -B (Join-Path $root 'ci\source_audit.py') windows $cache
if ($LASTEXITCODE -ne 0) { throw 'Windows source archive check failed' }
$notices = Join-Path $build 'NOTICES.txt'
python -B (Join-Path $root 'ci\licenses.py') export $notices
if ($LASTEXITCODE -ne 0) { throw 'License export failed' }
Copy-Item -LiteralPath (Join-Path $root 'LICENSE') -Destination (Join-Path $build 'LICENSE.txt')

<#
  官方 Inno Setup 使用便携模式，编译器只放在忽略的构建目录。
  既有便携目录同样校验 ISCC，避免在 PATH 中搜索同名程序。
#>
$tools = Join-Path $build 'inno-7.1.1'
$iscc = Join-Path $tools 'ISCC.exe'
if (-not (Test-Path -LiteralPath $iscc -PathType Leaf)) {
    $argsList = @('/CURRENTUSER','/PORTABLE=1','/SP-','/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/NOICONS','/TASKS=""',('/DIR="' + $tools + '"'))
    $p = Start-Process -FilePath (Join-Path $cache $packages.inno.name) -ArgumentList $argsList -Wait -WindowStyle Hidden -PassThru
    if ($p.ExitCode -ne 0) { throw "Portable Inno Setup failed: $($p.ExitCode)" }
}
Assert-Package $iscc ([pscustomobject]@{
    name = 'ISCC.exe'
    sha256 = 'e0f9f1dc32032650c6629f6dee41eb6d20ba140e4e3c07c25d8a24f9ba781644'
    signer = $packages.inno.signer
})

<#
  版本和摘要直接取自本次发布文件与锁定清单，避免多个脚本维护不同常量。
  只向编译器传递三个原厂下载项的元数据，不传入缓存目录。
#>
$version = (Get-Item -LiteralPath $app).VersionInfo.FileVersion.Trim()
if ($version -notmatch '^\d+\.\d+\.\d+(\.\d+)?$') { throw "Invalid version: $version" }
$defines = @('/Qp',"/O$build","/DAppVersion=$version","/DAppFile=$app",("/DAppHash=" + (Get-FileHash -LiteralPath $app).Hash))
<# 两份隔离脚本均在安装器临时目录内校验，更新脚本时必须重新生成安装包。 #>
foreach ($name in 'Guard','InstallFirewall') {
    $defines += "/D$($name)Hash=" + (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot "$name.ps1") -Algorithm SHA256).Hash
}
foreach ($name in 'host','client','webview') {
    $defines += "/D$($name)Url=" + $packages.$name.url
    $defines += "/D$($name)File=" + $packages.$name.name
    $defines += "/D$($name)Hash=" + $packages.$name.sha256
}
<# 离线声明和自研许可属于安装输入，预检时单独比对。 #>
$defines += "/DNoticesFile=$notices"
$defines += "/DNoticesHash=" + (Get-FileHash -LiteralPath $notices -Algorithm SHA256).Hash
$defines += "/DMitFile=" + (Join-Path $build 'LICENSE.txt')
$defines += "/DMitHash=" + (Get-FileHash -LiteralPath (Join-Path $build 'LICENSE.txt') -Algorithm SHA256).Hash
& $iscc @defines (Join-Path $PSScriptRoot 'PortBridge.iss')
if ($LASTEXITCODE -ne 0) { throw 'Inno Setup build failed' }
$setup = Join-Path $build 'LendUSB-Setup-x64.exe'
Assert-X64App $setup
$hash = (Get-FileHash -LiteralPath $setup).Hash
<# 保留自动化使用的固定入口，同时输出带版本的分发副本。校验记录中的文件名须与各自副本相符。 #>
$release = Join-Path $build "LendUSB-Setup-$version-x64.exe"
Copy-Item -LiteralPath $setup -Destination $release
foreach ($file in $setup, $release) {
    $line = "$hash  " + [IO.Path]::GetFileName($file) + [Environment]::NewLine
    [IO.File]::WriteAllText("$file.sha256", $line, [Text.Encoding]::ASCII)
    Write-Output "$file $hash"
}
