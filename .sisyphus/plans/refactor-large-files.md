# 大文件重构拆分计划

## TL;DR

> **Quick Summary**: 将4个超过1000行的JS文件按职责拆分为10个文件，每次拆分后立即构建验证，确保零回归。
>
> **Deliverables**:
> - 新增8个 JS 文件（resource-idb.js、resource-downloader.js、resource-backup.js、cx-core.js、apk-downloader.js、pdf-renderer.js）
> - 修改4个现有 JS 文件（song-resources.js、theme-toggle.js、app-update.js、song-app.js）
> - 更新 index.html（script标签顺序 + preload + PWA缓存列表）
> - 更新 main.py（obfuscate_js targets）
> - 更新 .github/workflows/android-release-offline.yml（_0x 校验列表）
> - 更新 src/static/js/AGENTS.md（模块表）
>
> **Estimated Effort**: Large
> **Parallel Execution**: PARTIAL - 验证节点串行，独立拆分任务间可并行（Wave 4: Tasks 8/9 并行；Wave 5: Tasks 12/13 并行；Final: F1-F4 并行）
> **Critical Path**: Task 1 → Task 2 → Task 3 → Task 4 → Task 5 → Task 6 → Task 7 → Tasks 8&9（并行）→ Task 10 → Task 11 → Tasks 12&13（并行）→ Task 14 → F1-F4（并行）→ user okay

---

## Context

### Original Request
用户要求拆分项目中超过1000行的文件，避免大文件影响维护效率。

### Interview Summary
**Key Discussions**:
- song-resources.js: 按职责细拆为4个文件
- song-app.js: 抽离PDF渲染层
- theme-toggle.js: 抽出CX基础设施
- app-update.js: 抽出下载工具层
- style.css（752行）: 本次不处理

**Technical Decisions**:
- 内部模块桥接接口统一挂到 `window.CX`（前缀 `_`），如 `window.CX._IDB`，遵循现有约定
- 加载顺序：resource-backup.js 必须在 song-resources.js 之后（因需调用 window.SongResources）
- 混淆：main.py 的 obfuscate_js targets 和 CI workflow _0x 校验列表都要同步扩展

### Metis Review
**Identified Gaps (addressed)**:
- 加载顺序矛盾：已修正，resource-backup 在 song-resources 之后
- 跨文件通信与约定冲突：已统一为 window.CX._xxx
- 混淆策略不一致：已明确 main.py 在本地和CI均执行混淆

---

## Work Objectives

### Core Objective
将4个超过1000行的JS文件拆分为功能内聚、职责单一的更小模块，不改变任何运行时行为。

### Concrete Deliverables
- `src/static/js/cx-core.js` — CX基础设施（约320行）
- `src/static/js/resource-idb.js` — IndexedDB操作层（约120行）
- `src/static/js/resource-downloader.js` — 下载引擎（约700行）
- `src/static/js/resource-backup.js` — 备份/导入导出对话框UI（约500行）
- `src/static/js/apk-downloader.js` — APK下载工具（约300行）
- `src/static/js/pdf-renderer.js` — PDF渲染引擎（约700行）
- 修改后的4个原始文件（行数各缩减）

### Definition of Done
- [ ] `python main.py` 构建成功，无报错
- [ ] 浏览器打开 output/index.html，DevTools Console 无 JS 错误
- [ ] `window.CX.openDialog`、`window.CX.backStack`、`window.CX.notesGuard` 均可访问
- [ ] `window.SongResources.showDialog` 可调用并正常打开资源管理对话框
- [ ] 打开任意一首诗歌，PDF 正常渲染
- [ ] 主题切换（暖/冷/暗）正常
- [ ] `python main.py` 后，cx-core.js 和 theme-toggle.js 在 output/js/ 中包含 `_0x`（已混淆）

### Must Have
- 所有原有功能零回归（不改变任何逻辑）
- 新文件与现有文件使用相同的 IIFE 模式：`(function(win){'use strict';...}(window));`
- 内部桥接接口统一挂到 `window.CX._xxx`
- 每个拆分阶段完成后必须执行 `python main.py` 并在浏览器验证

### Must NOT Have (Guardrails)
- MUST NOT 在移动代码时改变任何逻辑、变量名、注释内容
- MUST NOT 为新文件添加原文件没有的错误处理或防御性代码
- MUST NOT 拆分计划外的文件（song-player.js、resource-pack.js、speech.js 等）
- MUST NOT 在未完成当前阶段验证时开始下一阶段
- MUST NOT 新增 `window.SongResources`、`window.SongPlayer` 之外的顶层 window.* 全局（内部接口用 window.CX._xxx）

---

## Verification Strategy

> **ZERO HUMAN INTERVENTION** - ALL verification is agent-executed.

### Test Decision
- **Infrastructure exists**: NO
- **Automated tests**: None
- **Agent-Executed QA**: Playwright（每阶段完成后验证 output/index.html）

### QA Policy
每个 TODO 任务完成后必须执行 QA Scenario。证据保存到 `.sisyphus/evidence/`。

---

## Execution Strategy

### Parallel Execution Waves

