Option Explicit

Dim WshShell, WshEnv, fso, wmi, scriptPath, scriptsDir, appRoot, electronExe
Set WshShell = CreateObject("WScript.Shell")
Set WshEnv = WshShell.Environment("PROCESS")
Set fso = CreateObject("Scripting.FileSystemObject")

On Error Resume Next
WshEnv.Remove("ELECTRON_RUN_AS_NODE")
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
On Error GoTo 0

If IsEmpty(wmi) Or (wmi Is Nothing) Then
  WScript.Quit 1
End If

scriptPath = WScript.ScriptFullName
scriptsDir = fso.GetParentFolderName(scriptPath)
appRoot = fso.GetParentFolderName(scriptsDir)
electronExe = appRoot & "\node_modules\electron\dist\electron.exe"

' Single-instance guard: exit if another dota_watcher.vbs is already running
Function CountWatcherInstances()
  Dim procs, p, cnt, cmd
  cnt = 0
  On Error Resume Next
  Set procs = wmi.ExecQuery("SELECT CommandLine FROM Win32_Process WHERE Name='wscript.exe'")
  If Err.Number = 0 Then
    For Each p In procs
      cmd = ""
      If Not IsNull(p.CommandLine) Then cmd = LCase(CStr(p.CommandLine))
      If InStr(cmd, "dota_watcher.vbs") > 0 Then
        cnt = cnt + 1
      End If
    Next
  End If
  Err.Clear
  On Error GoTo 0
  CountWatcherInstances = cnt
End Function

If CountWatcherInstances() > 1 Then
  WScript.Quit 0
End If

Function IsDotaRunning()
  Dim procs
  IsDotaRunning = False
  On Error Resume Next
  Set procs = wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE Name='dota2.exe'")
  If Err.Number = 0 Then
    If procs.Count > 0 Then IsDotaRunning = True
  End If
  Err.Clear
  On Error GoTo 0
End Function

Function IsCodexRunning()
  Dim procs, p, cmd, target
  IsCodexRunning = False
  target = LCase(appRoot)
  On Error Resume Next
  Set procs = wmi.ExecQuery("SELECT CommandLine FROM Win32_Process WHERE Name='electron.exe'")
  If Err.Number = 0 Then
    For Each p In procs
      cmd = ""
      If Not IsNull(p.CommandLine) Then cmd = LCase(CStr(p.CommandLine))
      If InStr(cmd, target) > 0 Then
        IsCodexRunning = True
        Exit For
      End If
    Next
  End If
  Err.Clear
  On Error GoTo 0
End Function

Dim wasRunning, nowRunning
wasRunning = False

Do
  nowRunning = IsDotaRunning()

  If nowRunning And Not wasRunning Then
    If fso.FileExists(electronExe) And Not IsCodexRunning() Then
      On Error Resume Next
      WshShell.Run """" & electronExe & """ """ & appRoot & """ --launched-by-dota", 1, False
      Err.Clear
      On Error GoTo 0
    End If
  End If

  wasRunning = nowRunning
  WScript.Sleep 3000
Loop
