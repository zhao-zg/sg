@echo off
chcp 65001 >nul
echo === sg-resource Pages Auto-Deploy ===
echo.

:: Load from .env if it exists (only sets vars not already in environment)
if exist .env (
    for /f "usebackq tokens=1,* delims==" %%a in (".env") do (
        if not defined %%a set "%%a=%%b"
    )
)

:: Default project name if not set
if not defined PAGES_PROJECT_NAME set PAGES_PROJECT_NAME=sg-resource

if "%CLOUDFLARE_API_TOKEN%"=="" ( echo [Error] CLOUDFLARE_API_TOKEN not set. Set it in environment or create .env file. & exit /b 1 )
if "%CLOUDFLARE_ACCOUNT_ID%"=="" ( echo [Error] CLOUDFLARE_ACCOUNT_ID not set. Set it in environment or create .env file. & exit /b 1 )

set MAX_RETRIES=10
set RETRY=0

:loop
set /a RETRY+=1
echo.
echo === Attempt %RETRY%/%MAX_RETRIES% ===
node --max-old-space-size=4096 tools/upload-pages.js
if errorlevel 1 (
    if %RETRY% lss %MAX_RETRIES% (
        echo.
        echo [Retry] Upload failed, waiting 30s before retry...
        timeout /t 30 /nobreak >nul
        goto loop
    )
    echo [FAILED] Max retries reached.
    exit /b 1
)

echo.
echo === Deployment successful! ===
exit /b 0
