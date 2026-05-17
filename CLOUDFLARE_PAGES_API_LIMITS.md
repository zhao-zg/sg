# Cloudflare Pages Direct Upload API 限制完整参考

## 核心限制

- JWT 有效期: 300 秒
- JWT 使用次数: ~25 次
- 单批文件数: 2000 个 (Windows 1000)
- 单批大小: 40 MiB
- 并发上传: 3 个
- Deployment 文件数: 20,000 (Free) / 100,000 (Pro)

## 问题分析

你的 448 个文件停止问题根本原因:

1. 每个 JWT 只能用 ~25 次
2. 超过 25 次后 API 返回 200 OK 但实际不上传
3. 你的代码每 5 批才刷新 JWT
4. 448 个文件 ≈ 22% 进度，恰好对应第一个 JWT 的限制

## 修复方案

1. 改为每 3 批刷新 JWT（而不是 5 批）
2. 添加 JWT 使用计数，在 20 次时提前刷新
3. 添加 check-missing 重试逻辑
4. 将 BATCH_LIMIT 从 50 MiB 改为 40 MiB

## 参考资源

- wrangler 源码: https://github.com/cloudflare/workers-sdk/blob/main/packages/wrangler/src/pages/upload.ts
- 官方文档: https://developers.cloudflare.com/pages/platform/limits/
- 逆向工程: https://hunterashaw.com/reverse-engineering-the-cloudflare-pages-deployment-api/
