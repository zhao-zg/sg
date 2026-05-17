# 在线资源 Cloudflare Pages 部署

## TL;DR

> **Quick Summary**: 新增一个独立的 Cloudflare Pages 静态部署，将 `resource/` 下的 PDF（彩版/白版）和 MP3 文件按原目录结构托管为静态资源；修改 `song-resources.js` 的 IDB miss 回退逻辑，在无离线包时直接使用 Pages URL 在线访问资源。
>
> **Deliverables**:
> - `config.yaml`: 新增 `servers.pages` 字段（URL 数组）
> - `tools/upload-pages.js`: 本地部署脚本（wrangler CLI + 环境变量认证）
> - `src/static/js/song-resources.js`: `resolveFromIdb()` 增加 Pages URL fallback
>
> **Estimated Effort**: Short
> **Parallel Execution**: YES - 2 waves
> **Critical Path**: Wave 1（T1/T2/T3 完全并行）→ F1-F4（并行）→ 完成

---

## Context

### Original Request
用户希望资源可以上传到 Cloudflare Pages，在没有通过 R2 下载资源包的情况下，可以在线使用每个对应的 PDF 或 MP3。在线资源和自身软件的发布是分开两个 Pages 的，自身网页框架通过 GitHub 发布，在线资源在本地脚本发布到 Cloudflare，不需要通过 GitHub。

### Interview Summary
**Key Discussions**:
- **文件结构**: 按原始目录结构（`resource/大本/xxx.pdf`、`resource/MP3/D/xxx.mp3`）
- **访问方式**: 直接 URL 访问，不存入 IndexedDB
- **发布脚本**: 新增 `tools/upload-pages.js`，本地运行，不走 GitHub Actions
- **Config 注入**: `config.yaml` 新增 `servers.pages` 字段，被现有 `inject_servers()` 自动注入为 `window.CX_SERVERS.pages`
- **优先级**: IDB 本地优先，IDB miss → Pages URL fallback
- **CORS**: `_headers` 静态文件（`Access-Control-Allow-Origin: *`）
- **认证**: `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` + `PAGES_PROJECT_NAME` 环境变量
- **覆盖范围**: PDF 彩版 + PDF 白版 + MP3 全部三类
- **多镜像**: v1 只取 `pages[0]`，不做竞速探测

**Research Findings**:
- `inject_servers()` 自动遍历 `servers.*`，新增 `pages` key 零改动
- `normalizeKey()` 结果是 `resource/xxx`（去除 `../` 前缀）
- `resolveFromIdb()` 是 `resolvePdf`/`resolveAudio` 的共同入口，只需改一处
- `song-app.js` 调用点接受普通 `https://` URL，无 `blob:` 协议假设
- 现有 `upload-r2.js` 提供了 Node.js 上传脚本的参考风格

### Metis Review
**Identified Gaps** (addressed):
- `pages` 字段需放在 `servers:` 下才能被 `inject_servers()` 自动注入 → 已确认
- 部署目录必须保留 `resource/` 层级使 URL 路径与 `normalizeKey()` 一致 → 通过 staging dir 解决
- `CLOUDFLARE_ACCOUNT_ID` + `PAGES_PROJECT_NAME` 也需要作为环境变量 → 已确认
- Pages URL 不应进入 `_objectUrls` 缓存 → 由于只返回字符串不调用 `createObjectURL`，天然符合
- `CX_SERVERS.pages` 为空/未定义时需安全降级 → 计划中明确要求

---

## Work Objectives

### Core Objective
新增一个独立的 Cloudflare Pages 静态部署托管所有 `resource/` 原始文件，并让 app 在 IndexedDB 无离线缓存时通过该 Pages 的 URL 直接访问 PDF 和 MP3。

### Concrete Deliverables
- `config.yaml`: `servers.pages` 新字段（含占位 URL，实际部署后填写）
- `tools/upload-pages.js`: 读取 env vars，staging 目录保留 `resource/` 层级，生成 `_headers`，调用 `wrangler pages deploy`
- `src/static/js/song-resources.js`: `resolveFromIdb()` 在 IDB miss 时返回 `CX_SERVERS.pages[0] + '/' + normalizeKey(relPath)` 或 null（无 pages 配置时）