```
Wave 1 (串行 - 基础设施层，必须先稳定):
└── Task 1: 拆分 cx-core.js (从 theme-toggle.js 抽取)
└── Task 2: 验证 Wave 1

Wave 2 (串行 - 依赖 CX 基础设施):
└── Task 3: 拆分 resource-idb.js (从 song-resources.js 抽取)
└── Task 4: 拆分 resource-downloader.js (从 song-resources.js 抽取)
└── Task 5: 验证 Wave 2

Wave 3 (串行 - 依赖 IDB 和 Downloader):
└── Task 6: 拆分 resource-backup.js (从 song-resources.js 抽取)
└── Task 7: 验证 Wave 3

Wave 4 (可并行 - apk-downloader 和 pdf-renderer 互不依赖):
├── Task 8: 拆分 apk-downloader.js (从 app-update.js 抽取)
└── Task 9: 拆分 pdf-renderer.js (从 song-app.js 抽取)
└── Task 10: 验证 Wave 4

Wave 5 (Tasks 11 必须先完成；Tasks 12 和 13 可并行；Task 14 等 12/13 完成):
├── Task 11: 更新 index.html（script标签顺序 + preload + PWA缓存列表）[先完成]
├── Task 12: 更新 main.py obfuscate_js targets [依赖11，可与13并行]
├── Task 13: 更新 CI workflow _0x 校验列表 [依赖11，可与12并行]
└── Task 14: 更新 AGENTS.md 模块表 [依赖12/13]

Wave FINAL (4 parallel reviews):
├── Task F1: Plan Compliance Audit (oracle)
├── Task F2: Code Quality Review (unspecified-high)
├── Task F3: Real QA (unspecified-high + playwright)
└── Task F4: Scope Fidelity Check (deep)
→ Present results → Get explicit user okay
```

Critical Path: T1 → T2 → T3 → T4 → T5 → T6 → T7 → T8/T9(并行) → T10 → T11 → T12/T13(并行) → T14 → F1-F4(并行)
Parallel Speedup: Wave 4 (T8/T9并行) + Wave 5 T12/T13并行 + Final Wave 4并行

---

## TODOs

- [ ] 1. 拆分 `cx-core.js`（从 theme-toggle.js 抽取CX基础设施）

  **What to do**:
  - 新建 `src/static/js/cx-core.js`，使用 `(function(win){'use strict';...}(window));` IIFE
  - 从 `theme-toggle.js` 剪切以下4段独立IIFE（约320行）并移入 cx-core.js：
    - 笔记守卫 IIFE（第7~55行，设置 `window.CX.notesGuard`）
    - 错误日志 IIFE（第59~137行，设置 `window.CX.errorLog`）
    - Native崩溃日志 IIFE（第139~189行，设置 `window.CX.nativeCrashLog`）
    - backStack + lockOverlayScroll + openDialog 工厂 IIFE（第193~318行，设置 `window.CX.backStack / lockOverlayScroll / openDialog`）
  - 这些IIFE在 cx-core.js 中按原顺序串联放置（与原 theme-toggle.js 顺序一致）
  - theme-toggle.js 中删除上述4段（仅保留主题/设置面板UI部分，约第320行起）
  - 在 index.html 的 `<script src="js/theme-toggle.js">` 前面插入 `<script src="js/cx-core.js"></script>`

  **Must NOT do**:
  - 不得修改任何函数逻辑、变量名、注释
  - 不得为 cx-core.js 增加原代码没有的内容
  - 不得动 theme-toggle.js 的主题UI部分

  **Recommended Agent Profile**:
  - **Category**: `unspecified-high`
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: NO
  - **Parallel Group**: Wave 1（单任务）
  - **Blocks**: Tasks 2, 3, 4, 5, 6, 8（几乎所有文件依赖 window.CX）
  - **Blocked By**: None（可以立即开始）

  **References**:

  **Pattern References**:
  - `src/static/js/theme-toggle.js:7-318` — 需要剪切的4个IIFE（包括 notesGuard、errorLog、nativeCrashLog、backStack/openDialog）
  - `src/static/js/image-utils.js:1-10` — 参考现有IIFE文件的头部结构
  - `src/static/index.html` — script 标签加载顺序，在 theme-toggle.js 之前加入 cx-core.js

  **Acceptance Criteria**:
  - [ ] `python main.py` 构建成功，输出包含"cx-core.js 混淆完成"和"✅ 构建完成"
  - [ ] 浏览器 Console 无 JS 错误
  - [ ] `typeof window.CX.openDialog === 'function'`（Console 执行返回 true）
  - [ ] `typeof window.CX.backStack.push === 'function'`
  - [ ] `typeof window.CX.notesGuard.save === 'function'`
  - [ ] 主题切换正常（暖/冷/暗均可切换）

  **QA Scenarios**:

  ```
  Scenario: CX基础设施正常初始化
    Tool: Bash (node)
    Preconditions: python main.py 已构建，output/index.html 存在
    Steps:
      1. python main.py → 确认无报错输出
      2. 在浏览器打开 output/index.html，打开 DevTools Console
      3. 执行: typeof window.CX.openDialog
      4. 执行: typeof window.CX.backStack.push
      5. 执行: typeof window.CX.notesGuard.save
    Expected Result: 三个 typeof 均返回 'function'
    Failure Indicators: 'undefined' 或 Console 有 TypeError
    Evidence: .sisyphus/evidence/task-1-cx-init.txt

  Scenario: theme-toggle.js 主题切换正常（拆分后）
    Tool: Playwright
    Preconditions: output/index.html 在浏览器中打开，Console 无错误
    Steps:
      1. 点击右上角齿轮图标，打开设置面板
      2. 切换到"暖色"主题
      3. 验证 document.documentElement.getAttribute('data-theme') === 'warm'
    Expected Result: 主题成功切换为 warm，无 Console 错误
    Evidence: .sisyphus/evidence/task-1-theme-switch.png
  ```

  **Commit**: YES（Wave 1 完成后）
  - Message: `refactor(cx-core): 将CX基础设施从theme-toggle.js拆分到cx-core.js`
  - Files: `src/static/js/cx-core.js`（新增）、`src/static/js/theme-toggle.js`（删减）、`src/static/index.html`（script标签）

