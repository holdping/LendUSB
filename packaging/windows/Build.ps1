<#
  默认生成 Windows 在线标准版。-Edition Offline 单独生成离线验收包及源码材料。
  -UseExistingApp 复用已生成的发布版。-Offline 只禁止下载打包材料。
  此脚本仅使用本地便携编译器，不运行 USB 驱动或修改系统启动策略。
#>
[CmdletBinding()]
param(
    [switch]$UseExistingApp,
    [switch]$Offline,
    [ValidateSet('Online','Offline')][string]$Edition = 'Online'
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$web = Join-Path $root 'apps\portbridge-web'
$cli = Join-Path $web 'src-tauri\target\release\lendusb.exe'
$app = Join-Path $web 'src-tauri\target\release\portbridge.exe'
$build = Join-Path $root 'build\windows'
$full = $Edition -eq 'Offline'
$output = $build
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
function Get-PackageFile($Spec, [string]$Folder = $cache) {
    $path = Join-Path $Folder $Spec.name
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        if ($Offline) { throw "Offline cache miss: $path" }
        $stage = (New-Item -ItemType Directory -Path (Join-Path $Folder 'partial') -Force).FullName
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
        <# 独立生成 CLI。桌面构建器不保证构建附加二进制。 #>
        cargo build --locked --release --features tauri/custom-protocol --manifest-path src-tauri/Cargo.toml --bin lendusb
        if ($LASTEXITCODE -ne 0) { throw 'CLI build failed' }
    } finally { Pop-Location }
}
Assert-X64App $app
Assert-X64App $cli
$version = (Get-Item -LiteralPath $app).VersionInfo.FileVersion.Trim()
<# 安装提示和包名保留候选标识，PE 的数值版本单独生成。 #>
if ($version -notmatch '^\d+\.\d+\.\d+(\.\d+|-rc\.[1-9]\d*)?$') { throw "Invalid version: $version" }
$numericVersion = ($version -split '-rc\.')[0]
if ($version -ne (Get-Content -LiteralPath (Join-Path $web 'package.json') -Encoding UTF8 -Raw | ConvertFrom-Json).version) {
    throw 'Desktop manifest version mismatch'
}
<# 在下载或执行原厂工具前验证发行边界。仅允许使用锁定地址，不接受镜像覆盖。 #>
Push-Location $root
try {
    python -B -c "from ci.source_audit import installer; installer()"
    if ($LASTEXITCODE -ne 0) { throw 'Unexpected Windows distribution inputs' }
    if ($full) {
        python -B -m ci.windows_offline inputs
        if ($LASTEXITCODE -ne 0) { throw 'Unexpected offline distribution inputs' }
    }
} finally { Pop-Location }
foreach ($entry in $packages.PSObject.Properties) {
    if ($full -and $entry.Name -eq 'webview') { continue }
    Get-PackageFile $entry.Value
}
if ($full) {
    <# 离线版排除联网引导程序。原厂安装程序和补充源码单独锁定，缓存不随产品交付。 #>
    $output = (New-Item -ItemType Directory -Path (Join-Path $build 'offline-candidate') -Force).FullName
    $extra = (New-Item -ItemType Directory -Path (Join-Path $cache 'full') -Force).FullName
    $locked = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'offline.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach ($entry in $locked.PSObject.Properties) { Get-PackageFile $entry.Value $extra }
    $packages.webview = $locked.runtime
}

<#
  核对共用驱动来源。离线版单独组装配套源码，并将源码包摘要写入内嵌声明。
#>
python -B (Join-Path $root 'ci\source_audit.py') windows $cache
if ($LASTEXITCODE -ne 0) { throw 'Windows source archive check failed' }
$notices = Join-Path $output 'NOTICES.txt'
if ($full) {
    Push-Location $root
    try {
        python -B -m ci.windows_offline build --version $version
        if ($LASTEXITCODE -ne 0) { throw 'Offline source assembly failed' }
    } finally { Pop-Location }
} else {
    python -B (Join-Path $root 'ci\licenses.py') export $notices
    if ($LASTEXITCODE -ne 0) { throw 'License export failed' }
}
Copy-Item -LiteralPath (Join-Path $root 'LICENSE') -Destination (Join-Path $output 'LICENSE.txt')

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
  标准版只传固定下载地址。离线版只传三个已验签的文件路径，永不回退下载。
