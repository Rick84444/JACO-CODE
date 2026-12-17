' Run the already installed JACO health supervisor on Windows user logon.
' No prompts, second mission runtime, credentials, or elevated process.
Option Explicit
Dim shell, fso, env, root, node, guardian, command
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName)))
' Signed auto-update pointer: supervise the activated side-by-side payload
' when it exists; the base installation remains the fallback.
Dim pointerFile, pointerText, re, matches, candidate
pointerFile = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\JACO\updates\current.json"
If fso.FileExists(pointerFile) Then
  On Error Resume Next
  pointerText = fso.OpenTextFile(pointerFile, 1).ReadAll
  Set re = New RegExp
  re.Pattern = """root""\s*:\s*""([^""]+)"""
  Set matches = re.Execute(pointerText)
  If matches.Count > 0 Then
    candidate = Replace(matches(0).SubMatches(0), "\\", "\")
    ' A pointer that is not newer than this installation is stale (a newer Setup was installed since).
    If fso.FileExists(fso.BuildPath(candidate, "tools\node\node.exe")) And _
       fso.FileExists(fso.BuildPath(candidate, "agents\lib\health-guardian.mjs")) And _
       VersionOf(candidate) > VersionOf(root) Then
      root = candidate
    End If
  End If
  On Error GoTo 0
End If
node = fso.BuildPath(root, "tools\node\node.exe")
guardian = fso.BuildPath(root, "agents\lib\health-guardian.mjs")
If Not fso.FileExists(node) Or Not fso.FileExists(guardian) Then
  WScript.Quit 0
End If
Set env = shell.Environment("PROCESS")
env("JACO_INSTALLED") = "1"
env("JACO_RUNTIME_DIR") = fso.BuildPath(root, "runtime")
env("JACO_DATA_DIR") = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\JACO"
env("JACO_START_MODE") = "production"
env("JACO_NODE_EXECUTABLE") = node
shell.CurrentDirectory = root
command = Chr(34) & node & Chr(34) & " " & Chr(34) & guardian & Chr(34)
shell.Run command, 0, False

' version.json of a payload as one comparable number (major, minor, patch); 0 when unreadable.
Function VersionOf(folder)
  Dim file, rx, found
  VersionOf = 0
  file = fso.BuildPath(folder, "windows\product\version.json")
  If Not fso.FileExists(file) Then Exit Function
  Set rx = New RegExp
  rx.Pattern = """version""\s*:\s*""(\d+)\.(\d+)\.(\d+)"""
  Set found = rx.Execute(fso.OpenTextFile(file, 1).ReadAll)
  If found.Count = 0 Then Exit Function
  VersionOf = CDbl(found(0).SubMatches(0)) * 1000000000000 + CDbl(found(0).SubMatches(1)) * 1000000 + CDbl(found(0).SubMatches(2))
End Function
