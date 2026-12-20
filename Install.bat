@echo off
cd /d "%~dp0"
where npm >nul 2>nul || (
  echo Node.js is required. Install the LTS version from https://nodejs.org then run this again.
  pause
  exit /b 1
)
echo Installing Electron (one time, ~100 MB)...
call npm install || (pause & exit /b 1)
echo.
echo Done. Starting the Dota 2 watcher: the Codex will open whenever Dota 2 starts.
wscript.exe //B "%~dp0scripts\dota_watcher.vbs"
pause
