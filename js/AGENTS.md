# JS MODULES — src/static/js/

## OVERVIEW

All frontend logic. Pure vanilla JS, IIFE pattern, no bundler, no framework. Primary namespace: `window.CX`; additional module-specific globals: `window.SongResources`, `window.SongPlayer`, `window.CXSpeech`, `window.CXDevConsole`, `window.CXResourcePack`, `window.CXJianpu`.

## MODULES

| File | Lines | Purpose |
|------|-------|---------|
| `song-app.js` | 1777 | Core app: PDF rendering, song navigation, search, notes, swipe gestures |
| `theme-toggle.js` | 1289 | Settings panel, theme, font size, `window.CX` API, **dialog factory** — **CI-obfuscated** |
| `app-update.js` | 1249 | APK update checker, download progress — **CI-obfuscated** |
| `song-resources.js` | 2598 | MP3/PDF offline resource manager; `window.SongResources`; JSZip download/cache |
| `speech.js` | 749 | TTS: NativeTTS foreground service (Android) + Web Speech API (PWA); `window.CXSpeech` |
| `song-player.js` | 412 | Audio playback; `window.SongPlayer`; MediaSession API (lockscreen controls) |
| `image-utils.js` | 250 | Multi-server fallback image load + gesture image viewer; `CX.loadRemoteImage`, `CX.ImageViewer` |
| `dev-console.js` | 177 | Dev overlay panel; `window.CXDevConsole`; driven by theme-toggle.js dev mode toggle |
| `nav-stack.js` | 158 | Android back-button stack (`CX.backStack`) |
| `resource-pack.js` | 22 | **Thin wrapper** — delegates to `SongResources.showDialog()`; `window.CXResourcePack` |
| `jianpu-renderer.js` | 1140 | 简谱渲染器（v4 单版本数据 systems 直出；**排版 v2「谱纸·校样」**：固定原谱整行：一个系统一行不折行，超宽先收紧 `--jp-k` 再**全曲统一字号**缩放（取各超宽行所需最小值，统一写到所有行含未超宽短行——末行不独自保持基准大字；低于 9.5px 的行改 `.jp-line-scroll` 横滑）；**联/副药丸与歌词行对齐**：JS 按每行生效字号写 `--jp-lab-pt`（标签列 padding-top，药丸 1.75em/`.7em` 略缩，谱行缩放后仍与歌词同一水平线）；标签槽收窄（`--jp-gutter` 1.2em），留给正文更多宽度；谱行居中：未超宽（含整行缩放后）且非横滑的谱行给 `.jp-row` 加 `.jp-row-center`（仅正文内容居中，序号/副标签留在行首，右侧补等宽留白抵消占位；超宽横滑行左对齐）；歌词全曲统一 1.05em（略大于歌谱数字，不随时值缩字）；页头 `jp-head-part/sep` + 始终显示的和弦档位胶囊按钮 `.jp-chord-note`；联/副药丸旁注与 `.jp-stanza` 段落发丝线；`.jp-has-chord` 批注带；SVG 弧线跨行拆分/三连音括号；**多节歌词折叠卡** `.jp-vts-hd/.jp-vts-body`（内嵌歌词默认折叠、白版曲默认展开，副歌只展示一次，噪声条目兜底过滤）；**和弦档位** `opts.chordMode`：full 完整和弦 / easy 简化三和弦 / capo 简单指法（`opts.capoShape`='C'|'G' 按曲手动指定指法调，超 7 品忽略回退自动，胶囊带「手动」）/ off 隐藏；**和弦来源** `opts.chordSource`：`auto`（默认：原谱无疑点用原谱，无原谱或 `chordInfo.suspect` 非空时用 `chordGen` 生成保底）\| `print` \| `gen`；根元素 `data-chord-src`；胶囊按来源/标识显示「生成和弦」「生成和弦 · 原谱有疑」「原谱和弦 · 扫描页识别/矢量页识别/疑似有误」；兼容 v3/v2）；`window.CXJianpu`；零依赖 ES5 |
| `vendor/` | — | jszip.min.js + other vendored libs |

## WINDOW.CX GLOBAL API (defined in theme-toggle.js)