#>
$defines = @('/Qp',"/O$output","/DAppVersion=$version","/DAppNumericVersion=$numericVersion","/DAppFile=$app",("/DAppHash=" + (Get-FileHash -LiteralPath $app).Hash))
<# 安装前同时校验 CLI 版本和嵌入文件摘要。 #>
if ((& $cli --version) -ne $version -or $LASTEXITCODE -ne 0) { throw 'CLI version mismatch' }
$defines += @("/DCliFile=$cli",("/DCliHash=" + (Get-FileHash -LiteralPath $cli).Hash))
$base = 'LendUSB-Setup-x64'
if ($full) {
    $base = "LendUSB-Setup-$version-x64-Offline"
    $defines += @('/DOfflineFull=1', "/F$base")
}
<# 两份隔离脚本均在安装器临时目录内校验，更新脚本时必须重新生成安装包。 #>
foreach ($name in 'Guard','InstallFirewall') {
    $defines += "/D$($name)Hash=" + (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot "$name.ps1") -Algorithm SHA256).Hash
}
foreach ($name in 'host','client','webview') {
    if ($full) {
        $folder = if ($name -eq 'webview') { $extra } else { $cache }
        $defines += "/D$($name)Path=" + (Join-Path $folder $packages.$name.name)
        $defines += "/D$($name)Url=offline"
    } else {
        $defines += "/D$($name)Url=" + $packages.$name.url
    }
    $defines += "/D$($name)File=" + $packages.$name.name
    $defines += "/D$($name)Hash=" + $packages.$name.sha256
}
<# 离线声明和自研许可属于安装输入，预检时单独比对。 #>
$defines += "/DNoticesFile=$notices"
$defines += "/DNoticesHash=" + (Get-FileHash -LiteralPath $notices -Algorithm SHA256).Hash
$defines += "/DMitFile=" + (Join-Path $output 'LICENSE.txt')
$defines += "/DMitHash=" + (Get-FileHash -LiteralPath (Join-Path $output 'LICENSE.txt') -Algorithm SHA256).Hash
& $iscc @defines (Join-Path $PSScriptRoot 'PortBridge.iss')
if ($LASTEXITCODE -ne 0) { throw 'Inno Setup build failed' }
$setup = Join-Path $output "$base.exe"
Assert-X64App $setup
$hash = (Get-FileHash -LiteralPath $setup).Hash
<# 保留自动化使用的固定入口，同时输出带版本的分发副本。校验记录中的文件名须与各自副本相符。 #>
$files = @($setup)
if ($full) {
    Write-Warning 'Local acceptance only. Offline redistribution requires Verify.ps1 -Edition Offline -ForDistribution -EvidenceFile <private-record>.'
} else {
    $release = Join-Path $build "LendUSB-Setup-$version-x64.exe"
    Copy-Item -LiteralPath $setup -Destination $release
    $files += $release
}
<# 校验说明首行与桌面版本一致，再为标准入口及版本化安装器生成同名说明文件。 #>
$notes = Join-Path $root 'packaging\desktop-notes.txt'
if ((Get-Item -LiteralPath $notes).Length -gt 8192 -or
    (Get-Content -LiteralPath $notes -Encoding UTF8 -TotalCount 1) -notlike "LendUSB $version *") {
    throw 'Invalid desktop release notes'
}
foreach ($file in $files) {
    Copy-Item -LiteralPath $notes -Destination "$file.notes.txt"
    $line = "$hash  " + [IO.Path]::GetFileName($file) + [Environment]::NewLine
    [IO.File]::WriteAllText("$file.sha256", $line, [Text.Encoding]::ASCII)
    Write-Output "$file $hash"
}
