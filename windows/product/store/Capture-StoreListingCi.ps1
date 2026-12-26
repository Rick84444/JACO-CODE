# Store listing evidence from the ACTUAL installed JACO Core on a disposable
# hosted Windows CI worker. Never capture the user's computer or any other window.
[CmdletBinding()]
param([string]$ExpectedCommit=$env:GITHUB_SHA)
$ErrorActionPreference='Stop'
if($env:GITHUB_ACTIONS -ne 'true' -or $env:GITHUB_EVENT_NAME -ne 'pull_request' -or $env:GITHUB_HEAD_REF -notlike 'aura/store-*'){throw 'STORE_CAPTURE_ISOLATED_CI_ONLY'}
if($ExpectedCommit -notmatch '^[a-f0-9]{40}$'){throw 'STORE_CAPTURE_COMMIT_INVALID'}
$identity=Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/runtime/identity' -TimeoutSec 5
if($identity.success -ne $true -or $identity.sourceCommit -ne $ExpectedCommit){throw 'STORE_CAPTURE_INSTALLED_RUNTIME_MISMATCH'}
$edge=@((Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),(Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe')) | Where-Object {Test-Path -LiteralPath $_ -PathType Leaf} | Select-Object -First 1
if(!$edge){throw 'STORE_CAPTURE_EDGE_NOT_FOUND'}
$root=Split-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) -Parent
$out=Join-Path $root 'build\windows\store-review-capture'
if(Test-Path -LiteralPath $out){throw 'STORE_CAPTURE_OUTPUT_EXISTS'}
New-Item -ItemType Directory -Path $out|Out-Null
$profile=Join-Path $env:RUNNER_TEMP ('store-capture-'+[guid]::NewGuid().ToString('N'))
$png=Join-Path $out 'JACO-Desktop-CI.png'
$args=@('--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions','--hide-scrollbars','--window-size=1600,900','--virtual-time-budget=10000',('--user-data-dir="{0}"' -f $profile),('--screenshot="{0}"' -f $png),'http://127.0.0.1:3000/')
$p=Start-Process -FilePath $edge -ArgumentList $args -PassThru -WindowStyle Hidden
if(!$p.WaitForExit(45000)){Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue;throw 'STORE_CAPTURE_TIMEOUT'}
if($p.ExitCode -ne 0 -or !(Test-Path -LiteralPath $png -PathType Leaf)){throw 'STORE_CAPTURE_IMAGE_MISSING'}
Add-Type -AssemblyName System.Drawing
$i=[System.Drawing.Image]::FromFile($png)
try{
 if($i.Width -lt 1366 -or $i.Height -lt 768 -or (Get-Item -LiteralPath $png).Length -gt 50MB){throw 'STORE_CAPTURE_IMAGE_REQUIREMENTS_FAILED'}
 $receipt=[pscustomobject]@{source='real installed JACO Core on disposable Windows CI, no owner data';sourceCommit=$identity.sourceCommit;runtimeVersion=$identity.version;image='JACO-Desktop-CI.png';width=$i.Width;height=$i.Height;sha256=(Get-FileHash -LiteralPath $png -Algorithm SHA256).Hash;status='VISUAL_REVIEW_REQUIRED_NOT_SUBMITTED'}
 $receipt|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $out 'capture-receipt.json') -Encoding UTF8
 Write-Output ("JACO_STORE_CAPTURE_PNG_REVIEW_REQUIRED "+($receipt|ConvertTo-Json -Compress))
}finally{$i.Dispose()}
# The fresh CI profile is disposable; do not capture its contents or defaults.
if(Test-Path -LiteralPath $profile){Remove-Item -LiteralPath $profile -Recurse -Force -ErrorAction SilentlyContinue}
