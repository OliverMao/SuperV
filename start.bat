@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist logs mkdir logs
echo Starting h3-web backend on port 8090 ...
echo Log file: logs\server.log
node server\index.js >> logs\server.log 2>&1
pause