- [ ] 2. 验证 Wave 1（构建 + 浏览器验证）

  **What to do**:
  - 执行 `python main.py`，确认输出无报错（特别是 cx-core.js 混淆成功）
  - 在浏览器打开 `output/index.html`，DevTools Console 无任何 JS 错误
  - 验证：`typeof window.CX.openDialog === 'function'`
  - 验证：`typeof window.CX.backStack === 'object'`
  - 打开一个资源管理或设置对话框，确认正常关闭
  - 如有问题立即回到 Task 1 修复，不继续 Task 3

  **Recommended Agent Profile**:
  - **Category**: `quick`
  - **Skills**: [`playwright`]

  **Parallelization**:
  - **Can Run In Parallel**: NO（阻塞门）
  - **Blocks**: Task 3
  - **Blocked By**: Task 1

  **Acceptance Criteria**:
  - [ ] `python main.py` 构建成功，无报错
  - [ ] 浏览器 Console 无 JS 错误
  - [ ] `typeof window.CX.openDialog === 'function'`
  - [ ] `typeof window.CX.backStack === 'object'`
  - [ ] 打开任意对话框（如设置面板），正常关闭

  **QA Scenarios**:

  ```
  Scenario: 构建和CX初始化验证
    Tool: Bash (python)
    Steps:
      1. python main.py → 预期输出包含 "cx-core.js 混淆完成" 和 "✅ 构建完成"
      2. Playwright 打开 output/index.html
      3. 检查 Console: 0 errors
      4. 执行 window.CX.openDialog 存在且为 function
    Expected Result: 构建成功，Console 无错误，CX API 可用
    Evidence: .sisyphus/evidence/task-2-wave1-build.txt
  ```

  **Commit**: NO（验证任务不提交）

- [ ] 3. 拆分 `resource-idb.js`（从 song-resources.js 抽取 IndexedDB 操作层）

  **What to do**:
  - 新建 `src/static/js/resource-idb.js`
  - 从 `song-resources.js` 剪切以下内容（约120行）并移入：
    - 常量：`DB_NAME`、`DB_VERSION`、`STORE_FILES`、`STORE_PACKS`、`STORE_TEMP`（约5行）
    - 函数：`openDb`、`idbGet`、`idbPut`、`idbSaveFileCheckpoint`、`idbLoadPartial`、`idbDelPartial`、`idbPutFiles`、`idbDeleteByPrefix`（约120行）
  - 在 resource-idb.js 末尾暴露：`win.CX._IDB = { openDb, idbGet, idbPut, idbSaveFileCheckpoint, idbLoadPartial, idbDelPartial, idbPutFiles, idbDeleteByPrefix };`
  - 在 song-resources.js 中，将上述常量和函数替换为通过 `win.CX._IDB` 访问（例如 `openDb()` → `win.CX._IDB.openDb()`），并删除原定义
  - 在 index.html 的 `<script src="js/song-resources.js">` 前面插入 `<script src="js/resource-idb.js"></script>`

  **Must NOT do**:
  - 不改变 IDB 函数的任何逻辑
  - 不重命名 DB_NAME 等常量
  - 不遗漏任何 song-resources.js 中对这些函数的调用点

  **Recommended Agent Profile**:
  - **Category**: `unspecified-high`
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: NO
  - **Blocked By**: Task 2（Wave 1 验证通过后）
  - **Blocks**: Task 4, 5, 6

  **Acceptance Criteria**:
  - [ ] `python main.py` 构建成功
  - [ ] `typeof window.CX._IDB.openDb === 'function'`
  - [ ] `typeof window.CX._IDB.idbGet === 'function'`
  - [ ] 浏览器 Console 无 JS 错误
  - [ ] `window.SongResources` 仍完整可用（Object.keys 包含原有12+个方法）

  **References**:
  - `src/static/js/song-resources.js:41-142` — 需要剪切的 IDB 常量和函数
  - `src/static/js/song-resources.js:2565-2584` — 末尾暴露结构（参考样式）

  **QA Scenarios**:

  ```
  Scenario: IDB操作层可用
    Tool: Bash (node)
    Steps:
      1. python main.py
      2. 浏览器打开 output/index.html，Console 无错误
      3. 执行: typeof window.CX._IDB.openDb === 'function'
      4. 执行: typeof window.CX._IDB.idbGet === 'function'
    Expected Result: 两个检查均为 'function'，无报错
    Evidence: .sisyphus/evidence/task-3-idb-api.txt
  ```

  **Commit**: NO（与 Task 4、5 合并提交）

