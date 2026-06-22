该项目采用 **Python + Node.js** 混合驱动的构建系统，通过 **Capacitor** 桥接实现“一次开发、Web PWA 与 Android 原生应用双端交付”。

### 1. 核心构建流程 (Build Pipeline)
- **静态站点生成 (SSG)**：以 `main.py` 为总控脚本，负责将 `src/static/` 资源复制到 `output/`，并动态生成 `sw.js`（Service Worker）、`manifest.json` 和 `version.json`。
- **数据预处理**：通过 `tools/scan-songs.js` 扫描 PDF 资源建立索引，并利用 `tools/merge-hymn-info.js` 合并元数据（作者、歌词等）。
- **代码混淆与安全**：在构建阶段使用 `javascript-obfuscator` 对关键逻辑（如更新检测、主题切换）进行混淆，保护业务逻辑与 API 地址。
- **资源分包策略**：利用 `tools/pack-resources.js` 将 MP3/PDF 资源按诗歌本或综合包拆分为 ≤25MB 的 ZIP 包，并生成 `resource-packs.json` 清单，支持断点续传与云端（R2）分发。

### 2. 跨平台交付 (Cross-Platform Delivery)
- **Web PWA 部署**：
  - **Cloudflare Pages**：通过 `.github/workflows/deploy.yml` 自动触发，使用 `wrangler` CLI 部署 `output/` 目录。
  - **GitHub Pages**：作为备用 CDN，通过 `peaceiris/actions-gh-pages` 同步至 `gh-pages` 分支。
- **Android 原生打包**：
  - **Capacitor 集成**：通过 `capacitor.config.json` 配置 Web 容器，将 PWA 产物转化为原生 WebView 应用。
  - **自动化签名与优化**：CI 流程 (`android-release-offline.yml`) 自动注入自定义插件（如 NativeTTS、CrashReporter），配置 ProGuard 压缩，并使用内置密钥完成 APK 签名。

### 3. CI/CD 自动化 (Automation)
- **触发机制**：
  - **日常更新**：推送至 `master` 分支且涉及 `src/` 或 `tools/` 时，触发 Web 端部署。
  - **版本发布**：推送 `v*.*.*` Tag 时，触发完整的 Android APK 构建、签名及 GitHub Release 创建。
- **联动部署**：APK 构建完成后，会自动触发 Web 端重新部署，确保 `version.json` 中包含最新的 APK 下载信息。

### 4. 开发者规范 (Developer Rules)
- **版本管理**：版本号唯一来源为 `package.json`。发布时需运行 `release.bat` 或手动更新版本号并推送 Tag。
- **环境依赖**：本地开发需安装 Python 3.9+、Node.js 20+ 及 Java 17 (用于 Android 调试)。
- **资源处理**：新增诗歌资源后，必须运行 `npm run build:data` 重建索引，否则前端无法检索到新内容。