---
AIGC:
  ContentProducer: '001191110102MAD55U9H0F10002'
  ContentPropagator: '001191110102MAD55U9H0F10002'
  Label: '1'
  ProduceID: '4a8a9a1d-b4df-46ef-bb70-94565e09eb9a'
  PropagateID: '4a8a9a1d-b4df-46ef-bb70-94565e09eb9a'
  ReservedCode1: '34da33af-59d4-45be-a6ec-a8c2b203c3c2'
  ReservedCode2: '34da33af-59d4-45be-a6ec-a8c2b203c3c2'
---

# 部署到 Cloudflare Pages

本项目配置了自动部署到 Cloudflare Pages。Cloudflare Pages 会直接连接你的 GitHub 仓库，每次推送时自动构建并部署。

## 一键部署设置（只需设置一次）

### 步骤 1: 推送代码到 GitHub

首先确保代码已推送到 GitHub：

```bash
git push origin main
```

### 步骤 2: 在 Cloudflare 连接 GitHub 仓库

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/)
2. 点击左侧菜单 **Workers & Pages**
3. 点击 **Create application** → **Pages** → **Connect to Git**
4. 选择 **GitHub**，授权 Cloudflare 访问你的 GitHub
5. 选择你的仓库（例如：`cx-training`）
6. 配置构建设置：
   - **Production branch**: `main`
   - **Framework preset**: `None`
   - **Build command**: `chmod +x build.sh && ./build.sh`
   - **Build output directory**: `output`
   - **Root directory**: `/` (保持默认)
   
   **注意**：Cloudflare Pages 目前不支持分离的构建和部署命令，使用 `build.sh` 包含完整流程。

7. 展开 **Environment variables (advanced)**，添加：
   - Variable name: `PYTHON_VERSION`, Value: `3.9`
   - Variable name: `DEBIAN_FRONTEND`, Value: `noninteractive`
8. 点击 **Save and Deploy**

**重要提示**：
- ⚠️ Cloudflare Pages 构建环境没有 sudo 权限，无法安装 LibreOffice
- ✅ **请确保所有文档都是 `.docx` 格式**（不要使用 `.doc` 格式）
- ✅ 如果有 `.doc` 文件，请在本地用 Word 转换为 `.docx` 后再推送

### 步骤 3: 等待首次部署完成

Cloudflare 会自动：
1. 克隆你的仓库
2. 安装 Python 依赖（从 `requirements.txt`）
3. 运行 `python main.py` 生成静态文件
4. 部署 `output` 文件夹

首次部署大约需要 2-5 分钟。

## 完成！自动部署已启用

从现在开始，每次你推送代码到 GitHub，Cloudflare Pages 会自动：
- 检测到推送
- 重新构建网站
- 自动部署更新

## 日常使用 - 一键部署

使用提供的部署脚本：

**Windows CMD:**
```bash
deploy.bat
```

**PowerShell:**
```powershell
.\deploy.ps1
```

脚本会自动：
1. 运行 `python main.py` 生成文件（可选，Cloudflare 会重新生成）
2. 提交所有更改
3. 推送到 GitHub
4. Cloudflare 自动检测并部署

## 查看部署状态

### Cloudflare Dashboard
1. 进入 **Workers & Pages**
2. 选择你的项目
3. 查看 **Deployments** 标签
   - 绿色勾号 = 部署成功
   - 黄色圆圈 = 正在部署
   - 红色叉号 = 部署失败（点击查看日志）

## 高级功能

### 自定义域名

1. 在 Cloudflare Pages 项目中
2. 进入 **Custom domains** 标签
3. 点击 **Set up a custom domain**
4. 输入你的域名
5. 按照提示配置 DNS 记录（如果域名在 Cloudflare，会自动配置）

### 回滚到之前的版本

1. 在 Cloudflare Pages 项目中
2. 进入 **Deployments** 标签
3. 找到之前的成功部署
4. 点击 **...** → **Rollback to this deployment**

### 预览部署

Cloudflare Pages 会为每个分支创建预览 URL：
- 主分支：`https://你的项目.pages.dev`
- 其他分支：`https://分支名.你的项目.pages.dev`

### 环境变量

