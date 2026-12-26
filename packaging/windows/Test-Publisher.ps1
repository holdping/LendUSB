<#
  在独立的只读进程中核对发布者验证器。仅用已缓存、已锁定的上游文件作为有效样本，
  既不执行样本，也不安装证书或更改信任库。
#>
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

<# 验证器必须同时核对证书链、时间戳和调用方指定的证书 SHA-256。 #>
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$verify = Join-Path $PSScriptRoot 'Verify-Publisher.ps1'
$spec = (Get-Content -Encoding UTF8 -Raw -LiteralPath (Join-Path $PSScriptRoot 'packages.json') | ConvertFrom-Json).webview
$sample = Join-Path $root ('build\windows\cache\' + $spec.name)
if ((Get-FileHash -LiteralPath $sample).Hash -ne $spec.sha256) { throw 'Invalid test fixture' }
$signer = (Get-AuthenticodeSignature -LiteralPath $sample).SignerCertificate
$sha = [Security.Cryptography.SHA256]::Create()
try { $pin = [BitConverter]::ToString($sha.ComputeHash($signer.RawData)).Replace('-','') }
finally { $sha.Dispose() }
& $verify -Path $sample -CertificateSha256 $pin
$rejected = $false
try { & $verify -Path $sample -CertificateSha256 ('0' * 64) }
catch { $rejected = $_.Exception.Message -like '*publisher mismatch*' }
if (-not $rejected) { throw 'Wrong publisher was not rejected' }
Write-Output 'PASS timestamped fixture and wrong publisher rejection'
