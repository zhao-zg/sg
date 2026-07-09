该仓库采用**多端混合日志策略**，针对 Web/PWA、原生 Android（Capacitor 桥接）以及遗留的 Java 模块分别实现了不同的日志记录与错误追踪方案。系统未引入第三方专业日志框架（如 Logback、Timber），而是基于语言原生日志工具与自定义文件持久化逻辑构建。

### 1. Web/PWA 前端：开发者调试控制台
- **核心实现**：`src/static/js/dev-console.js`
- **机制**：通过劫持 `console.log/warn/error/info/debug` 方法，在内存中维护一个最多 500 条的环形缓冲区（Ring Buffer）。
- **特性**：
  - **全量缓冲**：无论可视面板是否开启，脚本加载即开始拦截并存储日志。
  - **可视化面板**：提供可折叠的 DOM 面板，支持实时追加、历史回溯、一键清除及复制到剪贴板。
  - **全局错误捕获**：监听 `window.error` 和 `unhandledrejection` 事件，将未处理的运行时异常自动纳入日志流。
  - **生产环境隔离**：面板仅由“开发者模式”开关触发，普通用户无法直接查看，但底层拦截逻辑始终运行以支持故障排查。

### 2. 原生 Android (Capacitor)：崩溃日志持久化与桥接
- **核心组件**：`android/app/src/main/java/com/hymn/offline/CrashReporter.java` 与 `CrashLogPlugin.java`
- **崩溃捕获**：`CrashReporter` 作为 `UncaughtExceptionHandler` 注册，在应用发生致命崩溃时，将版本号、时间戳及完整堆栈信息写入应用私有目录下的 `crash_log.txt`。
- **跨层读取**：`CrashLogPlugin` 暴露 `getLastCrash()` 方法供 JavaScript 调用。应用在下次启动时可通过该插件读取并展示上一次的崩溃详情，随后自动删除日志文件以实现“一次性上报”。
- **常规日志**：Web 层代码广泛使用 `console.log` 进行状态追踪（如更新进度、资源加载），这些日志在 Debug 模式下可通过 Chrome DevTools 或上述开发者控制台查看。

### 3. 遗留 Java 模块：文件化日志系统
- **核心类**：`lovehymn-dev2/.../server/entity/Logger.java`
- **持久化策略**：所有日志（Info/Exception）均同步写入 SD 卡指定目录（`/诗歌蓝版分享/日志/`），文件名按日期生成（`yyyyMMdd.txt`）。
- **格式化输出**：日志包含精确到毫秒的时间戳、级别标识及内容。异常日志会自动展开堆栈跟踪（Stack Trace）并附加类名、方法名及行号。
- **即时反馈**：在记录严重异常时，系统会同时触发 `Toast` 弹窗提示用户，便于现场复现问题。

### 4. 开发规范与建议
- **前端日志**：禁止在生产代码中保留无意义的 `console.log`；敏感信息不得通过日志输出。
- **崩溃处理**：原生层的崩溃日志应在应用启动初期通过 `CrashLogPlugin` 检查并上报至远程服务器（目前仅本地存储）。
- **遗留模块**：`Logger.writeToFile()` 建议在关键业务节点手动调用以确保日志落盘，避免进程意外终止导致内存缓冲区丢失。