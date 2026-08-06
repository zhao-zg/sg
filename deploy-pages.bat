@echo off
chcp 65001 >nul
echo === sg-resources Pages (多账户部署) ===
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

:: ── 部署账户1 ──
echo.
echo === [1/2] 部署到账户1 (%CLOUDFLARE_ACCOUNT_ID:~0,8%...) ===
echo [1/1] Deploying resource/ to Cloudflare Pages (%PAGES_PROJECT_NAME%)...
node --max-old-space-size=4096 tools/upload-pages.js %*
if errorlevel 1 (
    echo [Error] 账户1 部署失败
    goto :account2
)
echo ✓ 账户1 部署成功

:account2
:: ── 部署账户2（可选）──
if "%CLOUDFLARE_API_TOKEN_2%"=="" (
    echo.
    echo ℹ️  账户2 凭证未配置（CLOUDFLARE_API_TOKEN_2 / CLOUDFLARE_ACCOUNT_ID_2），跳过
    goto :done
)
if "%CLOUDFLARE_ACCOUNT_ID_2%"=="" (
    echo.
    echo ℹ️  账户2 凭证未配置（CLOUDFLARE_ACCOUNT_ID_2），跳过
    goto :done
)

echo.
echo === [2/2] 部署到账户2 (%CLOUDFLARE_ACCOUNT_ID_2:~0,8%...) ===
setlocal
set CLOUDFLARE_API_TOKEN=%CLOUDFLARE_API_TOKEN_2%
set CLOUDFLARE_ACCOUNT_ID=%CLOUDFLARE_ACCOUNT_ID_2%
node --max-old-space-size=4096 tools/upload-pages.js %*
if errorlevel 1 (
    endlocal
    echo [Error] 账户2 部署失败
    goto :done
)
endlocal
echo ✓ 账户2 部署成功

:done
echo.
echo === Done ===
echo Fill in the Pages domain in config.yaml resourcePages field, then rebuild and publish the app.
pause
