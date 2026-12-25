<#
  只读回归。构造有效策略快照，逐个替换条件，确保不能仅凭名称或一条端口规则放行。
  仅加载可测试的安装函数，拦截其系统调用。测试不应执行真实的防火墙写入。
#>
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$setup = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'PortBridge.iss') -Raw -Encoding UTF8
if ($setup.IndexOf('Result := InstallFirewall') -lt $setup.IndexOf("Log('PB:CHECK:OK:") -or
        $setup.IndexOf('Result := InstallFirewall') -gt $setup.IndexOf("Result := RunPackage('usbipd-win'")) {
    throw 'Installation must isolate the host after preflight and before starting usbipd'
}
<# 在安装器的组件选择页核对最终勾选项。这里要求预检也能运行相同的纯函数用例。
   禁止旧的固定次数循环参与模拟，避免在未替换 TCP 探针时接触真实服务。 #>
$issues = @()
$wizard = [regex]::Match($setup,'(?s)function NextButtonClick.+?\r?\nend;').Value
if (-not $wizard.Contains("SharePathProblem(WizardIsTaskSelected('share'), WizardDirValue)") -or
        -not $setup.Contains("Pos('%', Dir)") -or -not $setup.Contains('PB:SHAREPATH:OK')) {
    $issues += 'Share path conflicts must be detected before installation'
}
$source = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'InstallFirewall.ps1') -Raw -Encoding UTF8
if (-not $source.Contains('Test-PortBridgeLocalConnection') -or -not $source.Contains('Stopwatch')) {
    $issues += 'Loopback requires a monotonic deadline and isolated TCP probe'
}
if ($issues.Count) { throw ($issues -join '. ') }
. (Join-Path $PSScriptRoot 'Guard.ps1')

<# 空数组和 Any 是系统返回的不同类型，测试保留这一差别。 #>
$rule = @{
    Name = 'PortBridge.BlockNative.4'; Enabled = 'True'; Action = 'Block'; Direction = 'Inbound'
    Profile = 'Any'; PrimaryStatus = 'OK'; EnforcementStatus = @('ProfileInactive','Enforced')
    Platform = @(); Owner = ''; PolicyAppId = ''; RemoteDynamicKeywordAddresses = @()
    EdgeTraversalPolicy = 'Block'; LocalOnlyMapping = $false; LooseSourceMapping = $false
}
$filters = @{
    Rule = $rule
    Port = @{Protocol = 'TCP'; LocalPort = '3240'; RemotePort = 'Any'; DynamicTarget = 'Any'}
    Address = @{LocalAddress = 'Any'; RemoteAddress = 'Any'}
    Program = @{Program = 'Any'; Package = ''}
    Service = @{Service = 'Any'}
    Interface = @{InterfaceAlias = 'Any'}
    Type = @{InterfaceType = 'Any'}
    Security = @{
        LocalUser = 'Any'; RemoteMachine = 'Any'; RemoteUser = 'Any'; OverrideBlockRules = $false
        Authentication = 'NotRequired'; Encryption = 'NotRequired'
    }
}
if (-not (Test-PortBridgeRule @filters)) { throw 'Complete policy incorrectly rejected' }
foreach ($change in @(
    @('Rule','Name','other'), @('Rule','Enabled','False'), @('Rule','Action','Allow'),
    @('Rule','Profile','Private'), @('Rule','Direction','Outbound'),
    @('Rule','PrimaryStatus','Error'), @('Rule','EnforcementStatus',@('Enforced','LocalFirewallRulesDisallowed')),
    @('Rule','EnforcementStatus',@('ProfileInactive')), @('Rule','PolicyAppId','tag'),
    @('Port','LocalPort','3241'), @('Port','Protocol','UDP'), @('Port','RemotePort','3240'),
    @('Address','RemoteAddress','LocalSubnet'), @('Address','LocalAddress','127.0.0.1'),
    @('Address','RemoteAddress',@('Any','10.0.0.1')), @('Program','Program','D:\other.exe'),
    @('Program','Package','restricted'), @('Service','Service','usbipd'),
    @('Interface','InterfaceAlias','Wi-Fi'), @('Type','InterfaceType','Wired'),
    @('Security','RemoteUser','restricted'), @('Security','Authentication','Required')
)) {
    $group, $field, $value = $change
    $prior = $filters[$group][$field]
    $filters[$group][$field] = $value
    if (Test-PortBridgeRule @filters) { throw "Incorrectly accepted a partial rule: $group.$field" }
    $filters[$group][$field] = $prior
}

