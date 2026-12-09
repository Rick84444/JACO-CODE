; Native Windows setup, built on windows-latest with the exact verified payload.
; Build: ISCC.exe /DJacoVersion=0.23.1 /DPayloadDir=C:\...\payload /DOutputDir=C:\...\out JACO.iss
#ifndef JacoVersion
  #error JacoVersion is required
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
DefaultDirName={autopf}\JACO CODE
DefaultGroupName=JACO CODE
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutputDir}
OutputBaseFilename=JACO-Setup-{#JacoVersion}-win-x64
Compression=lzma2/fast
SolidCompression=no
WizardStyle=modern
CloseApplications=yes
RestartApplications=no
UninstallDisplayName=JACO CODE
UsePreviousAppDir=yes
SetupLogging=yes
SetupIconFile={#PayloadDir}\JACO.ico
UninstallDisplayIcon={app}\JACO.ico
VersionInfoVersion={#JacoVersion}.0
; The Setup.exe does not request elevated permissions on JACO's behalf after installation.
; All running components are unelevated and keep their data in %LOCALAPPDATA%\JACO.

[Files]
Source: "{#PayloadDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion; Excludes: ".env,.git\*,logs\*,.jaco\*,*.log"
Source: "{#SourcePath}Start-JACO.ps1"; DestDir: "{app}\windows\product"; Flags: ignoreversion
Source: "{#SourcePath}JACO-launch.vbs"; DestDir: "{app}\windows\product"; Flags: ignoreversion
Source: "{#SourcePath}version.json"; DestDir: "{app}\windows\product"; Flags: ignoreversion
Source: "{#SourcePath}Stop-JACO-Guardian.ps1"; DestDir: "{app}\windows\product"; Flags: ignoreversion
Source: "{#SourcePath}JACO-guardian-launch.vbs"; DestDir: "{app}\windows\product"; Flags: ignoreversion
Source: "{#SourcePath}aura-computer\*.ps1"; DestDir: "{app}\windows\product\aura-computer"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\JACO CODE"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\windows\product\JACO-launch.vbs"""; WorkingDir: "{app}"; IconFilename: "{app}\JACO.ico"; Comment: "Open JACO CODE and Aura"
Name: "{autodesktop}\JACO CODE"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\windows\product\JACO-launch.vbs"""; WorkingDir: "{app}"; IconFilename: "{app}\JACO.ico"; Tasks: desktopicon
; Run the existing guardian after sign-in without opening GUI or granting new permissions.
Name: "{userstartup}\JACO Health Guardian"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\windows\product\JACO-guardian-launch.vbs"""; WorkingDir: "{app}"; Tasks: guardianautostart

[Tasks]
Name: desktopicon; Description: "Create a desktop shortcut"; GroupDescription: "Additional shortcuts:"
Name: autostart; Description: "Start Aura automatically when I sign in (no browser window)"; GroupDescription: "Startup:"
Name: auracomputer; Description: "Create Aura's own Windows computer (VirtualBox VM; downloads about 5 GB, needs about 40 GB free disk)"; GroupDescription: "Aura's computer:"; Flags: unchecked
Name: guardianautostart; Description: "Resume JACO background missions on Windows sign-in"; GroupDescription: "Background operation:"; Flags: checkedonce

[Registry]
Root: HKLM; Subkey: "Software\JACO CODE"; ValueType: string; ValueName: "InstallRoot"; ValueData: "{app}"; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "JACO CODE"; ValueData: """{sys}\wscript.exe"" ""{app}\windows\product\JACO-launch.vbs"" --background"; Flags: uninsdeletevalue; Tasks: autostart

[Run]
; Long-running and visible: installs VirtualBox if needed, builds the VM and reports progress.
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -NoExit -File ""{app}\windows\product\aura-computer\New-AuraComputer.ps1"""; Description: "Create Aura's computer now"; Flags: postinstall skipifsilent runasoriginaluser nowait; Tasks: auracomputer
Filename: "{sys}\wscript.exe"; Parameters: """{app}\windows\product\JACO-launch.vbs"""; Description: "Launch JACO CODE"; Flags: postinstall skipifsilent runasoriginaluser nowait

[UninstallRun]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File ""{app}\windows\product\Stop-JACO-Guardian.ps1"""; Flags: runhidden
