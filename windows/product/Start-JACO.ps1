# JACO CODE installed Windows launcher. Always runs unelevated after setup.
# Code and data use separate roots; secrets, workspaces and logs stay under LocalAppData\JACO.
param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$InstallRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$DataRoot = Join-Path $env:LOCALAPPDATA 'JACO'
# Signed auto-update activates a side-by-side payload by pointer; user data
# stays under $DataRoot either way. A pointer that does not verify against
# the payload's own release identity is ignored, never trusted blindly.
try {
  $pointerFile = Join-Path $DataRoot 'updates\current.json'
  if (Test-Path -LiteralPath $pointerFile) {
    $pointer = Get-Content -LiteralPath $pointerFile -Raw | ConvertFrom-Json
    $candidate = [string]$pointer.root
    if ($candidate -and $candidate -ne $InstallRoot -and
        (Test-Path -LiteralPath (Join-Path $candidate 'runtime\dist\server.cjs')) -and
        (Test-Path -LiteralPath (Join-Path $candidate 'tools\node\node.exe'))) {
      $release = Get-Content -LiteralPath (Join-Path $candidate 'runtime\release.json') -Raw | ConvertFrom-Json
      if ($release.version -eq [string]$pointer.version -and $release.sourceCommit -match '^[a-f0-9]{40}$') {
        $InstallRoot = $candidate
      }
    }
  }
} catch {}
$Node = Join-Path $InstallRoot 'tools\node\node.exe'
$EnvPath = Join-Path $DataRoot '.env'
if (-not (Test-Path -LiteralPath $Node)) {
  # Setup holds node.exe aside while it replaces files, and leaves it so if it could not finish.
  $unfinished = 'JACO is being installed, or Setup did not finish. Wait until Setup is done. If no Setup is running, run JACO Setup again. Your saved data is not touched.'
  try {
    New-Item -ItemType Directory -Force -Path (Join-Path $DataRoot 'logs\startup') | Out-Null
    Add-Content -LiteralPath (Join-Path $DataRoot 'logs\startup\launcher.log') -Value $unfinished -Encoding UTF8
  } catch {}
  throw "$unfinished JACO bundled Node.js is missing: $Node"
}
if (-not (Test-Path -LiteralPath (Join-Path $InstallRoot 'runtime\dist\server.cjs'))) { throw 'JACO production runtime is missing.' }
New-Item -ItemType Directory -Force -Path $DataRoot | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $DataRoot 'logs\startup') | Out-Null

# Preserve existing credentials/settings on upgrades. Do not make a writable .env in the application payload.
if (-not (Test-Path -LiteralPath $EnvPath)) {
  $bytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  $token = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')
  $settings = @(
    "JACO_GATEWAY_TOKEN=$token",
    'JACO_RUNTIME_DIR=runtime',
    'JACO_START_MODE=production',
    # JACO starts its GUI without assuming that Ollama is installed. Models connect through GUI.
    'JACO_MODEL_PROVIDER=aura'
  )
  [System.IO.File]::WriteAllLines($EnvPath, $settings, (New-Object System.Text.UTF8Encoding($false)))
}
$env:JACO_DATA_DIR = $DataRoot
$env:JACO_START_MODE = 'production'
$env:JACO_INSTALLED = '1'
$env:JACO_RUNTIME_DIR = Join-Path $InstallRoot 'runtime'
$env:JACO_NODE_EXECUTABLE = $Node
$env:PATH = (Split-Path $Node -Parent) + [System.IO.Path]::PathSeparator + $env:PATH
$entry = Join-Path $InstallRoot 'agents\lib\local-stack.mjs'
$args = @($entry)
if (-not $NoBrowser) { $args += '--open' }
# Independent unelevated monitor survives closing the GUI; its PID/birth lock prevents duplicates.
$guardian = Join-Path $InstallRoot 'agents\lib\health-guardian.mjs'
if (Test-Path -LiteralPath $guardian) {
  try {
    $quotedGuardian = '"' + $guardian + '"'
    Start-Process -FilePath $Node -ArgumentList $quotedGuardian -WorkingDirectory $InstallRoot -WindowStyle Hidden
  } catch {
    Add-Content -Path (Join-Path $DataRoot 'logs\startup\launcher.log') -Value ('GUARDIAN_LAUNCH_FAILED: ' + $_.Exception.Message)
  }
}
Push-Location $InstallRoot
try {
  $launchStarted = [DateTimeOffset]::UtcNow
  & $Node @args 2>&1 | Out-File -FilePath (Join-Path $DataRoot 'logs\startup\launcher.log') -Encoding utf8 -Append
  $launchExitCode = $LASTEXITCODE
  if ($launchExitCode -ne 0) {
    # Optional services can be DEGRADED during onboarding. A failed mandatory
    # service or a healthy server from a different installation is not success.
    $validCore = $false
    try {
      $logs = Join-Path $DataRoot 'logs\startup'
      $startup = Get-Content -LiteralPath (Join-Path $logs 'status.json') -Raw | ConvertFrom-Json
      $observed = @($startup.services | Where-Object { $_.id -eq 'runtime' -and $_.state -eq 'READY' })[0]
      # SEER/Nova degrade visibly; only Workplace+Runtime gate Desktop/Link start.
      $mandatoryReady = @('workplace', 'runtime' | Where-Object {
        $id = $_
        !($startup.services | Where-Object { $_.id -eq $id -and $_.state -eq 'READY' })
      }).Count -eq 0
      if ($startup.schema -ne 'jaco.local-startup/v1' -or $startup.state -ne 'DEGRADED' -or
          [DateTimeOffset]::Parse($startup.completedAt) -lt $launchStarted -or !$observed -or
          !$mandatoryReady -or $startup.ui.state -ne 'HTTP_READY') { throw 'STARTUP_MANDATORY_SERVICES_NOT_READY' }
      $receipt = Get-Content -LiteralPath (Join-Path $logs 'runtime.process.json') -Raw | ConvertFrom-Json
      $process = Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$receipt.pid)" -ErrorAction Stop
      $runtimeUrl = [Uri]$observed.url
      if (!$runtimeUrl.IsLoopback -or $runtimeUrl.Scheme -ne 'http') { throw 'STARTUP_IDENTITY_NOT_LOCAL' }
      $listener = @(Get-NetTCPConnection -LocalPort $runtimeUrl.Port -State Listen | Where-Object {
        $_.OwningProcess -eq [int]$receipt.pid -and $_.LocalAddress -eq '127.0.0.1'
      })
      $identity = Invoke-RestMethod -Uri $runtimeUrl -TimeoutSec 5
      $expected = Get-Content -LiteralPath (Join-Path $InstallRoot 'runtime\release.json') -Raw | ConvertFrom-Json
      $validCore = ($process -and $process.ExecutablePath -eq $Node -and $listener.Count -eq 1 -and
          $expected.schema -eq 'jaco.full-release/v1' -and $expected.sourceCommit -match '^[a-f0-9]{40}$' -and
          $identity.success -eq $true -and $identity.version -eq $expected.version -and
          $identity.sourceCommit -eq $expected.sourceCommit)
    } catch {}
    if (!$validCore) { throw "JACO startup blocked (exit $launchExitCode). See $DataRoot\logs\startup\launcher.log" }
    Add-Content -Path (Join-Path $DataRoot 'logs\startup\launcher.log') -Value 'JACO Core is available for onboarding. Optional services are not fully READY.'
    $global:LASTEXITCODE = 0
  }
} finally { Pop-Location }
