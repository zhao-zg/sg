# 快速开始：提交与发布

普通分支推送不发布。开发版仅通过 `dev-build.bat` 或手动运行 `dev-build.yml` 发布（`web` 热更、`apk` 安装包、`both` 两者）。正式版仅通过 `release.bat` 推送版本标签，签名 APK 发布成功后再部署同一提交的站点与热更。

首次配置时，在 GitHub Actions 配置签名和 Cloudflare 凭据，使用 Pages 直接上传，不要另接 Git 自动部署。详见[发布流程](.github/RELEASE_PROCESS.md)。

## 📊 查看部署状态

### Cloudflare Pages（推荐）
1. 访问 https://dash.cloudflare.com/
2. 点击 **Workers & Pages**
3. 选择你的项目
4. 查看 **Deployments** 标签
   - 🟢 绿色勾号 = 部署成功
   - 🟡 黄色圆圈 = 正在部署
   - 🔴 红色叉号 = 部署失败（点击查看日志）

### 部署通知
Cloudflare 会发送邮件通知部署状态（可在设置中配置）

## 常见问题

### Q: 部署失败怎么办？

**A:** 检查以下几点：
1. GitHub Secrets 是否正确设置
2. Cloudflare 项目名称是否匹配
3. 查看 GitHub Actions 日志找出错误原因

### Q: 如何回滚到之前的版本？

**A:** 
1. 在 Cloudflare Pages 项目中
2. 进入 **Deployments** 标签
3. 找到之前的部署
4. 点击 **Rollback to this deployment**

### Q: 如何使用自定义域名？

**A:**
1. 在 Cloudflare Pages 项目设置中
2. 进入 **Custom domains**
3. 添加你的域名
4. 按照提示配置 DNS 记录

### Q: 本地生成的 output 文件夹需要提交吗？

**A:** 不需要。`.gitignore` 已配置忽略 `output` 文件夹，GitHub Actions 会在发布时重新生成。

### Q: 为什么选择 Cloudflare Pages？

**A:** 
- ✅ 完全免费（无限带宽）
- ✅ 全球 CDN 加速
- ✅ 自动 HTTPS
- ✅ 自动构建和部署
- ✅ 支持自定义域名
- ✅ 按正式版本部署

## 高级配置

### 修改构建命令

编辑 `.github/workflows/deploy.yml`：

```yaml
- name: Generate output files
  run: |
    python main.py
    # 添加其他命令
```

### 添加环境变量

在 GitHub Secrets 中添加，然后在工作流中使用：

```yaml
env:
  MY_VAR: ${{ secrets.MY_VAR }}
```

## 获取帮助

- GitHub Actions 文档: https://docs.github.com/actions
- Cloudflare Pages 文档: https://developers.cloudflare.com/pages/
- 项目问题: 在 GitHub 仓库创建 Issue
