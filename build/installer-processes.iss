// Use Windows Restart Manager's application list and close confirmation.
// Register unchanged executables too, so incremental installers see workers.
// Only resources inside the selected installation are registered.
var ProcessInstallPhase, ProcessExitVerified: Boolean;
procedure RegisterExtraCloseApplicationsResources;
var Files: TArrayOfString; I: Integer; Filename: String;
begin
  Files := ['学不通.exe', 'OCS星蝉融合.exe', 'ocs-lab\XueBuTong.exe',
    'ocs-lab\OCS Desktop.exe', 'python3144\python.exe', 'python3144\pythonw.exe',
    'ocs-lab\resources\bin\chrome\chrome\chrome.exe',
    'tools\browser-window-guard.exe'];
  for I := 0 to GetArrayLength(Files) - 1 do begin
    Filename := AddBackslash(WizardDirValue) + Files[I];
    // The pinned Inno Setup 6 API takes DisableFsRedir before the filename.
    if FileExists(Filename) then
      if not RegisterExtraCloseApplicationsResource(False, Filename) then
        RaiseException('无法检查程序占用，请退出本目录中的程序后重新安装。');
  end;
end;

function RunningProcessError: String;
var Service, Processes, Process: Variant; I: Integer; Prefix, Filename: String;
begin
  Result := '';
  Prefix := Lowercase(AddBackslash(ExpandFileName(WizardDirValue)));
  try
    Service := CreateOleObject('WbemScripting.SWbemLocator');
    Service := Service.ConnectServer('', 'root\CIMV2');
    Processes := Service.ExecQuery('SELECT ExecutablePath FROM Win32_Process');
    for I := 0 to Processes.Count - 1 do begin
      Process := Processes.ItemIndex(I);
      if not VarIsNull(Process.ExecutablePath) then begin
        Filename := Process.ExecutablePath;
        Filename := Lowercase(Filename);
        if (Pos(Prefix, Filename) = 1) and
          (CompareText(Filename, ExpandConstant('{srcexe}')) <> 0) then begin
          Result := '此安装目录仍有程序运行，尚未替换程序文件。请结束这些进程后重试；交互安装可先确认自动关闭。';
          Exit;
        end;
      end;
    end;
  except
    Result := '无法核验运行进程，安装已停止，尚未替换程序文件。请检查系统进程服务后重试。';
  end;
end;

function SilentProcessGuard: String;
begin
  Result := '';
  if WizardSilent then Result := RunningProcessError;
end;

procedure EnsureProcessesStopped;
var Failure: String;
begin
  Failure := RunningProcessError;
  if Failure <> '' then begin
    SuppressibleMsgBox(Failure, mbError, MB_OK, IDOK);
    Abort;
  end;
end;

<event('CurStepChanged')>
procedure GuardInstallationProcesses(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then begin
    ProcessInstallPhase := True;
    ProcessExitVerified := False;
  end;
end;

// ssInstall runs BEFORE Restart Manager closes apps. These file callbacks run
// after it has finished, before any owned file is deleted or replaced.
function CheckInstallProcessesStopped: Boolean;
begin
  Result := True;
  if not ProcessInstallPhase or ProcessExitVerified then Exit;
  EnsureProcessesStopped;
  ProcessExitVerified := True;
end;

procedure BeforeProgramInstall;
begin
  CheckInstallProcessesStopped;
end;

<event('NextButtonClick')>
function ConfirmProcessExit(CurPageID: Integer): Boolean;
begin
  Result := True;
  if (CurPageID = wpPreparing) and WizardForm.PreparingNoRadio.Visible and
    WizardForm.PreparingNoRadio.Checked then begin
    SuppressibleMsgBox('请先关闭列出的程序，或选择“自动关闭应用程序”后继续安装。', mbInformation, MB_OK, IDOK);
    Result := False;
  end;
end;