- [ ] 4. 拆分 `resource-downloader.js`（从 song-resources.js 抽取下载引擎）

  **What to do**:
  - 新建 `src/static/js/resource-downloader.js`
  - 从 `song-resources.js` 剪切以下内容（约700行，含所有 ZIP range 下载逻辑）：
    - R2地址选择：常量 `R2_ORIGINS`、`PACKS_JSON_PATH`、函数 `getManifest`、`pickFastestR2`（约80行）
    - 状态查询：`isPackInstalled`、`getBookStatus`（约30行）
    - 下载核心：`ensureUnzipper`、`downloadPack`、`_fetchZipCentralDir`、`_readUint64LE`、`_fetchCdSection`、`_downloadPackRanged`、`_makeAbortErr`、`_downloadPackWithRetry`（约620行）
    - 删除操作：`deletePack`（约50行）
  - 在 resource-downloader.js 末尾暴露：`win.CX._RD = { getManifest, isPackInstalled, getBookStatus, downloadPack, deletePack };`
  - `resource-downloader.js` 内调用 IDB 函数时通过 `win.CX._IDB.openDb()` 等访问
  - 在 song-resources.js 中，相关函数替换为 `win.CX._RD.*` 调用，删除原定义
  - 在 index.html 的 `<script src="js/resource-idb.js">` 后、`<script src="js/song-resources.js">` 前插入 `<script src="js/resource-downloader.js"></script>`

  **Recommended Agent Profile**:
  - **Category**: `deep`
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: NO（依赖 Task 3 的 resource-idb.js）
  - **Blocked By**: Task 3
  - **Blocks**: Task 5, 6

  **Acceptance Criteria**:
  - [ ] `python main.py` 构建成功
  - [ ] `typeof window.CX._RD.downloadPack === 'function'`
  - [ ] `typeof window.CX._RD.getManifest === 'function'`
  - [ ] `typeof window.SongResources.showDialog === 'function'`
  - [ ] 浏览器 Console 无 JS 错误

  **References**:
  - `src/static/js/song-resources.js:143-896` — 需要迁移的下载引擎代码段
  - `src/static/js/song-resources.js:41-42` — R2_ORIGINS 和 PACKS_JSON_PATH 常量

  **QA Scenarios**:

  ```
  Scenario: 下载引擎API可用
    Tool: Bash
    Steps:
      1. python main.py → 无报错
      2. 浏览器 Console: typeof window.CX._RD.downloadPack === 'function'
      3. 浏览器 Console: typeof window.CX._RD.getManifest === 'function'
      4. 浏览器 Console: typeof window.SongResources.showDialog === 'function'
    Expected Result: 所有 typeof 为 'function'
    Evidence: .sisyphus/evidence/task-4-rd-api.txt

  Scenario: 资源管理对话框可打开
    Tool: Playwright
    Steps:
      1. 打开 output/index.html，Console 无错误
      2. 调用 window.SongResources.showDialog()
      3. 验证 .cx-dialog-mask 元素存在于 DOM 中
      4. 点击遮罩关闭
    Expected Result: 对话框正常打开和关闭
    Evidence: .sisyphus/evidence/task-4-resource-dialog.png
  ```

  **Commit**: YES（与 Task 3、5 合并）
  - Message: `refactor(song-resources): 拆分IDB层和下载引擎到独立模块`
  - Files: `resource-idb.js`（新增）、`resource-downloader.js`（新增）、`song-resources.js`（删减）、`index.html`（script标签）

- [ ] 5. 验证 Wave 2（Tasks 3-4 完成后）

  **What to do**:
  - `python main.py` 无报错
  - 浏览器 Console 无错误
  - `window.CX._IDB.openDb`、`window.CX._RD.downloadPack` 可访问
  - `window.SongResources.showDialog()` 可以打开资源管理对话框
  - 资源管理对话框显示正确的 pack 列表

  **Recommended Agent Profile**:
  - **Category**: `quick`
  - **Skills**: [`playwright`]

  **Parallelization**:
  - **Can Run In Parallel**: NO
  - **Blocked By**: Task 4
  - **Blocks**: Task 6

  **Acceptance Criteria**:
  - [ ] `python main.py` 构建成功
  - [ ] 浏览器 Console 无 JS 错误
  - [ ] `Object.keys(window.SongResources)` 包含：getManifest、downloadPack、showDialog、resolveAudio、resolvePdf、getDynamicCats 等至少12个方法
  - [ ] `window.SongResources.showDialog()` 可打开资源管理对话框

  **QA Scenarios**:

  ```
  Scenario: Wave 2 完整功能验证
    Tool: Playwright
    Steps:
      1. python main.py
      2. 打开 output/index.html，Console 0 errors
      3. 验证 window.CX._IDB 和 window.CX._RD 对象存在
      4. 调用 window.SongResources.showDialog() → 对话框打开
      5. 截图保存
    Expected Result: 全部正常，无报错
    Evidence: .sisyphus/evidence/task-5-wave2.png
  ```

  **Commit**: NO

- [ ] 6. 拆分 `resource-backup.js`（从 song-resources.js 抽取备份/导入导出对话框）

  **What to do**:
  - 新建 `src/static/js/resource-backup.js`
  - 从 `song-resources.js` 剪切以下内容（约500行）：
    - 辅助函数：`_ab2b64`、`_saveBlobBackup`（约75行）
    - 备份导出对话框：`_showBackupExportDlg`（约230行）
    - 备份导入对话框：`_showBackupImportDlg`（约145行）
    - 导出接口：`_streamExportCapacitor`、`_buildExportZip`、`exportBackup`（约215行）
    - 导入接口：`importBackup`（约145行）
  - `resource-backup.js` 内调用 `window.CX._IDB.*`（IDB操作）和 `window.CX.openDialog`（对话框）
  - `resource-backup.js` 中调用 `window.SongResources.exportBackup` / `importBackup` 时，由于这两个函数在 song-resources.js 中暴露为公共API，延迟调用是安全的
  - 在 song-resources.js 末尾的 `win.SongResources` 对象中，`exportBackup` 和 `importBackup` 指向 `win.CX._BK.exportBackup` 和 `win.CX._BK.importBackup`
  - 在 resource-backup.js 末尾暴露：`win.CX._BK = { exportBackup, importBackup, showBackupExportDlg: _showBackupExportDlg, showBackupImportDlg: _showBackupImportDlg };`
  - 在 index.html 的 `<script src="js/song-resources.js">` 后插入 `<script src="js/resource-backup.js"></script>`（必须在 song-resources 之后）

  **Recommended Agent Profile**:
  - **Category**: `deep`
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: NO
  - **Blocked By**: Task 5（Wave 2 验证）
  - **Blocks**: Task 7

  **Acceptance Criteria**:
  - [ ] `python main.py` 构建成功
  - [ ] `typeof window.CX._BK.exportBackup === 'function'`
  - [ ] `typeof window.SongResources.exportBackup === 'function'`
  - [ ] `typeof window.SongResources.importBackup === 'function'`
  - [ ] 浏览器 Console 无 JS 错误

  **References**:
  - `src/static/js/song-resources.js:1159-2530` — 需要迁移的备份/导入导出代码段
  - `src/static/js/song-resources.js:2567-2582` — SongResources 暴露对象（需更新 exportBackup/importBackup 指向）

  **QA Scenarios**:

  ```
  Scenario: 备份API可用
    Tool: Bash
    Steps:
      1. python main.py → 无报错
      2. Console: typeof window.CX._BK.exportBackup === 'function'
      3. Console: typeof window.SongResources.exportBackup === 'function'
    Expected Result: 均为 'function'
    Evidence: .sisyphus/evidence/task-6-bk-api.txt

  Scenario: 资源管理对话框备份入口正常
    Tool: Playwright
    Steps:
      1. 打开 output/index.html，Console 无错误
      2. 调用 window.SongResources.showDialog()
      3. 验证对话框内有备份相关按钮（含"导出备份"或"导入备份"文字）
    Expected Result: 对话框正常，有备份入口
    Evidence: .sisyphus/evidence/task-6-backup-dialog.png
  ```

  **Commit**: YES
  - Message: `refactor(song-resources): 拆分备份/导入导出UI到resource-backup.js`
  - Files: `resource-backup.js`（新增）、`song-resources.js`（删减）、`index.html`（script标签）

