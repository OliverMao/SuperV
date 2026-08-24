@echo off
REM h3-web one-click publish launcher -> push-publish.ps1 (all logic lives there)
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0push-publish.ps1" %*
exit /b %errorlevel%
