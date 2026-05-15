# JS MODULES — src/static/js/

## OVERVIEW

All frontend logic. Pure vanilla JS, IIFE pattern, no bundler, no framework. Globals via `window.CX`.

## MODULES

| File | Lines | Purpose |
|------|-------|---------|
| `song-app.js` | 1777 | Core app: PDF rendering, song navigation, search, notes, swipe gestures |
| `theme-toggle.js` | 1289 | Settings panel, theme, font size, `window.CX` API, **dialog factory** |
| `app-update.js` | — | APK update checker, download progress — **CI-obfuscated** |
| `resource-pack.js` | — | Resource pack download/install, uses `CX.openDialog` |
| `nav-stack.js` | — | Android back-button stack (`CX.backStack`) |
| `speech.js` | — | TTS (Capacitor TextToSpeech plugin) |
| `song-player.js` | — | Audio playback |
| `song-resources.js` | — | Loads resource packs via JSZip (`./vendor/jszip.min.js`) |
| `image-utils.js` | — | Image loading/caching utilities |
| `dev-console.js` | — | Dev overlay (debug only) |
| `vendor/` | — | jszip.min.js + other vendored libs |

## WINDOW.CX GLOBAL API (defined in theme-toggle.js)

| Symbol | Description |
|--------|-------------|
| `CX.openDialog(opts)` | **Primary dialog factory** — wraps mask, backStack, lockOverlayScroll |
| `CX.backStack` | `{push(fn), pop()}` — Android hardware back button |
| `CX.lockOverlayScroll(el)` | Prevents scroll-through on modal overlays |
| `CX.clearData()` | Clear all caches + IndexedDB |
| `CX.notesGuard` | `{save()}` — backup/restore notes guard |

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
- Globals ONLY via `window.CX` namespace — no other top-level pollution
- PDF.js loaded lazily from `vendor/pdfjs/pdf.min.mjs`
- Touch targets: 44px minimum; use `touch-action:none` + `overscroll-behavior:none` on scroll-locked areas

## ANTI-PATTERNS

- **Never add `window.*` globals outside `window.CX`** — pollutes shared namespace
- **Never use `CX.backStack` without pairing push+pop** — leaves ghost history entries
- **Never create dialogs without registering to backStack** — Android back button won't close them
- **app-update.js is obfuscated in CI** — don't add plain-text secrets there expecting them hidden locally

## DIALOG INVENTORY

| Dialog | File | Uses openDialog |
|--------|------|:---:|
| Clear data dialog | `theme-toggle.js` | ✅ |
| Sponsor dialog | `theme-toggle.js` | ✅ |
| Feedback dialog | `theme-toggle.js` | ✅ |
| Theme/settings panel | `theme-toggle.js` | Low-level (panel shape) |
| Scripture popup | `scripture-popup.js` | Low-level |
| App update dialog | `app-update.js` | Low-level |
| APK update dialog | `app-update.js` | Low-level |
| Resource manager | `resource-pack.js` | ✅ |
| Admin panel | `index.html` | Low-level |
| First-install progress | `index.html` | — (non-closeable) |
