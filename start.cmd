@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Install Node.js 22+ first & pause & exit /b 1)
if not exist node_modules\playwright-core call npm ci
if not exist node_modules\playwright-core (pause & exit /b 1)
node server.js --open
if errorlevel 1 pause