如果需要添加环境变量：
1. 进入项目 **Settings** → **Environment variables**
2. 添加变量（例如：`PYTHON_VERSION=3.9`）
3. 重新部署生效

## 常见问题

### Q: 部署失败怎么办？

**A:** 
1. 在 Cloudflare Pages 项目中查看部署日志
2. 常见问题：
   - Python 版本不匹配：添加 `PYTHON_VERSION` 环境变量
   - 依赖安装失败：检查 `requirements.txt`
   - 构建命令错误：确认 `python main.py` 可以正常运行

### Q: 如何查看构建日志？

**A:**
1. 进入 Cloudflare Pages 项目
2. 点击失败的部署
3. 查看 **Build log** 和 **Function log**

### Q: 本地生成的 output 需要提交吗？

**A:** 不需要。`.gitignore` 已配置忽略 `output` 文件夹，Cloudflare 会在云端重新生成。

### Q: 可以禁用自动部署吗？

**A:** 
1. 进入项目 **Settings** → **Builds & deployments**
2. 可以暂停自动部署或配置部署分支

## 注意事项

- ✅ 确保 `resource` 文件夹中的 `.doc` 和 `.docx` 文件已提交到仓库
- ✅ 如果文件较大（>100MB），考虑使用 Git LFS
- ✅ 每次推送都会触发构建，建议在本地测试后再推送
- ✅ 构建时间通常 2-5 分钟，取决于文件数量

## 多账户容灾部署

项目支持同时部署到多个 Cloudflare 账户，实现容灾切换。App 运行时会竞速选择最快镜像，任一账户故障时自动切换。

### 架构说明

| 组件 | 说明 |
|------|------|
| `deploy.yml` | CI/CD 工作流，使用 matrix 策略并行部署到多账户 |
| `config.yaml` | 域名配置，多账户域名写入同一列表，App 自动竞速 |
| `deploy-pages.bat` | 本地资源部署脚本，顺序部署到多账户 |
| `.env.example` | 环境变量模板，包含账户1和账户2配置 |

### 配置步骤

#### 1. 设置 GitHub Secrets

在仓库 Settings → Secrets 中添加：

| Secret 名称 | 说明 |
|-------------|------|
| `CLOUDFLARE_ACCOUNT_ID` | 账户1 的 Account ID |
| `CLOUDFLARE_API_TOKEN` | 账户1 的 API Token |
| `CLOUDFLARE_ACCOUNT_ID_2` | 账户2 的 Account ID（可选） |
| `CLOUDFLARE_API_TOKEN_2` | 账户2 的 API Token（可选） |

#### 2. 在第二个账户创建 Pages 项目

在第二个 Cloudflare 账户中创建同名 Pages 项目：
- **sg**（主应用）
- **sg-resource**（资源文件）

#### 3. 配置域名

在第二个账户的 Pages 项目中绑定自定义域名，然后将域名添加到 `config.yaml`：

```yaml
servers:
  appPages:
    - https://sg.账户1域名/
    - https://sg.账户2域名/    # 账户2 域名
  resourcePages:
    - https://sg-resource.账户1域名/
    - https://sg-resource.账户2域名/    # 账户2 域名
```

#### 4. 本地部署（可选）

复制 `.env.example` 为 `.env`，填入两个账户的凭证：

```bash
CLOUDFLARE_API_TOKEN=cfut_xxx
CLOUDFLARE_ACCOUNT_ID=xxx
CLOUDFLARE_API_TOKEN_2=cfut_yyy
CLOUDFLARE_ACCOUNT_ID_2=yyy
```

然后运行部署脚本：

```bash
deploy-pages.bat          # 交互式，逐账户部署
deploy-pages-auto.bat     # 自动重试，适合无人值守
```

### 容灾机制

- **CI/CD**：`deploy.yml` 使用 `fail-fast: false`，一个账户部署失败不影响另一个
- **App 端**：`config.yaml` 中所有域名参与竞速，自动选择最快节点
- **切换**：无需手动切换，App 自动降级到可用域名

## 获取帮助

- Cloudflare Pages 文档: https://developers.cloudflare.com/pages/
- 项目问题: 在 GitHub 仓库创建 Issue