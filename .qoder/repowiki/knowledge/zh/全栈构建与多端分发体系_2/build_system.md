该项目采用 **Python + Node.js** 混合驱动的构建系统，通过 **Capacitor** 桥接实现 Web PWA 与原生 Android 应用的“一次构建、多端分发”。

### 1. 核心构建流程 (Web/PWA)
- **编排脚本**: `main.py` 是构建的核心入口，负责将 `src/static/` 资源同步至 `output/` 目录。
- **数据处理**: 集成 `tools/scan-songs.js` 和 `tools/merge-hymn-info.js` 扫描 PDF 诗歌并合并元数据（作者、歌词等）。
- **模板渲染**: 动态生成 `sw.js` (Service Worker) 和 `manifest.json`，注入版本号与应用配置。
- **安全加固**: 在构建末尾自动调用 `javascript-obfuscator` 对关键业务逻辑（如 `app-update.js`）进行混淆，保护下载地址与更新逻辑。
- **版本管理**: 以 `package.json` 中的 `version` 字段为唯一真实来源，自动生成 `output/version.json` 供前端运行时读取。

### 2. 移动端构建 (Android APK)
- **跨平台桥接**: 使用 **Capacitor v6** 将 Web 产物封装为原生应用。通过 `npx cap sync android` 同步静态资源至 `android/app/src/main/assets/`。
- **自动化配置**: CI 流程中通过 Python 脚本动态修改 `build.gradle`（设置 versionCode/Name、签名配置）和 `AndroidManifest.xml`（注入自定义插件权限、Foreground Service 声明）。
- **签名与优化**: 启用 ProGuard 代码压缩与资源缩减 (`shrinkResources`)，并使用预置的 Keystore 进行 Release 签名。

### 3. CI/CD 流水线 (GitHub Actions)
- **双工作流协同**:
    - `deploy.yml`: 监听 `master` 分支变动，构建 PWA 并部署至 **Cloudflare Pages** 及 **GitHub Pages**。同时从 GitHub Release 下载最新 APK 放入站点根目录，实现“网页即下载页”。
    - `android-release-offline.yml`: 监听 Git Tag (`v*.*.*`)，执行完整的 Android 环境搭建（JDK 17, Node 20, Python 3.10），构建离线版 APK 并发布至 GitHub Releases。
- **触发机制**: 本地通过 `release.bat` 推送 Tag 后，自动触发 Android 构建；Android 构建完成后通过 API 回调触发 `deploy.yml`，确保网页端能获取到最新的 APK 下载链接。

### 4. 开发者规范
- **版本发布**: 必须使用根目录下的 `release.bat` 脚本进行发布，该脚本会自动处理 `package.json` 版本更新、Changelog 维护及 Git Tag 推送。
- **资源管理**: 原始 PDF 资源存放在 `resource/` 目录，构建时会自动扫描索引。若需重建索引，需在运行 `main.py` 时附加 `--rescan` 参数。
- **配置分离**: 服务器地址等部署相关配置统一在 `config.yaml` 中管理，构建时会自动注入到 `index.html` 的全局变量 `window.CX_SERVERS` 中。