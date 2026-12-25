<#
  Windows 双机验收的只读快照。只输出当前在场的 USB 设备型号、主功能类别和 PnP 状态计数。
  不访问 USB 载荷，不显示实例路径、序列号、电脑名、地址或用户信息。
#>
[CmdletBinding()]
param([switch]$SelfTest)
$ErrorActionPreference = 'Stop'

<#
  仅识别完整的物理节点型号。复合设备的 MI 子接口单独枚举会虚增物理台数。
  未知错误不能当作正常，类名也只接受有限长度的系统标识符。
#>
function Get-UsbCompatibilitySummary {
    param([object[]]$Rows)
    $devices = foreach ($row in $Rows) {
        if ($row.Present -ne $true -or $row.DeviceID -notmatch '^USB\\VID_([0-9a-f]{4})&PID_([0-9a-f]{4})\\') { continue }
        $product = ($Matches[1] + ':' + $Matches[2]).ToLowerInvariant()
        $class = if ($row.PNPClass -match '^[A-Za-z0-9_-]{1,40}$') { $row.PNPClass } else { 'Unknown' }
        $status = switch ($row.ConfigManagerErrorCode) {
            0 { 'Ready' }
            28 { 'DriverMissing' }
            default { if ($null -eq $_) { 'Unknown' } else { 'PnP-' + [int]$_ } }
        }
        [pscustomobject]@{ VidPid=$product; Class=$class; Status=$status }
    }
    $devices | Group-Object VidPid,Class,Status | Sort-Object Name | ForEach-Object {
        $first = $_.Group[0]
        [pscustomobject]@{ VidPid=$first.VidPid; Class=$first.Class; Status=$first.Status; Count=$_.Count }
    }
}

<#
  用离线模拟项断言同型号双手柄不会合并丢失数量，区分驱动缺失与其他错误，
  并忽略子接口、系统根集线器及历史实例。
#>
if ($SelfTest) {
    $fixture = @(
        @{ DeviceID='USB\VID_045E&PID_028E\privateA'; PNPClass='XnaComposite'; ConfigManagerErrorCode=0; Present=$true },
        @{ DeviceID='USB\VID_045E&PID_028E\privateB'; PNPClass='XnaComposite'; ConfigManagerErrorCode=0; Present=$true },
        @{ DeviceID='USB\VID_045E&PID_028E&MI_01\privateA'; PNPClass='HIDClass'; ConfigManagerErrorCode=0; Present=$true },
        @{ DeviceID='USB\VID_1A86&PID_55D3\privateC'; PNPClass='Ports'; ConfigManagerErrorCode=28; Present=$true },
        @{ DeviceID='USB\VID_1234&PID_1234\privateD'; PNPClass='Other'; ConfigManagerErrorCode=10; Present=$true },
        @{ DeviceID='USB\VID_0000&PID_0000\privateE'; PNPClass='Other'; ConfigManagerErrorCode=0; Present=$false },
        @{ DeviceID='USB\ROOT_HUB30\privateF'; PNPClass='USB'; ConfigManagerErrorCode=0; Present=$true }
    )
    $result = @(Get-UsbCompatibilitySummary -Rows $fixture)
    $encoded = ConvertTo-Json -InputObject $result -Compress
    if ($result.Count -ne 3 -or $result[0].VidPid -ne '045e:028e' -or $result[0].Count -ne 2 -or
        $result[1].Status -ne 'PnP-10' -or $result[2].Status -ne 'DriverMissing' -or
        $encoded -match 'private|ROOT_HUB|MI_01|DeviceID|0000:0000') { throw 'PnP fixture failed' }
    Write-Output 'PASS USB PnP summary, counts and redaction'
    return
}

<#
  只读本机 CIM，无远程查询、驱动安装、打开串口、挂载或卸载动作。
  空数组表示没有匹配当前过滤条件的物理节点，不代替应用功能验收。
#>
$rows = @(Get-CimInstance -ClassName Win32_PnPEntity -Filter "DeviceID LIKE 'USB%'" -Property DeviceID,PNPClass,ConfigManagerErrorCode,Present)
ConvertTo-Json -InputObject @(Get-UsbCompatibilitySummary -Rows $rows) -Compress
