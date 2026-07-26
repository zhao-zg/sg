@echo off
chcp 65001 >nul
echo === sg-resources Pages ===
echo.

:: ------------------------------------------------------------------
:: Cloudflare credentials: read from environment or .env file
:: ------------------------------------------------------------------

:: Load from .env if it exists (only sets vars not already in environment)
if exist .env (
    for /f "usebackq tokens=1,* delims==" %%a in (".env") do (
        if not defined %%a set "%%a=%%b"
    )
)

:: Default project name if not set
if not defined PAGES_PROJECT_NAME set PAGES_PROJECT_NAME=sg-resource

:: ------------------------------------------------------------------

if "%CLOUDFLARE_API_TOKEN%"=="" ( echo [Error] CLOUDFLARE_API_TOKEN not set. Set it in environment or create .env file. & pause & exit /b 1 )
if "%CLOUDFLARE_ACCOUNT_ID%"=="" ( echo [Error] CLOUDFLARE_ACCOUNT_ID not set. Set it in environment or create .env file. & pause & exit /b 1 )
if "%PAGES_PROJECT_NAME%"=="" ( echo [Error] PAGES_PROJECT_NAME not set & pause & exit /b 1 )

node --version >nul 2>&1
if errorlevel 1 ( echo [Error] Node.js not found & pause & exit /b 1 )

echo [1/1] Deploying resource/ to Cloudflare Pages (%PAGES_PROJECT_NAME%)...
node --max-old-space-size=4096 tools/upload-pages.js %*
if errorlevel 1 ( echo [Error] Deploy failed & pause & exit /b 1 )

echo.
echo === Done ===
echo Fill in the Pages domain in config.yaml resourcePages field, then rebuild and publish the app.
pause
