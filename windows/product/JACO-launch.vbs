Option Explicit
' Interactive launch opens the GUI and reports failures. "--background" (sign-in autostart) starts
' Aura silently: no browser window and no dialog; failures are written to launcher.log.
Dim shell, fso, root, command, code, background
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(WScript.ScriptFullName)
background = False
If WScript.Arguments.Count > 0 Then
  If WScript.Arguments(0) = "--background" Then background = True
  ' Protocol handler (jaco://start from jacocode.com): the URL only means
  ' "open Desktop". It is never passed to PowerShell or any shell, and no
  ' part of it is executed, so a web page cannot smuggle a command in.
End If
command = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File " & Chr(34) & root & "\Start-JACO.ps1" & Chr(34)
If background Then command = command & " -NoBrowser"
code = shell.Run(command, 0, True)
If code <> 0 And Not background Then
  Dim logPath, reason, stream, line, tail
  logPath = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\JACO\logs\startup\launcher.log"
  reason = ""
  tail = ""
  On Error Resume Next
  If fso.FileExists(logPath) Then
    Set stream = fso.OpenTextFile(logPath, 1)
    Do Until stream.AtEndOfStream
      line = Trim(stream.ReadLine)
      If Len(line) > 0 Then tail = tail & vbCrLf & line
      If Len(tail) > 1200 Then tail = Right(tail, 1200)
    Loop
    stream.Close
  End If
  On Error GoTo 0
  If Len(tail) > 0 Then reason = vbCrLf & vbCrLf & "Reason (last log lines):" & tail
  MsgBox "JACO could not start (exit " & code & ")." & reason & vbCrLf & vbCrLf & "Full log: " & logPath, vbExclamation, "JACO CODE"
End If
