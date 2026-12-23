# Build a curated immutable JACO CODE payload. Run only on a clean GitHub Actions checkout.
param([string]$Destination = (Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) 'build\windows\payload'))
$ErrorActionPreference = 'Stop'
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$Destination = [System.IO.Path]::GetFullPath($Destination)
if ($Destination -eq $root -or -not $Destination.StartsWith((Join-Path $root 'build\windows') + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) { throw 'PAYLOAD_DESTINATION_OUTSIDE_BUILD_DIRECTORY' }
$dist = Join-Path $root 'runtime\dist\server.cjs'
if (-not (Test-Path $dist)) { throw 'PRODUCTION_SERVER_NOT_BUILT' }
if (-not (Test-Path (Join-Path $root 'runtime\dist\index.html'))) { throw 'PRODUCTION_GUI_NOT_BUILT' }
$editor = Join-Path $root 'runtime\dist\jaco-editor.mjs'
if (!(Test-Path -LiteralPath $editor -PathType Leaf)) { throw 'PRODUCTION_EDITOR_MCP_NOT_BUILT' }
$node = (Get-Command node.exe -ErrorAction Stop).Source
if (-not $node) { throw 'NODE_NOT_FOUND' }
$version = & $node -p "require('./runtime/package.json').version"
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^\d+\.\d+\.\d+$') { throw 'INVALID_RUNTIME_VERSION' }
if (Test-Path $Destination) { Remove-Item -LiteralPath $Destination -Recurse -Force }
New-Item -ItemType Directory -Force -Path $Destination | Out-Null
# Exactly the product's runtime, not the repository metadata, CI tokens, developer keys or workspaces.
$dirs = @('agents', 'gateway', 'runtime', 'skills', 'scripts', 'node_modules', 'public')
foreach ($name in $dirs) {
  $source = Join-Path $root $name
  if (-not (Test-Path $source)) { throw "RELEASE_DIRECTORY_MISSING:$name" }
  Copy-Item -LiteralPath $source -Destination (Join-Path $Destination $name) -Recurse -Force
}
# The glass board and the Desktop stage must ship in the payload, not only in the repo:
# 0.25.15 installed without agents/computer-stage.* and without the operator-approval
# vendor module, so the glass could not open and Desktop died on a MIME error.
foreach ($required in @('agents\computer-stage.ps1', 'agents\lib\computer-stage.mjs', 'runtime\dist\operator-stage\vendor\operator-approval.mjs')) {
  if (-not (Test-Path -LiteralPath (Join-Path $Destination $required) -PathType Leaf)) { throw "RELEASE_PAYLOAD_MISSING:$required" }
}# Avatar is off in this release. Historical preview rigs stay in source, not Setup.
# Remove copies only from the clean, validated packaging destination.
foreach ($branding in @('runtime\dist\branding', 'runtime\public\branding')) {
  foreach ($preview in @('aura-office-v40.glb', 'aura-v391.glb')) {
    $previewPath = Join-Path (Join-Path $Destination $branding) $preview
    if (Test-Path -LiteralPath $previewPath -PathType Leaf) { Remove-Item -LiteralPath $previewPath -Force }
  }
}
$stagedEditor = Join-Path $Destination 'runtime\dist\jaco-editor.mjs'
if ((Get-FileHash -LiteralPath $editor).Hash -ne (Get-FileHash -LiteralPath $stagedEditor).Hash) { throw 'PACKAGED_EDITOR_MCP_HASH_MISMATCH' }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'local-mcp-plugin') -Destination (Join-Path $Destination 'local-mcp-plugin') -Recurse -Force
foreach ($name in @('package.json', 'package-lock.json', 'LICENSE')) {
  Copy-Item -LiteralPath (Join-Path $root $name) -Destination (Join-Path $Destination $name) -Force
}
# Both release families carry the immutable commit of the product build.
$sourceCommit = (& git -C $root rev-parse HEAD | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $sourceCommit -notmatch '^[a-f0-9]{40}$') { throw 'WINDOWS_SOURCE_COMMIT_INVALID' }
if ($env:GITHUB_SHA -and $sourceCommit -ne $env:GITHUB_SHA) { throw 'WINDOWS_SOURCE_COMMIT_MISMATCH' }
@{ schema='jaco.full-release/v1'; version=$version; sourceCommit=$sourceCommit } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Destination 'runtime\release.json') -Encoding ascii
$nodeDir = Join-Path $Destination 'tools\node'
New-Item -ItemType Directory -Force -Path $nodeDir | Out-Null
Copy-Item -LiteralPath $node -Destination (Join-Path $nodeDir 'node.exe') -Force
# A one-click full IDE also needs npm for workspace dependency installs and test commands.
$nodeHome = Split-Path $node -Parent
foreach ($command in @('npm.cmd','npx.cmd')) {
  $candidate = Join-Path $nodeHome $command
  if (-not (Test-Path $candidate)) { throw "BUNDLED_NODE_COMMAND_MISSING:$command" }
  Copy-Item -LiteralPath $candidate -Destination (Join-Path $nodeDir $command) -Force
}
$npm = Join-Path $nodeHome 'node_modules\npm'
if (-not (Test-Path $npm)) { throw 'BUNDLED_NPM_PACKAGE_MISSING' }
New-Item -ItemType Directory -Force -Path (Join-Path $nodeDir 'node_modules') | Out-Null
Copy-Item -LiteralPath $npm -Destination (Join-Path $nodeDir 'node_modules\npm') -Recurse -Force

# Guard against secrets or runtime state accidentally packaged by a future git change.
foreach ($dir in @((Join-Path $Destination 'agents'), (Join-Path $Destination 'gateway'), (Join-Path $Destination 'runtime'))) {
  Get-ChildItem -LiteralPath $dir -Recurse -Force -Directory |
    Where-Object { $_.Name -in @('.git', '.jaco', 'logs', '.agent-state', '.env') } |
    Sort-Object FullName -Descending | Remove-Item -Force -Recurse
}
Get-ChildItem -LiteralPath $Destination -Recurse -Force -File |
  Where-Object { $_.Name -in @('.env', '.env.local', '.env.production') -or $_.Name -like '*.pem' } |
  Remove-Item -Force
# Only the staged copy is pruned; release.json above proves the destination is a payload.
& $node (Join-Path $root 'scripts\prune-windows-payload.mjs') $Destination
if ($LASTEXITCODE -ne 0) { throw 'PAYLOAD_PRUNE_FAILED' }
$nodeVersion = & (Join-Path $nodeDir 'node.exe') --version
Write-Host "JACO_WINDOWS_PAYLOAD_READY version=$version node=$nodeVersion"
