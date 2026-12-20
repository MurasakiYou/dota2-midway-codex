Set WshShell = CreateObject("WScript.Shell")
Set WshEnv = WshShell.Environment("PROCESS")
On Error Resume Next
WshEnv.Remove("ELECTRON_RUN_AS_NODE")
On Error GoTo 0
strDir = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
WshShell.Run """" & strDir & "\node_modules\electron\dist\electron.exe"" """ & strDir & """", 1, False
