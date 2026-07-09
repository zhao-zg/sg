该项目采用**双轨制前端架构**，分别服务于 Web PWA（现代响应式）和原生 Android（传统 XML 布局），两者拥有独立的视觉风格体系。

### 1. Web PWA 端：CSS 变量驱动的动态主题系统
Web 端（`src/static/css/style.css`）采用了一套高度定制化的 **CSS 自定义属性（CSS Variables）** 方案，实现了精细化的多主题切换和沉浸式阅读体验。

*   **主题架构**：
    *   **多模式支持**：定义了 `cool`（冷色/默认）、`warm`（暖色/护眼）、`dark`（夜间）三种核心主题。通过 `[data-theme="..."]` 选择器在根节点动态切换。
    *   **设计令牌（Design Tokens）**：使用语义化变量名（如 `--surface`, `--text-primary`, `--brand`, `--interactive-soft-bg`）管理颜色、阴影和圆角。这种抽象层使得主题切换只需更改变量值，无需修改具体组件样式。
    *   **沉浸式适配**：通过 JavaScript (`theme-toggle.js`) 同步更新 `<meta name="theme-color">` 和 Capacitor 原生状态栏颜色，确保浏览器地址栏和手机状态栏与页面背景色无缝融合。

*   **视觉风格特征**：
    *   **卡片化与留白**：大量使用圆角卡片（`border-radius: 12px`）和柔和阴影（`box-shadow`）构建层级，背景色在不同主题下保持低对比度的舒适感。
    *   **响应式排版**：基础字体大小设为 `18px`，并通过滑块支持 `14px-28px` 的动态调整。针对移动端（`pointer: coarse`）隐藏滚动条以消除白边，桌面端则预留滚动条空间。
    *   **交互反馈**：为触摸设备优化了点击态（`:active` 缩放效果）和高亮标注系统（搜索结果橙色高亮、笔记黄/绿/蓝/粉多色标记）。

### 2. Android 原生端：AppCompat 主题与自定义属性
原生应用（`lovehymn-dev2`）遵循传统的 Android 视觉规范，基于 `Theme.AppCompat.Light.NoActionBar` 进行扩展。

*   **主题体系**：
    *   **多尺寸主题**：定义了 `SmallTheme`、`BigTheme` 和 `AlphaTheme`，主要通过自定义属性 `dimenBtnSize` 区分按钮尺寸，适应不同屏幕密度或用户偏好。
    *   **自定义属性（Custom Attrs）**：在 `custom_theme_attrs.xml` 中定义了一套图标映射属性（如 `mapPlay`, `mapCata`），允许在不同主题下替换资源引用，实现简单的皮肤切换逻辑。
    *   **色彩规范**：使用半透明色值（如 `#a0ffffff`）实现遮罩和浮层效果，主色调偏向中性灰白，强调内容的可读性。

*   **动画与过渡**：
    *   定义了多种窗口动画样式（`DialogIOSAnim`, `DialogBottomAnim` 等），通过 XML 动画资源（`push_ios_in/out`）实现类似 iOS 的平滑弹窗过渡效果。

### 3. 开发约定与规则
*   **Web 端**：新增样式应优先使用 CSS 变量，避免硬编码颜色值。主题切换逻辑集中在 `theme-toggle.js`，严禁在组件内部单独处理主题状态。
*   **Android 端**：UI 组件应通过 `?attr/colorAlpha` 等方式引用主题属性，而非直接引用具体颜色或图片，以确保主题切换的一致性。
*   **跨端一致性**：虽然技术栈不同，但两端均强调了“全屏沉浸式”体验（Web 隐藏滚动条，Android 设置 `windowFullscreen`），并保持了相似的功能入口布局（如底部控制栏、顶部导航）。