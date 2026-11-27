@echo off
title SiDANDI Launcher
cd /d "%~dp0"

set "PDF_PORT=3001"
set "UI_PORT=5173"
set "WEB_URL=http://localhost:%UI_PORT%"

REM Tutup proses node lama milik sesi sebelumnya agar tidak dobel
taskkill /F /IM node.exe /T >nul 2>&1

REM Pastikan service Ollama aktif di latar belakang (jika belum jalan)
where ollama >nul 2>&1
if %errorlevel%==0 (
    curl -s http://127.0.0.1:11434/api/tags >nul 2>&1
    if errorlevel 1 (
        start "Ollama-Server" /min ollama serve
        timeout /t 2 /nobreak >nul
    )
)

REM Jalankan Backend Server (port 3001) di jendela terpisah agar log mudah dicek
start "SiDANDI-Backend-3001" cmd /k "cd /d "%~dp0" && set "PREVIEW_SERVER_PORT=%PDF_PORT%" && set "PREVIEW_SERVER_HOST=0.0.0.0" && set "OLLAMA_MODEL=qwen2.5-coder:3b" && node preview-server.mjs"
timeout /t 2 /nobreak >nul

REM Jalankan Vite UI (port 5173) di background (minimized)
start "SiDANDI-UI" /min cmd /c "cd /d "%~dp0" && npx vite --host 0.0.0.0 --port %UI_PORT% --strictPort"

timeout /t 3 /nobreak >nul

start "" "%WEB_URL%"
exit /b 0