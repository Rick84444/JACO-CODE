# Windows observation diagnostic

Build with the Windows .NET Framework 4.8 x64 compiler from this directory.

```powershell
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
& $csc /r:System.Management.dll /r:System.Web.Extensions.dll /out:tests.exe /main:ReceiverTests Receiver.cs ReceiverTests.cs
if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
.\tests.exe
& $csc /r:System.Management.dll /r:System.Web.Extensions.dll /out:Receiver.exe Receiver.cs
```

The development build has no pinned extension and always replies false. It does not register a native host or modify permissions. The production package would need to pin the approved extension ID using JacoPortalExtensionId assembly metadata and an exact allowed origin, with a verified installation path. Only direct Chrome parents at the system path are recognized. An intermediary process, a background service worker or a different foreground HWND fails closed.

A match only describes message shape and process association. It cannot authenticate the signed-in account, prove a live document at dispatch or replace a selected-window grant. Do not use the boolean as authorization. An authenticated channel to Desktop and independent live Windows verification remain outstanding.
