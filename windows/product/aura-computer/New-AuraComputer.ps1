# Creates Aura's own Windows computer: a VirtualBox VM with an unattended Windows install,
# guest additions and a first-logon bootstrap that installs JACO, Chrome and the Chrome Remote
# Desktop host inside the guest and starts Aura there with continuous Laser Vision.
#
# Runs as the signed-in user. VirtualBox installation (if missing) asks for Windows UAC consent.
# Windows itself is not redistributed: by default the official Windows 11 Enterprise evaluation
# ISO is downloaded from Microsoft, or pass -IsoPath for your own licensed ISO.
[CmdletBinding()]
param(
  [string]$VMName = 'JACO-Aura-Computer',
  [string]$IsoPath,
  # JACO to copy into the guest: the installed product (default) or a repository checkout.
  [string]$AppRoot = (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent),
  [int]$MemoryMB = 0,
  [int]$Cpus = 0,
  [int]$DiskGB = 64,
  [int]$ImageIndex = 0,
  [int]$TimeoutMinutes = 180,
  [switch]$NoWait,
  # Started from the Start menu: explain the cost and ask before anything is installed or downloaded.
  [switch]$Ask,
  [switch]$Force
)
$ErrorActionPreference = 'Stop'
$EvalIsoUrl = 'https://go.microsoft.com/fwlink/?linkid=2289031&clcid=0x409&culture=en-us&country=us'
$StateProperty = '/JACO/AuraGuest/State'
$WorkRoot = Join-Path $env:LOCALAPPDATA 'JACO\aura-computer'
$resume = $false

function Step($text) { Write-Host ''; Write-Host "== $text" -ForegroundColor Cyan }
function Fail($code, $hint) { Write-Host ''; Write-Host "AURA_COMPUTER_FAILED: $code" -ForegroundColor Red; if ($hint) { Write-Host $hint }; exit 1 }

function Find-VBoxManage {
  $candidates = @()
  if ($env:VBOX_MSI_INSTALL_PATH) { $candidates += (Join-Path $env:VBOX_MSI_INSTALL_PATH 'VBoxManage.exe') }
  if ($env:VBOX_INSTALL_PATH) { $candidates += (Join-Path $env:VBOX_INSTALL_PATH 'VBoxManage.exe') }
  $candidates += (Join-Path $env:ProgramFiles 'Oracle\VirtualBox\VBoxManage.exe')
  foreach ($c in $candidates) { if ($c -and (Test-Path -LiteralPath $c)) { return $c } }
  return $null
}

function VBox {
  $output = & $script:VBoxManage @args 2>&1
  if ($LASTEXITCODE -ne 0) { throw ("VBoxManage " + ($args -join ' ') + " failed: " + (($output | Out-String).Trim())) }
  return $output
}

function New-Password {
  $chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'.ToCharArray()
  $bytes = New-Object byte[] 24
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  return -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
}

if ($Ask) {
  Write-Host "This creates a virtual machine: a separate Windows computer in a window, where Aura can work without touching yours."
  Write-Host 'It installs VirtualBox if needed, downloads about 5 GB and needs about 41 GB of free disk space and 8 GB of memory.'
  if ((Read-Host 'Continue? Type y for yes') -notmatch '^\s*[yY]') { Write-Host 'Nothing was changed.'; exit 0 }
}

# --- 1. VirtualBox --------------------------------------------------------------------------
Step 'VirtualBox'
$script:VBoxManage = Find-VBoxManage
if (-not $script:VBoxManage) {
  $winget = Get-Command winget.exe -ErrorAction SilentlyContinue
  if (-not $winget) { Fail 'VIRTUALBOX_MISSING' 'Install VirtualBox from https://www.virtualbox.org/wiki/Downloads and run this again.' }
  Write-Host 'Installing VirtualBox (Windows will ask for permission)...'
  & $winget.Source install --id Oracle.VirtualBox -e --silent --accept-source-agreements --accept-package-agreements
  $script:VBoxManage = Find-VBoxManage
  if (-not $script:VBoxManage) { Fail 'VIRTUALBOX_INSTALL_FAILED' 'Install VirtualBox manually and run this again.' }
}
Write-Host ("VirtualBox " + ((& $script:VBoxManage --version) | Out-String).Trim())

