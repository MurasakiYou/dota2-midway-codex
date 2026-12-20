Set WshShell = CreateObject("WScript.Shell")
strDir = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
WshShell.Run "wscript.exe //B """ & strDir & "\scripts\dota_watcher.vbs""", 0, False
