@echo off
setlocal enabledelayedexpansion
title SiDANDI LAN Launcher
cd /d "%~dp0"

set "PDF_PORT=3001"
set "UI_PORT=5173"
set "AI_MODEL=qwen2.5-coder:3b"
set "LAN_IP="

for /f "tokens=2 delims=:" %%A in ('ipconfig ^| findstr /i "IPv4"') do (
    set "CANDIDATE=%%A"
    set "CANDIDATE=!CANDIDATE: =!"
    if not "!CANDIDATE!"=="" if "!LAN_IP!"=="" (
        set "LAN_IP=!CANDIDATE!"
    )
)

taskkill /F /IM node.exe /T >nul 2>&1

where ollama >nul 2>&1
if %errorlevel%==0 (
    curl -s http://127.0.0.1:11434/api/tags >nul 2>&1
    if errorlevel 1 (
        start "Ollama-Server" /min ollama serve
        timeout /t 2 /nobreak >nul
    )
)

start "SiDANDI PDF Server" cmd /k "cd /d "%~dp0" && set "PREVIEW_SERVER_PORT=%PDF_PORT%" && set "PREVIEW_SERVER_HOST=0.0.0.0" && set "OLLAMA_MODEL=%AI_MODEL%" && node preview-server.mjs"

timeout /t 2 /nobreak >nul

start "SiDANDI Web UI (LAN)" cmd /k "cd /d "%~dp0" && npx vite --host 0.0.0.0 --port %UI_PORT% --strictPort"

timeout /t 3 /nobreak >nul

if defined LAN_IP (
    set "TARGET_URL=http://!LAN_IP!:%UI_PORT%"
) else (
    set "TARGET_URL=http://localhost:%UI_PORT%"
)

echo Membuka SiDANDI pada: %TARGET_URL%
start "" "%TARGET_URL%"
exit /b 0