- [ ] 7. 验证 Wave 3（Task 6 完成后，song-resources.js 全面验证）

  **What to do**:
  - `python main.py` 无报错
  - 浏览器 Console 无错误
  - `window.SongResources` 包含所有原有API（用 `Object.keys(window.SongResources)` 检查）
  - 打开资源管理对话框，所有 tab 和按钮正常
  - `window.CX._BK.exportBackup` 可访问

  **Recommended Agent Profile**:
  - **Category**: `quick`
  - **Skills**: [`playwright`]

  **Parallelization**:
  - **Can Run In Parallel**: NO
  - **Blocked By**: Task 6
  - **Blocks**: Task 8, 9（可并行）

  **Acceptance Criteria**:
  - [ ] `python main.py` 构建成功
  - [ ] 浏览器 Console 无 JS 错误
  - [ ] `Object.keys(window.SongResources)` 包含：getManifest、getBookStatus、isPackInstalled、downloadPack、deletePack、resolveAudio、resolvePdf、revokeUrl、showDialog、promptDownload、exportBackup、importBackup、getDynamicCats、resolveSongData（共14个）
  - [ ] `window.SongResources.showDialog()` 打开对话框，对话框内有备份相关入口
  - [ ] `typeof window.CX._BK.exportBackup === 'function'`

  **QA Scenarios**:

  ```
  Scenario: Wave 3 完整资源管理验证
    Tool: Playwright
    Steps:
      1. python main.py
      2. 打开 output/index.html，Console 0 errors
      3. Object.keys(window.SongResources) 包含全部14个方法
      4. window.SongResources.showDialog() → 对话框打开
      5. 截图保存
    Expected Result: 所有API存在，对话框正常
    Evidence: .sisyphus/evidence/task-7-wave3.png
  ```

  **Commit**: NO

- [ ] 8. 拆分 `apk-downloader.js`（从 app-update.js 抽取下载工具层）

  **What to do**:
  - 新建 `src/static/js/apk-downloader.js`
  - 从 `app-update.js` 剪切以下函数（约300行）：
    - `getCapacitorHttp`（约12行）
    - `downloadWithCapacitorHttp`（约30行）
    - `simulateDownloadProgress`（约16行）
    - `downloadApkBlob`（约115行）
    - `saveToFilesystemChunked`（约130行）
  - 在 apk-downloader.js 末尾暴露：`win.CX._DL = { getCapacitorHttp, downloadWithCapacitorHttp, simulateDownloadProgress, downloadApkBlob, saveToFilesystemChunked };`
  - 在 app-update.js 中，上述函数调用替换为 `win.CX._DL.*`，删除原定义
  - 在 index.html 中，`app-update.js` 是异步动态加载（`document.head.appendChild(s)`），但 `apk-downloader.js` 需在其之前同步加载。在 `<script src="js/song-app.js">` 后、app-update 动态加载逻辑前插入 `<script src="js/apk-downloader.js"></script>`

  **Must NOT do**:
  - 不改变任何下载逻辑
  - 不遗漏 app-update.js 中对这些函数的调用点

  **Recommended Agent Profile**:
  - **Category**: `unspecified-high`
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（与 Task 9 并行）
  - **Parallel Group**: Wave 4（与 Task 9）
  - **Blocked By**: Task 7（Wave 3 验证）
  - **Blocks**: Task 10

  **References**:
  - `src/static/js/app-update.js:1-230` — 需要迁移的工具函数（约前300行）

  **Acceptance Criteria**:
  - [ ] `python main.py` 构建成功，输出包含"apk-downloader.js 混淆完成"
  - [ ] `typeof window.CX._DL.downloadApkBlob === 'function'`
  - [ ] `typeof window.CX._DL.getCapacitorHttp === 'function'`
  - [ ] 浏览器 Console 无 JS 错误

  **QA Scenarios**:

  ```
  Scenario: apk-downloader API可用
    Tool: Bash
    Steps:
      1. python main.py → 无报错，apk-downloader.js 混淆完成
      2. Console: typeof window.CX._DL.downloadApkBlob === 'function'
      3. Console: typeof window.CX._DL.getCapacitorHttp === 'function'
    Expected Result: 均为 'function'，Console 无错误
    Evidence: .sisyphus/evidence/task-8-dl-api.txt
  ```

  **Commit**: NO（与 Task 9 合并）

