# wrangler-retry-deploy.ps1
# 循环运行 wrangler pages deploy，每次跳过已上传文件，直到部署成功
# 用法: powershell -File wrangler-retry-deploy.ps1

$ErrorActionPreference = "Continue"

# 加载 .env
Get-Content "G:\zzg\project\python\sg\.env" | ForEach-Object {
    if ($_ -match '^([^=]+)=(.*)$') {
        Set-Item -Path "Env:$($matches[1])" -Value $matches[2]
    }
}

$stagingDir = "G:\zzg\project\python\sg\cdn-dist\pages-staging"
$logDir = "G:\zzg\project\python\sg\.temp"
$maxAttempts = 50
$attempt = 0
$total_uploaded = 0

Write-Host "=== wrangler retry deploy ==="
Write-Host "Staging dir: $stagingDir"
Write-Host "Max attempts: $maxAttempts"
Write-Host ""

while ($attempt -lt $maxAttempts) {
    $attempt++
    $timestamp = Get-Date -Format "HH:mm:ss"
    Write-Host "[$timestamp] Attempt $attempt/$maxAttempts starting..."

    $attemptLog = "$logDir\wrangler-attempt-$attempt.log"
    $attemptErr = "$logDir\wrangler-attempt-$attempt.err"

    # Run wrangler
    $proc = Start-Process -FilePath "npx" `
        -ArgumentList "wrangler", "pages", "deploy", $stagingDir, `
            "--project-name=sg-resource", `
            "--branch=main", `
            "--commit-dirty" `
        -WorkingDirectory "G:\zzg\project\python\sg" `
        -RedirectStandardOutput $attemptLog `
        -RedirectStandardError $attemptErr `
        -PassThru -NoNewWindow -Wait

    $exitCode = $proc.ExitCode
    Write-Host "[$timestamp] Attempt $attempt exit code: $exitCode"

    # Check log for progress
    if (Test-Path $attemptLog) {
        $logContent = Get-Content $attemptLog -ErrorAction SilentlyContinue
        $lastLines = $logContent | Select-Object -Last 5
        Write-Host "  Last output:"
        $lastLines | ForEach-Object { Write-Host "    $_" }

        # Check for success
        if ($logContent -match "Deployment URL|Deployment Complete|deployed") {
            Write-Host ""
            Write-Host "========================================="
            Write-Host "DEPLOYMENT SUCCESSFUL on attempt $attempt!"
            # Show full relevant output
            $logContent | Select-Object -Last 20 | ForEach-Object { Write-Host "  $_" }
            Write-Host "========================================="
            exit 0
        }
    }

    # Check error
    if (Test-Path $attemptErr) {
        $errContent = Get-Content $attemptErr -ErrorAction SilentlyContinue
        if ($errContent) {
            $errLast = $errContent | Select-Object -Last 3
            Write-Host "  Errors:"
            $errLast | ForEach-Object { Write-Host "    $_" }
        }
    }

    if ($exitCode -ne 0) {
        Write-Host "  Waiting 30 seconds before retry..."
        Start-Sleep -Seconds 30
    }
}

Write-Host ""
Write-Host "Failed after $maxAttempts attempts."
exit 1
