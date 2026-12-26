<#
  对显式文件执行 Authenticode 发布者核验。只读取程序文件、系统证书链与时间戳，
  不启动程序，不从待校验目录取得信任根。指纹按证书原始字节计算 SHA-256。
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string[]]$Path,
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$CertificateSha256
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

<# 从 Windows SDK 的安装目录解析签名工具，不执行当前目录中的同名程序。 #>
$kits = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
$tools = @(Get-ChildItem -LiteralPath $kits -Directory |
    Where-Object { $_.Name -match '^\d+(\.\d+){3}$' -and (Test-Path -LiteralPath (Join-Path $_.FullName 'x64\signtool.exe')) } |
    Sort-Object { [version]$_.Name } -Descending)
if (-not $tools.Count) { throw 'Windows SDK SignTool is required' }
$tool = Join-Path $tools[0].FullName 'x64\signtool.exe'
$sha = [Security.Cryptography.SHA256]::Create()
try {
    foreach ($name in $Path) {
        $file = Get-Item -LiteralPath $name
        if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Expected a regular file'
        }
        $before = (Get-FileHash -Algorithm SHA256 -LiteralPath $file.FullName).Hash
        $sig = Get-AuthenticodeSignature -LiteralPath $file.FullName
        if ($sig.Status -ne 'Valid' -or -not $sig.TimeStamperCertificate -or -not $sig.SignerCertificate) {
            throw "Missing or untrusted timestamped signature: $($file.Name) ($($sig.Status))"
        }
        $actual = [BitConverter]::ToString($sha.ComputeHash($sig.SignerCertificate.RawData)).Replace('-','')
        if ($actual -ne $CertificateSha256) { throw "Publisher mismatch: $($file.Name)" }
        & $tool verify /pa /tw /q $file.FullName
        if ($LASTEXITCODE -ne 0 -or (Get-FileHash -Algorithm SHA256 -LiteralPath $file.FullName).Hash -ne $before) {
            throw "SignTool rejected file or file changed: $($file.Name)"
        }
        Write-Output "PASS Authenticode $($file.Name) SHA256=$before"
    }
} finally { $sha.Dispose() }