<# 活动策略必须包括三个配置文件、平台服务和完整网卡范围。 #>
$profiles = @('Domain','Private','Public') | ForEach-Object {
    @{Name = $_; Enabled = 'True'; AllowLocalFirewallRules = 'True'; DisabledInterfaceAliases = @()}
}
$services = @(@{Name='BFE'; Status='Running'},@{Name='MpsSvc'; Status='Running'})
if (-not (Test-PortBridgeBasics $profiles $services)) { throw 'Valid firewall state rejected' }
if (Test-PortBridgeBasics $profiles[0..1] $services) { throw 'Missing profile accepted' }
$profiles[1].Enabled = 'False'
if (Test-PortBridgeBasics $profiles $services) { throw 'Disabled profile accepted' }
$profiles[1].Enabled = 'True'
$profiles[0].AllowLocalFirewallRules = 'False'
if (Test-PortBridgeBasics $profiles $services) { throw 'Suppressed local rules accepted' }
$profiles[0].AllowLocalFirewallRules = 'True'
$profiles[2].DisabledInterfaceAliases = @('Ethernet')
if (Test-PortBridgeBasics $profiles $services) { throw 'Excluded adapter accepted' }
$profiles[2].DisabledInterfaceAliases = @()
$services[0].Status = 'Stopped'
if (Test-PortBridgeBasics $profiles $services) { throw 'Stopped BFE accepted' }
Write-Output 'PASS Windows isolation rule, profiles and service fixtures'

<# 读取活动策略被拒绝时应向只读调用方传播失败，避免将“不可见”视作策略已生效。 #>
& {
    function Get-NetFirewallRule($PolicyStore,$Name) {
        throw [UnauthorizedAccessException]::new('ActiveStore access denied')
    }
    try {
        $null = Test-PortBridgeIsolation
        throw 'ActiveStore access denial masked'
    } catch [UnauthorizedAccessException] {
        Write-Output 'PASS denied policy read failed closed (simulated)'
    }
}

<# 读取安装脚本语法树，模拟 PowerShell cmdlet 接收的参数及回读值。
   使用局部作用域覆盖写入命令，任何未预期的网络策略操作都应使本例失败。 #>
