# First-logon bootstrap inside Aura's VM (runs as the guest user, elevated, on the desktop).
# Installs JACO (copied from the host's read-only share), Chrome and the Chrome Remote Desktop
# host, configures JACO for this sandbox guest and starts it. Reports each stage to the host
# through the guest property /JACO/AuraGuest/State. Safe to re-run.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$SetupDir = 'C:\ProgramData\JACO\aura-setup'
$AppDir = 'C:\JACO'
$DataDir = Join-Path $env:LOCALAPPDATA 'JACO'
$log = Join-Path $SetupDir 'bootstrap.log'
$control = Join-Path $env:ProgramFiles 'Oracle\VirtualBox Guest Additions\VBoxControl.exe'
function Log($m) { Add-Content -LiteralPath $log -Value ("{0:s} [initialize] {1}" -f (Get-Date), $m); Write-Host $m }
function State($s) { Log "state $s"; if (Test-Path -LiteralPath $control) { & $control guestproperty set /JACO/AuraGuest/State $s | Out-Null } }

function Download($url, $file) {
  for ($i = 1; $i -le 3; $i++) {
    try { Invoke-WebRequest -Uri $url -OutFile $file -UseBasicParsing -TimeoutSec 600; return }
    catch { Log "download attempt $i failed: $($_.Exception.Message)"; Start-Sleep -Seconds (10 * $i) }
  }
  throw "DOWNLOAD_FAILED:$url"
}

