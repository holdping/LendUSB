<#
  Windows 安全共享的只读核验逻辑。安装器与 Agent 内嵌同一份源码。
  使用 ActiveStore 的有效规则及关联过滤器，不读取本地化状态文本或猜测注册表项。
#>

<# 安装器与 Agent 在独立的系统 PowerShell 进程内指定模块路径。 #>
Import-Module "$PSHOME\Modules\NetSecurity\NetSecurity.psd1" -ErrorAction Stop

<# 必须覆盖三类网络及其全部网卡。企业策略不允许本地规则时保守拒绝。 #>
function Test-PortBridgeBasics($Profiles, $Services) {
    if (@($Profiles).Count -ne 3 -or @($Services).Count -ne 2) { return $false }
    foreach ($name in 'Domain','Private','Public') {
        $profile = @($Profiles | Where-Object { $_.Name -eq $name })
        if ($profile.Count -ne 1 -or [string]$profile[0].Enabled -ne 'True' -or
                [string]$profile[0].AllowLocalFirewallRules -ne 'True' -or
                ($profile[0].DisabledInterfaceAliases -join '')) { return $false }
    }
    foreach ($name in 'BFE','MpsSvc') {
        if (@($Services | Where-Object { $_.Name -eq $name -and $_.Status -eq 'Running' }).Count -ne 1) {
            return $false
        }
    }
    return $true
}

<# 同名规则可能已被禁用、限于某一网卡或绑定到错误程序。
   数组先连接再比较，避免 PowerShell 将“有一个值相等”当成“全部相等”。 #>
function Test-PortBridgeRule($Rule, $Port, $Address, $Program, $Service, $Interface, $Type, $Security) {
    foreach ($item in $Rule,$Port,$Address,$Program,$Service,$Interface,$Type,$Security) {
        if ($null -eq $item -or @($item).Count -ne 1) { return $false }
    }
    $states = @($Rule.EnforcementStatus)
    if ($states -notcontains 'Enforced' -or
            @($states | Where-Object { $_ -notin 'Enforced','ProfileInactive' }).Count) { return $false }
    if ($Rule.Name -ne 'PortBridge.BlockNative.4' -or [string]$Rule.Enabled -ne 'True' -or
            $Rule.Direction -ne 'Inbound' -or $Rule.Action -ne 'Block' -or
            [string]$Rule.Profile -ne 'Any' -or $Rule.PrimaryStatus -ne 'OK' -or
            $Rule.EdgeTraversalPolicy -ne 'Block' -or $Rule.LocalOnlyMapping -or
            $Rule.LooseSourceMapping -or ($Rule.Platform -join '') -or $Rule.Owner) { return $false }
    <# 旧版 Windows 的 CIM 实例中没有应用标签和动态地址属性。 #>
    foreach ($property in 'PolicyAppId','RemoteDynamicKeywordAddresses') {
        if (($Rule.PSObject.Properties[$property] -or $Rule -is [hashtable]) -and
                ($Rule.$property -join '')) { return $false }
    }
    return ($Port.Protocol -eq 'TCP' -and ($Port.LocalPort -join ',') -eq '3240' -and
        ($Port.RemotePort -join ',') -eq 'Any' -and $Port.DynamicTarget -eq 'Any' -and
        ($Address.LocalAddress -join ',') -eq 'Any' -and ($Address.RemoteAddress -join ',') -eq 'Any' -and
        $Program.Program -eq 'Any' -and -not $Program.Package -and $Service.Service -eq 'Any' -and
        ($Interface.InterfaceAlias -join ',') -eq 'Any' -and ($Type.InterfaceType -join ',') -eq 'Any' -and
        $Security.Authentication -eq 'NotRequired' -and $Security.Encryption -eq 'NotRequired' -and
        -not $Security.OverrideBlockRules -and $Security.LocalUser -eq 'Any' -and
        $Security.RemoteMachine -eq 'Any' -and $Security.RemoteUser -eq 'Any')
}

<# 仅接受实际应用的 IPv4 和 IPv6 通配阻断。存在优先于普通阻断的 IPsec 授权例外时，
   暂不尝试推导远端身份和协商结果，任何已启用的入站例外均需管理员复核。 #>
function Test-PortBridgeIsolation {
    $ErrorActionPreference = 'Stop'
    $rule = Get-NetFirewallRule -PolicyStore ActiveStore -Name 'PortBridge.BlockNative.4'
    $profiles = Get-NetFirewallProfile -PolicyStore ActiveStore
    $services = Get-Service -Name 'BFE','MpsSvc'
    if (-not (Test-PortBridgeBasics $profiles $services)) { return $false }
    $filters = @{
        Rule = $rule
        Port = $rule | Get-NetFirewallPortFilter
        Address = $rule | Get-NetFirewallAddressFilter
        Program = $rule | Get-NetFirewallApplicationFilter
        Service = $rule | Get-NetFirewallServiceFilter
        Interface = $rule | Get-NetFirewallInterfaceFilter
        Type = $rule | Get-NetFirewallInterfaceTypeFilter
        Security = $rule | Get-NetFirewallSecurityFilter
    }
    if (-not (Test-PortBridgeRule @filters)) { return $false }
    foreach ($exception in (Get-NetFirewallSecurityFilter -PolicyStore ActiveStore -All |
                Where-Object OverrideBlockRules)) {
        foreach ($other in ($exception | Get-NetFirewallRule)) {
            if ($other.Direction -eq 'Inbound' -and [string]$other.Enabled -eq 'True') { return $false }
        }
    }
    return $true
}
