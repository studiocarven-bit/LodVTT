@echo off
title LodVTT
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Download it from https://nodejs.org and try again.
  pause
  exit /b 1
)

if not exist "node_modules\ws" (
  echo First start: installing what the table needs. This takes a few seconds...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo Installing failed. Check your internet connection and try again.
    pause
    exit /b 1
  )
)

node server.js %*
pause