function Install-Msi($name, $url) {
  $file = Join-Path $env:TEMP $name
  Download $url $file
  $p = Start-Process msiexec.exe -ArgumentList "/i `"$file`" /qn /norestart" -Wait -PassThru
  # 3010 = installed, restart required later; 1638 = already installed.
  if ($p.ExitCode -notin 0, 3010, 1638) { throw "MSI_FAILED:${name}:$($p.ExitCode)" }
  Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
}

function Set-EnvLine([System.Collections.Generic.List[string]]$lines, $key, $value) {
  for ($i = 0; $i -lt $lines.Count; $i++) { if ($lines[$i] -match "^\s*$([regex]::Escape($key))=") { $lines[$i] = "$key=$value"; return } }
  $lines.Add("$key=$value")
}

try {
  New-Item -ItemType Directory -Force -Path $SetupDir, $DataDir | Out-Null

  State 'COPYING_JACO'
  # robocopy exit codes below 8 are success.
  # Top-level state folders are excluded by full path so same-named folders inside node_modules still copy.
  $share = '\\VBOXSVR\jaco-app'
  & robocopy $share $AppDir /MIR /R:2 /W:5 /NFL /NDL /NJH /NJS /NP /XD .git .agent-state "$share\.jaco" "$share\logs" "$share\build" /XF .env .env.local | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "ROBOCOPY_FAILED:$LASTEXITCODE" }

  $bundledNode = Join-Path $AppDir 'tools\node\node.exe'
  if (Test-Path -LiteralPath $bundledNode) { $node = $bundledNode }
  else {
    State 'INSTALLING_NODE'
    $shasums = (Invoke-WebRequest -Uri 'https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt' -UseBasicParsing).Content
    $line = ($shasums -split "`n" | Where-Object { $_ -match 'node-v[\d.]+-x64\.msi$' } | Select-Object -First 1).Trim()
    $sha, $msi = $line -split '\s+'
    $file = Join-Path $env:TEMP $msi
    Download "https://nodejs.org/dist/latest-v24.x/$msi" $file
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $sha.ToUpperInvariant()) { throw 'NODE_MSI_CHECKSUM_MISMATCH' }
    $p = Start-Process msiexec.exe -ArgumentList "/i `"$file`" /qn /norestart" -Wait -PassThru
    if ($p.ExitCode -notin 0, 3010, 1638) { throw "MSI_FAILED:node:$($p.ExitCode)" }
    $node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
  }

  State 'INSTALLING_CHROME'
  Install-Msi 'chrome.msi' 'https://dl.google.com/dl/chrome/install/googlechromestandaloneenterprise64.msi'
  State 'INSTALLING_REMOTE_DESKTOP_HOST'
  Install-Msi 'crd-host.msi' 'https://dl.google.com/edgedl/chrome-remote-desktop/chromeremotedesktophost.msi'

  State 'CONFIGURING_JACO'
  # Same settings as agents/setup-desktop-agentos.ps1 -EnableSandboxInput, in the data dir
  # JACO reads (JACO_DATA_DIR), so both the installed and the repository layout use them.
  $envPath = Join-Path $DataDir '.env'
  $lines = New-Object 'System.Collections.Generic.List[string]'
  if (Test-Path -LiteralPath $envPath) { foreach ($l in Get-Content -LiteralPath $envPath) { $lines.Add([string]$l) } }
  if (-not ($lines | Where-Object { $_ -match '^JACO_GATEWAY_TOKEN=.{24,}' })) {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create(); try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    Set-EnvLine $lines 'JACO_GATEWAY_TOKEN' ([Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_'))
  }
  $production = Test-Path -LiteralPath (Join-Path $AppDir 'runtime\dist\server.cjs')
  $settings = [ordered]@{
    JACO_RUNTIME_DIR = 'runtime'
    JACO_START_MODE = $(if ($production) { 'production' } else { 'development' })
    JACO_MODEL_PROVIDER = 'aura'
    JACO_EXECUTOR = 'desktop-agentos'
    JACO_AURA_DESKTOP_SANDBOX = 'virtualbox-guest'
    JACO_ALLOW_COORDINATE_FALLBACK = '1'
    JACO_AURA_DESKTOP_SCREEN_VIEW = '1'
    JACO_ALLOW_SHELL_TASKS = '1'
    JACO_LEVEL5_AUTONOMY = '1'
  }
  foreach ($k in $settings.Keys) { Set-EnvLine $lines $k $settings[$k] }
  [System.IO.File]::WriteAllLines($envPath, $lines.ToArray(), (New-Object System.Text.UTF8Encoding($false)))
  [Environment]::SetEnvironmentVariable('JACO_DATA_DIR', $DataDir, 'User')
  $nodeDir = Split-Path $node -Parent
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not ($userPath -split ';' | Where-Object { $_ -eq $nodeDir })) { [Environment]::SetEnvironmentVariable('Path', ($nodeDir + ';' + $userPath).TrimEnd(';'), 'User') }

  # Start Aura's JACO at every sign-in of this guest.
  $launcher = Join-Path $SetupDir 'Start-AuraGuest.ps1'
  $startJaco = Join-Path $AppDir 'windows\product\Start-JACO.ps1'
  if ($production -and (Test-Path -LiteralPath $startJaco) -and (Test-Path -LiteralPath $bundledNode)) {
    $body = "& '$startJaco' -NoBrowser"
  } else {
    $body = "`$env:JACO_DATA_DIR = '$DataDir'; `$env:PATH = '$nodeDir;' + `$env:PATH; Set-Location '$AppDir'; & '$node' agents\lib\local-stack.mjs *>> '$DataDir\aura-guest-stack.log'"
  }
  Set-Content -LiteralPath $launcher -Value $body -Encoding utf8
  Set-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'JACO Aura' -Value "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Minimized -File `"$launcher`""

  State 'STARTING_JACO'
  Start-Process powershell.exe -ArgumentList "-NoProfile -ExecutionPolicy Bypass -WindowStyle Minimized -File `"$launcher`"" -WorkingDirectory $AppDir
  $deadline = (Get-Date).AddMinutes(15)
  $up = $false
  while ((Get-Date) -lt $deadline) {
    try { if ((Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/runtime/identity' -TimeoutSec 5).success) { $up = $true; break } } catch {}
    Start-Sleep -Seconds 10
  }
  if (-not $up) { throw 'RUNTIME_NOT_READY' }

  Unregister-ScheduledTask -TaskName 'JACO Aura Guest Setup' -Confirm:$false -ErrorAction SilentlyContinue
  State 'READY'
  # Open the sign-in page for the one step only a person can do.
  $chrome = Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'
  if (Test-Path -LiteralPath $chrome) { Start-Process $chrome 'https://remotedesktop.google.com/access' }
} catch {
  Log $_.Exception.Message
  State ('FAILED:' + $_.Exception.Message.Substring(0, [Math]::Min(100, $_.Exception.Message.Length)))
  exit 1
}
