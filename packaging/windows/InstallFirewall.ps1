<#
  仅由交互安装器的共享选项调用。先阻止原生入口，再给所选应用的两个端口设置子网规则。
  未提供明确动作时禁止写入。不删除、停用或修改第三方规则。
#>
[CmdletBinding()]
param([string]$Application, [switch]$Install, [switch]$CheckLoopback)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

<# 安装期间只能使用随安装包预先校验的脚本和系统模块。 #>
$env:PSModulePath = "$PSHOME\Modules"
. "$PSScriptRoot\Guard.ps1"

<# 先验证现有规则确属本安装器，保留用户对规则范围或启用状态的手动修改并停止安装。
   升级时只允许替换旧的应用路径，不扩大协议、网络配置或端口范围。 #>
function Set-PortBridgeIngress([string]$Name, [string]$Protocol, [int]$Port, [string]$Target) {
    $group = 'PortBridge.SecureLAN.4'
    $existing = Get-NetFirewallRule -PolicyStore PersistentStore -Name 'PortBridge.*' |
        Where-Object { $_.Name -eq $Name }
    if (-not $existing) {
        <# 展示名称独立于供升级、隔离检查和卸载使用的稳定规则键。 #>
        $label = if ($Protocol -eq 'TCP') { 'LendUSB Agent' } else { 'LendUSB Discovery' }
        New-NetFirewallRule -PolicyStore PersistentStore -Name $Name -Group $group -DisplayName $label `
            -Enabled True -Direction Inbound -Action Allow -Profile Domain,Private -Protocol $Protocol `
            -LocalPort $Port -RemoteAddress LocalSubnet -Program $Target | Out-Null
    }
    $rule = Get-NetFirewallRule -PolicyStore ActiveStore -Name $Name
    $network = $rule | Get-NetFirewallAddressFilter
    $ports = $rule | Get-NetFirewallPortFilter
    $app = $rule | Get-NetFirewallApplicationFilter
    if ($rule.Group -ne $group -or $rule.PolicyStoreSource -ne 'PersistentStore' -or
        [string]$rule.Enabled -ne 'True' -or $rule.Action -ne 'Allow' -or $rule.Direction -ne 'Inbound' -or
        $rule.Profiles -ne 3 -or $rule.PrimaryStatus -ne 'OK' -or ($network.RemoteAddress -join ',') -ne 'LocalSubnet' -or
        ($ports.LocalPort -join ',') -ne [string]$Port -or $ports.Protocol -ne $Protocol -or
        [IO.Path]::GetFileName($app.Program) -ne 'portbridge.exe') { throw 'LendUSB ingress rule conflict' }
    if ($app.Program -ne $Target) {
        Set-NetFirewallRule -PolicyStore PersistentStore -Name $Name -Program $Target
        $verified = Get-NetFirewallRule -PolicyStore ActiveStore -Name $Name | Get-NetFirewallApplicationFilter
        if ($verified.Program -ne $Target) { throw 'Unable to update LendUSB program path' }
    }
}

<# 在原厂 MSI 启动前应用持久阻断，原厂新增的普通允许规则不得重新暴露设备。
   Any 同时覆盖 IPv4 与 IPv6，本机代理经桌面环回连接，安装后另行验证。 #>
function Install-PortBridgeFirewall([string]$Target) {
    if ($Target -notmatch '^[a-z]:\\' -or $Target.Contains('%') -or
            [IO.Path]::GetFileName($Target) -ne 'portbridge.exe' -or
            [IO.Path]::GetFullPath($Target) -ne $Target) { throw 'Invalid application path' }
    $name = 'PortBridge.BlockNative.4'
    $existing = Get-NetFirewallRule -PolicyStore PersistentStore -Name 'PortBridge.*' |
        Where-Object { $_.Name -eq $name }
    if (-not $existing) {
        New-NetFirewallRule -PolicyStore PersistentStore -Name $name -DisplayName 'LendUSB Block Native USB/IP' `
            -Enabled True -Direction Inbound -Action Block -Profile Any -Protocol TCP `
            -LocalPort 3240 -RemoteAddress Any | Out-Null
    }
    if (-not (Test-PortBridgeIsolation)) { throw 'Native USB/IP is not isolated' }
    Set-PortBridgeIngress 'PortBridge.Agent.4' 'TCP' 43241 $Target
    Set-PortBridgeIngress 'PortBridge.Discovery.4' 'UDP' 43240 $Target
}

<# 单次探测只建立本机 TCP 连接，不发送 USB/IP 请求。失败和超时均释放句柄。 #>
function Test-PortBridgeLocalConnection([int]$TimeoutMs) {
    $probe = [Net.Sockets.TcpClient]::new()
    try {
        return ($probe.ConnectAsync([Net.IPAddress]::Loopback, 3240).Wait($TimeoutMs) -and $probe.Connected)
    } catch {
        return $false
    } finally {
        $probe.Dispose()
    }
}

<# 快速拒绝也应给冷启动服务完整的 12 秒。单次等待和退避都不能超出剩余时间。 #>
function Test-PortBridgeLoopback {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $budgetMs = 12000
    while ($true) {
        $remaining = $budgetMs - [int]$clock.ElapsedMilliseconds
        if ($remaining -le 0) { return $false }
        if (Test-PortBridgeLocalConnection ([Math]::Min(1000, $remaining))) { return $true }
        $remaining = $budgetMs - [int]$clock.ElapsedMilliseconds
        if ($remaining -le 0) { return $false }
        Start-Sleep -Milliseconds ([Math]::Min(400, $remaining))
    }
}

<# 不支持在同一调用中混合安装和核验。点源仅加载函数，供无写入的模拟测试使用。 #>
if ($MyInvocation.InvocationName -ne '.') {
    if ($Install -and -not $CheckLoopback) {
        Install-PortBridgeFirewall $Application
    } elseif ($CheckLoopback -and -not $Install) {
        if (-not (Test-PortBridgeIsolation) -or -not (Test-PortBridgeLoopback)) {
            throw 'Isolation or loopback check failed'
        }
    } else { throw 'Specify exactly one installer action' }
}
