# Run from the setup payload, never from the previous installation.
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'Programs\JACO CODE'
$node = Join-Path $root 'tools\node\node.exe'
$logs = Join-Path $env:LOCALAPPDATA 'JACO\logs\startup'

function Get-ListenerIds {
  [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
    Where-Object Port -eq 3000 | Select-Object -First 1 | ForEach-Object {
      Get-NetTCPConnection -State Listen -LocalPort 3000 -ErrorAction Stop |
        Select-Object -ExpandProperty OwningProcess -Unique
    }
}

function Test-Owner($record, $processInfo, $entry) {
  if (!$processInfo -or !$record.birth -or $record.pid -ne $processInfo.ProcessId -or
      $processInfo.ExecutablePath -ne $node -or
      $processInfo.CreationDate.ToUniversalTime().ToString('o') -cne $record.birth) { return $false }
  $pattern = '^(?:"' + [regex]::Escape($node) + '"|' + [regex]::Escape($node) +
    ')\s+"?' + [regex]::Escape($entry) + '"?\s*$'
  return $processInfo.CommandLine -match $pattern
}

function Get-OwnedHandle($file, $entry) {
  $path = Join-Path $logs $file
  if (!(Test-Path -LiteralPath $path)) { return }
  $record = Get-Content -Raw -LiteralPath $path | ConvertFrom-Json
  $id = [int]$record.pid
  if ($id -le 0) { return }
  $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
  if (!$proc) { return }
  # Pin the original process object before validating the PID against CIM.
  $null = $proc.Handle
  $info = Get-CimInstance Win32_Process -Filter "ProcessId=$id"
  if ((Test-Owner $record $info $entry) -and !$proc.HasExited) { return $proc }
}

function Invoke-UpgradeCheck {
  $owners = @(Get-ListenerIds)
  $runtime = Get-OwnedHandle 'runtime.process.json' 'dist/server.cjs'
  if ($owners.Count -gt 1 -or ($owners.Count -eq 1 -and (!$runtime -or $owners[0] -ne $runtime.Id))) {
    exit 31
  }
  $guardian = Get-OwnedHandle 'health-guardian.json' (Join-Path $root 'agents\lib\health-guardian.mjs')
  foreach ($proc in @($guardian, $runtime)) {
    if (!$proc -or $proc.HasExited) { continue }
    if ($proc.CloseMainWindow() -and $proc.WaitForExit(5000)) { continue }
    if (!$proc.HasExited) { $proc.Kill() }
    if (!$proc.WaitForExit(5000)) { exit 32 }
  }
  if (@(Get-ListenerIds).Count) { exit 33 }
}
if ($MyInvocation.InvocationName -ne '.') { Invoke-UpgradeCheck }
