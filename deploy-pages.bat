@echo off
chcp 65001 >nul
echo === sg-resources Pages ===
echo.

:: ------------------------------------------------------------------
:: (必填)
:: ------------------------------------------------------------------

:: Cloudflare API Token
set CLOUDFLARE_API_TOKEN=cfut_AjDZDCCvD6XepzW0WX9sVsjWExOMCA80U5ncEGKc1b7ba704

:: Cloudflare Account ID
set CLOUDFLARE_ACCOUNT_ID=076d837b858eccc7476eb4435f370a05

:: Pages project name
set PAGES_PROJECT_NAME=sg-resource

:: ------------------------------------------------------------------

if "%CLOUDFLARE_API_TOKEN%"=="" ( echo [Error] CLOUDFLARE_API_TOKEN not set & pause & exit /b 1 )
if "%CLOUDFLARE_ACCOUNT_ID%"=="" ( echo [Error] CLOUDFLARE_ACCOUNT_ID not set & pause & exit /b 1 )
if "%PAGES_PROJECT_NAME%"=="" ( echo [Error] PAGES_PROJECT_NAME not set & pause & exit /b 1 )

node --version >nul 2>&1
if errorlevel 1 ( echo [Error] Node.js not found & pause & exit /b 1 )

echo [1/1] Deploying resource/ to Cloudflare Pages (%PAGES_PROJECT_NAME%)...
echo 完整日志将写入 upload-pages.log
node --max-old-space-size=4096 tools/upload-pages.js > upload-pages.log 2>&1
set NODE_ERR=%errorlevel%
type upload-pages.log
if %NODE_ERR% neq 0 ( echo [Error] Deploy failed & pause & exit /b 1 )

echo.
echo === Done ===
echo Fill in the Pages domain in config.yaml resourcePages field, then rebuild and publish the app.
pause
