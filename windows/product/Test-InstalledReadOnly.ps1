# Windows CI only: verify per-user Setup and boot the payload read-only as a standard user.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$InstallDir,[Parameter(Mandatory)][string]$Installer,[Parameter(Mandatory)][string]$ExpectedRuntimeVersion,[Parameter(Mandatory)][string]$ExpectedCommit)
$ErrorActionPreference = 'Stop'
if (!$env:GITHUB_ACTIONS -or $env:RUNNER_OS -ne 'Windows') { throw 'CI_WINDOWS_RUNNER_REQUIRED' }
$install = (Resolve-Path -LiteralPath $InstallDir).Path
$programFiles = [IO.Path]::GetFullPath($env:ProgramFiles).TrimEnd('\') + '\'
if (!$install.StartsWith($programFiles, [StringComparison]::OrdinalIgnoreCase)) { throw 'EXPECTED_REAL_PROGRAM_FILES_INSTALL' }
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
  # Secondary logon loads a profile, but doesn't guarantee a fresh local account
  # has the on-disk Windows profile and shell folders of an ordinary installation.
  Add-Type -TypeDefinition @"
using System.Runtime.InteropServices;
using System.Text;
public static class JacoCiUserProfile
{
    [DllImport("userenv.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    public static extern int CreateProfile(string userSid, string userName, StringBuilder profilePath, uint size);
}
"@
  $profileBuffer = [Text.StringBuilder]::new(1024)
  $hr = [JacoCiUserProfile]::CreateProfile($userSid, $userName, $profileBuffer, [uint32]$profileBuffer.Capacity)
  if ($hr -ne 0) { throw ('CI_STANDARD_USER_PROFILE_CREATION_FAILED:0x{0:X8}' -f $hr) }
  $profileRoot = $profileBuffer.ToString()
  $registeredProfile = Get-CimInstance Win32_UserProfile -Filter "SID='$userSid'"
  if (!$profileRoot -or $registeredProfile.LocalPath -ne $profileRoot -or $profileRoot -eq $env:USERPROFILE) {
    throw 'CI_STANDARD_USER_PROFILE_NOT_OWNED_BY_FIXTURE'
  }
  & icacls.exe $proofDir /grant ('*' + $userSid + ':(OI)(CI)M') | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'CI_PROOF_ACL_FAILED' }
  if ((Get-Service seclogon).StartType -eq 'Disabled') { Set-Service seclogon -StartupType Manual }
  Start-Service seclogon
  $childFile = Join-Path $proofDir 'boot-standard.ps1'
  Copy-Item -LiteralPath $Installer -Destination (Join-Path $proofDir 'JACO-Setup.exe')
  @'
param($InstallDir,$ProofDir,$ExpectedSid,$ExpectedProfile)
$ErrorActionPreference = 'Stop'
try {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = [Security.Principal.WindowsPrincipal]$identity
  if ($identity.User.Value -ne $ExpectedSid -or $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'CI_BOOT_TOKEN_NOT_STANDARD_USER'
  }
  $installRuntime = Join-Path $InstallDir 'runtime'
  $denied = $false
  try { [IO.File]::WriteAllText((Join-Path $installRuntime 'jaco-ci-write-must-fail.txt'),'forbidden') }
  catch {
    if ($_.Exception.GetBaseException() -is [UnauthorizedAccessException]) { $denied = $true }
    else { throw }
  }
  if (!$denied) { throw 'CI_BOOT_PACKAGE_WAS_WRITABLE' }
  $profileRoot = [Environment]::GetFolderPath('UserProfile', 'DoNotVerify')
  if ($profileRoot -ne $ExpectedProfile -or !(Test-Path -LiteralPath "Registry::HKEY_USERS\$ExpectedSid")) {
    throw 'CI_STANDARD_USER_PROFILE_NOT_LOADED'
  }
  $local = [Environment]::GetFolderPath('LocalApplicationData', 'Create')
  if (!$local -or !(Test-Path -LiteralPath $local -PathType Container)) {
    throw 'CI_STANDARD_USER_LOCALAPPDATA_MISSING'
  }
  $profilePrefix = [IO.Path]::GetFullPath($ExpectedProfile).TrimEnd('\') + '\'
  if (![IO.Path]::GetFullPath($local).StartsWith($profilePrefix, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'CI_STANDARD_USER_LOCALAPPDATA_OUTSIDE_PROFILE'
  }
  $env:LOCALAPPDATA = $local
  $data = Join-Path $local 'JACO'
  $perUser = Join-Path $local 'Programs\JACO CODE'
  $setup = Join-Path $ProofDir 'JACO-Setup.exe'
  $setupArgs = @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/TASKS=guardianautostart')
  $startUp = $null
  foreach ($operation in @('INSTALL','REINSTALL')) {
    $setupLog = Join-Path $ProofDir ("setup-$operation.log")
    $result = Start-Process -FilePath $setup -ArgumentList ($setupArgs + ('/LOG="{0}"' -f $setupLog)) -PassThru -Wait
    if ($result.ExitCode -ne 0) { throw "CI_STANDARD_USER_SETUP_${operation}_FAILED:$($result.ExitCode)" }
    $startUp = Join-Path ([Environment]::GetFolderPath('Startup')) 'JACO Health Guardian.lnk'
    $registeredPath = Get-ItemPropertyValue -Path 'HKCU:\Software\JACO CODE' -Name 'InstallRoot'
    if ($registeredPath -ne $perUser -or !(Test-Path -LiteralPath (Join-Path $perUser 'runtime\dist\server.cjs'))) {
      throw 'CI_STANDARD_USER_INSTALL_NOT_IN_LOCALAPPDATA'
    }
    if (!(Test-Path -LiteralPath $startUp)) { throw 'CI_STANDARD_USER_STARTUP_LINK_MISSING' }
  }
  $remove = Start-Process -FilePath (Join-Path $perUser 'unins000.exe') -ArgumentList $setupArgs[0..2] -PassThru -Wait
  if ($remove.ExitCode -ne 0 -or (Test-Path -LiteralPath $startUp) -or
      (Get-ItemPropertyValue -Path 'HKCU:\Software\JACO CODE' -Name 'InstallRoot' -ErrorAction SilentlyContinue)) {
    throw 'CI_STANDARD_USER_UNINSTALL_FAILED'
  }
  # Reproduce the inherited stale checkout variable; the packaged launcher must ignore it.
  $env:JACO_RUNTIME_DIR = Join-Path $ProofDir 'not-the-installed-runtime'
  Set-Content -LiteralPath (Join-Path $ProofDir 'identity.json') -Value (@{
    standardUser=$true; perUserSetupVerified=$true; installWriteDenied=$true; dataRoot=$data
  } | ConvertTo-Json -Compress) -Encoding UTF8
  & (Join-Path $InstallDir 'windows\product\Start-JACO.ps1') -NoBrowser
  exit 0
} catch {
  Set-Content -LiteralPath (Join-Path $ProofDir 'failed.txt') -Value $_.Exception.Message -Encoding UTF8
  exit 1
}
'@ | Set-Content -LiteralPath $childFile -Encoding UTF8
  $credential = [pscredential]::new(('.\' + $userName), $password)
  $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $args = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" "{1}" "{2}" "{3}" "{4}"' -f $childFile,$install,$proofDir,$userSid,$profileRoot
  $child = Start-Process -FilePath $powershell -ArgumentList $args -Credential $credential -LoadUserProfile -WindowStyle Hidden -WorkingDirectory $proofDir -PassThru
  if (!$child.WaitForExit(600000)) { throw 'CI_STANDARD_USER_START_TIMED_OUT' }
  if ($child.ExitCode -ne 0) {
    $fail = Get-Content -LiteralPath (Join-Path $proofDir 'failed.txt') -ErrorAction SilentlyContinue
    if ($fail -match '^CI_STANDARD_USER_SETUP_(INSTALL|REINSTALL)_FAILED:') {
      Get-Content -LiteralPath (Join-Path $proofDir "setup-$($Matches[1]).log") -Tail 30 -ErrorAction SilentlyContinue | Write-Host
    }
    $info = Get-Content -LiteralPath (Join-Path $proofDir 'identity.json') -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
    if ($info.dataRoot) {
      Get-Content -LiteralPath (Join-Path $info.dataRoot 'logs\startup\runtime.err.log') -Tail 30 -ErrorAction SilentlyContinue | Write-Host
    }
    throw "CI_STANDARD_USER_START_FAILED:$($child.ExitCode):$fail"
  }
  $info = Get-Content -LiteralPath (Join-Path $proofDir 'identity.json') -Raw | ConvertFrom-Json
  if (!$info.standardUser -or !$info.installWriteDenied) { throw 'CI_STANDARD_USER_DENIAL_NOT_VERIFIED' }
  if (!$info.perUserSetupVerified) { throw 'CI_PER_USER_SETUP_NOT_VERIFIED' }
  Write-Host 'JACO_STANDARD_USER_INSTALL_REINSTALL_UNINSTALL_VERIFIED'
  $identity = Invoke-RestMethod 'http://127.0.0.1:3000/api/runtime/identity' -TimeoutSec 5
  if (!$identity.success -or $identity.version -ne $ExpectedRuntimeVersion -or $identity.sourceCommit -ne $ExpectedCommit) { throw 'CI_STANDARD_USER_WRONG_RUNTIME' }
  $gui = Invoke-WebRequest 'http://127.0.0.1:3000/' -UseBasicParsing -TimeoutSec 10
  if ($gui.StatusCode -ne 200 -or $gui.Content -notmatch '<html') { throw 'CI_STANDARD_USER_GUI_NOT_SERVED' }
  $receipt = Get-Content -LiteralPath (Join-Path $info.dataRoot 'logs\startup\runtime.process.json') -Raw | ConvertFrom-Json
  $listener = Get-NetTCPConnection -LocalPort 3000 -State Listen | Select-Object -First 1
  if ($listener.OwningProcess -ne $receipt.pid) { throw 'CI_STANDARD_USER_RUNTIME_NOT_LISTENER_OWNER' }
  $runtime = Get-CimInstance Win32_Process -Filter "ProcessId=$($receipt.pid)"
  if ((Invoke-CimMethod -InputObject $runtime -MethodName GetOwnerSid).Sid -ne $userSid) { throw 'CI_STANDARD_USER_RUNTIME_OWNER_MISMATCH' }
  if (!(Test-Path -LiteralPath (Join-Path $info.dataRoot '.jaco\workspace\events.ndjson'))) { throw 'CI_STANDARD_USER_JOURNAL_NOT_IN_LOCALAPPDATA' }
  if (Test-Path -LiteralPath (Join-Path $install 'runtime\.jaco\workspace')) { throw 'CI_JOURNAL_WRITTEN_UNDER_PROGRAM_FILES' }
  Write-Host 'JACO_STANDARD_USER_PROGRAM_FILES_BOOT_VERIFIED'
} finally {
  # Only processes owned by the disposable CI account are eligible for cleanup.
  Get-CimInstance Win32_Process | ForEach-Object {
    $owner = Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid -ErrorAction SilentlyContinue
    if ($owner.Sid -eq $userSid) { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  }
  Remove-LocalUser -SID $user.SID
}
