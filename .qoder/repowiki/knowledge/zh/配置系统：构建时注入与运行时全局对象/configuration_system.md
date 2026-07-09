该项目的配置系统采用**“构建时静态注入 + 运行时全局对象”**的混合模式，主要服务于 PWA/WebView 环境下的多环境适配（CDN、镜像、API 端点）。

### 1. 核心机制
*   **配置源 (`config.yaml`)**：所有服务器地址、镜像列表、Webhook 等集中定义在根目录的 `config.yaml` 中。
*   **构建注入 (`main.py`)**：Python 构建脚本读取 YAML，将其序列化为 JavaScript 对象，并替换 `output/index.html` 中的 `/* CX_SERVERS_INJECT */` 占位符。
*   **运行时访问 (`window.CX_SERVERS`)**：前端代码通过全局变量 `window.CX_SERVERS` 直接读取配置。该对象在应用脚本加载前初始化，确保零延迟访问。

### 2. 配置分层与内容
*   **服务器配置 (`servers`)**：
    *   `appPages`: App 网页 CDN 列表（支持多地址故障转移/测速）。
    *   `r2`: R2 资源包 CDN（用于 MP3/PDF 离线包下载）。
    *   `resourcePages`: 在线资源访问地址。
    *   `githubMirrors`: GitHub Release 镜像地址。
    *   `push`: 用户反馈推送 Webhook。
*   **应用元数据 (`package.json`)**：版本号 (`version`)、应用名称 (`app_name`) 和 ID (`app_id`) 从 `package.json` 读取，构建时生成 `output/app_config.json` 供运行时读取。
*   **用户偏好 (`localStorage`)**：主题 (`readingTheme`)、字体大小 (`globalFontSize`)、自动更新开关 (`cx_auto_check_update`) 等用户级配置存储在本地存储中。

### 3. 关键文件
*   `config.yaml`: 唯一的服务器配置源头。
*   `main.py`: 负责解析 YAML 并执行 HTML 注入逻辑 (`inject_servers`)。
*   `src/static/index.html`: 包含 `/* CX_SERVERS_INJECT */` 占位符的 App Shell。
*   `src/static/js/song-resources.js`: 典型消费者，使用 `CX_SERVERS.r2` 进行资源测速和下载。
*   `src/static/js/app-update.js`: 使用 `CX_SERVERS.githubMirrors` 和 `CX_SERVERS.appPages` 进行 APK 更新检查。

### 4. 开发规范
*   **新增配置项**：必须在 `config.yaml` 中添加，并在 `main.py` 的注入逻辑中确保其被序列化到 `window.CX_SERVERS`。
*   **前端引用**：始终通过 `window.CX_SERVERS.key` 访问，并做好空值兜底（如 `|| []`）。
*   **敏感信息**：`config.yaml` 不应提交包含真实密钥的版本（当前项目仅包含公开 CDN 地址，若需接入私有 API 需配合环境变量或秘密管理工具）。
*   **版本管理**：严禁硬编码版本号，必须通过 `package.json` 统一管理，构建时自动生成 `version.json` 和 `app_config.json`。