### Definition of Done
- [ ] `python main.py` 后 `output/index.html` 中包含 `window.CX_SERVERS` 的 `pages` 数组
- [ ] `node tools/upload-pages.js` 成功 deploy，Pages URL 返回 HTTP 200
- [ ] `curl -H "Origin: https://sg.07170501.xyz" https://[pages-domain]/resource/大本/-/-6.pdf` 响应含 `Access-Control-Allow-Origin: *`
- [ ] app 在无资源包时 `resolvePdf('../resource/大本/-/-6.pdf')` 返回 `https://` URL
- [ ] app 在有资源包时仍返回 `blob:` URL（IDB 优先）

### Must Have
- `resolveFromIdb()` IDB miss 分支：构造并返回 `pages[0] + '/resource/...'` URL
- `_headers` 文件包含 `Access-Control-Allow-Origin: *`
- 部署脚本 staging 目录保留 `resource/` 层级
- `CX_SERVERS.pages` 未定义或为空数组时安全返回 `null`

### Must NOT Have (Guardrails)
- 不修改 `main.py` 的 `inject_servers()` 函数
- 不修改 R2 下载/安装流程
- 不修改 `resource-pack.js`
- 不修改 Service Worker
- 不把 Pages URL 写入 `_objectUrls` 缓存（不调用 `URL.createObjectURL`）
- 不添加多镜像竞速逻辑（v1 只取 `pages[0]`）
- 不使用 Pages Functions / `_worker.js`
- 不在 GitHub Actions 中触发此部署流程

---

## Verification Strategy (MANDATORY)

> **ZERO HUMAN INTERVENTION** - ALL verification is agent-executed.

### Test Decision
- **Infrastructure exists**: NO（项目无 JS 单元测试框架）
- **Automated tests**: None
- **Framework**: none
- **Agent-Executed QA**: ALWAYS（每个 task 都包含 QA Scenarios）

### QA Policy
- **API/静态资源**: Bash (curl) — 验证 HTTP 状态码、CORS 头、Content-Type
- **前端行为**: Playwright — 验证 PDF 渲染和音频播放
- **代码行为**: Bash (node -e) — 直接调用 `resolveFromIdb` 验证返回值逻辑

---

## Execution Strategy

### Parallel Execution Waves

```
Wave 1 (Start Immediately - 可并行执行):
├── Task 1: 更新 config.yaml，新增 servers.pages 字段 [quick]
├── Task 2: 修改 song-resources.js resolveFromIdb() Pages fallback [quick]
└── Task 3: 新增 tools/upload-pages.js 部署脚本 [unspecified-high]

Wave FINAL (After ALL tasks - 4 parallel reviews):
├── Task F1: Plan compliance audit (oracle)
├── Task F2: Code quality review (unspecified-high)
├── Task F3: Real manual QA (unspecified-high)
└── Task F4: Scope fidelity check (deep)
-> Present consolidated results -> Complete
```

### Dependency Matrix
- **T1**: 无依赖。被 T2 引用（URL 结构确认）。
- **T2**: 无依赖（可并行）。逻辑基于 T1 确认的 `CX_SERVERS.pages` key。
- **T3**: 无依赖（可并行）。
- **F1-F4**: 依赖 T1、T2、T3 全部完成。

### Agent Dispatch Summary
- **Wave 1**: T1 → `quick`, T2 → `quick`, T3 → `unspecified-high`
- **FINAL**: F1 → `oracle`, F2 → `unspecified-high`, F3 → `unspecified-high`, F4 → `deep`

---

## TODOs

