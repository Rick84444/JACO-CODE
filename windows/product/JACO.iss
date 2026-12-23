; Native Windows setup, built on windows-latest with the exact verified payload.
; Build: ISCC.exe /DJacoVersion=0.25.13 /DJacoNodeSha256=<sha256> /DPayloadDir=C:\...\payload /DOutputDir=C:\...\out JACO.iss
#ifndef JacoVersion
  #error JacoVersion is required
#endif
#ifndef JacoNodeSha256
  #error JacoNodeSha256 is required
#endif
#ifndef PayloadDir
  #error PayloadDir is required
#endif
#ifndef OutputDir
  #error OutputDir is required
#endif

[Setup]
AppId={{C0C1956C-2D17-46D7-B2C0-EE2327745BE3}
AppName=JACO CODE
AppVerName=JACO CODE {#JacoVersion}
AppVersion={#JacoVersion}
AppPublisher=JACO CODE
AppPublisherURL=https://jacocode.com
AppSupportURL=https://github.com/Rick84444/JACO-CODE/issues
AppUpdatesURL=https://github.com/Rick84444/JACO-CODE/releases
DefaultDirName={localappdata}\Programs\JACO CODE
DefaultGroupName=JACO CODE
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutputDir}
OutputBaseFilename=JACO-Setup-{#JacoVersion}-win-x64
Compression=lzma2/fast
SolidCompression=no
WizardStyle=modern
; Local installation is independent of JACO Link terms and account consent.
; One page, one press: the choices below are the only page before installation.
DisableReadyPage=yes
CloseApplications=yes
RestartApplications=no
UninstallDisplayName=JACO CODE
UsePreviousAppDir=no
DisableDirPage=yes
SetupLogging=yes
SetupIconFile={#PayloadDir}\JACO.ico
UninstallDisplayIcon={app}\JACO.ico
VersionInfoVersion={#JacoVersion}.0
; The Setup.exe does not request elevated permissions on JACO's behalf after installation.
; All running components are unelevated and keep their data in %LOCALAPPDATA%\JACO.

[Messages]
SelectTasksLabel2=JACO installs for your Windows user only. No account is needed to install, and your settings are kept if you already have JACO. Setup does not give any chat access to this computer: you approve that separately in JACO, under Devices.%n%nThe choices below work for most people. Press Install.

[Files]
Source: "{#PayloadDir}\windows\product\JACO-Upgrade-Preflight.exe"; Flags: dontcopy
Source: "{#PayloadDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion; Excludes: ".env,.git\*,logs\*,.jaco\*,*.log"
Source: "{#SourcePath}Start-JACO.ps1"; DestDir: "{app}\windows\product"; Flags: ignoreversion
Source: "{#SourcePath}JACO-launch.vbs"; DestDir: "{app}\windows\product"; Flags: ignoreversion
Source: "{#SourcePath}version.json"; DestDir: "{app}\windows\product"; Flags: ignoreversion
Source: "{#SourcePath}Stop-JACO-Guardian.ps1"; DestDir: "{app}\windows\product"; Flags: ignoreversion
Source: "{#SourcePath}Stop-PreviousJaco.ps1"; DestDir: "{app}\windows\product"; Flags: ignoreversion
Source: "{#SourcePath}JACO-guardian-launch.vbs"; DestDir: "{app}\windows\product"; Flags: ignoreversion
Source: "{#SourcePath}aura-computer\*.ps1"; DestDir: "{app}\windows\product\aura-computer"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\JACO CODE"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\windows\product\JACO-launch.vbs"""; WorkingDir: "{app}"; IconFilename: "{app}\JACO.ico"; Comment: "Open JACO CODE and Aura"
Name: "{userdesktop}\JACO CODE"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\windows\product\JACO-launch.vbs"""; WorkingDir: "{app}"; IconFilename: "{app}\JACO.ico"; Tasks: desktopicon
; Run the existing guardian after sign-in without opening GUI or granting new permissions.
Name: "{userstartup}\JACO Health Guardian"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\windows\product\JACO-guardian-launch.vbs"""; WorkingDir: "{app}"; Tasks: guardianautostart

; Advanced and optional. A virtual machine is a separate computer that runs in a window. -Ask explains the cost first.
Name: "{userprograms}\Create Aura's computer"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -NoExit -File ""{app}\windows\product\aura-computer\New-AuraComputer.ps1"" -Ask"; WorkingDir: "{app}"; IconFilename: "{app}\JACO.ico"; Comment: "Optional: a separate virtual computer for Aura"

[Tasks]
Name: desktopicon; Description: "Create a desktop shortcut"; GroupDescription: "Additional shortcuts:"
Name: autostart; Description: "Start Aura automatically when I sign in (no browser window)"; GroupDescription: "Startup:"
Name: guardianautostart; Description: "Resume JACO background missions on Windows sign-in"; GroupDescription: "Background operation:"; Flags: checkedonce

[Registry]
Root: HKCU; Subkey: "Software\JACO CODE"; ValueType: string; ValueName: "InstallRoot"; ValueData: "{app}"; Flags: uninsdeletevalue uninsdeletekeyifempty
; Protocol handler (deep link): jacocode.com can start the installed Desktop with jaco://start.
; The handler only launches Desktop; the URL is never passed to a shell or executed as a command.
Root: HKCU; Subkey: "Software\Classes\jaco"; ValueType: string; ValueName: ""; ValueData: "URL:JACO Desktop"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\jaco"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\jaco\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: "{app}\JACO.ico"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\jaco\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{sys}\wscript.exe"" ""{app}\windows\product\JACO-launch.vbs"" ""%1"""; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "JACO CODE"; ValueData: """{sys}\wscript.exe"" ""{app}\windows\product\JACO-launch.vbs"" --background"; Flags: uninsdeletevalue; Tasks: autostart

[Run]
Filename: "{sys}\wscript.exe"; Parameters: """{app}\windows\product\JACO-launch.vbs"""; Description: "Launch JACO CODE and finish login + authorization (Koppla datorn)"; Flags: postinstall skipifsilent runasoriginaluser nowait; Check: VerifyBundledNode

[UninstallRun]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File ""{app}\windows\product\Stop-JACO-Guardian.ps1"""; Flags: runhidden

[Code]

function VerifyBundledNode: Boolean;
var
  NodeFile: String;
begin
  NodeFile := ExpandConstant('{app}\tools\node\node.exe');
  Result := False;
  try
    if FileExists(NodeFile) then
      Result := CompareText(GetSHA256OfFile(NodeFile), '{#JacoNodeSha256}') = 0;
  except
    Log('JACO_SETUP_NODE_HASH_UNAVAILABLE');
  end;
end;

procedure RunPreviousJaco(Mode: String; var ResultCode: Integer);
begin
  if not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
      '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\windows\product\Stop-PreviousJaco.ps1') + '" ' + Mode,
      '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then ResultCode := -1;
end;

procedure ClosePreviousJaco;
var
  Code: Integer;
begin
  { One path (Dick 2026-12-20): running Setup is the decision. An older JACO
    from another folder would keep the ports and stop this one from starting,
    so Setup stops its running programs first, then launches the new Desktop
    where login + authorization finish in the Koppla datorn card. Files are
    never touched. A silent install still never stops anything. }
  if not WizardSilent then
  begin
    RunPreviousJaco('-Report', Code);
    if Code = 10 then
    begin
      RunPreviousJaco('-Stop', Code);
      if Code <> 0 then
        MsgBox('Some programs of the older JACO could not be closed. Close them in Task Manager, then start JACO from the Start menu.', mbInformation, MB_OK);
    end;
  end;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if CurPageID = wpSelectTasks then
    WizardForm.NextButton.Caption := SetupMessage(msgButtonInstall);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if (CurStep = ssPostInstall) and not VerifyBundledNode then
    RaiseException('JACO_SETUP_NODE_HASH_MISMATCH: The installed Node file does not match this installer. Do not start JACO. Close JACO and retry Setup.');
  if CurStep = ssPostInstall then ClosePreviousJaco;
end;

function QuiesceBundledRuntime(Helper: String; Silent: Boolean): String;
var
  Code: Integer;
begin
  Result := '';
  if not Exec(Helper, 'probe', '', SW_HIDE, ewWaitUntilTerminated, Code) then
    Code := 20;
  if Code = 0 then Exit;
  if Code <> 10 then
  begin
    Result := 'JACO_SETUP_PREFLIGHT_FAILED: Setup could not verify the installed Node file. No files were replaced.';
    Exit;
  end;
  if Silent then
  begin
    if ExpandConstant('{param:JACOQUIESCE|0}') <> '1' then
    begin
      Result := 'JACO_SETUP_IN_USE: Close JACO, or authorize stopping JACO with /JACOQUIESCE=1 after its jobs finish.';
      Exit;
    end;
  end
  else if MsgBox('JACO is still running or its bundled Node file is in use. Make sure your JACO jobs have finished. May Setup stop this installation''s background processes now? Other Node installations and your saved data are not touched.', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) <> IDYES then
  begin
    Result := 'JACO_SETUP_IN_USE: Close JACO after your jobs finish, then run Setup again.';
    Exit;
  end;
  if not Exec(Helper, 'stop', '', SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then
    Result := 'JACO_SETUP_FILE_LOCKED: The bundled Node file is still in use or cannot be replaced. Restart Windows, then run Setup before starting JACO. Do not skip files.';
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  { Never upgrade the legacy machine-wide path in place, even with /DIR. }
  if CompareText(RemoveBackslashUnlessRoot(ExpandConstant('{app}')),
      ExpandConstant('{localappdata}\Programs\JACO CODE')) <> 0 then
    Result := 'JACO CODE must be installed in the current user''s Local AppData Programs directory.'
  else
  begin
    ExtractTemporaryFile('JACO-Upgrade-Preflight.exe');
    Result := QuiesceBundledRuntime(ExpandConstant('{tmp}\JACO-Upgrade-Preflight.exe'), WizardSilent);
    if Result <> '' then Log(Result);
  end;
end;

function InitializeUninstall: Boolean;
var
  Failure: String;
begin
  Failure := QuiesceBundledRuntime(ExpandConstant('{app}\windows\product\JACO-Upgrade-Preflight.exe'), UninstallSilent);
  Result := Failure = '';
  if not Result then
  begin
    Log(Failure);
    SuppressibleMsgBox(Failure, mbError, MB_OK, IDOK);
  end;
end;
