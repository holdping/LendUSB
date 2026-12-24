; PortBridge 的两个系统组件可在同一界面选择。
; 原厂安装器保持原始签名。卸载桌面应用不删除共享服务、驱动或用户的共享登记。
[Setup]
AppId={{4C503438-9D12-42F3-9BCE-BCFF377AA91D}
AppName=PortBridge
AppVersion={#AppVersion}
AppPublisher=PortBridge
VersionInfoVersion={#AppVersion}
DefaultDirName={autopf}\PortBridge
DefaultGroupName=PortBridge
SetupIconFile=..\..\apps\portbridge-web\src-tauri\icons\icon.ico
UninstallDisplayIcon={app}\portbridge.exe
OutputBaseFilename=PortBridge-Setup-x64
WizardStyle=modern dynamic
SetupArchitecture=x64
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
PrivilegesRequired=admin
MinVersion=10.0.18362
DisableWelcomePage=yes
DisableProgramGroupPage=yes
; 首装和升级均可更改应用目录。保留之前的位置作为默认值，第三方组件仍由原厂安装器管理。
DisableDirPage=no
UsePreviousAppDir=yes
AppendDefaultDirName=yes
AllowRootDirectory=no
AllowNetworkDrive=no
AllowUNCPath=no
DisableReadyPage=yes
ShowLanguageDialog=no
UsePreviousTasks=yes
CloseApplications=no
RestartApplications=no
RestartIfNeededByRun=no
Compression=lzma2
SolidCompression=no
SetupMutex=PortBridgeDesktopSetup

[Languages]
Name: "zhcn"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[Messages]
WizardSelectDir=选择安装位置
SelectDirDesc=将 PortBridge 安装到哪个文件夹？
SelectDirLabel3=此位置仅用于 PortBridge。USB 驱动和 WebView2 保留各自的安装位置。
SelectDirBrowseLabel=输入本机文件夹路径，或点击“浏览”选择位置。升级时建议沿用原目录。
WizardSelectTasks=这台电脑要做什么？
SelectTasksDesc=可同时使用两种功能。已安装的组件会保留。
SelectTasksLabel2=请先保存工作。安装时 USB 可能短暂断开，缺少 WebView2 时需联网。%n共享服务向本地子网开放 TCP 3240，请仅在可信网络使用。
ButtonInstall=立即安装(&I)
FinishedHeadingLabel=PortBridge 已安装
FinishedLabel=请从桌面打开 PortBridge。设备只有在你确认共享后才会开放。%n卸载应用会保留独立安装的系统驱动和现有共享。

[Tasks]
Name: "share"; Description: "共享插在这台电脑上的设备  ·  usbipd-win"; GroupDescription: "选择功能"
Name: "connect"; Description: "接入另一台电脑的设备  ·  usbip-win2"; GroupDescription: "选择功能"

[Files]
; 依赖只在临时目录执行，不在应用目录保留可再次提权的安装入口。
Source: "{#CacheDir}\{#hostFile}"; Flags: dontcopy nocompression
Source: "{#CacheDir}\{#clientFile}"; Flags: dontcopy nocompression
Source: "{#CacheDir}\{#webviewFile}"; Flags: dontcopy nocompression
Source: "{#AppFile}"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#CacheDir}\{#hostLicenseFile}"; DestDir: "{app}\ThirdParty\usbipd-win"; Flags: ignoreversion
Source: "{#CacheDir}\{#hostSourceFile}"; DestDir: "{app}\ThirdParty\usbipd-win"; Flags: ignoreversion nocompression
Source: "{#CacheDir}\{#clientLicenseFile}"; DestDir: "{app}\ThirdParty\usbip-win2"; Flags: ignoreversion

[Icons]
Name: "{commonprograms}\PortBridge"; Filename: "{app}\portbridge.exe"
Name: "{commondesktop}\PortBridge"; Filename: "{app}\portbridge.exe"

[Code]
const
  ClientUninstallKey = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{199505b0-b93d-4521-a8c7-897818e0205a}_is1';
  EdgeKey = 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  ServicesKey = 'SYSTEM\CurrentControlSet\Services\';
  DesktopEvent = 'Local\io.usbbridge.portbridge.show';
  HostUpgradeCode = '3265D1AE7A6EA4E429953E79226246F6';
  HostExe = '{pf64}\usbipd-win\usbipd.exe';
  ClientExe = '{pf64}\USBip\usbip.exe';
  Skip = 0;
  InstallNew = 1;
  Incomplete = 2;

type
  TClientProbe = function(Path: String): Boolean;

var
  RebootSuggested: Boolean;
  Preparation: TOutputProgressWizardPage;
  CompletedSteps, TotalSteps: Integer;

{ 与托盘共用同一会话事件。安装器仅查询，不发送唤醒信号或尝试终止程序。 }
function OpenEvent(Access: Cardinal; Inherit: Integer; Name: String): NativeInt;
  external 'OpenEventW@kernel32.dll stdcall';
function MakeTestEvent(Attrs: NativeInt; Manual, State: Integer; Name: String): NativeInt;
  external 'CreateEventW@kernel32.dll stdcall';
function ReleaseEvent(Handle: NativeInt): Integer;
  external 'CloseHandle@kernel32.dll stdcall';

{ 先让用户从托盘退出，再进行依赖安装，防止安装到中途才发现程序文件被占用。 }
function RunningProblem(Name: String): String;
var
  Handle: NativeInt;
begin
  Result := '';
  Handle := OpenEvent($00100000, 0, Name);
  if Handle <> 0 then begin
    ReleaseEvent(Handle);
    Result := 'PortBridge 正在运行。请右键系统托盘中的图标，选择“退出 PortBridge”，然后重试。';
  end;
end;

{ 静默启动仅允许自检。两种入口均在 PrepareToInstall 中返回非空结果，
  保证没有用户选择时不触发系统变更。 }
function Checking: Boolean;
begin
  Result := WizardSilent or (ExpandConstant('{param:CHECKONLY|0}') = '1');
end;

{ 单独展示文件验证和依赖安装，随后交给 Inno 内置的应用复制进度条。 }
procedure InitializeWizard;
begin
  Preparation := CreateOutputProgressPage('准备安装 PortBridge', '正在检查安装文件和系统组件。');
end;

{ 文件校验占一步，每个缺失且已选的依赖占一步，已安装的角色不重复计入。 }
function StepCount(HostPlan, ClientPlan: Integer; RuntimeMissing: Boolean): Integer;
begin
  Result := 1 + Ord(RuntimeMissing) + Ord(HostPlan = InstallNew) + Ord(ClientPlan = InstallNew);
end;

{ 不伪造原厂安装包内部的百分比，只标记已经核验完成的步骤。 }
procedure IndicateStep(Title: String);
begin
  if Checking then Exit;
  Preparation.SetText(Title, '第 ' + IntToStr(CompletedSteps + 1) + ' / ' +
    IntToStr(TotalSteps) + ' 步。完成后将安装 PortBridge。');
  Preparation.SetProgress(CompletedSteps, TotalSteps);
end;

{ 避免安装程序在检测到已有组件时自动执行升级、卸载旧版或中断会话。 }
function Decide(Selected, HasExe, HasService, Registered: Boolean): Integer;
begin
  if not Selected or (HasExe and HasService) then
    Result := Skip
  else if HasExe or HasService or Registered then
    Result := Incomplete
  else
    Result := InstallNew;
end;

{ 仅接受系统内已注册的工具与服务。任何旧版客户端卸载记录都阻止重装。 }
function HostAction: Integer;
begin
  Result := Decide(WizardIsTaskSelected('share'), FileExists(ExpandConstant(HostExe)),
    RegKeyExists(HKLM64, ServicesKey + 'usbipd'),
    RegKeyExists(HKLM64, 'SOFTWARE\usbipd-win') or
    RegKeyExists(HKLM64, ServicesKey + 'usbipd-win') or
    RegKeyExists(HKLM64, 'SOFTWARE\Classes\Installer\UpgradeCodes\' + HostUpgradeCode) or
    RegKeyExists(HKLM64, 'SOFTWARE\Microsoft\Windows\CurrentVersion\Installer\UpgradeCodes\' + HostUpgradeCode));
end;

{ 只检查本地固定磁盘，避免对映射的网络盘发起文件访问。 }
function LocalDriveType(Root: String): Cardinal;
  external 'GetDriveTypeW@kernel32.dll stdcall';

{ 只允许普通盘符下的绝对目录，不将卸载命令、网络路径或用户环境展开为程序。 }
function RegisteredClient(Dir: String): String;
var
  I: Integer;
  C: Char;
begin
  Result := '';
  Dir := RemoveBackslashUnlessRoot(Dir);
  if (Length(Dir) < 4) or (Copy(Dir, 2, 2) <> ':\') then Exit;
  if Pos(Uppercase(Copy(Dir, 1, 1)), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') = 0 then Exit;
  for I := 4 to Length(Dir) do begin
    C := Dir[I];
    if (Ord(C) < 32) or (Pos(C, '/:*?"<>|%') <> 0) then Exit;
    if (C = '\') and (Pos(Dir[I-1], '\. ') <> 0) then Exit;
  end;
  if Pos(Dir[Length(Dir)], '\. ') <> 0 then Exit;
  Result := Dir + '\usbip.exe';
end;

{ 机器级 64 位、32 位登记及默认路径的顺序与桌面 Agent 一致。 }
function ClientPath(Dir64, Dir32, DefaultPath: String; Probe: TClientProbe): String;
begin
  Result := RegisteredClient(Dir64);
  if (Result <> '') and Probe(Result) then Exit;
  Result := RegisteredClient(Dir32);
  if (Result <> '') and Probe(Result) then Exit;
  Result := '';
  if Probe(DefaultPath) then Result := DefaultPath;
end;

{ 正常安装流程使用真实文件系统。 }
function ClientFileExists(Path: String): Boolean;
begin
  Result := (LocalDriveType(Copy(Path, 1, 3)) = 3) and FileExists(Path);
end;

{ 仅读取原厂固定产品键的 InstallLocation，不信任 HKCU 提供的程序目录。 }
function InstalledClient: String;
var
  Dir64, Dir32: String;
begin
  if not RegQueryStringValue(HKLM64, ClientUninstallKey, 'InstallLocation', Dir64) then Dir64 := '';
  if not RegQueryStringValue(HKLM32, ClientUninstallKey, 'InstallLocation', Dir32) then Dir32 := '';
  Result := ClientPath(Dir64, Dir32, ExpandConstant(ClientExe), @ClientFileExists);
end;

{ 官方安装器会寻找旧版本的卸载项，探测到残留时改由用户修复。 }
function ClientAction: Integer;
begin
  Result := Decide(WizardIsTaskSelected('connect'), InstalledClient <> '',
    RegKeyExists(HKLM64, ServicesKey + 'usbip2_ude'),
    RegKeyExists(HKLM64, ClientUninstallKey) or RegKeyExists(HKLM32, ClientUninstallKey) or
    RegKeyExists(HKCU, ClientUninstallKey) or RegKeyExists(HKLM64, ServicesKey + 'usbip2_filter'));
end;

{ 不完整安装需先修复，或在本次安装中明确取消对应功能。 }
function PlanError(HostPlan, ClientPlan: Integer): String;
begin
  if HostPlan = Incomplete then
    Result := '已有 usbipd-win 安装记录，但缺少默认路径下的程序或服务。请先修复，或取消勾选共享功能。'
  else if ClientPlan = Incomplete then begin
    if InstalledClient = '' then
      Result := '检测到 usbip-win2 安装记录，但在登记目录和系统默认目录都找不到 usbip.exe。请检查安装位置或修复 USBip。'
    else
      Result := '已找到 usbip-win2 的 usbip.exe，但未检测到虚拟 USB 驱动登记。请先重启 Windows，仍有提示时再修复 USBip。';
  end
  else
    Result := '';
end;

{ 交互模式在选择页提前提示，用户可以直接调整勾选，无需退出重开。 }
function NextButtonClick(CurPageID: Integer): Boolean;
var
  Problem: String;
begin
  Result := True;
  { 在只读预检中记录向导实际经过的目录页，后续与最终应用目标核对。 }
  if (CurPageID = wpSelectDir) and Checking then
    Log('PB:DIR:SELECTED:' + WizardDirValue);
  if (CurPageID = wpSelectTasks) and not Checking then begin
    Problem := PlanError(HostAction, ClientAction);
    if Problem <> '' then begin
      MsgBox(Problem, mbError, MB_OK);
      Result := False;
    end;
  end;
end;

{ 预检记录区分未选择、复用、待安装和不完整。日志不包含设备信息。 }
function PlanText(Selected: Boolean; Action: Integer): String;
begin
  if not Selected then
    Result := 'off'
  else if Action = InstallNew then
    Result := 'install'
  else if Action = Incomplete then
    Result := 'repair'
  else
    Result := 'reuse';
end;

{ 本应用面向所有用户，检测系统级 WebView2 运行时。 }
function HasRuntime: Boolean;
var
  Version: String;
begin
  Result := RegQueryStringValue(HKLM32, EdgeKey, 'pv', Version) and
    (Version <> '') and (Version <> '0.0.0.0');
end;

{ 在启动任何系统工具前先复核所有选中的负载。安装器本身不接受外部驱动路径。 }
procedure VerifyFile(Kind, Name, Expected: String);
var
  Target: String;
begin
  Target := ExpandConstant('{tmp}\') + Name;
  if not FileExists(Target) then
    ExtractTemporaryFile(Name);
  if CompareText(GetSHA256OfFile(Target), Expected) <> 0 then
    RaiseException('文件校验未通过，请重新获取完整安装包。' + Name);
  Log('PB:HASH:' + Kind);
end;

{ 返回码 3010 表示成功且需稍后重启。外层安装器从不代替使用者重启。 }
function Accepted(Code: Integer): Boolean;
begin
  Result := (Code = 0) or (Code = 3010);
end;

{ WebView2 引导程序需要访问微软服务器，与 USB 驱动的错误原因分开提示。 }
function PackageFailure(Title: String; Code: Integer): String;
begin
  Result := Title + ' 安装失败，返回码为 ' + IntToStr(Code) + '。';
  if Title = 'WebView2' then
    Result := Result + '请检查网络连接，或先安装 Microsoft Edge WebView2 离线运行时。'
  else
    Result := Result + '请检查系统权限、驱动签名及已有安装。';
end;

{ 执行原厂命令并等待完成。检查模式有独立的第二道写入保护。 }
function RunPackage(Title, ProgramPath, Params: String): String;
var
  Code: Integer;
begin
  if Checking then
    RaiseException('检查期间禁止安装系统组件。');
  Log('PB:EXEC:' + Title);
  CompletedSteps := CompletedSteps + 1;
  IndicateStep('正在安装 ' + Title + '，请稍候…');
  Result := '';
  if not Exec(ProgramPath, Params, ExpandConstant('{tmp}'), SW_HIDE, ewWaitUntilTerminated, Code) then
    Result := Title + ' 无法启动。' + SysErrorMessage(Code)
  else if not Accepted(Code) then
    Result := PackageFailure(Title, Code)
  else if Code = 3010 then
    RebootSuggested := True;
end;

{ 复现 B 机文件布局，默认目录中没有接入端。测试夹具只参与只读检查。 }
function ClientOnSecondDrive(Path: String): Boolean;
begin
  Result := Path = 'D:\ExampleApps\USBip\usbip.exe';
end;

{ 该测试实际经过路径解析、角色选择和安装页的错误判断。 }
procedure CheckClientDiscovery;
var
  Found, Problem: String;
begin
  Found := ClientPath('D:\ExampleApps\USBip\', '', 'C:\Program Files\USBip\usbip.exe', @ClientOnSecondDrive);
  Problem := PlanError(Skip, Decide(True, Found <> '', True, True));
  if Problem <> '' then
    RaiseException('PB:PATH:FAILED ' + Problem);
  if ClientPath('', 'D:\ExampleApps\USBip', 'C:\Program Files\USBip\usbip.exe', @ClientOnSecondDrive) <> Found then
    RaiseException('接入端 32 位登记识别失败。');
  if (ClientPath('D:\old', 'D:\ExampleApps\USBip', '', @ClientOnSecondDrive) <> Found) or
     (ClientPath('', '', Found, @ClientOnSecondDrive) <> Found) or
     (ClientPath('D:\old', '', '', @ClientOnSecondDrive) <> '') or
     (RegisteredClient('\\server\share') <> '') or
     (RegisteredClient('D:\Apps\..\USBip') <> '') or
     (RegisteredClient('D:\') <> '') or
     (RegisteredClient('D:\Apps 2\USBip') <> 'D:\Apps 2\USBip\usbip.exe') or
     (RegisteredClient('USBip') <> '') then
    RaiseException('接入端路径安全或回退检查失败。');
  Log('PB:PATH:OK');
end;

{ 随发布包验证实际使用的判断逻辑。缺少文件、服务或只剩登记时一律不覆盖。 }
procedure CheckDecisions;
var
  Probe: NativeInt;
  ProbeName: String;
begin
  CheckClientDiscovery;
  ProbeName := DesktopEvent + '.setup-selftest';
  Probe := MakeTestEvent(0, 0, 0, ProbeName);
  if Probe = 0 then RaiseException('无法检查运行实例。');
  try
    if Pos('托盘', RunningProblem(ProbeName)) = 0 then
      RaiseException('未识别已运行的实例。');
  finally
    ReleaseEvent(Probe);
  end;
  if RunningProblem(ProbeName) <> '' then RaiseException('未正确释放运行实例。');
  Log('PB:INSTANCE:OK');
  if (Decide(False, True, False, True) <> Skip) or
     (Decide(False, False, False, False) <> Skip) or
     (Decide(True, True, True, True) <> Skip) or
     (Decide(True, False, False, False) <> InstallNew) or
     (Decide(True, True, False, False) <> Incomplete) or
     (Decide(True, False, True, False) <> Incomplete) or
     (Decide(True, False, False, True) <> Incomplete) or
     not Accepted(0) or not Accepted(3010) or Accepted(1603) or Accepted(1641) then
    RaiseException('安装决策自检未通过。');
  Log('PB:DECISIONS:OK');
  if (PlanError(InstallNew, Skip) <> '') or
     (Pos('usbipd-win', PlanError(Incomplete, Skip)) = 0) or
     (Pos('usbip-win2', PlanError(Skip, Incomplete)) = 0) or
     (Pos('网络', PackageFailure('WebView2', 1)) = 0) or
     (Pos('驱动签名', PackageFailure('WebView2', 1)) <> 0) then
    RaiseException('安装恢复条件自检未通过。');
  Log('PB:RECOVERY:OK');
  if (StepCount(Skip, Skip, False) <> 1) or
     (StepCount(InstallNew, Skip, False) <> 2) or
     (StepCount(Skip, InstallNew, True) <> 3) or
     (StepCount(InstallNew, InstallNew, True) <> 4) then
    RaiseException('安装进度步骤检查失败。');
  Log('PB:PROGRESS:OK');
end;

{ 先验证所有材料，再顺序安装所缺组件。每一步都检查注册状态，失败时停止，
  已成功的独立组件由系统保留，重试时重新探测，避免二次安装。 }
function InstallDependencies(HostPlan, ClientPlan: Integer; RuntimeMissing: Boolean): String;
var
  TempPath, Choice: String;
begin
  Result := '';
  IndicateStep('正在校验安装文件…');
  Log('PB:PLAN:share=' + PlanText(WizardIsTaskSelected('share'), HostPlan) +
    ' connect=' + PlanText(WizardIsTaskSelected('connect'), ClientPlan) +
    ' webview=' + PlanText(True, Ord(RuntimeMissing)));
  TempPath := ExpandConstant('{tmp}\');
  try
    if Checking or (HostPlan = InstallNew) then
      VerifyFile('host', '{#hostFile}', '{#hostHash}');
    if Checking or (ClientPlan = InstallNew) then
      VerifyFile('client', '{#clientFile}', '{#clientHash}');
    if Checking or RuntimeMissing then
      VerifyFile('webview', '{#webviewFile}', '{#webviewHash}');
    VerifyFile('app', 'portbridge.exe', '{#AppHash}');
    if Checking then begin
      CheckDecisions;
      Log('PB:DIR:RESOLVED:' + ExpandConstant('{app}'));
      Choice := IntToStr(Ord(WizardIsTaskSelected('share'))) + IntToStr(Ord(WizardIsTaskSelected('connect')));
      Log('PB:CHECK:OK:' + Choice);
      Result := '只读自检完成，未安装任何组件。';
      Exit;
    end;
  except
    Result := GetExceptionMessage;
    if Result = '' then Result := '文件校验失败。';
    Exit;
  end;
  Result := PlanError(HostPlan, ClientPlan);
  if Result <> '' then Exit;

  if RuntimeMissing then begin
    Result := RunPackage('WebView2', TempPath + '{#webviewFile}', '/silent /install');
    if (Result = '') and not HasRuntime then
      Result := '尚未检测到系统 WebView2。请联网安装 Microsoft Edge WebView2 Runtime 后重试。';
    if Result <> '' then Exit;
  end;
  if HostPlan = InstallNew then begin
    Result := RunPackage('usbipd-win', ExpandConstant('{sys}\msiexec.exe'),
      '/i "' + TempPath + '{#hostFile}" /qn /norestart');
    if (Result = '') and (HostAction <> Skip) then
      Result := '未检测到 usbipd-win 程序和服务，请检查安装结果。';
    if Result <> '' then Exit;
  end;
  if ClientPlan = InstallNew then begin
    Result := RunPackage('usbip-win2', TempPath + '{#clientFile}',
      '/SP- /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /RESTARTEXITCODE=3010 /NOCLOSEAPPLICATIONS /NORESTARTAPPLICATIONS /TYPE=compact /TASKS="vcredist"');
    if (Result = '') and (ClientAction <> Skip) then
      Result := '未检测到 USBip 接入工具和虚拟驱动。请重启并检查 Windows 设备管理器。';
    if Result = '' then RebootSuggested := True;
  end;
end;

{ 失败和重试均回到安装向导，不留下覆盖错误提示的进度页。 }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  HostPlan, ClientPlan: Integer;
  RuntimeMissing: Boolean;
begin
  if not Checking then begin
    Result := RunningProblem(DesktopEvent);
    if Result <> '' then Exit;
  end;
  HostPlan := HostAction;
  ClientPlan := ClientAction;
  RuntimeMissing := not HasRuntime;
  CompletedSteps := 0;
  TotalSteps := StepCount(HostPlan, ClientPlan, RuntimeMissing);
  if not Checking then Preparation.Show;
  try
    Result := InstallDependencies(HostPlan, ClientPlan, RuntimeMissing);
    if (Result = '') and not Checking then
      Preparation.SetProgress(TotalSteps, TotalSteps);
  finally
    if not Checking then Preparation.Hide;
  end;
end;

{ 使用者自行选择重启时间。不在提权进程中自动启动桌面应用。 }
procedure CurPageChanged(PageID: Integer);
begin
  if PageID = wpInstalling then
    WizardForm.PageDescriptionLabel.Caption := '正在安装 PortBridge 应用和快捷方式。';
  if (PageID = wpFinished) and RebootSuggested then
    WizardForm.FinishedLabel.Caption := '安装完成。请保存工作并手动重启 Windows，再从桌面打开 PortBridge。' + #13#10#13#10 +
      '程序不会自动共享 USB 设备。卸载应用时将保留系统驱动。';
end;