- [x] 1. 更新 config.yaml — 新增 servers.pages 字段

  **What to do**:
  - 在 `config.yaml` 的 `servers:` 下新增 `pages:` 字段，类型为 YAML 列表
  - 初始值填写占位 URL（留空列表 `[]` 或填写实际的 Pages 域名，待部署后确认）
  - 结构与现有 `cloudflare:` 和 `r2:` 字段保持一致（都是字符串数组）

  示例结构：
  ```yaml
  servers:
    cloudflare: [...]
    r2: [...]
    pages:
      - https://sg-static.pages.dev   # 替换为实际 Pages 域名
  ```

  **Must NOT do**:
  - 不修改 `inject_servers()` 函数（现有逻辑自动处理所有 `servers.*` key）
  - 不在 `servers:` 之外添加字段

  **Recommended Agent Profile**:
  - **Category**: `quick`
    - Reason: 单文件单字段新增，无逻辑复杂度
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES
  - **Parallel Group**: Wave 1（与 Task 2、Task 3 并行）
  - **Blocks**: F1-F4 最终验证（Task 1/2/3 全部完成后）
  - **Blocked By**: None（可立即开始；逻辑层面参考 Task 2 确认的 key 名 `pages`）

  **References**:

  **Pattern References**:
  - `config.yaml:9-12` — 现有 `r2:` 字段的结构，直接仿照
  - `main.py` 中的 `inject_servers()` 函数 — 确认 `servers.*` 的所有 key 都被遍历注入

  **Acceptance Criteria**:
  - [ ] `python -c "import yaml; c=yaml.safe_load(open('config.yaml')); assert 'pages' in c['servers']"` 运行成功（exit 0）
  - [ ] `python main.py` 成功，`output/index.html` 包含字符串 `"pages"`（grep 可验证）
  - [ ] `config.yaml` 中 `servers.pages` 值为 YAML 列表类型（非字符串）

  **QA Scenarios (MANDATORY)**:

  ```
  Scenario: config.yaml 包含 pages 字段
    Tool: Bash
    Steps:
      1. 运行 python main.py
      2. grep -o "pages.*\[" output/index.html
    Expected Result: 输出包含 "pages" 字符串，说明字段被注入
    Evidence: .sisyphus/evidence/task-1-config-inject.txt

  Scenario: pages 字段格式正确（YAML 数组）
    Tool: Bash
    Steps:
      1. python -c "import yaml; c=yaml.safe_load(open('config.yaml')); print(type(c['servers']['pages']))"
    Expected Result: <class 'list'>
    Evidence: .sisyphus/evidence/task-1-yaml-type.txt
  ```

  **Commit**: YES（与 Task 2 合并）
  - Message: `feat(config): add servers.pages for online resource fallback`
  - Files: `config.yaml`

