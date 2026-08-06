@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
echo === sg-resource Pages Auto-Deploy (多账户) ===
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

:: ── 部署函数 ──
set MAX_RETRIES=10

:deploy_account1
echo.
echo === 部署到账户1 ===
set RETRY=0

:loop1
set /a RETRY+=1
echo.
echo === [账户1] Attempt !RETRY!/%MAX_RETRIES% ===
node --max-old-space-size=4096 tools/upload-pages.js
if errorlevel 1 (
    if !RETRY! lss %MAX_RETRIES% (
        echo.
        echo [Retry] Upload failed, waiting 30s before retry...
        timeout /t 30 /nobreak >nul
        goto loop1
    )
    echo [FAILED] 账户1 Max retries reached.
    goto :check_account2
)
echo ✓ 账户1 部署成功

:check_account2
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

:deploy_account2
echo.
echo === 部署到账户2 ===
setlocal
set CLOUDFLARE_API_TOKEN=%CLOUDFLARE_API_TOKEN_2%
set CLOUDFLARE_ACCOUNT_ID=%CLOUDFLARE_ACCOUNT_ID_2%
set RETRY=0

:loop2
set /a RETRY+=1
echo.
echo === [账户2] Attempt !RETRY!/%MAX_RETRIES% ===
node --max-old-space-size=4096 tools/upload-pages.js
if errorlevel 1 (
    if !RETRY! lss %MAX_RETRIES% (
        echo.
        echo [Retry] Upload failed, waiting 30s before retry...
        timeout /t 30 /nobreak >nul
        goto loop2
    )
    echo [FAILED] 账户2 Max retries reached.
    endlocal
    goto :done
)
echo ✓ 账户2 部署成功
endlocal

:done
echo.
echo === Deployment completed ===
endlocal
exit /b 0
