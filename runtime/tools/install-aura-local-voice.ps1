# Windows, same Python interpreter used by the JACO voice worker.
$ErrorActionPreference = 'Stop'
$root = Join-Path $HOME '.jaco/voice/piper'
New-Item -ItemType Directory -Force $root | Out-Null
$python = if ($env:JACO_VOICE_PYTHON) { $env:JACO_VOICE_PYTHON } else { 'python' }
$venv = Join-Path $root 'venv'
& $python -m venv $venv
if ($LASTEXITCODE) { throw 'Python virtual environment failed' }
$exe = Join-Path $venv 'Scripts/python.exe'
& $exe -m pip install --disable-pip-version-check piper-tts==1.9.1
if ($LASTEXITCODE) { throw 'Piper installation failed' }
Push-Location $root
try {
    & $exe -m piper_tts.download_voices sv_SE-alma-medium
    if ($LASTEXITCODE) { throw 'Alma download failed' }
    $model = Join-Path $root 'sv_SE-alma-medium.onnx'
    if ((Get-FileHash $model).Hash -ne 'F75455EB6AFEB1DB9E2905D5BD7E4115AFCD3710E0D399B6A40981766D32FEDC') { throw 'Unexpected Alma model version' }
    Write-Output 'Alma installed. Choose Alma (lokal) in JACO Desktop.'
} finally { Pop-Location }
