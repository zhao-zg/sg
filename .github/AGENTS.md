# .GITHUB — CI/CD & 代码规范

## OVERVIEW

普通分支推送不发布。开发版仅通过 `dev-build.bat` 或手动运行 `dev-build.yml` 发布（`web` 热更、`apk` 安装包、`both` 两者）。正式版仅通过 `release.bat` 推送版本标签，签名 APK 发布成功后再部署同一提交的站点与热更。

CI/CD 工作流、GitHub Copilot 代码规范指令、项目技能库、发布流程文档。

## STRUCTURE

```
.github/
├── workflows/
│   ├── deploy.yml                    # 正式 Release 成功 → Cloudflare Pages + GitHub Pages
│   └── android-release-offline.yml  # Tag 推送 → 混淆 → APK 构建 → Release
├── instructions/
│   ├── js-modules.instructions.md   # 应用于 src/static/js/**/*.js
│   └── python-build.instructions.md # 应用于 **/*.py
├── skills/                           # 8 个项目技能（供 AI Agent 使用）
├── RELEASE_PROCESS.md               # 发布流程说明
├── FUNDING.yml
└── copilot-instructions.md          # 全局 AI 代码规范（always apply）
```

## WORKFLOWS

### deploy.yml
- **触发**：仅由正式标签工作流通过 `workflow_call` 调用
- **步骤**：`python main.py` → 从 Release 下载最新 APK → 部署到 Cloudflare Pages + GitHub Pages
- **注意**：部署后 `output/version.json` 会包含 APK 文件名和大小信息

### android-release-offline.yml
- **触发**：`v*.*.*` tag 推送
- **关键步骤**（顺序）：
  1. 从 tag 提取版本号 → 更新 `package.json`
  2. `python main.py` → **验证混淆**（`_0x` 模式，否则 fail）
  3. 删除 `android/`，`npx cap add android` 重新生成
  4. 从 git 恢复 7 个自定义插件 Java 文件（`git checkout HEAD --`）
  5. 补丁 `AndroidManifest.xml`（NativeTTS 权限 + Service）
  6. Gradle assembleRelease → 签名 → 上传 Artifacts + 创建 Release
  7. 触发 `deploy.yml` 重新部署（含 APK）

## INSTRUCTIONS (Copilot/Agent 规范)

| 文件 | 应用范围 | 核心规则 |
|------|----------|---------|
| `copilot-instructions.md` | 全局 | 禁 PowerShell 写文件；`CX.openDialog` 优先；弹框清单维护 |
| `instructions/js-modules.instructions.md` | `src/static/js/**/*.js` | IIFE 模式；`window.CX` 命名空间；backStack 配对 |
| `instructions/python-build.instructions.md` | `**/*.py` | UTF-8 无 BOM；禁新 pip 包；禁手动编辑 output/ |

## SKILLS

`skills/` 下有 8 个项目技能，供 AI Agent 工具使用：
- `apk-self-update`, `capacitor-apk-build`, `cloudflare-pages-deploy`
- `page-navigation-stack`, `reading-experience-suite`, `static-to-pwa`
- `web-reading-tts` 等

## ANTI-PATTERNS

- **不要本地运行 `npm run encrypt:app-update`** — 旧方案，已由 `main.py` 中的 `obfuscate_js()` 替代
- **不要修改 `android/` 下任何 Gradle 生成文件** — CI 每次都重新生成，手动修改会丢失
- **发布只用 `.\release.bat`** — 按提示选择 1 热更 / 2 包更 / 3 不改版本号（1/2 自动调用 `scripts/bump_version.py` 递增版本）；按版本号与最近 APK tag 自动判定热更或包更，两者都会推送分支并创建 tag（热更 tag 同时由 CI 构建同名 APK 供跨基础线/新装用户包更）
- **自定义 Java 插件文件必须提交到 git** — CI 通过 `git checkout HEAD` 恢复，不提交则 APK 缺失功能

> AI生成