- [x] 2. 修改 song-resources.js — resolveFromIdb() 增加 Pages URL fallback

  **What to do**:
  - 找到 `song-resources.js` 中的 `resolveFromIdb(relPath)` 函数（约第 1060-1075 行）
  - 当前逻辑：IDB hit → 返回 ObjectURL；IDB miss → 返回 `null`
  - 新逻辑：IDB hit → 返回 ObjectURL（不变）；IDB miss → 检查 `window.CX_SERVERS?.pages?.[0]`，若存在则构造并返回 `pages[0] + '/' + normalizeKey(relPath)`，否则返回 `null`
  - `normalizeKey(relPath)` 已存在，输出例如 `resource/大本/-/-6.pdf`（去除 `../` 前缀）
  - 注意：返回的 Pages URL 是普通 `https://` 字符串，**不调用** `URL.createObjectURL`，**不写入** `_objectUrls` 缓存

  **伪代码**：
  ```js
  async function resolveFromIdb(relPath) {
    const data = await idbGet(STORE_FILES, normalizeKey(relPath));
    if (data) {
      // 已有缓存：返回 ObjectURL（现有逻辑不变）
      const existing = _objectUrls[relPath];
      if (existing) return existing;
      const url = URL.createObjectURL(new Blob([data]));
      _objectUrls[relPath] = url;
      return url;
    }
    // IDB miss: Pages fallback
    const pages = window.CX_SERVERS && window.CX_SERVERS.pages;
    if (pages && pages.length > 0) {
      return pages[0] + '/' + normalizeKey(relPath);
    }
    return null;
  }
  ```

  **Must NOT do**:
  - 不修改 IDB hit 分支的任何逻辑
  - 不把 Pages URL 写入 `_objectUrls`（它不是 ObjectURL，不需要 revoke）
  - 不在函数内部发起 fetch 请求（只返回 URL 字符串）
  - 不修改 R2 下载逻辑、pack 安装逻辑
  - 不修改 `resolvePdf`/`resolveAudio` 函数签名（它们只是调用 `resolveFromIdb`）

  **Recommended Agent Profile**:
  - **Category**: `quick`
    - Reason: 约5行精确修改，逻辑清晰
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES
  - **Parallel Group**: Wave 1（与 Task 1、Task 3 并行）
  - **Blocks**: F1-F4 最终验证
  - **Blocked By**: None（可立即开始）

  **References**:

  **Pattern References**:
  - `src/static/js/song-resources.js` 中的 `resolveFromIdb()` 函数（约第1060行）— 需阅读完整实现
  - `src/static/js/song-resources.js` 中的 `normalizeKey()` 函数 — 理解 key 规范化逻辑
  - `src/static/js/song-resources.js` 中的 `_objectUrls` 缓存使用方式 — 确认不污染缓存

  **API/Type References**:
  - `window.CX_SERVERS` 注入模式 — 参考 `config.yaml` 和 `main.py` 的 `inject_servers()` 了解运行时结构

  **调用方接受普通 URL 的代码证据**:
  - `src/static/js/song-app.js`：搜索 `resolvePdf` 和 `resolveAudio` 的调用点，确认调用方仅检查返回值是否 falsy（`if (!url)`），直接传给 `<iframe src>`、PDF.js `getDocument(url)`、`<audio src>` 等，无 `url.startsWith('blob:')` 判断。执行者应在实现前用 `lsp_find_references` 或 `grep` 确认所有调用点均符合此模式。

  **Acceptance Criteria**:
  - [ ] `resolveFromIdb('../resource/大本/-/-6.pdf')` 在 IDB miss、`CX_SERVERS.pages=['https://x.pages.dev']` 时返回 `'https://x.pages.dev/resource/大本/-/-6.pdf'`（可用 node 脚本验证）
  - [ ] `resolveFromIdb('../resource/大本/-/-6.pdf')` 在 `CX_SERVERS.pages=[]` 时返回 `null`（不抛出，不产生 `undefined/...` URL）
  - [ ] IDB hit 时仍返回 `blob:` URL（优先级不破坏）
  - [ ] `_objectUrls` 缓存中无 Pages URL 条目（仅有 blob: URL）

  **QA Scenarios (MANDATORY)**:

  ```
  Scenario: IDB miss 时返回 Pages URL（happy path）
    Tool: Bash (node -e)
    Preconditions: window.CX_SERVERS.pages = ['https://example.pages.dev']，IDB 无对应 key
    Steps:
      1. 在 node 环境模拟调用（mock IDB 返回 null，mock CX_SERVERS.pages）
      2. 调用 resolveFromIdb('../resource/大本/-/-6.pdf')
      3. 断言返回值 === 'https://example.pages.dev/resource/大本/-/-6.pdf'
    Expected Result: 返回完整 Pages URL
    Evidence: .sisyphus/evidence/task-2-pages-fallback.txt

  Scenario: pages 数组为空时安全返回 null
    Tool: Bash (node -e)
    Preconditions: window.CX_SERVERS.pages = []，IDB miss
    Steps:
      1. 模拟 CX_SERVERS.pages = []，IDB 返回 null
      2. 调用 resolveFromIdb('../resource/大本/-/-6.pdf')
      3. 断言返回 null
    Expected Result: null（不抛出异常，不产生 "undefined/..." URL）
    Evidence: .sisyphus/evidence/task-2-empty-pages.txt

  Scenario: IDB hit 时仍返回 ObjectURL（优先级验证）
    Tool: Bash (node -e)
    Preconditions: IDB 有该 key 的 ArrayBuffer 数据
    Steps:
      1. 模拟 IDB 返回有效 ArrayBuffer
      2. 调用 resolveFromIdb('../resource/大本/-/-6.pdf')
      3. 断言返回值以 'blob:' 开头（不是 https://）
    Expected Result: blob: URL
    Evidence: .sisyphus/evidence/task-2-idb-priority.txt
  ```

  **Commit**: YES（与 Task 1 合并）
  - Message: `feat(config): add servers.pages for online resource fallback`
  - Files: `config.yaml`, `src/static/js/song-resources.js`
  - Pre-commit: 目视检查无多余修改

