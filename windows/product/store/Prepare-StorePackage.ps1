# Stage a real MSIX candidate from the canonical curated Windows payload.
# Partner Center identity and actual Store logos are supplied by the publisher.
# This script does not sign, install, upload or submit anything.
[CmdletBinding(DefaultParameterSetName='Package')]
param(
 [Parameter(Mandatory=$true,ParameterSetName='Package')][string]$IdentityName,
 [Parameter(Mandatory=$true,ParameterSetName='Package')][string]$Publisher,
 [Parameter(Mandatory=$true,ParameterSetName='Package')][string]$PublisherDisplayName,
 [Parameter(Mandatory=$true,ParameterSetName='Package')][string]$Square44Logo,
 [Parameter(Mandatory=$true,ParameterSetName='Package')][string]$Square150Logo,
 [Parameter(Mandatory=$true,ParameterSetName='Package')][string]$StoreLogo,
 [Parameter(Mandatory=$true)][string]$Payload,
 [Parameter(Mandatory=$true,ParameterSetName='Package')][string]$MakeAppxPath,
 [Parameter(Mandatory=$true,ParameterSetName='Package')][string]$CscPath,
 [Parameter(Mandatory=$true,ParameterSetName='Validate')][switch]$ValidatePayloadOnly
)
$ErrorActionPreference='Stop'
if(!$ValidatePayloadOnly -and ($IdentityName -notmatch '^[A-Za-z0-9.-]{3,50}$' -or $Publisher -notmatch '^CN=.+$' -or [string]::IsNullOrWhiteSpace($PublisherDisplayName))){throw 'STORE_PARTNER_CENTER_IDENTITY_REQUIRED'}
$root=Split-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) -Parent
$build=[IO.Path]::GetFullPath((Join-Path $root 'build\windows'))
$payloadFull=[IO.Path]::GetFullPath($Payload)
if(!$payloadFull.StartsWith($build+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'STORE_PAYLOAD_OUTSIDE_BUILD'}
# Do not follow junctions/symlinks into arbitrary user folders, even if a
# lexical path appears under build. Inspect each ancestor and enumerate
# one level at a time, before checking/copying any payload file.
$cursor=$payloadFull
while($cursor -and $cursor.StartsWith($root,[StringComparison]::OrdinalIgnoreCase)){
 $item=Get-Item -LiteralPath $cursor -Force -ErrorAction Stop
 if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'STORE_PAYLOAD_REPARSE_POINT'}
 if($cursor.Equals($root,[StringComparison]::OrdinalIgnoreCase)){break}
 $cursor=Split-Path $cursor -Parent
}
$queue=[Collections.Generic.Queue[string]]::new()
$queue.Enqueue($payloadFull)
while($queue.Count){
 $dir=$queue.Dequeue()
 foreach($entry in Get-ChildItem -LiteralPath $dir -Force){
  if($entry.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'STORE_PAYLOAD_REPARSE_POINT'}
  if($entry.Name -in @('.git','.jaco','.agent-state','.env','.env.local','.env.production','logs') -or (!$entry.PSIsContainer -and $entry.Name -like '*.pem')){throw 'STORE_PAYLOAD_CONTAINS_PRIVATE_OR_MUTABLE_STATE'}
  if($entry.PSIsContainer){$queue.Enqueue($entry.FullName)}
 }
}
foreach($required in @('runtime\dist\server.cjs','runtime\dist\index.html','runtime\release.json','tools\node\node.exe','agents\lib\store-launch.mjs')){if(!(Test-Path -LiteralPath (Join-Path $payloadFull $required) -PathType Leaf)){throw "STORE_PAYLOAD_MISSING:$required"}}
$release=Get-Content -LiteralPath (Join-Path $payloadFull 'runtime\release.json') -Raw | ConvertFrom-Json
if($release.schema -ne 'jaco.full-release/v1' -or $release.version -notmatch '^\d+\.\d+\.\d+$' -or $release.sourceCommit -notmatch '^[a-f0-9]{40}$'){throw 'STORE_PAYLOAD_IDENTITY_INVALID'}
foreach($n in $release.version.Split('.')){[int]$part=0;if(![int]::TryParse($n,[ref]$part) -or $part -gt 65535){throw 'STORE_VERSION_INVALID'}}
if($ValidatePayloadOnly){
 Write-Output "JACO_STORE_PAYLOAD_PREFLIGHT $($release.version) $($release.sourceCommit) NO_PACKAGE_CREATED"
 return
}
$stage=Join-Path $build ("store-stage-"+$release.version+"-"+$release.sourceCommit.Substring(0,12))
$out=Join-Path $build ("JACO-Store-"+$release.version+"-x64.msix")
if((Test-Path -LiteralPath $stage) -or (Test-Path -LiteralPath $out)){throw 'STORE_OUTPUT_EXISTS'}
foreach($file in @($Square44Logo,$Square150Logo,$StoreLogo,$MakeAppxPath,$CscPath)){if(!(Test-Path -LiteralPath $file -PathType Leaf)){throw 'STORE_BUILD_INPUT_MISSING'}}
New-Item -ItemType Directory -Path $stage | Out-Null
Get-ChildItem -LiteralPath $payloadFull -Force | Copy-Item -Destination $stage -Recurse -Force
$logos=Join-Path $stage 'StoreAssets';New-Item -ItemType Directory -Path $logos | Out-Null
Copy-Item -LiteralPath $Square44Logo -Destination (Join-Path $logos 'Square44.png')
Copy-Item -LiteralPath $Square150Logo -Destination (Join-Path $logos 'Square150.png')
Copy-Item -LiteralPath $StoreLogo -Destination (Join-Path $logos 'StoreLogo.png')
& $CscPath /nologo /target:winexe /platform:x64 /r:System.Windows.Forms.dll "/out:$stage\StoreBootstrap.exe" (Join-Path $PSScriptRoot 'StoreBootstrap.cs')
if($LASTEXITCODE -ne 0){throw 'STORE_BOOTSTRAP_COMPILE_FAILED'}
$name=[Security.SecurityElement]::Escape($IdentityName);$pub=[Security.SecurityElement]::Escape($Publisher);$display=[Security.SecurityElement]::Escape($PublisherDisplayName)
@"
<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10" xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10" xmlns:desktop="http://schemas.microsoft.com/appx/manifest/desktop/windows10" xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities" IgnorableNamespaces="uap desktop rescap">
 <Identity Name="$name" Publisher="$pub" Version="$($release.version).0" ProcessorArchitecture="x64"/>
 <Properties><DisplayName>JACO CODE</DisplayName><PublisherDisplayName>$display</PublisherDisplayName><Logo>StoreAssets\StoreLogo.png</Logo></Properties>
 <Dependencies><TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.17763.0" MaxVersionTested="10.0.26100.0"/></Dependencies>
 <Resources><Resource Language="en-us"/></Resources>
 <Applications><Application Id="Jaco" Executable="StoreBootstrap.exe" EntryPoint="Windows.FullTrustApplication">
  <uap:VisualElements DisplayName="JACO CODE" Description="Local agentic workspace and Harness" BackgroundColor="transparent" Square44x44Logo="StoreAssets\Square44.png" Square150x150Logo="StoreAssets\Square150.png"/>
  <Extensions><uap:Extension Category="windows.protocol"><uap:Protocol Name="jaco"><uap:DisplayName>Open JACO CODE</uap:DisplayName></uap:Protocol></uap:Extension>
   <desktop:Extension Category="windows.startupTask" Executable="StoreBootstrap.exe" EntryPoint="Windows.FullTrustApplication"><desktop:StartupTask TaskId="JACOStartup" Enabled="false" DisplayName="JACO CODE"/></desktop:Extension></Extensions>
 </Application></Applications>
 <Capabilities><rescap:Capability Name="runFullTrust"/></Capabilities>
</Package>
"@ | Set-Content -LiteralPath (Join-Path $stage 'AppxManifest.xml') -Encoding UTF8
& $MakeAppxPath pack /d $stage /p $out
if($LASTEXITCODE -ne 0){throw 'STORE_PACKAGE_FAILED'}
Write-Output "JACO_STORE_UNSIGNED_CANDIDATE $($release.version) $($release.sourceCommit) SHA256=$((Get-FileHash -LiteralPath $out -Algorithm SHA256).Hash)"
