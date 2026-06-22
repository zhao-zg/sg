该仓库采用**双轨制**前端样式架构，分别服务于 **Web PWA (现代 CSS)** 和 **原生 Android (传统 XML)** 两个平台。

### 1. Web PWA 样式系统 (`src/static/css/style.css`)
- **CSS 变量驱动的主题引擎**：不使用预处理器（如 Sass/Less），而是通过 CSS Custom Properties (`:root`, `[data-theme="cool"]`, `[data-theme="warm"]`, `[data-theme="dark"]`) 实现动态主题切换。定义了完整的 Design Tokens，包括品牌色 (`--brand`)、表面色 (`--surface`)、文本层级 (`--text`, `--heading`) 及阴影系统。
- **响应式策略**：采用移动优先（Mobile-First）的流式布局。通过 `@media (min-width: 768px)` 适配平板/桌面端，调整字体大小、间距和内边距。针对触控设备 (`pointer: coarse`) 隐藏滚动条以消除白边，针对精确指针设备 (`pointer: fine`) 预留滚动条空间。
- **组件化样式**：虽然未使用组件库，但 CSS 中定义了高度复用的类名模式，如 `.theme-panel` (设置面板), `.cx-dialog-mask` (通用遮罩), `.bottom-control-bar` (底部控制栏) 等。所有交互元素（按钮、滑块）均包含 `:active` 态的微缩放反馈 (`transform: scale(.95)`) 以增强触控体验。
- **无障碍与细节**：支持 `prefers-reduced-motion` 媒体查询以禁用动画；为焦点状态 (`:focus-visible`) 定义了高对比度轮廓；使用了 `scrollbar-gutter: stable` 防止布局抖动。

### 2. 原生 Android 样式系统 (`lovehymn-dev2/app/src/main/res/values/`)
- **传统 Android Theme**：基于 `Theme.AppCompat.Light.NoActionBar` 继承，定义了 `SmallTheme`, `BigTheme`, `AlphaTheme` 等多种应用内主题，主要通过自定义属性 (`custom_theme_attrs.xml`) 映射图标资源和颜色。
- **资源管理**：颜色定义在 `colors.xml` 中，尺寸定义在 `dimens.xml` 中。UI 布局大量依赖 `.xml` 布局文件和 `drawable` 下的形状定义（如 `btn_shape.xml`）。
- **动画系统**：在 `res/anim/` 目录下定义了丰富的进入/退出动画（如 `push_ios_in`, `push_bottom_out`），并通过 `styles.xml` 中的 `DialogIOSAnim` 等样式应用到对话框上。

### 3. 开发规范与约定
- **禁止使用外部 CSS 框架**：Web 端严禁引入 Tailwind, Bootstrap 或组件库，所有样式必须手写并维护在 `style.css` 中，以确保离线包体积最小化。
- **主题扩展规则**：新增主题时，必须在 `style.css` 中定义完整的 CSS 变量集，并在 `theme-toggle.js` 中注册对应的 meta theme-color 同步逻辑。
- **触控优化**：所有可点击区域最小高度需满足 44px (Web) 或 48dp (Android) 的触控标准；避免使用 `hover` 作为唯一交互提示，必须提供 `active` 态反馈。