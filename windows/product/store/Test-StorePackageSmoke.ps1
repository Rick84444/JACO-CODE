# Windows CI only. Build and unpack a REAL unsigned MSIX using the existing
# curated payload and packaging script. The identity is deliberately test-only:
# not a Partner Center product, not an installer to distribute or publish.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Payload)
$ErrorActionPreference='Stop'
if($env:GITHUB_ACTIONS -ne 'true' -or $env:GITHUB_EVENT_NAME -ne 'pull_request'){throw 'STORE_SMOKE_CI_PULL_REQUEST_ONLY'}
$payloadFull=(Resolve-Path -LiteralPath $Payload).Path
$release=Get-Content -LiteralPath (Join-Path $payloadFull 'runtime\release.json') -Raw | ConvertFrom-Json
if($release.schema -ne 'jaco.full-release/v1' -or $release.version -notmatch '^\d+\.\d+\.\d+$kits=Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
if(!(Test-Path -LiteralPath $kits -PathType Container)){throw 'STORE_WINDOWS_SDK_MAKEAPPX_MISSING'}
$make=Get-ChildItem -LiteralPath $kits -Filter MakeAppx.exe -Recurse -File -ErrorAction Stop |
 Where-Object { $_.Directory.Name -eq 'x64' } | Sort-Object FullName -Descending | Select-Object -First 1
if(!$make){throw 'STORE_WINDOWS_SDK_MAKEAPPX_MISSING'}
$csc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if(!(Test-Path -LiteralPath $csc -PathType Leaf)){throw 'STORE_BOOTSTRAP_CSC_MISSING'}
$root=Split-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) -Parent
$out=Join-Path $root ("build\windows\JACO-Store-"+$release.version+"-x64.msix")
$stage=Join-Path $root ("build\windows\store-stage-"+$release.version+"-"+$release.sourceCommit.Substring(0,12))
if((Test-Path -LiteralPath $out) -or (Test-Path -LiteralPath $stage)){throw 'STORE_SMOKE_OUTPUT_ALREADY_EXISTS'}
$tmp=Join-Path $env:RUNNER_TEMP ('jaco-store-smoke-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
$identity='Jaco.StoreSmoke'
$publisher='CN=JACO STORE SMOKE TEST NOT FOR PUBLICATION'
$display='JACO Store Smoke Test - Not for Publication'
try {
 Add-Type -AssemblyName System.Drawing
 $icon=[System.Drawing.Icon]::new((Join-Path $payloadFull 'JACO.ico'))
 try {
  $source=$icon.ToBitmap()
  try {
   foreach($size in @(44,150,50)){
    $bitmap=[System.Drawing.Bitmap]::new($size,$size)
    try{
     $g=[System.Drawing.Graphics]::FromImage($bitmap)
     try{$g.Clear([System.Drawing.Color]::Transparent);$g.DrawImage($source,0,0,$size,$size)}finally{$g.Dispose()}
     $bitmap.Save((Join-Path $tmp "$size.png"),[System.Drawing.Imaging.ImageFormat]::Png)
    }finally{$bitmap.Dispose()}
   }
  }finally{$source.Dispose()}
 }finally{$icon.Dispose()}
 & (Join-Path $PSScriptRoot 'Prepare-StorePackage.ps1') -IdentityName $identity -Publisher $publisher -PublisherDisplayName $display -Square44Logo (Join-Path $tmp '44.png') -Square150Logo (Join-Path $tmp '150.png') -StoreLogo (Join-Path $tmp '50.png') -Payload $payloadFull -MakeAppxPath $make.FullName -CscPath $csc
 if(!(Test-Path -LiteralPath $out -PathType Leaf)){throw 'STORE_SMOKE_PACKAGE_MISSING'}
 $unpacked=Join-Path $tmp 'unpacked'
 & $make.FullName unpack /p $out /d $unpacked
 if($LASTEXITCODE -ne 0){throw 'STORE_SMOKE_UNPACK_FAILED'}
 [xml]$manifest=Get-Content -LiteralPath (Join-Path $unpacked 'AppxManifest.xml') -Raw
 $id=$manifest.SelectSingleNode("/*[local-name()='Package']/*[local-name()='Identity']")
 if(!$id -or $id.GetAttribute('Name') -ne $identity -or $id.GetAttribute('Publisher') -ne $publisher -or $id.GetAttribute('Version') -ne ($release.version+'.0') -or $id.GetAttribute('ProcessorArchitecture') -ne 'x64'){throw 'STORE_SMOKE_MANIFEST_MISMATCH'}
 foreach($name in @('AppxBlockMap.xml','StoreBootstrap.exe','StoreAssets\Square44.png','StoreAssets\Square150.png','StoreAssets\StoreLogo.png')){
  if(!(Test-Path -LiteralPath (Join-Path $unpacked $name) -PathType Leaf)){throw "STORE_SMOKE_MISSING:$name"}
 }
 foreach($name in @('runtime\dist\server.cjs','runtime\dist\index.html','runtime\release.json','tools\node\node.exe','agents\lib\store-launch.mjs')){
  $before=(Get-FileHash -LiteralPath (Join-Path $payloadFull $name) -Algorithm SHA256).Hash
  $after=(Get-FileHash -LiteralPath (Join-Path $unpacked $name) -Algorithm SHA256).Hash
  if($before -ne $after){throw "STORE_SMOKE_PAYLOAD_MISMATCH:$name"}
 }
 Write-Output "JACO_STORE_MSIX_SMOKE_VERIFIED_TEST_ONLY version=$($release.version).0 source=$($release.sourceCommit) sdk=$($make.VersionInfo.FileVersion) SHA256=$((Get-FileHash -LiteralPath $out -Algorithm SHA256).Hash) NEVER_PUBLISH"
} finally {
 # Only this invocation's unique temporary files and exact CI-generated outputs.
 if(Test-Path -LiteralPath $tmp){Remove-Item -LiteralPath $tmp -Recurse -Force}
 if(Test-Path -LiteralPath $out){Remove-Item -LiteralPath $out -Force}
 if(Test-Path -LiteralPath $stage){Remove-Item -LiteralPath $stage -Recurse -Force}
}
 -or $release.sourceCommit -notmatch '^[a-f0-9]{40}$kits=Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
$make=Get-ChildItem -LiteralPath $kits -Filter MakeAppx.exe -Recurse -File -ErrorAction Stop |
 Where-Object { $_.Directory.Name -eq 'x64' } | Sort-Object FullName -Descending | Select-Object -First 1
if(!$make){throw 'STORE_WINDOWS_SDK_MAKEAPPX_MISSING'}
$csc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if(!(Test-Path -LiteralPath $csc -PathType Leaf)){throw 'STORE_BOOTSTRAP_CSC_MISSING'}
$root=Split-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) -Parent
$out=Join-Path $root ("build\windows\JACO-Store-"+$release.version+"-x64.msix")
$stage=Join-Path $root ("build\windows\store-stage-"+$release.version+"-"+$release.sourceCommit.Substring(0,12))
if((Test-Path -LiteralPath $out) -or (Test-Path -LiteralPath $stage)){throw 'STORE_SMOKE_OUTPUT_ALREADY_EXISTS'}
$tmp=Join-Path $env:RUNNER_TEMP ('jaco-store-smoke-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
$identity='Jaco.StoreSmoke'
$publisher='CN=JACO STORE SMOKE TEST NOT FOR PUBLICATION'
$display='JACO Store Smoke Test - Not for Publication'
try {
 Add-Type -AssemblyName System.Drawing
 $icon=[System.Drawing.Icon]::new((Join-Path $payloadFull 'JACO.ico'))
 try {
  $source=$icon.ToBitmap()
  try {
   foreach($size in @(44,150,50)){
    $bitmap=[System.Drawing.Bitmap]::new($size,$size)
    try{
     $g=[System.Drawing.Graphics]::FromImage($bitmap)
     try{$g.Clear([System.Drawing.Color]::Transparent);$g.DrawImage($source,0,0,$size,$size)}finally{$g.Dispose()}
     $bitmap.Save((Join-Path $tmp "$size.png"),[System.Drawing.Imaging.ImageFormat]::Png)
    }finally{$bitmap.Dispose()}
   }
  }finally{$source.Dispose()}
 }finally{$icon.Dispose()}
 & (Join-Path $PSScriptRoot 'Prepare-StorePackage.ps1') -IdentityName $identity -Publisher $publisher -PublisherDisplayName $display -Square44Logo (Join-Path $tmp '44.png') -Square150Logo (Join-Path $tmp '150.png') -StoreLogo (Join-Path $tmp '50.png') -Payload $payloadFull -MakeAppxPath $make.FullName -CscPath $csc
 if(!(Test-Path -LiteralPath $out -PathType Leaf)){throw 'STORE_SMOKE_PACKAGE_MISSING'}
 $unpacked=Join-Path $tmp 'unpacked'
 & $make.FullName unpack /p $out /d $unpacked
 if($LASTEXITCODE -ne 0){throw 'STORE_SMOKE_UNPACK_FAILED'}
 [xml]$manifest=Get-Content -LiteralPath (Join-Path $unpacked 'AppxManifest.xml') -Raw
 $id=$manifest.SelectSingleNode("/*[local-name()='Package']/*[local-name()='Identity']")
 if(!$id -or $id.GetAttribute('Name') -ne $identity -or $id.GetAttribute('Publisher') -ne $publisher -or $id.GetAttribute('Version') -ne ($release.version+'.0') -or $id.GetAttribute('ProcessorArchitecture') -ne 'x64'){throw 'STORE_SMOKE_MANIFEST_MISMATCH'}
 foreach($name in @('AppxBlockMap.xml','StoreBootstrap.exe','StoreAssets\Square44.png','StoreAssets\Square150.png','StoreAssets\StoreLogo.png')){
  if(!(Test-Path -LiteralPath (Join-Path $unpacked $name) -PathType Leaf)){throw "STORE_SMOKE_MISSING:$name"}
 }
 foreach($name in @('runtime\dist\server.cjs','runtime\dist\index.html','runtime\release.json','tools\node\node.exe','agents\lib\store-launch.mjs')){
  $before=(Get-FileHash -LiteralPath (Join-Path $payloadFull $name) -Algorithm SHA256).Hash
  $after=(Get-FileHash -LiteralPath (Join-Path $unpacked $name) -Algorithm SHA256).Hash
  if($before -ne $after){throw "STORE_SMOKE_PAYLOAD_MISMATCH:$name"}
 }
 Write-Output "JACO_STORE_MSIX_SMOKE_VERIFIED_TEST_ONLY version=$($release.version).0 source=$($release.sourceCommit) sdk=$($make.VersionInfo.FileVersion) SHA256=$((Get-FileHash -LiteralPath $out -Algorithm SHA256).Hash) NEVER_PUBLISH"
} finally {
 # Only this invocation's unique temporary files and exact CI-generated outputs.
 if(Test-Path -LiteralPath $tmp){Remove-Item -LiteralPath $tmp -Recurse -Force}
 if(Test-Path -LiteralPath $out){Remove-Item -LiteralPath $out -Force}
 if(Test-Path -LiteralPath $stage){Remove-Item -LiteralPath $stage -Recurse -Force}
}
 -or $release.sourceCommit -ne $env:GITHUB_SHA){throw 'STORE_SMOKE_SOURCE_IDENTITY_INVALID'}