- [x] 3. 新增 tools/upload-pages.js — Cloudflare Pages 资源部署脚本

  **What to do**:
  - 在 `tools/` 目录新建 `upload-pages.js`
  - 参考 `tools/upload-r2.js` 的代码风格（错误处理、日志输出、CLI 参数）
  - **核心流程**：
    1. 读取环境变量：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`PAGES_PROJECT_NAME`（缺失时输出提示并退出）
    2. 检查 `--dry-run` CLI 参数支持
    3. 创建临时 staging 目录（例如 `cdn-dist/pages-staging/`）
    4. 将 `resource/` 目录**整体**复制到 staging 目录下（`staging/resource/`），保留原始子目录结构
    5. 在 staging 目录根部创建 `_headers` 文件，内容：
       ```
       /*
         Access-Control-Allow-Origin: *
         Cache-Control: public, max-age=86400
       ```
    6. 调用 `wrangler pages deploy <staging-dir> --project-name=<PAGES_PROJECT_NAME>`（用 `child_process.spawnSync` 或 `execSync`）
    7. 清理临时目录
    8. 输出部署成功信息（包含 Pages 域名）
  - 使用 `npx wrangler` 避免全局安装依赖

  **Must NOT do**:
  - 不直接把 `resource/` 作为部署根目录（Pages URL 要有 `/resource/` 路径前缀）
  - 不修改 `resource/` 目录中的任何文件
  - 不涉及 GitHub Actions 或 CI/CD 流程
  - 不添加增量上传/diff 逻辑（v1 全量部署）

  **Recommended Agent Profile**:
  - **Category**: `unspecified-high`
    - Reason: 需要正确处理文件复制、wrangler CLI 调用、错误处理、临时目录管理
  - **Skills**: []

  **Parallelization**:
  - **Can Run In Parallel**: YES
  - **Parallel Group**: Wave 1（与 Task 1、Task 2 并行）
  - **Blocks**: F1-F4 最终验证
  - **Blocked By**: None

  **References**:

  **Pattern References**:
  - `tools/upload-r2.js` — 完整参考：错误处理风格、env var 读取方式、dry-run 支持、日志格式
  - `tools/pack-resources.js` — 参考 `cdn-dist/` 目录操作和 `_headers` 文件写出方式（约第 230-250 行）

  **External References**:
  - Wrangler Pages deploy: `npx wrangler pages deploy <directory> --project-name=<name>`
  - 环境变量：`CLOUDFLARE_API_TOKEN`（wrangler 自动识别）、`CLOUDFLARE_ACCOUNT_ID`

  **Acceptance Criteria**:
  - [ ] `node tools/upload-pages.js --dry-run` 成功运行（exit 0），输出包含 "dry-run" 和 staging 目录路径
  - [ ] 无环境变量时运行，stderr 包含缺失变量名，exit code 非 0
  - [ ] staging 目录结构正确：含 `resource/` 子目录 + 根部 `_headers` 文件
  - [ ] `_headers` 文件内容包含 `Access-Control-Allow-Origin: *`

  **QA Scenarios (MANDATORY)**:
    Tool: Bash
    Preconditions: 不需要真实 CF 凭证
    Steps:
      1. node tools/upload-pages.js --dry-run
      2. 检查输出包含 "staging" 目录路径信息
      3. 检查输出包含 "dry-run" 字样
      4. 确认未实际调用 wrangler
    Expected Result: 正常输出预期操作，exit code 0
    Evidence: .sisyphus/evidence/task-3-dry-run.txt

  Scenario: 缺少必需环境变量时给出友好错误
    Tool: Bash
    Steps:
      1. node tools/upload-pages.js（不设置任何 env var）
      2. 检查 stderr 包含 "CLOUDFLARE_API_TOKEN" 或 "PAGES_PROJECT_NAME"
      3. exit code 非 0
    Expected Result: 错误信息明确说明缺少哪个环境变量
    Evidence: .sisyphus/evidence/task-3-missing-env.txt

  Scenario: staging 目录包含正确的 resource/ 子目录和 _headers 文件
    Tool: Bash
    Preconditions: --dry-run 模式（或在临时目录检查）
    Steps:
      1. 修改脚本在删除 staging dir 前暂停（或--dry-run 不删除）
      2. 检查 staging/ 下存在 resource/ 目录
      3. 检查 staging/_headers 存在且包含 Access-Control-Allow-Origin
      4. 检查 staging/resource/大本/ 目录存在（如果本地有该目录）
    Expected Result: 目录结构正确
    Evidence: .sisyphus/evidence/task-3-staging-structure.txt
  ```

  **Commit**: YES（独立提交）
  - Message: `feat(tools): add upload-pages.js for Cloudflare Pages resource deploy`
  - Files: `tools/upload-pages.js`
  - Pre-commit: `node tools/upload-pages.js --dry-run` 输出正常

---

## Final Verification Wave (MANDATORY — after ALL implementation tasks)

> 4 review agents run in PARALLEL. ALL must APPROVE. F1-F4 全部通过后直接完成，无需额外人工确认。若有 REJECT，修复对应问题后重新运行对应检查。

- [x] F1. **Plan Compliance Audit** — `oracle`
  Read the plan end-to-end. For each "Must Have": verify implementation exists. For each "Must NOT Have": search codebase for forbidden patterns. Check evidence files exist. Compare deliverables against plan.
  Output: `Must Have [N/N] | Must NOT Have [N/N] | Tasks [N/N] | VERDICT: APPROVE/REJECT`

- [x] F2. **Code Quality Review** — `unspecified-high`
  Review all changed files. Check for: `as any`/`@ts-ignore`, empty catches, console.log in prod, commented-out code, unused imports. Check AI slop: excessive comments, over-abstraction, generic names.
  Output: `Files [N clean/N issues] | VERDICT`

- [x] F3. **Real Manual QA** — `unspecified-high`
  Execute EVERY QA scenario from EVERY task. Save to `.sisyphus/evidence/final-qa/`.
  Output: `Scenarios [N/N pass] | Integration [N/N] | Edge Cases [N tested] | VERDICT`

- [x] F4. **Scope Fidelity Check** — `deep`
  For each task: verify spec was fully implemented, nothing beyond spec was built. Check "Must NOT do" compliance.
  Output: `Tasks [N/N compliant] | Unaccounted [CLEAN/N files] | VERDICT`

---

## Commit Strategy

- **T1+T2**: `feat(config): add servers.pages for online resource fallback` — `config.yaml`, `src/static/js/song-resources.js`
- **T3**: `feat(tools): add upload-pages.js for Cloudflare Pages resource deploy` — `tools/upload-pages.js`

## Success Criteria

### Verification Commands
```bash
# 1. 构建后检查注入
python main.py
grep -o "CX_SERVERS.*pages" output/index.html

# 2. 部署脚本（需要设置环境变量）
CLOUDFLARE_API_TOKEN=xxx CLOUDFLARE_ACCOUNT_ID=yyy PAGES_PROJECT_NAME=zzz node tools/upload-pages.js

# 3. CORS 验证（替换实际域名）
curl -I -H "Origin: https://sg.07170501.xyz" https://[pages-domain]/resource/大本/-/-6.pdf
# 期望: Access-Control-Allow-Origin: *

# 4. 文件可访问性
curl -o /dev/null -w "%{http_code}" https://[pages-domain]/resource/大本/-/-6.pdf
# 期望: 200
```

### Final Checklist
- [ ] `config.yaml` 包含 `servers.pages` 字段
- [ ] `output/index.html` 包含 `CX_SERVERS.pages` 注入
- [ ] `resolvePdf()`/`resolveAudio()` 在 IDB miss 时返回 Pages URL
- [ ] IDB 有缓存时仍返回 `blob:` URL（优先级未破坏）
- [ ] `_headers` 包含 CORS 头
- [ ] Pages 上所有文件 HTTP 200 可访问
