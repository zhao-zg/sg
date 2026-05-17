# 草稿：大文件重构拆分

## 需求（已确认）
- 拆分超过1000行的JS文件，提升维护效率
- 不改变任何行为，零回归

## 目标文件现状

| 文件 | 行数 | 状态 |
|------|------|------|
| song-resources.js | 2584 | 需拆分 |
| song-app.js | 1866 | 需拆分 |
| theme-toggle.js | 1289 | 需拆分（且被混淆） |
| app-update.js | 1249 | 需拆分（且被混淆） |
| style.css | 752 | 本次不处理 |
| speech.js | 672 | 不处理 |

## 技术决策

### 拆分方案（已确认）

**song-resources.js → 4个文件**：
- `resource-idb.js`：IndexedDB操作层（openDb/idbGet/idbPut/idbDelete等，约120行）
- `resource-downloader.js`：下载引擎（rangedZip/断点续传/retry，约700行）
- `resource-backup.js`：备份/导入导出对话框UI（约500行）
- `song-resources.js`：主资源管理UI + 入口协调（保留window.SongResources公共API，约1200行）

**song-app.js → 2个文件**：
- `pdf-renderer.js`：PDF渲染引擎（renderPdf/preloadAdjacentPdfs/缓存管理/zoom/swipe，约700行）
- `song-app.js`：主UI协调+分类列表+导航+历史+搜索（约1150行）

**theme-toggle.js → 2个文件**：
- `cx-core.js`：CX基础设施（notesGuard+errorLog+crashLog+backStack+lockOverlayScroll+openDialog工厂，约320行）
- `theme-toggle.js`：主题/设置面板UI（约970行）

**app-update.js → 2个文件**：
- `apk-downloader.js`：通用下载工具（getCapacitorHttp/downloadApkBlob/saveToFilesystemChunked，约300行）
- `app-update.js`：APK更新检查+安装流程+对话框UI（约950行）

### 跨文件通信协议（关键决策）

约定：所有全局变量统一挂到 `window.CX` 命名空间（遵循现有约定）。内部模块间接口用下划线前缀挂到 CX 上（区分内部桥接 vs 公共API）：

- `resource-idb.js` → 暴露 `window.CX._IDB = { openDb, idbGet, idbPut, idbDelete, idbPutFiles, idbDeleteByPrefix, idbSaveFileCheckpoint, idbLoadPartial, idbDelPartial }`
- `resource-downloader.js` → 暴露 `window.CX._RD = { downloadPack, deletePack }`（供 song-resources.js 的UI层调用）
- `pdf-renderer.js` → 持有缓存状态（_pdfDocCache/_pdfPageCache/_renderToken等），暴露 `window.CX._PDF = { renderPdf, preloadAdjacentPdfs, applyPdfZoom, resetPdfZoom, setupSwipe, loadPdfJs }`，供 song-app.js 调用
- `apk-downloader.js` → 暴露 `window.CX._DL = { downloadApkBlob, saveToFilesystemChunked, getCapacitorHttp, simulateDownloadProgress }`，供 app-update.js 调用
- `cx-core.js` → 所有基础设施挂到 `window.CX`（现有机制不变）：notesGuard、errorLog、nativeCrashLog、backStack、lockOverlayScroll、openDialog

### 加载顺序（新）
```
image-utils.js
dev-console.js
cx-core.js          ← 新增（原theme-toggle.js前半部分）
theme-toggle.js     ← 缩减后
resource-pack.js
speech.js
nav-stack.js
resource-idb.js
resource-downloader.js
song-resources.js       ← 必须在resource-backup.js之前（backup需调用window.SongResources）
resource-backup.js
song-player.js
apk-downloader.js   ← 新增
pdf-renderer.js     ← 新增
song-app.js
[app-update.js 异步动态加载，保持不变]
```

**注意**：resource-backup.js 调用 window.SongResources.*，必须在 song-resources.js 之后加载

## 测试策略
- **自动化测试**：none（项目无测试框架，vanilla JS IIFE 纯UI应用）
- **Agent QA**：每个拆分阶段完成后，执行浏览器验证（Playwright 打开 output/index.html，检查无 Console 错误，核心功能可用）

## 混淆相关（main.py obfuscate_js）
- 混淆阶段：`main.py` 在本地（如安装了 javascript-obfuscator 则执行）和 CI 构建（必定执行）均会混淆
- 当前混淆目标：`targets = ['app-update.js', 'theme-toggle.js']`（main.py 第206行）
- 拆分后需要同步更新 `main.py` 的 targets 列表，增加从这两个文件拆出的新文件：
  - 增加：`cx-core.js`（从 theme-toggle.js 拆出）
  - 增加：`apk-downloader.js`（从 app-update.js 拆出）
- CI workflow（android-release-offline.yml 第89-94行）验证 `_0x` 的文件列表也需同步更新：增加 `cx-core.js` 和 `apk-downloader.js`

## SW缓存列表（index.html内嵌）
- `src/templates/main_sw.js` 不预缓存（install阶段skipWaiting，无预缓存列表）
- `index.html` 内有PWA安装对话框的手动缓存列表需要更新，添加新文件路径

## preload标签（index.html head）
需更新的 `<link rel="preload">` 标签，添加新文件：
- 加：cx-core.js、resource-idb.js、resource-downloader.js、pdf-renderer.js、apk-downloader.js
- 原有：song-app.js、theme-toggle.js、song-resources.js 保留

## 验收标准
1. `python main.py` 构建成功，无报错
2. 浏览器打开 output/index.html，DevTools Console 无JS错误
3. `window.CX` 包含 openDialog/backStack/lockOverlayScroll/notesGuard
4. `window.SongResources` 包含所有原有API（getManifest/downloadPack/showDialog等）
5. 点击"资源管理"对话框可正常打开
6. PDF 渲染功能正常（打开任意一首诗歌）
7. 主题切换（暖/冷/暗）正常工作
8. 混淆：`cx-core.js`、`theme-toggle.js`、`apk-downloader.js`、`app-update.js` 均包含 `_0x`

## AGENTS.md 需要更新
- src/static/js/AGENTS.md 模块表需要添加新文件条目
