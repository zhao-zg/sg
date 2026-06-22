该项目采用**分层配置架构**，将构建期、部署期与运行期的配置分离，并通过**多端适配策略**（Web PWA / Android Native）实现配置的动态注入与静态编译结合。

### 1. 核心配置文件体系

*   **`config.yaml` (部署/网络层)**:
    *   **用途**: 集中管理所有外部服务地址，包括 App CDN、资源包 R2 CDN、GitHub 镜像、反馈 Webhook 及 IP 查询接口。
    *   **特点**: 与业务逻辑解耦，便于在不同部署环境（如测试/生产）中切换域名而不修改代码。
    *   **注入机制**: 在构建阶段由 `main.py` 读取并注入到 `index.html` 的全局变量 `window.CX_SERVERS` 中。

*   **`package.json` (版本/身份层)**:
    *   **用途**: 作为**单一事实来源 (Single Source of Truth)** 存储应用版本号 (`version`)、应用名称 (`app_name`) 和包 ID (`app_id`)。
    *   **同步机制**: `main.py` 构建脚本从中读取信息，生成运行时的 `output/app_config.json`，确保前端、Android Manifest 和构建产物版本一致。

*   **`capacitor.config.json` (原生桥接层)**:
    *   **用途**: 配置 Capacitor 框架，定义 Web 资产目录 (`webDir: "output"`)、Android 混合内容策略及 SplashScreen 行为。
    *   **作用**: 连接 Web 前端与原生 Android 能力的桥梁配置。

*   **`AndroidManifest.xml` & `res/values/*.xml` (原生系统层)**:
    *   **用途**: 定义 Android 权限、Activity 入口、FileProvider 路径及 UI 尺寸参数 (`parameters.xml`)。
    *   **特点**: 遵循 Android 标准配置规范，处理原生层面的安全与交互配置。

### 2. 配置加载与注入流程

1.  **构建时注入 (Build-time Injection)**:
    *   `main.py` 执行 `inject_servers()`：解析 `config.yaml`，将服务器地址序列化为 JS 对象，替换 `index.html` 中的 `/* CX_SERVERS_INJECT */` 占位符。
    *   `main.py` 执行 `generate_app_config()`：从 `package.json` 提取版本信息，生成 `output/app_config.json` 供前端运行时读取。
    *   `main.py` 执行 `copy_templates()`：替换 `sw.js` 和 `manifest.json` 模板中的 `{{APP_VERSION}}` 占位符。

2.  **运行时加载 (Runtime Loading)**:
    *   **前端**: 通过全局变量 `window.CX_SERVERS` 直接访问网络配置；通过 `fetch('./app_config.json')` 获取版本元数据。
    *   **动态测速**: `song-resources.js` 在运行时对 `CX_SERVERS.r2` 中的多个 CDN 地址进行 HEAD 请求测速，自动选择最快节点，实现配置的动态优化。

### 3. 开发约定与规则

*   **版本管理**: 严禁手动修改 `output/app_config.json` 或硬编码版本号。所有版本变更必须通过 `package.json` 进行，并重新运行构建脚本。
*   **网络配置**: 新增 CDN 或 API 地址时，应优先添加到 `config.yaml`，避免在 JS 代码中硬编码 URL。
*   **多端一致性**: 修改应用 ID 或名称时，需同时检查 `package.json` 和 `capacitor.config.json`，确保 Web 与原生端标识一致。
*   **敏感信息**: `config.yaml` 中包含 Webhook 地址等半敏感信息，提交时应注意权限控制或考虑引入环境变量替代（当前为明文存储）。

### 4. 关键文件索引

*   `config.yaml`: 网络服务配置中心
*   `main.py`: 配置注入与构建编排核心
*   `package.json`: 版本与身份元数据源
*   `capacitor.config.json`: 跨平台桥接配置
*   `src/static/index.html`: 配置注入目标与运行时入口
*   `src/static/js/song-resources.js`: 动态配置消费示例 (CDN 测速)