| Symbol | Description |
|--------|-------------|
| `CX.openDialog(opts)` | **Primary dialog factory** — wraps mask, backStack, lockOverlayScroll |
| `CX.backStack` | `{push(fn), pop()}` — Android hardware back button |
| `CX.lockOverlayScroll(el)` | Prevents scroll-through on modal overlays |
| `CX.clearData()` | Clear all caches + IndexedDB |
| `CX.notesGuard` | `{save()}` — backup/restore notes guard |
| `CX.loadRemoteImage(container, servers, file, alt, opts)` | Multi-server fallback image loader |
| `CX.ImageViewer` | Full-screen image viewer with gestures + share |

## OTHER GLOBAL NAMESPACES

| Symbol | Defined In | Description |
|--------|-----------|-------------|
| `window.SongResources` | `song-resources.js` | Offline resource manager (MP3/PDF download, cache) |
| `window.SongPlayer` | `song-player.js` | Audio player with MediaSession |
| `window.CXSpeech` | `speech.js` | TTS engine (NativeTTS / Web Speech) |
| `window.CXDevConsole` | `dev-console.js` | Dev log panel |
| `window.CXResourcePack` | `resource-pack.js` | Thin wrapper → `SongResources.showDialog()` |
| `window.CXJianpu` | `jianpu-renderer.js` | 简谱渲染：`render(container, data, opts) → {el, refresh, destroy}`，`opts.chordMode` = `full`（默认完整）/ `easy` / `capo` / `off`；`opts.capoShape` = `'C'` \| `'G'`（仅 capo 档按曲手动指法调，小调按关系大调换算，超 7 品忽略）；`opts.chordSource` = `auto`（默认）\| `print`（原谱）\| `gen`（脚本生成）；纯函数导出 `hasEdition(data)`、`hasChords(data)`（原谱或生成）、`printedHasChords(data)`、`hasGenChords(data)`、`parseGenChords(str)`、`resolveChordSource(data, pref)`、`transformChord(raw, mode, ctx)`、`buildCapoCtx(data, meta, override)`、`effectiveSystemsFor(ed, data, src)`（单测 `tests/jianpu-chords.test.js`、`tests/jianpu-chord-source.test.js`）。数据源 `src/static/jianpu/{letter}.json`（v4 按书合集；每曲含可选 `chordGen{v,key,mode,keySrc,modeSrc,conf,s[]}` 与 `chordInfo{src[],tags[],suspect[],stats{}}`，原 `systems[].chords` 不被覆盖）；song-app.js `_fetchJpData` 按书一次加载切片；和弦档位偏好 `sg_chord_mode`，**和弦来源偏好 `sg_chord_src`（auto/print/gen，默认 auto）**，**简单指法按曲覆盖 `sg_jp_capo_overrides`（`{letter/stem:'C'|'G'}`，全局默认自动；面板「指法设置」`sgJpCapoBox`/`data-jp-capo`，`_jpCapoOptionsNow/_chooseCapoShape/_syncCapoBox`，选中简单指法档时展开，手动仅当前曲生效、无遗时自动）**，面板「和弦来源」三段控件（`data-chord-src-pref`，独立于 `data-chord-mode`；点击不关面板、同步动态说明）；入口：页头和弦档位胶囊、「更多」面板的「简谱显示」入口（`sgMoreJpDisplay`）→ 「简谱显示」面板（`_openJianpuSettingsSheet`，和弦来源/档位/字号/行距的唯一归属地，「更多」面板不内联重复控件；来源与档位点击均不关面板、就地刷新选中态），可切谱面字号 `sg_jp_font_size` 16/18/20px 与行距 `sg_jp_density` comfort/compact；简版纸面 `--jp-sheet`，另有进度轨/回顶/加载骨架） |

## DIALOG PATTERN — ALWAYS USE openDialog FIRST

```js
var dlg = window.CX.openDialog({
    id: 'myDialogMask',          // optional: prevents re-open; returns null if duplicate
    html: '<div class="cx-dialog">...</div>',
    onClose: function() {}       // optional
});
if (!dlg) return;

// dlg.mask — overlay DOM element for inner event binding
// dlg.close — call to close programmatically
dlg.mask.addEventListener('click', function(e) {
    var t = e.target;
    if (t.getAttribute('data-action') === 'cancel') { dlg.close(); return; }
});
```