& {
    $parseErrors = $null
    $tree = [Management.Automation.Language.Parser]::ParseFile(
        (Join-Path $PSScriptRoot 'InstallFirewall.ps1'), [ref]$null, [ref]$parseErrors)
    if ($parseErrors) { throw 'Firewall installer syntax error' }
    foreach ($fn in $tree.FindAll({ param($node)
            $node -is [Management.Automation.Language.FunctionDefinitionAst] }, $false)) {
        . ([scriptblock]::Create($fn.Extent.Text))
    }
    $state = @{ Rules = @{}; Ready = $true; Created = [Collections.Generic.List[string]]::new() }
    <# 名称比较和地址、端口筛选都由实际安装函数完成，模拟器只记录参数。 #>
    function New-NetFirewallRule($Name,$Group,$DisplayName,$PolicyStore,$Enabled,$Direction,$Action,
                                 $Profile,$Protocol,$LocalPort,$RemoteAddress,$Program) {
        <# 新规则对用户展示 LendUSB，内部名称仍须命中升级前的隔离规则。 #>
        if ($DisplayName -notlike 'LendUSB*') { throw 'Expected LendUSB firewall display name' }
        if ($PolicyStore -ne 'PersistentStore' -or $Enabled -ne 'True' -or $Direction -ne 'Inbound') {
            throw 'Expected enabled, persistent inbound rules'
        }
        $state.Created.Add("$Name/$Action/$Protocol/$LocalPort/$RemoteAddress/$($Profile -join ',')")
        $state.Rules[$Name] = [pscustomobject]@{
            Name=$Name; Group=$Group; Program=$Program; LocalPort=$LocalPort; Protocol=$Protocol
            RemoteAddress=$RemoteAddress; Action=$Action; Enabled=$Enabled; Direction=$Direction
            PolicyStoreSource=$PolicyStore; Profiles=3; PrimaryStatus='OK'
        }
    }
    <# 这些桩只对当前调用作用域可见，防止回退到真实系统规则。 #>
    function Get-NetFirewallRule($PolicyStore,$Name) { $state.Rules.Values | Where-Object { $_.Name -like $Name } }
    function Get-NetFirewallAddressFilter { process { $_ } }
    function Get-NetFirewallPortFilter { process { $_ } }
    function Get-NetFirewallApplicationFilter { process { $_ } }
    function Set-NetFirewallRule($PolicyStore,$Name,$Program) { $state.Rules[$Name].Program = $Program }
    function Remove-NetFirewallRule { throw 'Unexpected removal of an existing rule' }
    function Test-PortBridgeIsolation { return $state.Ready }

    <# 首装先拦直连，复用已装组件时仍执行核验，变更目录只更新应用规则。 #>
    $first = 'D:\测试 目录\portbridge.exe'
    $next = 'F:\PortBridge\portbridge.exe'
    Install-PortBridgeFirewall $first
    Install-PortBridgeFirewall $first
    Install-PortBridgeFirewall $next
    if (($state.Created -join '|') -ne ('PortBridge.BlockNative.4/Block/TCP/3240/Any/Any|' +
            'PortBridge.Agent.4/Allow/TCP/43241/LocalSubnet/Domain,Private|' +
            'PortBridge.Discovery.4/Allow/UDP/43240/LocalSubnet/Domain,Private')) { throw 'Wrong firewall plan' }
    if ($state.Rules['PortBridge.Agent.4'].Program -ne $next -or
            $state.Rules['PortBridge.Discovery.4'].Program -ne $next) { throw 'Incorrect application path' }
    $state.Ready = $false
    $state.Rules.Clear()
    $state.Created.Clear()
    try {
        Install-PortBridgeFirewall $first
        throw 'Failed isolation accepted'
    } catch {
        if ($_.Exception.Message -ne 'Native USB/IP is not isolated') { throw }
    }
    if ($state.Created.Count -ne 1 -or $state.Rules.Count -ne 1 -or
            -not $state.Rules.ContainsKey('PortBridge.BlockNative.4')) { throw 'Opened LAN ports before isolation' }

    <# 模拟服务快速拒绝再就绪。持续拒绝时应在 10 至 15 秒内停止。
       只替换单次连接函数，实际调度和计时仍由安装器完成。 #>
    $state.Countdown = 6
    function Test-PortBridgeLocalConnection([int]$TimeoutMs) {
        if ($TimeoutMs -lt 1 -or $TimeoutMs -gt 1000) { throw 'Invalid TCP connection timeout' }
        $state.Countdown--
        return $state.Countdown -lt 0
    }
    if (-not (Test-PortBridgeLoopback)) { throw 'Loopback stopped before the service started' }
    $state.Countdown = 1000
    $timer = [Diagnostics.Stopwatch]::StartNew()
    if (Test-PortBridgeLoopback) { throw 'Loopback accepted a failed connection' }
    if ($timer.Elapsed.TotalSeconds -lt 10 -or $timer.Elapsed.TotalSeconds -gt 15) {
        throw "Unexpected cold-start wait: $($timer.Elapsed.TotalSeconds)"
    }
    Write-Output 'PASS delayed readiness and deadline without TCP traffic'
}
Write-Output 'PASS firewall action order, installation, path migration, failure and reuse (simulated)'
