# Runs inside Aura's VM at the end of the unattended Windows install (as SYSTEM).
# Copies the bootstrap locally, keeps the desktop awake and unlocked (a locked screen blinds
# Laser Vision), signs Aura in automatically and schedules the first-logon bootstrap.
$ErrorActionPreference = 'Stop'
$Target = 'C:\ProgramData\JACO\aura-setup'
New-Item -ItemType Directory -Force -Path $Target | Out-Null
$log = Join-Path $Target 'bootstrap.log'
function Log($m) { Add-Content -LiteralPath $log -Value ("{0:s} [register] {1}" -f (Get-Date), $m) }
$control = Join-Path $env:ProgramFiles 'Oracle\VirtualBox Guest Additions\VBoxControl.exe'
function State($s) { Log "state $s"; if (Test-Path -LiteralPath $control) { & $control guestproperty set /JACO/AuraGuest/State $s | Out-Null } }

try {
  Copy-Item -Path '\\VBOXSVR\jaco-setup\*' -Destination $Target -Recurse -Force
  $guest = Get-Content -LiteralPath (Join-Path $Target 'guest.json') -Raw | ConvertFrom-Json
  State 'REGISTERING'

  # Always signed in, never asleep or locked: Aura works on this desktop.
  $winlogon = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
  Set-ItemProperty $winlogon -Name AutoAdminLogon -Value '1'
  Set-ItemProperty $winlogon -Name DefaultUserName -Value $guest.user
  Set-ItemProperty $winlogon -Name DefaultPassword -Value $guest.password
  Set-ItemProperty $winlogon -Name DefaultDomainName -Value $env:COMPUTERNAME
  New-Item -Path 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Personalization' -Force | Out-Null
  Set-ItemProperty 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Personalization' -Name NoLockScreen -Value 1 -Type DWord
  foreach ($setting in 'monitor-timeout-ac', 'standby-timeout-ac', 'hibernate-timeout-ac', 'disk-timeout-ac') { & powercfg /change $setting 0 | Out-Null }

  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Normal -File `"$Target\Initialize-AuraGuest.ps1`""
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $guest.user
  $principal = New-ScheduledTaskPrincipal -UserId $guest.user -LogonType Interactive -RunLevel Highest
  Register-ScheduledTask -TaskName 'JACO Aura Guest Setup' -Action $action -Trigger $trigger -Principal $principal -Force | Out-Null
  State 'WAITING_FOR_FIRST_LOGON'
} catch {
  Log $_.Exception.Message
  State ('FAILED:REGISTER:' + $_.Exception.Message.Substring(0, [Math]::Min(80, $_.Exception.Message.Length)))
  exit 1
}