- [ ] 9. 拆分 `pdf-renderer.js`（从 song-app.js 抽取PDF渲染引擎）

  **What to do**:
  - 新建 `src/static/js/pdf-renderer.js`
  - 从 `song-app.js` 剪切以下内容（约700行）并移入 pdf-renderer.js：
    - PDF缓存状态变量：`_pdfDocCache`、`_pdfPageCache`、`_renderToken`、`_activePdfPath`、`_docCacheOrder`、`_MAX_DOC_CACHE`、`_activePreloadTasks`、`_activePreloadLoadingTasks`、`_activeMainLoadingTask`、`_pendingDestroyDocs`（约15行）
    - PDF缩放：`applyPdfZoom`、`resetPdfZoom`（约25行）
    - 触摸手势：`setupSwipe`（约85行）
    - PDF加载：`loadPdfJs`（约35行）、`_pdfDocParams`（约10行）
    - 渲染核心：`renderPdf`（约230行）、`_preloadAdjacentPdfs`（约90行）、`_renderPageTask`（约20行）、`renderAllPages`（约80行）
    - 缓存管理：`_setDocCache`、`_destroyDocCache`、`_cancelActivePreloadTasks`、`_flushPendingDestroys`（约50行）
    - Skeleton常量：`_SKEL_HTML`（1行）
  - 在 pdf-renderer.js 末尾暴露：`win.CX._PDF = { renderPdf, preloadAdjacentPdfs: _preloadAdjacentPdfs, applyPdfZoom, resetPdfZoom, setupSwipe, loadPdfJs, renderAllPages };`
  - 在 song-app.js 中，上述函数和变量替换为通过 `win.CX._PDF.*` 访问，删除原定义
  - 在 index.html 中，`<script src="js/song-app.js">` 前插入 `<script src="js/pdf-renderer.js"></script>`

  **Must NOT do**:
  - 渲染逻辑非常复杂，绝对不得改变任何条件判断或异步流程
  - 不得遗漏任何 song-app.js 对这些函数/变量的调用点（调用点很多，需仔细替换）

  **Recommended Agent Profile**:
  - **Category**: `deep`
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（与 Task 8 并行）
  - **Parallel Group**: Wave 4（与 Task 8）
  - **Blocked By**: Task 7（Wave 3 验证）
  - **Blocks**: Task 10

  **References**:
  - `src/static/js/song-app.js:1052-1665` — 主要 PDF 渲染函数段（renderPdf、preloadAdjacentPdfs等）
  - `src/static/js/song-app.js:1-29` — PDF缓存状态变量（在文件顶部）
  - `src/static/js/song-app.js:1079-1165` — setupSwipe、zoom函数

  **Acceptance Criteria**:
  - [ ] `python main.py` 构建成功
  - [ ] `typeof window.CX._PDF.renderPdf === 'function'`
  - [ ] `typeof window.CX._PDF.setupSwipe === 'function'`
  - [ ] 打开一首诗歌，PDF 正常渲染（canvas 元素出现，无 Console 错误）
  - [ ] 左右滑动切换诗歌正常

  **QA Scenarios**:

  ```
  Scenario: PDF渲染API可用
    Tool: Bash
    Steps:
      1. python main.py → 无报错
      2. Console: typeof window.CX._PDF.renderPdf === 'function'
      3. Console: typeof window.CX._PDF.setupSwipe === 'function'
    Expected Result: 均为 'function'
    Evidence: .sisyphus/evidence/task-9-pdf-api.txt

  Scenario: PDF渲染正常（打开一首诗歌）
    Tool: Playwright
    Steps:
      1. 打开 output/index.html，Console 无错误
      2. 点击任意一个分类（如"大本诗歌"）
      3. 点击第一首诗歌（如 D001）
      4. 等待 PDF 渲染完成（canvas 元素出现）
      5. 验证 .sg-pdf-wrap canvas 元素存在
    Expected Result: PDF 正常渲染，无 Console 错误
    Evidence: .sisyphus/evidence/task-9-pdf-render.png
  ```

  **Commit**: YES（与 Task 8 合并）
  - Message: `refactor(pdf-renderer/apk-downloader): 拆分PDF渲染层和APK下载工具`
  - Files: `pdf-renderer.js`（新增）、`apk-downloader.js`（新增）、`song-app.js`（删减）、`app-update.js`（删减）、`index.html`（script标签）

- [ ] 10. 验证 Wave 4（Tasks 8-9 完成后）

  **What to do**:
  - `python main.py` 无报错
  - 浏览器 Console 无 JS 错误
  - `window.CX._PDF.renderPdf` 可访问
  - `window.CX._DL.downloadApkBlob` 可访问
  - 打开一首诗歌，PDF 正常渲染
  - 主题切换正常

  **Recommended Agent Profile**:
  - **Category**: `quick`
  - **Skills**: [`playwright`]

  **Parallelization**:
  - **Can Run In Parallel**: NO
  - **Blocked By**: Tasks 8, 9
  - **Blocks**: Task 11

  **Acceptance Criteria**:
  - [ ] `python main.py` 构建成功
  - [ ] 浏览器 Console 无 JS 错误
  - [ ] `typeof window.CX._PDF.renderPdf === 'function'`
  - [ ] `typeof window.CX._DL.downloadApkBlob === 'function'`
  - [ ] 打开一首诗歌，PDF 正常渲染
  - [ ] 主题切换正常

  **QA Scenarios**:

  ```
  Scenario: Wave 4 完整功能验证
    Tool: Playwright
    Steps:
      1. python main.py
      2. 打开 output/index.html，Console 0 errors
      3. 打开一首诗歌，PDF 渲染成功（canvas 出现）
      4. 切换主题，正常
      5. window.CX._PDF 和 window.CX._DL 均存在
    Expected Result: 全部正常
    Evidence: .sisyphus/evidence/task-10-wave4.png
  ```

  **Commit**: NO

