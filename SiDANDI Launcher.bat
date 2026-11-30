@echo off
setlocal EnableExtensions EnableDelayedExpansion
title SiDANDI Launcher
cd /d "%~dp0"

set "API_PORT=3001"
set "UI_PORT=5173"
REM 0 = hanya komputer ini, 1 = bisa diakses dari jaringan (LAN)
set "LAN=0"
set "OLLAMA_MODEL=qwen2.5-coder:3b"
set "WEB_URL=http://localhost:%UI_PORT%"

REM Pengaturan rahasia (password awal, origin LAN, kredensial R2). File ini jangan di-commit.
if exist "sidandi.env.bat" call "sidandi.env.bat"

REM Baca file .env bila ada (hanya mengisi variabel yang belum terisi)
if exist ".env" (
    for /f "usebackq eol=# tokens=1,* delims==" %%A in (".env") do (
        if not "%%A"=="" (
            set "K=%%A"
            set "V=%%B"
            call :set_if_empty "!K!" "!V!"
        )
    )
)

where node >nul 2>&1 || (echo Node.js belum terpasang. & pause & exit /b 1)
if not exist node_modules (
    echo Menginstal dependensi, mohon tunggu...
    call npm install || (echo npm install gagal. & pause & exit /b 1)
)

REM Hentikan HANYA proses yang memakai port SiDANDI, bukan semua node.exe
call :freeport %API_PORT%
call :freeport %UI_PORT%

REM Pastikan Ollama aktif (jika terpasang)
where ollama >nul 2>&1
if %errorlevel%==0 (
    curl -s http://127.0.0.1:11434/api/tags >nul 2>&1
    if errorlevel 1 (
        start "Ollama-Server" /min ollama serve
        timeout /t 2 /nobreak >nul
    )
)

if "%LAN%"=="1" (set "BIND_HOST=0.0.0.0") else (set "BIND_HOST=127.0.0.1")
set "PREVIEW_SERVER_PORT=%API_PORT%"
set "PREVIEW_SERVER_HOST=%BIND_HOST%"

if not exist "data\accounts.json" (
    echo.
    echo Run pertama: akun awal akan dibuat. Jika password tidak diatur di
    echo sidandi.env.bat, password acak tampil SEKALI di jendela Backend. Catat.
    echo.
)

start "SiDANDI-Backend-%API_PORT%" cmd /k node preview-server.mjs
start "SiDANDI-UI" /min cmd /c npx vite --host %BIND_HOST% --port %UI_PORT% --strictPort

call :waitfor http://127.0.0.1:%API_PORT%/api/health Backend
call :waitfor http://localhost:%UI_PORT% UI
start "" "%WEB_URL%"
exit /b 0

:set_if_empty
set "_k=%~1"
set "_v=%~2"
if "!_k!"=="" exit /b 0
call set "_cur=%%%_k%%%"
if not defined _cur (
    set "!_k!=!_v!"
)
exit /b 0

:freeport
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /R /C:":%1 .*LISTENING"') do taskkill /F /PID %%p >nul 2>&1
exit /b 0

:waitfor
for /l %%i in (1,1,30) do (
    curl -sf -o nul %1 && exit /b 0
    timeout /t 1 /nobreak >nul
)
echo Peringatan: %2 belum merespons. Cek jendela log.
exit /b 0