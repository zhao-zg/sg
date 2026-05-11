@echo off
chcp 65001 >nul
echo === sg-resources R2 部署 ===
echo.

:: ══════════════════════════════════════════════════════════════════
:: 配置（必填）
:: ══════════════════════════════════════════════════════════════════

:: R2 存储桶名称（Cloudflare 控制台 → R2 → 存储桶名）
set R2_BUCKET=sg-resources-r2

:: Cloudflare 账户 ID（控制台首页右侧）
set R2_ACCOUNT_ID=e887b4eebd7ccdfd1e7818bfdd391e5b

:: R2 API Token 凭据（控制台 → R2 → 管理 R2 API 令牌 → 创建 API 令牌）
set R2_ACCESS_KEY_ID=f6c44d69f92a9a6a29ddf502a53df635
set R2_SECRET_ACCESS_KEY=2a46357d7acf71f8006e3a3532090ab77b252125403091f06e124ee37b690de9
::cfat_Z5qhencPBanVB5vcthAeRtXR61gwTfJO4TNHVWWX44823579
:: R2 公开访问根 URL（格式：https://pub-xxxx.r2.dev 或自定义域）
:: 填入后会写入 resource-packs.json 的 r2BaseUrl 字段
set R2_BASE_URL=

:: ══════════════════════════════════════════════════════════════════

if "%R2_ACCOUNT_ID%"=="" ( echo [错误] 请先填写 R2_ACCOUNT_ID & pause & exit /b 1 )
if "%R2_ACCESS_KEY_ID%"=="" ( echo [错误] 请先填写 R2_ACCESS_KEY_ID & pause & exit /b 1 )
if "%R2_SECRET_ACCESS_KEY%"=="" ( echo [错误] 请先填写 R2_SECRET_ACCESS_KEY & pause & exit /b 1 )

:: ── 检查 Node.js ─────────────────────────────────────────────────
node --version >nul 2>&1
if errorlevel 1 (
    echo [错误] 未找到 Node.js，请安装后重试
    pause & exit /b 1
)

:: ── 安装依赖 ─────────────────────────────────────────────────────
if not exist "node_modules\archiver" (
    echo [1/3] 安装依赖...
    call npm install
    if errorlevel 1 ( echo [错误] npm install 失败 & pause & exit /b 1 )
) else (
    echo [1/3] 依赖已就绪
)

:: ── 打包资源 ─────────────────────────────────────────────────────
echo [2/3] 打包 MP3 / PDF 资源（可能需要数分钟）...
node tools/pack-resources.js
if errorlevel 1 ( echo [错误] 打包失败 & pause & exit /b 1 )

:: ── 上传全部文件到 R2（S3 分片协议，支持大文件）───────────────────
echo.
echo [3/3] 上传到 R2 (%R2_BUCKET%)（大文件使用分片上传）...
node tools/upload-r2.js
if errorlevel 1 ( echo [错误] 上传失败 & pause & exit /b 1 )

echo.
echo === 部署完成 ===
if not "%R2_BASE_URL%"=="" (
    echo 清单 URL: %R2_BASE_URL%/resource-packs.json
) else (
    echo 提示：R2_BASE_URL 未填写，请在 index.html 的 CX_SERVERS.r2 中手动填入公开访问 URL
)
pause
