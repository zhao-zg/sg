该项目采用 **Python + Node.js + Gradle** 混合构建系统，通过 **Capacitor** 桥接 Web 前端与 Android 原生应用，并利用 **GitHub Actions** 实现自动化的 CI/CD 流水线。

### 1. 核心构建流程
- **静态站点生成 (SSG)**：由根目录的 `main.py` 驱动。它负责将 `src/static/` 下的资源复制到 `output/`，扫描诗歌 PDF 并生成索引 JSON，合并元数据，注入服务器配置，并对关键 JS 文件（如 `app-update.js`）进行本地混淆。
- **Android 打包**：基于 **Capacitor v6**。通过 `npm run android:build` 或 CI 脚本，先同步 Web 资产到 `android/app/src/main/assets/`，再调用 Gradle 编译 APK。
- **资源包管理**：提供独立的资源打包工具 (`tools/pack-resources.js`)，用于生成可离线下载的 ZIP 资源包。

### 2. 自动化部署 (CI/CD)
项目配置了两条主要的 GitHub Actions 流水线：
- **`android-release-offline.yml`**：监听 Git Tag (`v*.*.*`)。执行完整的 APK 构建流程，包括：
  - 动态更新 `package.json` 和 `build.gradle` 版本号。
  - 恢复自定义 Java 插件（如 TTS、崩溃日志上报）。
  - 使用内置密钥对 APK 进行签名。
  - 自动创建 GitHub Release 并上传带签名的 APK。
- **`deploy.yml`**：监听 `master` 分支的代码变更。负责将生成的静态网站部署到 **Cloudflare Pages** 和 **GitHub Pages**，并支持从 Release 中拉取最新 APK 供网页端下载。

### 3. 版本管理与发布
- **单一事实来源**：版本号统一在 `package.json` 中维护。
- **一键发布**：提供 `release.bat` 脚本，自动处理版本号递增、Changelog 更新、Git Tag 创建与推送，触发云端自动构建。
- **安全加固**：在 CI 环境中对包含敏感下载地址的 JS 代码进行加密混淆，防止直接爬取资源链接。

### 4. 开发者规范
- **环境依赖**：需安装 Python 3.9+、Node.js 20+ 以及 JDK 17。
- **本地开发**：修改 Web 逻辑后运行 `python main.py` 预览；修改原生逻辑需在 `lovehymn-dev2/` 或 `android/` 目录下使用 Android Studio 调试。
- **资源更新**：新增诗歌 PDF 需放入 `resource/` 对应目录，并在构建时添加 `--rescan` 参数重建索引。