# --- 2. Host resources ----------------------------------------------------------------------
Step 'Host resources'
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$ramGB = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB, 1)
if ($cpu.VirtualizationFirmwareEnabled -eq $false) { Fail 'CPU_VIRTUALIZATION_DISABLED' 'Enable virtualization (SVM/VT-x) in the BIOS/UEFI settings.' }
if ($MemoryMB -le 0) { $MemoryMB = if ($ramGB -ge 16) { 6144 } elseif ($ramGB -ge 12) { 4096 } else { 3072 } }
if ($Cpus -le 0) { $Cpus = [math]::Max(2, [math]::Min(4, [int]($cpu.NumberOfLogicalProcessors / 3))) }
if ($ramGB -lt 8 -and -not $Force) { Fail 'HOST_MEMORY_TOO_LOW' "This computer has $ramGB GB RAM; Aura's computer needs a host with at least 8 GB. Use -Force to try anyway." }

$machineFolder = (((VBox list systemproperties) | Select-String '^Default machine folder:\s+(.+)$').Matches[0].Groups[1].Value).Trim()
$needGB = 35 + $(if ($IsoPath) { 0 } else { 6 })
$drive = Get-PSDrive -Name ([System.IO.Path]::GetPathRoot($machineFolder).Substring(0,1))
$freeGB = [math]::Floor($drive.Free / 1GB)
Write-Host "RAM $ramGB GB -> VM $MemoryMB MB, $Cpus CPUs. VM folder $machineFolder ($freeGB GB free, ~$needGB GB needed)."
if ($freeGB -lt $needGB -and -not $Force) {
  Fail 'HOST_DISK_TOO_SMALL' "Free at least $needGB GB on $($drive.Name):, or change VirtualBox's default machine folder (File > Preferences) to a larger disk."
}

