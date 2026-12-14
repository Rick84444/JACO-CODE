# Setup helper: finds a JACO from ANOTHER folder that is still running (for example a development checkout started
# from C:\JACO-CODE) and, only when told to, stops it so the new installation can use the ports.
#   -Report  lists what would be stopped; exit code 10 when something was found, 0 when nothing was.
#   -Stop    stops exactly what -Report listed. No file is touched, deleted or changed.
# Only node.exe processes that belong to a JACO folder (they run agents\lib\health-guardian.mjs or local-stack.mjs
# from it, or a command line inside that folder) are candidates. This installation's own folder is never touched.
param([switch]$Report, [switch]$Stop, [string]$Port = '3000')
$ErrorActionPreference = 'Stop'
$InstallRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent

function Get-Others {
  $nodes = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue)
  $roots = @{}
  foreach ($p in $nodes) {
    $m = [regex]::Match([string]$p.CommandLine, '(?i)([A-Za-z]:\\[^"]*?)\\agents\\lib\\(health-guardian|local-stack)\.mjs')
    if ($m.Success) {
      $root = $m.Groups[1].Value
      if ($root.TrimEnd('\') -ine $InstallRoot.TrimEnd('\') -and -not $root.StartsWith($InstallRoot.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { $roots[$root.ToLowerInvariant()] = $root }
    }
  }
  $found = @()
  foreach ($p in $nodes) {
    foreach ($root in $roots.Values) {
      if (([string]$p.CommandLine).IndexOf($root, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
        $found += [pscustomobject]@{ Pid = [int]$p.ProcessId; Root = $root; Guardian = ([string]$p.CommandLine) -match 'health-guardian' }
        break
      }
    }
  }
  return $found
}
function Get-RunningVersion {
  try { return [string](Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/runtime/identity" -TimeoutSec 3).version } catch { return '' }
}

$others = @(Get-Others)
if ($Report) {
  if ($others.Count -eq 0) { exit 0 }
  $version = Get-RunningVersion
  Write-Output ('{0} process(es) from {1}{2}' -f $others.Count, (($others | Select-Object -ExpandProperty Root -Unique) -join ', '), $(if ($version) { " (JACO $version on port $Port)" } else { '' }))
  exit 10
}
if ($Stop) {
  # Guardians first, otherwise they start the runtime again; then whatever is left. Look again in case one came back.
  for ($round = 0; $round -lt 3; $round++) {
    $others = @(Get-Others)
    if ($others.Count -eq 0) { break }
    foreach ($p in @($others | Sort-Object { -not $_.Guardian })) { Stop-Process -Id $p.Pid -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 2
  }
  if (@(Get-Others).Count -gt 0) { Write-Output 'Some processes did not stop.'; exit 11 }
  exit 0
}
exit 0
