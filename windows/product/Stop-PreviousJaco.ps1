# Setup helper: finds a JACO from ANOTHER folder that is still running (for example a development checkout started
# from C:\JACO-CODE) and, only when told to, stops it so the new installation can use the ports.
#   -Report  lists what would be stopped; exit code 10 when something was found, 0 when nothing was.
#   -Stop    stops exactly what -Report listed. No file is touched, deleted or changed. Exit 11: the port is still held.
# A node.exe process is a candidate only when it is
#   1. the owner of the JACO runtime port, and that port answers like a JACO runtime (identity with success and version), or
#   2. a process named in a JACO service receipt (logs\startup\*.process.json) that is still running, or
#   3. a process whose command line names a JACO folder at a directory boundary together with agents\lib\health-guardian.mjs
#      or local-stack.mjs, or any other node.exe running from that same folder.
# This installation's own folder is never touched, and neither is a folder that only starts with the same letters.
param([switch]$Report, [switch]$Stop, [string]$Port = '3000')
$ErrorActionPreference = 'Stop'
$InstallRoot = (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent).TrimEnd('\')
$Receipts = Join-Path $env:LOCALAPPDATA 'JACO\logs\startup'

function Test-Inside([string]$Text, [string]$Root) {
  # The root must be followed by a backslash, a quote, a space or the end: C:\JACO-CODE does not match C:\JACO-CODE-other.
  return [regex]::IsMatch($Text, '(?i)(^|["\s])' + [regex]::Escape($Root) + '(\\|["\s]|$)')
}
function Test-Own($Process) {
  $exe = [string]$Process.ExecutablePath
  return (Test-Inside ([string]$Process.CommandLine) $InstallRoot) -or $exe.StartsWith($InstallRoot + '\', [StringComparison]::OrdinalIgnoreCase)
}
function Get-RuntimeVersion {
  try { $i = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/runtime/identity" -TimeoutSec 3; if ($i.success -eq $true -and $i.version) { return [string]$i.version } } catch {}
  return ''
}
function Get-Others {
  $nodes = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue)
  $byPid = @{}; foreach ($p in $nodes) { $byPid[[int]$p.ProcessId] = $p }
  $picked = @{}   # pid -> root or ''
  # 1. the runtime port owner, only when it answers like JACO
  if (Get-RuntimeVersion) {
    foreach ($c in @(Get-NetTCPConnection -LocalPort ([int]$Port) -State Listen -ErrorAction SilentlyContinue)) {
      $p = $byPid[[int]$c.OwningProcess]
      if ($p -and -not (Test-Own $p)) { $picked[[int]$p.ProcessId] = '' }
    }
  }
  # 2. processes named by service receipts
  foreach ($f in @(Get-ChildItem -LiteralPath $Receipts -Filter '*.process.json' -ErrorAction SilentlyContinue)) {
    try { $r = Get-Content -LiteralPath $f.FullName -Raw | ConvertFrom-Json; $p = $byPid[[int]$r.pid]; if ($p -and -not (Test-Own $p)) { $picked[[int]$p.ProcessId] = '' } } catch {}
  }
  # 3. folders named by a guardian or launcher, and everything else that runs from them
  $roots = @{}
  foreach ($p in $nodes) {
    $m = [regex]::Match([string]$p.CommandLine, '(?i)([A-Za-z]:\\[^"]*?)\\agents\\lib\\(health-guardian|local-stack)\.mjs')
    if ($m.Success -and -not (Test-Own $p)) { $roots[$m.Groups[1].Value.ToLowerInvariant()] = $m.Groups[1].Value.TrimEnd('\') }
  }
  foreach ($p in $nodes) {
    if (Test-Own $p) { continue }
    foreach ($root in $roots.Values) {
      if ((Test-Inside ([string]$p.CommandLine) $root) -or ([string]$p.ExecutablePath).StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) { $picked[[int]$p.ProcessId] = $root; break }
    }
  }
  return @($picked.Keys | ForEach-Object { [pscustomobject]@{ Pid = $_; Root = $picked[$_]; Guardian = ([string]$byPid[$_].CommandLine) -match 'health-guardian' } })
}
function Test-PortHeld { return [bool](Get-NetTCPConnection -LocalPort ([int]$Port) -State Listen -ErrorAction SilentlyContinue) }

$others = @(Get-Others)
if ($Report) {
  if ($others.Count -eq 0) { exit 0 }
  $version = Get-RuntimeVersion
  $where = @($others | Where-Object { $_.Root } | Select-Object -ExpandProperty Root -Unique) -join ', '
  Write-Output ('{0} JACO process(es){1}{2}' -f $others.Count, $(if ($where) { " from $where" } else { '' }), $(if ($version) { " (JACO $version on port $Port)" } else { '' }))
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
  if (@(Get-Others).Count -gt 0 -or (Test-PortHeld)) { Write-Output 'Some processes did not stop, or the port is still held.'; exit 11 }
  exit 0
}
exit 0
