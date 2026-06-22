该项目采用分层、多端适配的错误处理策略，核心围绕 **Android 原生崩溃捕获**、**前端资源容错下载** 以及 **开发期日志拦截** 展开。

### 1. Android 原生层：崩溃捕获与上报
*   **全局异常捕获**：在 `MainActivity` 启动最早期（`super.onCreate` 之前）安装 `CrashReporter` 作为 `Thread.UncaughtExceptionHandler`。它负责捕获所有未处理的 Java/Kotlin 异常。
*   **本地持久化**：崩溃发生时，`CrashReporter` 将版本号、时间戳和堆栈信息写入应用私有目录下的 `crash_log.txt`。该过程包含内部 `try-catch` 保护，防止记录崩溃时再次引发异常。
*   **跨桥接读取**：通过自定义 Capacitor 插件 `CrashLogPlugin` 暴露 `getLastCrash()` 方法。前端在应用启动时可调用此接口读取并清除上一次的崩溃日志，从而实现“崩溃后重启自动上报”或“用户反馈辅助”的逻辑。

### 2. 前端资源层：多级降级与断点续传
*   **网络可达性探测**：应用启动时通过 `_networkCheckP` 对 CDN 进行 HEAD 请求探测，后续所有远程资源加载均依赖此全局状态，避免在网络不可用时发起无效请求。
*   **下载容错与重试**：
    *   **流式优先**：资源包下载优先使用 `fetch` 流式读取以获取实时进度；若失败则自动降级到 `CapacitorHttp`。
    *   **自动重试**：`_downloadPackWithRetry` 实现了最多 2 次的自动重试机制，并在重试间加入 1500ms 延迟。
    *   **断点续传**：利用 IndexedDB 存储下载 checkpoint（支持 v2/v3 格式）。在下载中断（如网络波动或用户暂停）后，下次启动可基于已提取的文件列表或 ZIP Central Directory 实现精准续传，避免重复消耗流量。
*   **UI 级错误反馈**：在 APK 更新或资源下载失败时，通过 `confirm` 弹窗提供“浏览器打开链接”的降级方案，确保用户在应用内下载受阻时仍有获取资源的途径。

### 3. 开发与调试层：全量日志缓冲
*   **Console 拦截**：`dev-console.js` 在脚本加载初期即劫持 `console.log/warn/error` 等原生方法，并将所有输出（包括 `Error` 对象和堆栈）缓冲至内存数组 `_devLogBuf`。
*   **全局事件监听**：同时监听 `window.error` 和 `unhandledrejection` 事件，确保未被 try-catch 捕获的运行时错误和 Promise 拒绝也能被记录。
*   **可视化面板**：开发者模式下可通过 `CXDevConsole.init()` 唤起悬浮面板，实时查看或复制历史日志，极大提升了 PWA/WebView 环境下的现场排查效率。

### 4. 业务逻辑层：静默失败与兜底
*   **静默处理**：在非关键路径（如主题切换、本地存储读写）广泛使用 `try-catch` 包裹并忽略异常（`catch(e){}`），防止局部故障导致整个应用白屏。
*   **异步超时保护**：在关键初始化流程（如加载 `index.json`）中使用 `_withTimeout` 包装 Promise，防止因网络挂起导致冷启动页（Splash）永久卡死。