# --- 3. Existing VM -------------------------------------------------------------------------
$existing = (VBox list vms) | Select-String -SimpleMatch "`"$VMName`""
if ($existing) {
  Write-Host "VM $VMName already exists; not recreating it."
  if (-not $NoWait) { $resume = $true } else { exit 0 }
}

if (-not $resume) {
  if (-not (Test-Path -LiteralPath (Join-Path $AppRoot 'agents\desktop-agentos.mjs'))) { Fail 'JACO_APP_NOT_FOUND' "No JACO found at $AppRoot. Pass -AppRoot." }

  # --- 4. Windows ISO -----------------------------------------------------------------------
  Step 'Windows installation image'
  if ($IsoPath) {
    if (-not (Test-Path -LiteralPath $IsoPath)) { Fail 'ISO_NOT_FOUND' $IsoPath }
    $IsoPath = (Resolve-Path -LiteralPath $IsoPath).Path
  } else {
    $isoDir = Join-Path $WorkRoot 'iso'
    New-Item -ItemType Directory -Force -Path $isoDir | Out-Null
    $IsoPath = Join-Path $isoDir 'Windows11-Enterprise-Evaluation-en-us.iso'
    if (-not (Test-Path -LiteralPath $IsoPath) -or (Get-Item -LiteralPath $IsoPath).Length -lt 4GB) {
      Write-Host 'Downloading Windows 11 Enterprise evaluation (about 5 GB, 90-day evaluation from Microsoft)...'
      Start-BitsTransfer -Source $EvalIsoUrl -Destination $IsoPath -DisplayName 'Aura computer: Windows ISO' -Priority Foreground
    }
    if ((Get-Item -LiteralPath $IsoPath).Length -lt 4GB) { Fail 'ISO_DOWNLOAD_INCOMPLETE' "Delete $IsoPath and run this again." }
  }
  Write-Host "ISO: $IsoPath"

  # --- 5. Guest bootstrap files -------------------------------------------------------------
  Step 'Guest bootstrap'
  $setupDir = Join-Path $WorkRoot "$VMName\setup"
  New-Item -ItemType Directory -Force -Path $setupDir | Out-Null
  foreach ($name in 'Register-AuraGuest.ps1', 'Initialize-AuraGuest.ps1') {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $setupDir $name) -Force
  }
  $password = New-Password
  # Guest-only account of an isolated VM; kept in the current user's LocalAppData.
  @{ schema = 'jaco.aura-guest/v1'; user = 'aura'; password = $password; vmName = $VMName } |
    ConvertTo-Json | Set-Content -LiteralPath (Join-Path $setupDir 'guest.json') -Encoding utf8
  $passwordFile = Join-Path $setupDir 'password.txt'
  [System.IO.File]::WriteAllText($passwordFile, $password)

  # --- 6. VM ------------------------------------------------------------------------------------
  Step "Creating VM $VMName"
  # --default applies VirtualBox's Windows 11 profile: EFI, TPM 2.0, secure boot, graphics.
  VBox createvm --name $VMName --ostype Windows11_64 --register --default | Out-Null
  VBox modifyvm $VMName --memory $MemoryMB --cpus $Cpus --vram 128 --clipboard-mode disabled --drag-and-drop disabled --audio-enabled off | Out-Null
  $info = VBox showvminfo $VMName --machinereadable
  $vmDir = Split-Path (($info | Select-String '^CfgFile="(.+)"$').Matches[0].Groups[1].Value) -Parent
  # --default already adds a SATA controller (a second one is refused); attach the disk to it.
  $controller = ($info | Select-String '^storagecontrollername0="(.+)"$').Matches[0].Groups[1].Value
  if (-not $controller) { $controller = 'SATA'; VBox storagectl $VMName --name $controller --add sata --controller IntelAhci --bootable on | Out-Null }
  $disk = Join-Path $vmDir "$VMName.vdi"
  VBox createmedium disk --filename $disk --size ($DiskGB * 1024) --format VDI --variant Standard | Out-Null
  VBox storageattach $VMName --storagectl $controller --port 0 --device 0 --type hdd --medium $disk | Out-Null
  # Read-only shares: the bootstrap scripts and the JACO build that is copied into the guest.
  VBox sharedfolder add $VMName --name 'jaco-setup' --hostpath $setupDir --readonly --automount | Out-Null
  VBox sharedfolder add $VMName --name 'jaco-app' --hostpath $AppRoot --readonly --automount | Out-Null

  # --- 7. Unattended Windows install -------------------------------------------------------------
  Step 'Starting unattended Windows installation'
  $unattended = @(
    'unattended', 'install', $VMName, "--iso=$IsoPath", '--user=aura', "--user-password-file=$passwordFile",
    '--full-user-name=Aura', '--install-additions', '--locale=en_US', '--country=US',
    "--time-zone=$((Get-TimeZone).Id)", '--hostname=aura-computer.local',
    '--post-install-command=powershell.exe -NoProfile -ExecutionPolicy Bypass -File \\VBOXSVR\jaco-setup\Register-AuraGuest.ps1',
    '--start-vm=gui'
  )
  if ($ImageIndex -gt 0) { $unattended += "--image-index=$ImageIndex" }
  VBox @unattended | Out-Null
  Remove-Item -LiteralPath $passwordFile -Force
  Write-Host 'The VM window shows Windows installing. Do not type in it; this takes 20-60 minutes.'
}

if ($NoWait) { Write-Host "Started. Progress: VBoxManage guestproperty get $VMName $StateProperty"; exit 0 }

# --- 8. Wait for the guest to report its bootstrap state ------------------------------------------
Step 'Waiting for Aura''s computer'
$deadline = (Get-Date).AddMinutes($TimeoutMinutes)
$last = ''
while ((Get-Date) -lt $deadline) {
  $value = ((& $script:VBoxManage guestproperty get $VMName $StateProperty 2>$null) | Out-String).Trim()
  $state = if ($value -match '^Value:\s*(.+)$') { $Matches[1].Trim() } else { 'INSTALLING_WINDOWS' }
  if ($state -ne $last) { Write-Host ("{0:HH:mm:ss}  {1}" -f (Get-Date), $state); $last = $state }
  if ($state -eq 'READY') {
    Write-Host ''
    Write-Host "Aura's computer is ready. JACO runs inside $VMName with continuous Laser Vision." -ForegroundColor Green
    Write-Host 'Last step (yours): in the VM, open Chrome at https://remotedesktop.google.com/access, sign in and turn on remote access.'
    Write-Host 'After that you can watch and take over Aura from any device through Chrome Remote Desktop.'
    exit 0
  }
  if ($state -like 'FAILED*') { Fail $state "Guest log: C:\ProgramData\JACO\aura-setup\bootstrap.log inside the VM." }
  Start-Sleep -Seconds 20
}
Fail 'GUEST_BOOTSTRAP_TIMEOUT' "Last state: $last. The VM keeps running; check its window."