- [ ] 11. 更新 `index.html`（完整 script 标签顺序 + preload + PWA缓存列表）

  **What to do**:
  - 确认 `<script>` 标签顺序为（按此顺序）：
    1. image-utils.js
    2. vendor/localforage.min.js
    3. dev-console.js
    4. **cx-core.js**（新增）
    5. theme-toggle.js
    6. vendor/fflate.min.js
    7. resource-pack.js
    8. speech.js
    9. nav-stack.js
    10. **resource-idb.js**（新增）
    11. **resource-downloader.js**（新增）
    12. song-resources.js
    13. **resource-backup.js**（新增）
    14. song-player.js
    15. **apk-downloader.js**（新增）
    16. **pdf-renderer.js**（新增）
    17. song-app.js
    18. （app-update.js 异步加载，不变）
  - 在 `<head>` 中的 `<link rel="preload">` 区域，补充新文件的 preload 标签：
    - `<link rel="preload" as="script" href="js/cx-core.js">`
    - `<link rel="preload" as="script" href="js/pdf-renderer.js">`
    - `<link rel="preload" as="script" href="js/resource-idb.js">`
    - `<link rel="preload" as="script" href="js/resource-downloader.js">`
  - 在 PWA 安装对话框的手动缓存文件列表（index.html 内嵌 JS，查找 `'./js/song-app.js'` 所在数组）中，添加所有新文件路径：
    - `'./js/cx-core.js'`、`'./js/resource-idb.js'`、`'./js/resource-downloader.js'`、`'./js/resource-backup.js'`、`'./js/apk-downloader.js'`、`'./js/pdf-renderer.js'`

  **Recommended Agent Profile**:
  - **Category**: `quick`
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: NO
  - **Blocked By**: Task 10
  - **Blocks**: Task 12, Task 13（可并行执行）

  **References**:
  - `src/static/index.html` — 当前 script 标签顺序和 PWA 缓存列表位置

  **Acceptance Criteria**:
  - [ ] `grep -c "cx-core.js" src/static/index.html` 结果 ≥ 2（script标签 + preload均有）
  - [ ] `grep -c "resource-backup.js" src/static/index.html` 结果 ≥ 1
  - [ ] `grep -c "pdf-renderer.js" src/static/index.html` 结果 ≥ 2（script + preload）
  - [ ] `grep -c "resource-idb.js" src/static/index.html` 结果 ≥ 2（script + preload）
  - [ ] `grep -c "resource-downloader.js" src/static/index.html` 结果 ≥ 2（script + preload）
  - [ ] cx-core.js 的 script 标签行号 < theme-toggle.js 的 script 标签行号
  - [ ] resource-backup.js 的 script 标签行号 > song-resources.js 的 script 标签行号
  - [ ] pdf-renderer.js 的 script 标签行号 < song-app.js 的 script 标签行号
  - [ ] PWA 缓存数组包含全部6个新文件路径

  **QA Scenarios**:

  ```
  Scenario: index.html script顺序正确
    Tool: Bash
    Steps:
      1. grep -n "\.js" src/static/index.html | grep "<script src"
      2. 验证输出中 cx-core.js 在 theme-toggle.js 之前
      3. 验证 resource-backup.js 在 song-resources.js 之后
      4. 验证 pdf-renderer.js 在 song-app.js 之前
    Expected Result: 顺序正确，所有新文件存在
    Evidence: .sisyphus/evidence/task-11-script-order.txt
  ```

  **Commit**: NO（与 Tasks 12-13 合并）

- [ ] 12. 更新 `main.py` obfuscate_js 混淆目标列表

  **What to do**:
  - 在 `main.py` 第206行，将 `targets` 列表从：
    ```python
    targets = ['app-update.js', 'theme-toggle.js']
    ```
    更新为：
    ```python
    targets = ['cx-core.js', 'theme-toggle.js', 'apk-downloader.js', 'app-update.js']
    ```

  **Recommended Agent Profile**:
  - **Category**: `quick`
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（与 Task 13 并行）
  - **Blocked By**: Task 11
  - **Blocks**: Task 14

  **Acceptance Criteria**:
  - [ ] `python main.py` 后，`output/js/cx-core.js` 文件含 `_0x`（已混淆）
  - [ ] `python main.py` 后，`output/js/apk-downloader.js` 文件含 `_0x`（已混淆）
  - [ ] main.py targets 列表包含4个文件：cx-core.js、theme-toggle.js、apk-downloader.js、app-update.js

  **QA Scenarios**:

  ```
  Scenario: 混淆正确应用到新文件
    Tool: Bash
    Steps:
      1. python main.py
      2. grep -c "_0x" output/js/cx-core.js → 大于0
      3. grep -c "_0x" output/js/apk-downloader.js → 大于0
    Expected Result: 两个新文件均被混淆
    Evidence: .sisyphus/evidence/task-12-obfuscate.txt
  ```

  **Commit**: NO（与 Tasks 11、13 合并）

- [ ] 13. 更新 CI workflow 的 `_0x` 校验文件列表

  **What to do**:
  - 在 `.github/workflows/android-release-offline.yml` 第91行，将：
    ```bash
    for f in app-update.js theme-toggle.js; do
    ```
    更新为：
    ```bash
    for f in cx-core.js theme-toggle.js apk-downloader.js app-update.js; do
    ```

  **Recommended Agent Profile**:
  - **Category**: `quick`
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES（与 Task 12 并行）
  - **Blocked By**: Task 11
  - **Blocks**: Task 14

  **Acceptance Criteria**:
  - [ ] CI workflow 中 `for f in` 循环包含：cx-core.js、theme-toggle.js、apk-downloader.js、app-update.js
  - [ ] `grep "for f in" .github/workflows/android-release-offline.yml` 输出包含 cx-core.js

  **QA Scenarios**:

  ```
  Scenario: CI校验列表正确
    Tool: Bash
    Steps:
      1. grep "for f in" .github/workflows/android-release-offline.yml
    Expected Result: 输出包含 cx-core.js 和 apk-downloader.js
    Evidence: .sisyphus/evidence/task-13-ci-verify.txt
  ```

  **Commit**: YES（与 Tasks 11、12 合并）
  - Message: `chore: 更新index.html、main.py和CI以匹配新模块结构`
  - Files: `src/static/index.html`、`main.py`、`.github/workflows/android-release-offline.yml`