foreach($n in $release.version.Split('.')){[int]$part=0;if(![int]::TryParse($n,[ref]$part) -or $part -gt 65535){throw 'STORE_SMOKE_VERSION_INVALID'}}
$kits=Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
$make=Get-ChildItem -LiteralPath $kits -Filter MakeAppx.exe -Recurse -File -ErrorAction Stop |
 Where-Object { $_.Directory.Name -eq 'x64' } | Sort-Object FullName -Descending | Select-Object -First 1
if(!$make){throw 'STORE_WINDOWS_SDK_MAKEAPPX_MISSING'}
$csc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if(!(Test-Path -LiteralPath $csc -PathType Leaf)){throw 'STORE_BOOTSTRAP_CSC_MISSING'}
$root=Split-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) -Parent
$out=Join-Path $root ("build\windows\JACO-Store-"+$release.version+"-x64.msix")
$stage=Join-Path $root ("build\windows\store-stage-"+$release.version+"-"+$release.sourceCommit.Substring(0,12))
if((Test-Path -LiteralPath $out) -or (Test-Path -LiteralPath $stage)){throw 'STORE_SMOKE_OUTPUT_ALREADY_EXISTS'}
$tmp=Join-Path $env:RUNNER_TEMP ('jaco-store-smoke-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
$identity='Jaco.StoreSmoke'
$publisher='CN=JACO STORE SMOKE TEST NOT FOR PUBLICATION'
$display='JACO Store Smoke Test - Not for Publication'
try {
 Add-Type -AssemblyName System.Drawing
 $icon=[System.Drawing.Icon]::new((Join-Path $payloadFull 'JACO.ico'))
 try {
  $source=$icon.ToBitmap()
  try {
   foreach($size in @(44,150,50)){
    $bitmap=[System.Drawing.Bitmap]::new($size,$size)
    try{
     $g=[System.Drawing.Graphics]::FromImage($bitmap)
     try{$g.Clear([System.Drawing.Color]::Transparent);$g.DrawImage($source,0,0,$size,$size)}finally{$g.Dispose()}
     $bitmap.Save((Join-Path $tmp "$size.png"),[System.Drawing.Imaging.ImageFormat]::Png)
    }finally{$bitmap.Dispose()}
   }
  }finally{$source.Dispose()}
 }finally{$icon.Dispose()}
 & (Join-Path $PSScriptRoot 'Prepare-StorePackage.ps1') -IdentityName $identity -Publisher $publisher -PublisherDisplayName $display -Square44Logo (Join-Path $tmp '44.png') -Square150Logo (Join-Path $tmp '150.png') -StoreLogo (Join-Path $tmp '50.png') -Payload $payloadFull -MakeAppxPath $make.FullName -CscPath $csc
 if(!(Test-Path -LiteralPath $out -PathType Leaf)){throw 'STORE_SMOKE_PACKAGE_MISSING'}
 $unpacked=Join-Path $tmp 'unpacked'
 & $make.FullName unpack /p $out /d $unpacked
 if($LASTEXITCODE -ne 0){throw 'STORE_SMOKE_UNPACK_FAILED'}
 [xml]$manifest=Get-Content -LiteralPath (Join-Path $unpacked 'AppxManifest.xml') -Raw
 $id=$manifest.SelectSingleNode("/*[local-name()='Package']/*[local-name()='Identity']")
 if(!$id -or $id.GetAttribute('Name') -ne $identity -or $id.GetAttribute('Publisher') -ne $publisher -or $id.GetAttribute('Version') -ne ($release.version+'.0') -or $id.GetAttribute('ProcessorArchitecture') -ne 'x64'){throw 'STORE_SMOKE_MANIFEST_MISMATCH'}
 foreach($name in @('AppxBlockMap.xml','StoreBootstrap.exe','StoreAssets\Square44.png','StoreAssets\Square150.png','StoreAssets\StoreLogo.png')){
  if(!(Test-Path -LiteralPath (Join-Path $unpacked $name) -PathType Leaf)){throw "STORE_SMOKE_MISSING:$name"}
 }
 foreach($name in @('runtime\dist\server.cjs','runtime\dist\index.html','runtime\release.json','tools\node\node.exe','agents\lib\store-launch.mjs')){
  $before=(Get-FileHash -LiteralPath (Join-Path $payloadFull $name) -Algorithm SHA256).Hash
  $after=(Get-FileHash -LiteralPath (Join-Path $unpacked $name) -Algorithm SHA256).Hash
  if($before -ne $after){throw "STORE_SMOKE_PAYLOAD_MISMATCH:$name"}
 }
 Write-Output "JACO_STORE_MSIX_SMOKE_VERIFIED_TEST_ONLY version=$($release.version).0 source=$($release.sourceCommit) sdk=$($make.VersionInfo.FileVersion) SHA256=$((Get-FileHash -LiteralPath $out -Algorithm SHA256).Hash) NEVER_PUBLISH"
} finally {
 # Only this invocation's unique temporary files and exact CI-generated outputs.
 if(Test-Path -LiteralPath $tmp){Remove-Item -LiteralPath $tmp -Recurse -Force}
 if(Test-Path -LiteralPath $out){Remove-Item -LiteralPath $out -Force}
 if(Test-Path -LiteralPath $stage){Remove-Item -LiteralPath $stage -Recurse -Force}
}