**openDialog auto-handles**: mask append, `lockOverlayScroll`, `backStack.push`, overlay-click close, `stopPropagation`.
**Do NOT manually do**: mask.id, mask class, appendChild, lockOverlay, backStack push/pop, mask click close.

## LOW-LEVEL DIALOG (only when openDialog doesn't fit — e.g. progress dialogs)

```js
document.body.appendChild(mask);
if (win.CX && win.CX.lockOverlayScroll) win.CX.lockOverlayScroll(mask);
if (win.CX && win.CX.backStack) win.CX.backStack.push(function() {
    if (mask.parentNode) mask.parentNode.removeChild(mask);
});
function closeDialog() {
    if (mask.parentNode) mask.parentNode.removeChild(mask);
    if (win.CX && win.CX.backStack) win.CX.backStack.pop();
}
// Overlay click MUST stopPropagation to avoid bubbling to settings panel
mask.addEventListener('click', function(e) {
    if (e.target === mask) { e.stopPropagation(); closeDialog(); }
});
```

## SONG-APP.JS KEY STATE

| Variable | Purpose |
|----------|---------|
| `currentSong` | Active song object: `{path, whitePdf, whitePage, ...}` |
| `currentCat` | Active category name |
| `_catSongList` | Flat song list for left/right swipe |
| `_pdfDocCache` | `path → PDFDocumentProxy` — cached loaded PDFs |
| `_pdfPageCache` | `cacheKey → {canvas,vp,dpr}` — pre-rendered page canvases |
| `_renderToken` | Increment on each render; stale async callbacks check and abort |
| `_songHistory` | Browse history (max 30), `[{song, label, catList, catIdx}]` |

## CONVENTIONS

- All modules: `(function() { 'use strict'; ... })();` — IIFE, no module system
- New globals ONLY via `window.CX` or an established named namespace (see OTHER GLOBAL NAMESPACES above) — no anonymous top-level pollution
- PDF.js loaded lazily from `vendor/pdfjs/pdf.min.mjs`
- Touch targets: 44px minimum; use `touch-action:none` + `overscroll-behavior:none` on scroll-locked areas

## ANTI-PATTERNS

- **Never add `window.*` globals outside `window.CX` or the established namespaces** — pollutes shared namespace
- **Never use `CX.backStack` without pairing push+pop** — leaves ghost history entries
- **Never create dialogs without registering to backStack** — Android back button won't close them
- **Both `app-update.js` and `theme-toggle.js` are obfuscated in CI** — don't add plain-text secrets there expecting them hidden locally

## DIALOG INVENTORY

| Dialog | File | Uses openDialog |
|--------|------|:---:|
| Clear data dialog | `theme-toggle.js` | ✅ |
| Sponsor dialog | `theme-toggle.js` | ✅ |
| Feedback dialog | `theme-toggle.js` | ✅ |
| Theme/settings panel | `theme-toggle.js` | Low-level (panel shape) |
| App update dialog | `app-update.js` | Low-level |
| APK update dialog | `app-update.js` | Low-level |
| 开发版安装包下载进度 | `app-update.js` | ✅（`devApkProgress`，支持取消） |
| Resource manager | `resource-pack.js` → `song-resources.js` | ✅ |
| 数据与同步（WebDAV） | `sync-adapter.js` → `shared/sync/index.js` | ✅（`stmn-sync-mask`） |
| 局域网同步 | `shared/sync/lan-sync-panel.js` | 全屏页面，接入 `CX.backStack` |
| Backup/restore progress | `song-resources.js` | ❌（`_openLockedProgressDlg`：长任务——遮罩触摸/幻影触摸/返回键只弹二次确认，不直接关闭；`backStack.lock` 吸收返回键 + 屏幕常亮） |
| Long-task exit confirm | `song-resources.js` | ❌（`_confirmLongTaskExit`：叠在进度弹框之上，`z-index:1200`，空白点击不关闭、不注册 backStack，只有「继续 / 退出」两个按钮） |
| Admin panel | `index.html` | Low-level |
| First-install progress | `index.html` | — (non-closeable) |

> AI生成
