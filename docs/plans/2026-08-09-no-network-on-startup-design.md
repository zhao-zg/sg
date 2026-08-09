---
AIGC:
  ContentProducer: '001191110102MAD55U9H0F10002'
  ContentPropagator: '001191110102MAD55U9H0F10002'
  Label: '1'
  ProduceID: '1f1a4b27-452a-46ee-a263-594d300283c8'
  PropagateID: '1f1a4b27-452a-46ee-a263-594d300283c8'
  ReservedCode1: '07b53f08-5007-4e20-9dad-d44835d9c0bb'
  ReservedCode2: '07b53f08-5007-4e20-9dad-d44835d9c0bb'
---

# 设计方案：关闭自动检查更新时启动零网络请求

日期：2026-08-09

## 需求

当用户关闭"自动检查更新"（`cx_auto_check_update === '0'`）时，打开软件不发起任何网络请求，除非首次安装（必须缓存资源才能离线）。

## 当前启动网络请求全景

| 请求 | 位置 | 受开关控制？ | 本次是否修改 |
|------|------|:---:|:---:|
| SW `reg.update()` | `index.html:613` | ✅ 已控制 | ✅ 已修复 |
| PWA `checkOnStartup` | `index.html:741-770` | ✅ 已控制（非首次安装） | ✅ 已修复 |
| Capacitor `AppUpdate.init()` | `app-update.js:207` | ✅ 已控制 | ✅ 已修复 |
| PWA standalone 自动检查 | `app-update.js:1452` | ✅ 已控制 | ✅ 已修复 |
| 网络探测 HEAD | `song-resources.js:49-68` | ✅ 已延迟化 | ✅ 已修复 |
| 预取分类 JSON | `song-app.js:402-414` | ✅ 已控制 | ✅ 已修复 |
| **songs/index.json fetch** | `song-app.js:270` | ❌ | **本次修复** |
| **赞助配置 version.json** | `theme-toggle.js:643-666` | ❌ | **本次修复** |
| SW stale-while-revalidate | `sw.js:47-59` | ❌ 被动触发 | **本次修复** |

## 设计决策

1. **songs/index.json**：关闭开关时采用 SW 缓存优先（cache-only），有缓存直接返回不触发后台刷新，无缓存才走网络（首次安装兜底）
2. **赞助配置 version.json**：关闭开关时跳过拉取，使用默认值，用户点击赞助按钮时再拉取
3. **SW stale-while-revalidate**：增加客户端标记，关闭开关时 songs JSON 请求附带 `X-Cache-Only: 1` header，SW 检测到后跳过后台刷新

## 实施任务

### Task 1: 修改 song-app.js — index.json 缓存优先策略
**文件**: `src/static/js/song-app.js:270`
**改动**: 当 `cx_auto_check_update === '0'` 时，fetch `songs/index.json` 改用 cache-only 策略（先查 caches API，命中返回，不命中才走网络 fetch）
**验证**: 关闭开关时，已安装 PWA 启动不产生 index.json 网络请求

### Task 2: 修改 theme-toggle.js — 赞助配置跳过拉取
**文件**: `src/static/js/theme-toggle.js:643-666`
**改动**: 当 `cx_auto_check_update === '0'` 时，跳过 version.json 拉取，直接调用 `showSponsorBtnIfReady()`
**验证**: 关闭开关时，启动不产生 version.json 网络请求

### Task 3: 修改 sw.js — songs JSON 支持 cache-only 模式
**文件**: `src/static/sw.js:47-59`
**改动**: songs JSON 请求带 `X-Cache-Only: 1` header 时，跳过后台刷新（只返回缓存，不 fetch 网络）
**验证**: 带该 header 的请求不产生后台网络刷新

### Task 4: 修改 song-app.js — index.json 请求附带 X-Cache-Only header
**文件**: `src/static/js/song-app.js:270`
**改动**: 当开关关闭时，fetch 请求附带 `X-Cache-Only: 1` header，配合 Task 3
**验证**: 完整链路：关闭开关 → fetch index.json 带 header → SW 只返回缓存不刷新

### Task 5: 集成验证
**验证**: 完整场景测试——关闭自动检查更新后启动，Network 面板无外部请求（仅本地 CSS/JS/manifest 等静态资源）