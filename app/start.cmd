@echo off
rem Double-click to start Bill Buddies on this computer. Close this window to stop it.
cd /d "%~dp0"
if not exist "data\bill-buddies.db" node --disable-warning=ExperimentalWarning src\seed.js
echo Open http://localhost:4300 in your browser.
node --disable-warning=ExperimentalWarning src\server.js
pause
