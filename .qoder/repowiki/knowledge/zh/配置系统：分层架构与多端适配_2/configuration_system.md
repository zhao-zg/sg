该应用采用**分层、多源**的配置管理策略，针对 Web PWA、原生 Android (Capacitor) 以及传统 Java 模块分别设计了独立的配置加载机制。核心逻辑遵循“构建时注入”、“运行时动态获取”与“持久化存储”相结合的原则。

### 1. 部署与网络配置（YAML + 构建注入）
- **配置文件**：根目录 `config.yaml` 集中管理所有外部服务地址，包括 App CDN (`appPages`)、资源包 CDN (`r2`)、反馈 Webhook (`push`) 等。
- **注入机制**：Python 构建脚本 `main.py` 中的 `inject_servers()` 函数在构建阶段读取 `config.yaml`，将其序列化为 JavaScript 对象并注入到 `output/index.html` 的 `/* CX_SERVERS_INJECT */` 占位符处。
- **运行时访问**：前端通过全局变量 `window.CX_SERVERS` 访问这些配置，实现了配置与代码的解耦，便于在不同部署环境（如 Cloudflare Pages）中切换后端地址。

### 2. 应用元数据与版本控制（JSON 驱动）
- **单一事实来源**：`package.json` 是应用版本号 (`version`)、名称 (`app_name`) 和 ID (`app_id`) 的唯一权威来源。
- **自动化同步**：构建脚本 `main.py` 自动从 `package.json` 提取信息，生成 `output/app_config.json` 供浏览器运行时读取，并同步更新 `capacitor.config.json` 以确保原生层与 Web 层版本一致。

### 3. 跨平台桥接配置（Capacitor）
- **统一配置**：`capacitor.config.json` 定义了原生壳体的基础行为，如 `appId`、`appName`、`webDir`（指向 `output`）以及 Android 特定的混合内容允许策略。
- **插件配置**：通过 `plugins` 字段精细化控制原生插件行为，例如 `SplashScreen` 的自动隐藏、背景色及淡出时长，确保启动体验的一致性。

### 4. 原生 Android 持久化配置（SQLite + 内存缓存）
- **存储引擎**：在传统 Java 模块 (`lovehymn-dev2`) 中，用户偏好设置（如工具栏显隐、渐隐时间、播放模式等）存储在 SQLite 数据库的 `Setting` 表中。
- **性能优化**：`Setting.java` 实现了**三级缓存机制**（内存 Map -> 数据库查询 -> 默认值），避免频繁 I/O 操作。支持 Boolean、Integer、String 及 LocalDateTime 等多种数据类型。
- **UI 绑定**：`SettingDialog.java` 负责将底层配置映射为 UI 控件状态，并通过 `Tool.java` 提供的通用工具类处理复杂的 UI 配置（如动画样式、状态栏沉浸模式）。

### 5. 开发规范与建议
- **新增网络配置**：必须在 `config.yaml` 中添加字段，并在 `main.py` 的 `inject_servers` 逻辑中确保其被正确序列化到 `window.CX_SERVERS`。
- **版本迭代**：仅修改 `package.json` 中的 `version`，严禁手动修改 `capacitor.config.json` 或硬编码版本号。
- **原生设置扩展**：在 `Setting.java` 中定义新的常量 Key 并设置默认值，同时在 `SettingDialog.java` 中增加对应的 UI 交互逻辑。