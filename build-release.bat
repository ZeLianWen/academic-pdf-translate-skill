@echo off
cd /d "%~dp0"
node build-release.mjs %*
if errorlevel 1 pause
