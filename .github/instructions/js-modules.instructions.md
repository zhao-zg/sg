---
description: "Use when editing or creating JS modules in src/static/js/. Covers IIFE pattern, CX.openDialog dialog factory, backStack, and window.CX namespace rules."
applyTo: "src/static/js/**/*.js"
---

# JS 模块约定（src/static/js/）

## 模块结构

- 所有模块使用 IIFE：`(function() { 'use strict'; ... })();`
- 无打包工具、无模块系统（`import`/`require`）
- 全局变量**只能**通过 `window.CX` 命名空间暴露，禁止新增其他 `window.*` 全局

## 对话框 — 优先使用 CX.openDialog

```js
var dlg = window.CX.openDialog({
    id: 'myDialogMask',   // 可选；重复则返回 null（防止重复打开）
    html: '<div class="cx-dialog">...</div>',
    onClose: function() {}  // 可选
});
if (!dlg) return;

// dlg.mask — 遮罩 DOM；dlg.close — 关闭函数
dlg.mask.addEventListener('click', function(e) {
    if (e.target.getAttribute('data-action') === 'cancel') { dlg.close(); return; }
});
```

**openDialog 已自动处理**：append、lockOverlayScroll、backStack push/pop、遮罩点击关闭、stopPropagation。  
**无需手动操作**：mask.id/class 赋值、appendChild、lockOverlay、backStack 注册、遮罩点击逻辑。

仅当不适合 openDialog（如进度弹框，不可中途关闭）时，才使用低层 API——参见 [src/static/js/AGENTS.md](../../src/static/js/AGENTS.md)。

## backStack 使用规则

- `push` 和 `pop` 必须配对使用，否则留下幽灵历史记录
- 所有对话框必须注册到 backStack，否则 Android 返回键无法关闭

## Touch / 移动端

- 触摸目标最小 44px
- 滚动锁定区域使用 `touch-action:none; overscroll-behavior:none`

## 弹框清单

新增弹框后请更新 [src/static/js/AGENTS.md](../../src/static/js/AGENTS.md) 中的弹框清单表格。
