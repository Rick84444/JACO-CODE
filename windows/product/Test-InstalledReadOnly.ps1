# Windows CI only: verify per-user Setup and boot the payload read-only as a standard user.
[CmdletBinding(DefaultParameterSetName='Full')]
param(
  [Parameter(Mandatory, ParameterSetName='Full')][string]$InstallDir,
  [Parameter(Mandatory, ParameterSetName='Full')][string]$Installer,
  [Parameter(Mandatory, ParameterSetName='Full')][string]$ExpectedRuntimeVersion,
  [Parameter(Mandatory, ParameterSetName='Full')][string]$ExpectedCommit,
  [Parameter(Mandatory, ParameterSetName='Profile')][switch]$ProfileOnly,
  [Parameter(ParameterSetName='Full')][switch]$PerUserBoot
)
$ErrorActionPreference = 'Stop'
if (!$env:GITHUB_ACTIONS -or $env:RUNNER_OS -ne 'Windows') { throw 'CI_WINDOWS_RUNNER_REQUIRED' }
$install = $null
if ($ProfileOnly) {
  & {
    . (Join-Path $PSScriptRoot 'Test-UpgradeReady.ps1')
    $now = [DateTime]::UtcNow
    $record = @{ pid = 123; birth = $now.ToString('o') }
    $info = @{ ProcessId = 123; CreationDate = $now; ExecutablePath = $node
      CommandLine = '"' + $node + '" dist/server.cjs' }
    if (!(Test-Owner $record $info 'dist/server.cjs')) { throw 'OWN_RUNTIME_REJECTED' }
    foreach ($change in @(@{ProcessId=124}, @{CreationDate=$now.AddSeconds(1)},
        @{ExecutablePath='C:\other\node.exe'}, @{CommandLine='"' + $node + '" other.js dist/server.cjs'})) {
      $copy = $info.Clone()
      foreach ($key in $change.Keys) { $copy[$key] = $change[$key] }
      if (Test-Owner $record $copy 'dist/server.cjs') { throw 'FOREIGN_RUNTIME_ACCEPTED' }
    }
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 3000)
    try {
      $listener.Start()
      & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'Test-UpgradeReady.ps1')
      if ($LASTEXITCODE -ne 31 -or !$listener.Server.IsBound) { throw 'FOREIGN_PORT_NOT_PROTECTED' }
      $global:LASTEXITCODE = 0
    } finally { $listener.Stop() }
  }
}
if (!$ProfileOnly) {
  $install = (Resolve-Path -LiteralPath $InstallDir).Path
  $programFiles = [IO.Path]::GetFullPath($env:ProgramFiles).TrimEnd('\') + '\'
  if (!$install.StartsWith($programFiles, [StringComparison]::OrdinalIgnoreCase)) { throw 'EXPECTED_REAL_PROGRAM_FILES_INSTALL' }
}
$userName = 'jaco-ci-' + [guid]::NewGuid().ToString('N').Substring(0,8)
$password = ConvertTo-SecureString (([guid]::NewGuid().ToString('N')) + 'aA!9') -AsPlainText -Force
$proofDir = Join-Path $env:PUBLIC ('JACO-CI-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $proofDir | Out-Null
$user = New-LocalUser -Name $userName -Password $password -Description 'Temporary JACO standard-user CI fixture'
$userSid = $user.SID.Value
try {
  if (!(Get-LocalGroupMember -SID 'S-1-5-32-545' | Where-Object SID -eq $user.SID)) {
    Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $user
  }
  & icacls.exe $proofDir /grant ('*' + $userSid + ':(OI)(CI)M') | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'CI_PROOF_ACL_FAILED' }
  if ((Get-Service seclogon).StartType -eq 'Disabled') { Set-Service seclogon -StartupType Manual }
  Start-Service seclogon
  $childFile = Join-Path $proofDir 'boot-standard.ps1'
  if (!$ProfileOnly) { Copy-Item -LiteralPath $Installer -Destination (Join-Path $proofDir 'JACO-Setup.exe') }
  @'
param($InstallDir,$ProofDir,$ExpectedSid,$Mode)
$ErrorActionPreference = 'Stop'
try {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = [Security.Principal.WindowsPrincipal]$identity
  if ($identity.User.Value -ne $ExpectedSid -or $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'CI_BOOT_TOKEN_NOT_STANDARD_USER'
  }
  # Secondary logon loads the disposable account's actual Windows profile.
  # Use its SID registration and hive as the source of truth, never the CI runner's environment.
  $registered = Get-ItemPropertyValue -Path ("HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\" + $ExpectedSid) -Name ProfileImagePath
  $profileRoot = [Environment]::ExpandEnvironmentVariables($registered)
  $knownProfile = [Environment]::GetFolderPath('UserProfile', 'DoNotVerify')
  if (!$profileRoot -or $knownProfile -ne $profileRoot -or
      !(Test-Path -LiteralPath $profileRoot -PathType Container) -or
      !(Test-Path -LiteralPath ("Registry::HKEY_USERS\" + $ExpectedSid))) {
    throw 'CI_STANDARD_USER_PROFILE_NOT_LOADED'
  }
  $profilePrefix = [IO.Path]::GetFullPath($profileRoot).TrimEnd('\') + '\'
  # The hosted runner's fresh local account can have a loaded hive without Explorer
  # first-logon shell folders. Seed only missing folders inside that verified profile.
  $env:USERPROFILE = $profileRoot
  $shellFolders = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders'
  function Initialize-CiShellFolder([Environment+SpecialFolder]$known, [string]$name, [string]$relativePath) {
    $directory = [Environment]::GetFolderPath($known, 'Create')
    if (!$directory) {
      $directory = Join-Path $profileRoot $relativePath
      $current = Get-ItemPropertyValue -Path $shellFolders -Name $name -ErrorAction SilentlyContinue
      if ($current -and [Environment]::ExpandEnvironmentVariables($current) -ne $directory) {
        throw 'CI_STANDARD_USER_SHELL_FOLDER_REDIRECTED'
      }
      if (!(Test-Path -LiteralPath $shellFolders)) { New-Item -Path $shellFolders -Force | Out-Null }
      if (!$current) {
        New-ItemProperty -LiteralPath $shellFolders -Name $name -PropertyType ExpandString -Value ('%USERPROFILE%\' + $relativePath) | Out-Null
      }
    }
    if (![IO.Path]::GetFullPath($directory).StartsWith($profilePrefix, [StringComparison]::OrdinalIgnoreCase)) {
      throw 'CI_STANDARD_USER_LOCALAPPDATA_OUTSIDE_PROFILE'
    }
    [void][IO.Directory]::CreateDirectory($directory)
    if (!(Test-Path -LiteralPath $directory -PathType Container)) { throw 'CI_STANDARD_USER_LOCALAPPDATA_MISSING' }
    return $directory
  }
  $local = Initialize-CiShellFolder 'LocalApplicationData' 'Local AppData' 'AppData\Local'
  $env:APPDATA = Initialize-CiShellFolder 'ApplicationData' 'AppData' 'AppData\Roaming'
  $startupDir = Initialize-CiShellFolder 'Startup' 'Startup' 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'
  if (![IO.Path]::GetFullPath($local).StartsWith($profilePrefix, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'CI_STANDARD_USER_LOCALAPPDATA_OUTSIDE_PROFILE'
  }
  $env:LOCALAPPDATA = $local
  # The Inno loader extracts its executable before the requested log exists.
  # Secondary logon may inherit the runner's temp variables. Use an account-owned
  # Windows Temp, and prove that the standard token can actually use it.
  $tempPath = Join-Path $local 'Temp'
  [void][IO.Directory]::CreateDirectory($tempPath)
  $env:TMP = $tempPath
  $env:TEMP = $tempPath
  $actualTemp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
  if ($actualTemp -ne $tempPath) { throw 'CI_STANDARD_USER_WRONG_TEMP' }
  $tempProbe = Join-Path $tempPath ('jaco-ci-temp-' + [guid]::NewGuid().ToString('N') + '.txt')
  [IO.File]::WriteAllText($tempProbe, 'standard-user-temp-ok')
  if ([IO.File]::ReadAllText($tempProbe) -ne 'standard-user-temp-ok') { throw 'CI_STANDARD_USER_TEMP_READBACK_FAILED' }
  Remove-Item -LiteralPath $tempProbe
  Set-Content -LiteralPath (Join-Path $ProofDir 'temp-ok.txt') -Value 'standard-user-temp-ok'
  if ($Mode -eq 'profile') {
    $marker = Join-Path $local ('jaco-ci-profile-' + [guid]::NewGuid().ToString('N') + '.txt')
    [IO.File]::WriteAllText($marker, 'local-app-data-writable')
    Remove-Item -LiteralPath $marker
    Set-Content -LiteralPath (Join-Path $ProofDir 'profile-ok.txt') -Value 'standard-profile-ok'
    exit 0
  }
  $denied = $false
  if ($Mode -eq 'full') {
    $installRuntime = Join-Path $InstallDir 'runtime'
    try { [IO.File]::WriteAllText((Join-Path $installRuntime 'jaco-ci-write-must-fail.txt'),'forbidden') }
    catch {
      if ($_.Exception.GetBaseException() -is [UnauthorizedAccessException]) { $denied = $true }
      else { throw }
    }
    if (!$denied) { throw 'CI_BOOT_PACKAGE_WAS_WRITABLE' }
  }
  $data = Join-Path $local 'JACO'
  $perUser = Join-Path $local 'Programs\JACO CODE'
  $setup = Join-Path $ProofDir 'JACO-Setup.exe'
  $setupArgs = @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/TASKS=guardianautostart')
  $startUp = $null
  $operations = if ($Mode -eq 'per-user') { @('INSTALL') } else { @('INSTALL','REINSTALL') }
  foreach ($operation in $operations) {
    $setupLog = Join-Path $ProofDir ("setup-$operation.log")
    $result = Start-Process -FilePath $setup -ArgumentList ($setupArgs + ('/LOG="{0}"' -f $setupLog)) -PassThru -Wait
    if ($result.ExitCode -ne 0) { throw "CI_STANDARD_USER_SETUP_${operation}_FAILED:$($result.ExitCode)" }
    $startUp = Join-Path $startupDir 'JACO Health Guardian.lnk'
    $registeredPath = Get-ItemPropertyValue -Path 'HKCU:\Software\JACO CODE' -Name 'InstallRoot'
    if ($registeredPath -ne $perUser -or !(Test-Path -LiteralPath (Join-Path $perUser 'runtime\dist\server.cjs'))) {
      throw 'CI_STANDARD_USER_INSTALL_NOT_IN_LOCALAPPDATA'
    }
    if (!(Test-Path -LiteralPath $startUp)) { throw 'CI_STANDARD_USER_STARTUP_LINK_MISSING' }
  }
  $bootRoot = $perUser
  if ($Mode -eq 'full') {
    $remove = Start-Process -FilePath (Join-Path $perUser 'unins000.exe') -ArgumentList $setupArgs[0..2] -PassThru -Wait
    if ($remove.ExitCode -ne 0 -or (Test-Path -LiteralPath $startUp) -or
        (Get-ItemPropertyValue -Path 'HKCU:\Software\JACO CODE' -Name 'InstallRoot' -ErrorAction SilentlyContinue)) {
      throw 'CI_STANDARD_USER_UNINSTALL_FAILED'
    }
    $bootRoot = $InstallDir
  }
  # Reproduce the inherited stale checkout variable; the packaged launcher must ignore it.
  $env:JACO_RUNTIME_DIR = Join-Path $ProofDir 'not-the-installed-runtime'
  Set-Content -LiteralPath (Join-Path $ProofDir 'identity.json') -Value (@{
    standardUser=$true; perUserSetupVerified=$true; installWriteDenied=$denied; dataRoot=$data; bootRoot=$bootRoot
  } | ConvertTo-Json -Compress) -Encoding UTF8
  & (Join-Path $bootRoot 'windows\product\Start-JACO.ps1') -NoBrowser
  exit 0
} catch {
  Set-Content -LiteralPath (Join-Path $ProofDir 'failed.txt') -Value $_.Exception.Message -Encoding UTF8
  exit 1
}
'@ | Set-Content -LiteralPath $childFile -Encoding UTF8
  $credential = [pscredential]::new(('.\' + $userName), $password)
  $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $mode = if ($ProfileOnly) { 'profile' } elseif ($PerUserBoot) { 'per-user' } else { 'full' }
  $installArg = if ($ProfileOnly) { 'profile-only' } else { $install }
  $args = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" "{1}" "{2}" "{3}" "{4}"' -f $childFile,$installArg,$proofDir,$userSid,$mode
  $child = Start-Process -FilePath $powershell -ArgumentList $args -Credential $credential -LoadUserProfile -WindowStyle Hidden -WorkingDirectory $proofDir -PassThru
  if (!$child.WaitForExit(600000)) { throw 'CI_STANDARD_USER_START_TIMED_OUT' }
  $tempVerified = (Get-Content -LiteralPath (Join-Path $proofDir 'temp-ok.txt') -ErrorAction SilentlyContinue) -eq 'standard-user-temp-ok'
  if ($tempVerified) { Write-Host 'JACO_STANDARD_USER_TEMP_WRITE_READ_VERIFIED' }
  if ($child.ExitCode -ne 0) {
    $fail = Get-Content -LiteralPath (Join-Path $proofDir 'failed.txt') -ErrorAction SilentlyContinue
    if ($fail -match '^CI_STANDARD_USER_SETUP_(INSTALL|REINSTALL)_FAILED:') {
      $setupLog = Join-Path $proofDir "setup-$($Matches[1]).log"
      if (Test-Path -LiteralPath $setupLog) {
        Get-Content -LiteralPath $setupLog -Tail 30 | Write-Host
      } else {
        Write-Host 'JACO_SETUP_NO_LOG_CREATED'
      }
    }
    $info = Get-Content -LiteralPath (Join-Path $proofDir 'identity.json') -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
    if ($info.dataRoot) {
      # SEER inherits Workplace's stderr. Report diagnostic categories rather
      # than raw logs, which could contain credentials or private paths.
      foreach ($service in @('runtime','workplace','seer','novaBridge','cdp')) {
        $errPath = Join-Path $info.dataRoot "logs\startup\$service.err.log"
        $details = Get-Content -LiteralPath $errPath -Tail 100 -ErrorAction SilentlyContinue
        if (!$details) { continue }
        $codes = ($details | ForEach-Object {
          [regex]::Matches($_, '\b(?:EPERM|EACCES|EEXIST|EROFS|ENOENT|EADDRINUSE|ERR_MODULE_NOT_FOUND|SQLITE_[A-Z_]+|SEER_TOKEN_REQUIRED_MIN_24)\b').Value
        } | Select-Object -Unique) -join ','
        $state = if (($details -join "`n") -match '\.agent-state') { ':agent-state' } else { '' }
        if ($codes) { Write-Host "CI_STANDARD_USER_SERVICE_LOG:${service}:${codes}$state" }
      }
    }
    throw "CI_STANDARD_USER_START_FAILED:$($child.ExitCode):$fail"
  }
  if (!$tempVerified) { throw 'CI_STANDARD_USER_TEMP_PROOF_MISSING' }
  if ($ProfileOnly) {
    if ((Get-Content -LiteralPath (Join-Path $proofDir 'profile-ok.txt') -ErrorAction SilentlyContinue) -ne 'standard-profile-ok') {
      throw 'CI_STANDARD_USER_PROFILE_PROOF_MISSING'
    }
    Write-Host 'JACO_STANDARD_USER_PROFILE_AND_LOCALAPPDATA_VERIFIED'
    return
  }
  $info = Get-Content -LiteralPath (Join-Path $proofDir 'identity.json') -Raw | ConvertFrom-Json
  if (!$info.standardUser -or !$info.perUserSetupVerified) { throw 'CI_PER_USER_SETUP_NOT_VERIFIED' }
  if (!$PerUserBoot -and !$info.installWriteDenied) { throw 'CI_STANDARD_USER_DENIAL_NOT_VERIFIED' }
  $profile = Get-CimInstance Win32_UserProfile -Filter "SID='$userSid'"
  $expectedBootRoot = if ($PerUserBoot) { Join-Path $profile.LocalPath 'AppData\Local\Programs\JACO CODE' } else { $install }
  if ($info.bootRoot -ne $expectedBootRoot) { throw 'CI_STANDARD_USER_WRONG_BOOT_ROOT' }
  $identity = Invoke-RestMethod 'http://127.0.0.1:3000/api/runtime/identity' -TimeoutSec 5
  if (!$identity.success -or $identity.version -ne $ExpectedRuntimeVersion -or $identity.sourceCommit -ne $ExpectedCommit) { throw 'CI_STANDARD_USER_WRONG_RUNTIME' }
  $gui = Invoke-WebRequest 'http://127.0.0.1:3000/' -UseBasicParsing -TimeoutSec 10
  if ($gui.StatusCode -ne 200 -or $gui.Content -notmatch '<html') { throw 'CI_STANDARD_USER_GUI_NOT_SERVED' }
  $receipt = Get-Content -LiteralPath (Join-Path $info.dataRoot 'logs\startup\runtime.process.json') -Raw | ConvertFrom-Json
  $listener = Get-NetTCPConnection -LocalPort 3000 -State Listen | Select-Object -First 1
  if ($listener.OwningProcess -ne $receipt.pid) { throw 'CI_STANDARD_USER_RUNTIME_NOT_LISTENER_OWNER' }
  $runtime = Get-CimInstance Win32_Process -Filter "ProcessId=$($receipt.pid)"
  if ((Invoke-CimMethod -InputObject $runtime -MethodName GetOwnerSid).Sid -ne $userSid) { throw 'CI_STANDARD_USER_RUNTIME_OWNER_MISMATCH' }
  if (!$runtime.ExecutablePath -or $runtime.ExecutablePath -ne (Join-Path $expectedBootRoot 'tools\node\node.exe')) {
    throw 'CI_STANDARD_USER_WRONG_RUNTIME_EXECUTABLE'
  }
  if (!(Test-Path -LiteralPath (Join-Path $info.dataRoot '.jaco\workspace\events.ndjson'))) { throw 'CI_STANDARD_USER_JOURNAL_NOT_IN_LOCALAPPDATA' }
  $seerState = Join-Path $info.dataRoot '.agent-state\seer\seer.db'
  $seerMemory = Join-Path $info.dataRoot '.jaco\memory\seer'
  if (!(Test-Path -LiteralPath $seerState -PathType Leaf) -or !(Test-Path -LiteralPath $seerMemory -PathType Container)) {
    throw 'CI_STANDARD_USER_SEER_STATE_NOT_IN_LOCALAPPDATA'
  }
  foreach ($rel in @('.agent-state','agents\.agent-state','.jaco\memory\seer')) {
    if (Test-Path -LiteralPath (Join-Path $expectedBootRoot $rel)) { throw "CI_AGENT_STATE_WRITTEN_UNDER_PAYLOAD:$rel" }
  }
  if (Test-Path -LiteralPath (Join-Path $expectedBootRoot 'runtime\.jaco\workspace')) { throw 'CI_JOURNAL_WRITTEN_UNDER_PAYLOAD' }
  if ($PerUserBoot) {
    Write-Host 'JACO_STANDARD_USER_INSTALLED_LOCALAPPDATA_BOOT_VERIFIED'
  } else {
    Write-Host 'JACO_STANDARD_USER_INSTALL_REINSTALL_UNINSTALL_VERIFIED'
    Write-Host 'JACO_STANDARD_USER_PROGRAM_FILES_BOOT_VERIFIED'
  }
} finally {
  # Only processes owned by the disposable CI account are eligible for cleanup.
  Get-CimInstance Win32_Process | ForEach-Object {
    $owner = Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid -ErrorAction SilentlyContinue
    if ($owner.Sid -eq $userSid) { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  }
  Remove-LocalUser -SID $user.SID
}
