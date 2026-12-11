@echo off
setlocal
REM Install JACO using the official checksum-verifying Windows installer.
REM No administrator access, permanent execution-policy change or embedded credentials.
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop'; $p=Join-Path ([IO.Path]::GetTempPath()) ('jaco-install-'+[guid]::NewGuid().ToString('N')+'.ps1'); try { Invoke-WebRequest -UseBasicParsing -Uri 'https://jacocode.com/install.ps1' -OutFile $p; & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $p; if($LASTEXITCODE -ne 0){exit $LASTEXITCODE} } catch { Write-Error $_; exit 1 } finally { Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue }"
if errorlevel 1 exit /b %ERRORLEVEL%
set "JACO_LAUNCHER=%LOCALAPPDATA%\JACO Lite\bin\jaco-lite.cmd"
if exist "%JACO_LAUNCHER%" (
  start "JACO Lite" /D "%USERPROFILE%" "%JACO_LAUNCHER%"
) else (
  echo JACO Lite was installed, but its launcher was not found at %JACO_LAUNCHER%.
  echo Start JACO Lite from the Start menu, or run jaco-lite in a new terminal.
)
start "" "https://jaco-cloud-relay-validation.onrender.com/link/remote.html"
echo JACO Lite is starting in its own window. Sign in and pair your computer in JACO Cloud.
exit /b 0