- [ ] 14. 更新 `src/static/js/AGENTS.md` 模块表

  **What to do**:
  - 在 AGENTS.md 的 MODULES 表格中，添加新文件的条目：
    - `cx-core.js` | 约320 | CX基础设施：notesGuard、errorLog、backStack、openDialog工厂
    - `resource-idb.js` | 约120 | IndexedDB操作层（openDb/idbGet/idbPut等），暴露 window.CX._IDB
    - `resource-downloader.js` | 约700 | 资源包下载引擎（rangedZip/断点续传/retry），暴露 window.CX._RD
    - `resource-backup.js` | 约500 | 备份/导入导出对话框UI，暴露 window.CX._BK
    - `apk-downloader.js` | 约300 | APK通用下载工具，暴露 window.CX._DL
    - `pdf-renderer.js` | 约700 | PDF渲染引擎（renderPdf/preload/缓存），暴露 window.CX._PDF
  - 更新现有条目的行数（song-resources.js、song-app.js、theme-toggle.js、app-update.js 行数缩减）
  - 在 WINDOW.CX GLOBAL API 表格中添加新的内部桥接接口：
    - `CX._IDB` | IndexedDB操作层桥接（内部接口）
    - `CX._RD` | 下载引擎桥接（内部接口）
    - `CX._BK` | 备份工具桥接（内部接口）
    - `CX._DL` | APK下载工具桥接（内部接口）
    - `CX._PDF` | PDF渲染引擎桥接（内部接口）

  **Recommended Agent Profile**:
  - **Category**: `writing`
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: NO
  - **Blocked By**: Tasks 12, 13
  - **Blocks**: Final Wave

  **Acceptance Criteria**:
  - [ ] `grep "cx-core.js" src/static/js/AGENTS.md` 有输出
  - [ ] `grep "CX._IDB" src/static/js/AGENTS.md` 有输出
  - [ ] AGENTS.md 中4个新文件均有条目（cx-core、resource-idb、resource-downloader、resource-backup、apk-downloader、pdf-renderer）
  - [ ] WINDOW.CX GLOBAL API 表中有5个新内部接口条目（_IDB/_RD/_BK/_DL/_PDF）

  **QA Scenarios**:

  ```
  Scenario: AGENTS.md 模块表完整
    Tool: Bash
    Steps:
      1. cat src/static/js/AGENTS.md | grep "cx-core.js"
      2. cat src/static/js/AGENTS.md | grep "CX._IDB"
    Expected Result: 两行均有输出
    Evidence: .sisyphus/evidence/task-14-agents-md.txt
  ```

  **Commit**: YES
  - Message: `docs(AGENTS.md): 更新模块表以反映拆分后的新文件结构`
  - Files: `src/static/js/AGENTS.md`

---

## Final Verification Wave

> 4 review agents run in PARALLEL. ALL must APPROVE. Present consolidated results to user and get explicit "okay" before completing.

- [ ] F1. **Plan Compliance Audit** — `oracle`
  Read the plan end-to-end. For each "Must Have": verify implementation exists. For each "Must NOT Have": search codebase for forbidden patterns. Verify all new files use IIFE pattern. Check that window.CX._xxx naming is used for internal bridges.
  Output: `Must Have [N/N] | Must NOT Have [N/N] | VERDICT: APPROVE/REJECT`

- [ ] F2. **Code Quality Review** — `unspecified-high`
  Run `python main.py`. Check all new and modified JS files: no logic changes, no added comments not in original, no new error handling added. Verify obfuscation runs on correct targets. Check build output has no errors.
  Output: `Build [PASS/FAIL] | Files [N clean/N issues] | VERDICT`

- [ ] F3. **Real Manual QA** — `unspecified-high` (+ `playwright` skill)
  Open output/index.html in browser. Check: no console errors, window.CX.openDialog works, window.SongResources.showDialog opens resource dialog, PDF rendering works, theme switching works, backStack works (Android back). Save screenshots to `.sisyphus/evidence/final-qa/`.
  Output: `Scenarios [N/N pass] | VERDICT`

- [ ] F4. **Scope Fidelity Check** — `deep`
  For each task: verify only the specified code was moved, no extra logic was added. Check that no out-of-scope files were modified. Verify line counts are as expected.
  Output: `Tasks [N/N compliant] | VERDICT`

---

## Commit Strategy

- **Wave 1**: `refactor(cx-core): 将CX基础设施从theme-toggle.js拆分到cx-core.js`
- **Wave 2-3**: `refactor(song-resources): 拆分IDB层/下载引擎/备份UI`
- **Wave 4**: `refactor(pdf-renderer/apk-downloader): 拆分PDF渲染层和APK下载工具`
- **Wave 5**: `chore: 更新index.html/main.py/CI/AGENTS.md以匹配新模块结构`

---

## Success Criteria

### Verification Commands
```bash
python main.py  # Expected: 构建完成，无报错
# 在浏览器 DevTools Console 中执行：
typeof window.CX.openDialog  # Expected: 'function'
typeof window.SongResources.showDialog  # Expected: 'function'
typeof window.CX._IDB.openDb  # Expected: 'function'
typeof window.CX._PDF.renderPdf  # Expected: 'function'
```

### Final Checklist
- [ ] 所有 Must Have 已实现
- [ ] 所有 Must NOT Have 无违反
- [ ] python main.py 构建成功
- [ ] 浏览器无 Console 错误
- [ ] 已混淆文件包含 _0x
