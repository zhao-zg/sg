# 主题API

<cite>
**本文档引用的文件**
- [theme-toggle.js](file://src/static/js/theme-toggle.js)
- [style.css](file://src/static/css/style.css)
- [song-app.js](file://src/static/js/song-app.js)
- [main_manifest.json](file://src/templates/main_manifest.json)
- [main_sw.js](file://src/templates/main_sw.js)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构概览](#架构概览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能考虑](#性能考虑)
8. [故障排除指南](#故障排除指南)
9. [结论](#结论)

## 简介

主题API是诗歌应用程序的核心个性化功能模块，提供了完整的主题切换、字体大小调节和颜色方案管理能力。该系统支持三种主题模式（暖色、冷色、夜间模式），可自定义字体大小，并通过localStorage实现持久化存储。

## 项目结构

主题系统主要分布在以下文件中：

```mermaid
graph TB
subgraph "前端资源"
A[theme-toggle.js<br/>主题切换核心逻辑]
B[style.css<br/>CSS变量和主题样式]
C[song-app.js<br/>应用集成]
end
subgraph "配置文件"
D[main_manifest.json<br/>PWA配置]
E[main_sw.js<br/>Service Worker]
end
subgraph "存储机制"
F[localStorage<br/>本地持久化]
G[IndexedDB<br/>笔记备份]
end
A --> B
A --> F
C --> A
D --> A
E --> F
```

**图表来源**
- [theme-toggle.js:1-1294](file://src/static/js/theme-toggle.js#L1-1294)
- [style.css:1-791](file://src/static/css/style.css#L1-791)
- [song-app.js:520-560](file://src/static/js/song-app.js#L520-560)

**章节来源**
- [theme-toggle.js:1-1294](file://src/static/js/theme-toggle.js#L1-1294)
- [style.css:1-791](file://src/static/css/style.css#L1-791)

## 核心组件

### 主题切换API

主题系统提供以下核心方法：

#### setTheme() - 设置主题
- **功能**：切换当前主题模式
- **参数**：theme (字符串) - 支持 'cool' | 'warm' | 'dark'
- **存储**：自动保存到localStorage
- **同步**：更新meta[name="theme-color"]和原生状态栏颜色

#### getTheme() - 获取当前主题
- **功能**：返回当前主题状态
- **返回值**：'cool' | 'warm' | 'dark' | null
- **优先级**：用户首选项 > 系统偏好 > 默认冷色

#### toggleTheme() - 切换主题
- **功能**：在可用主题间循环切换
- **实现**：基于当前主题状态计算下一个主题

### 字体大小调节API

字体控制系统支持三种操作方式：

#### 数值接口
- **increaseFontSize()**：增大字体（+2px）
- **decreaseFontSize()**：减小字体（-2px）
- **resetFontSize()**：重置到默认大小（18px）

#### 滑块接口
- **handleFontSliderChange(value)**：通过滑块设置字体大小
- **支持范围**：14px - 28px（步进2px）

#### 配置选项
- **默认值**：18px
- **步进**：2px
- **存储**：localStorage.globalFontSize

### 颜色方案切换API

颜色方案管理系统：

#### 主题颜色映射
- **冷色 (cool)**：#f0f3f9
- **暖色 (warm)**：#f3ede4  
- **夜间 (dark)**：#101319

#### 状态栏同步
- **Web**：meta[name="theme-color"]属性
- **原生**：Capacitor StatusBar插件
- **图标适配**：根据背景色自动调整图标样式

### 主题状态管理API

#### 状态持久化
- **readingTheme**：用户选择的主题
- **globalFontSize**：全局字体大小
- **cx_dev_mode**：开发者模式开关

#### 响应式监听
- **系统主题**：'(prefers-color-scheme: dark)'媒体查询
- **自动切换**：当用户未设置自定义主题时跟随系统

**章节来源**
- [theme-toggle.js:1200-1294](file://src/static/js/theme-toggle.js#L1200-1294)
- [style.css:58-232](file://src/static/css/style.css#L58-232)

## 架构概览

主题系统采用模块化设计，通过CSS变量实现动态主题切换：

```mermaid
sequenceDiagram
participant 用户 as 用户界面
participant 主题API as 主题API
participant CSS as CSS变量系统
participant 存储 as localStorage
participant 原生 as 原生插件
用户->>主题API : setTheme('dark')
主题API->>存储 : 保存readingTheme
主题API->>CSS : 更新[data-theme="dark"]
主题API->>原生 : 同步状态栏颜色
CSS-->>用户 : 应用新主题样式
原生-->>用户 : 更新状态栏外观
```

**图表来源**
- [theme-toggle.js:1200-1208](file://src/static/js/theme-toggle.js#L1200-1208)
- [style.css:58-232](file://src/static/css/style.css#L58-232)

## 详细组件分析

### 主题切换引擎

主题切换引擎是整个系统的核心，负责协调各个组件的工作：

```mermaid
classDiagram
class ThemeEngine {
-fontSizes : number[]
-currentSizeIndex : number
-themeMetaColors : object
-pageScrollLockCount : number
+setTheme(theme) : void
+getTheme() : string
+toggleTheme() : string
+syncThemeColor(theme) : void
+lockPageScroll() : void
+unlockPageScroll() : void
}
class FontController {
+decreaseFontSize() : void
+increaseFontSize() : void
+resetFontSize() : void
+handleFontSliderChange(value) : void
+applyFontSize(size) : void
+updateFontSizeUI() : void
}
class ThemeUI {
+toggleThemePanel() : void
+updateThemeUI(theme) : void
+initThemeToggle() : void
}
ThemeEngine --> FontController : "管理"
ThemeEngine --> ThemeUI : "协调"
FontController --> ThemeEngine : "依赖"
```

**图表来源**
- [theme-toggle.js:326-1294](file://src/static/js/theme-toggle.js#L326-1294)

### 主题预设值系统

系统内置完整的主题预设值：

| 主题类型 | CSS变量前缀 | 颜色值 | 适用场景 |
|---------|------------|--------|----------|
| 冷色 (cool) | --surface: #fafbff<br/>--page-bg: #f0f3f9<br/>--brand: #667eea | 传统白色背景，适合长时间阅读 | 默认主题 |
| 暖色 (warm) | --surface: #fffaf4<br/>--page-bg: #f4ede2<br/>--brand: #7D6030 | 暖色调背景，温馨舒适 | 日常使用 |
| 夜间 (dark) | --surface: #181b21<br/>--page-bg: #101319<br/>--brand: #7b93d4 | 深色背景，护眼设计 | 夜间模式 |

### 字体控制系统

字体控制系统提供灵活的排版定制：

```mermaid
flowchart TD
Start([字体控制入口]) --> CheckType{"操作类型"}
CheckType --> |数值调整| NumOp["数值操作<br/>+2px/-2px"]
CheckType --> |滑块控制| SliderOp["滑块操作<br/>14px-28px"]
CheckType --> |重置| ResetOp["重置操作<br/>18px"]
NumOp --> ApplyNum["应用字体大小<br/>更新CSS和存储"]
SliderOp --> ApplySlider["应用滑块值<br/>验证范围"]
ResetOp --> ApplyReset["重置默认值<br/>18px"]
ApplyNum --> UpdateUI["更新UI显示"]
ApplySlider --> UpdateUI
ApplyReset --> UpdateUI
UpdateUI --> End([完成])
```

**图表来源**
- [theme-toggle.js:1221-1286](file://src/static/js/theme-toggle.js#L1221-1286)

**章节来源**
- [theme-toggle.js:326-1294](file://src/static/js/theme-toggle.js#L326-1294)
- [style.css:58-232](file://src/static/css/style.css#L58-232)

### 事件监听机制

系统采用多层次的事件监听机制：

#### 全局事件监听
- **点击外部关闭**：监听document点击事件，自动关闭主题面板
- **键盘事件**：ESC键快速关闭面板
- **系统主题变更**：监听'(prefers-color-scheme: dark)'媒体查询

#### 交互事件处理
- **主题切换**：点击主题选项触发setTheme()
- **字体调整**：滑块拖拽触发handleFontSliderChange()
- **面板控制**：toggleThemePanel()管理面板显示状态

### 集成指南

#### 基础集成
```javascript
// 初始化主题系统
document.addEventListener('DOMContentLoaded', function() {
    // 主题系统自动初始化
    // 无需额外代码
});

// 手动切换主题
window.setTheme('dark');

// 获取当前主题
const currentTheme = window.getTheme();

// 调整字体大小
window.decreaseFontSize();
window.increaseFontSize();
window.resetFontSize();
```

#### 应用内集成
在song-app.js中，主题系统通过齿轮按钮集成：

```javascript
document.getElementById('sgBtnGear').addEventListener('click', function (e) {
    e.stopPropagation();
    if (window.toggleThemePanel) window.toggleThemePanel();
});
```

**章节来源**
- [song-app.js:548-551](file://src/static/js/song-app.js#L548-551)
- [theme-toggle.js:1180-1198](file://src/static/js/theme-toggle.js#L1180-1198)

## 依赖关系分析

主题系统与其他组件的依赖关系：

```mermaid
graph LR
subgraph "主题系统"
A[theme-toggle.js]
B[style.css]
end
subgraph "应用集成"
C[song-app.js]
D[nav-stack.js]
end
subgraph "存储层"
E[localStorage]
F[IndexedDB]
end
subgraph "原生层"
G[Capacitor StatusBar]
H[Service Worker]
end
A --> B
C --> A
A --> E
A --> F
A --> G
H --> E
```

**图表来源**
- [theme-toggle.js:1-1294](file://src/static/js/theme-toggle.js#L1-1294)
- [song-app.js:520-560](file://src/static/js/song-app.js#L520-560)

**章节来源**
- [theme-toggle.js:1-1294](file://src/static/js/theme-toggle.js#L1-1294)
- [song-app.js:520-560](file://src/static/js/song-app.js#L520-560)

## 性能考虑

### 优化策略

1. **懒加载机制**：主题面板仅在需要时创建和显示
2. **事件委托**：使用事件委托减少监听器数量
3. **CSS变量优化**：通过CSS变量实现快速主题切换
4. **存储优化**：使用localStorage进行轻量级持久化

### 内存管理

- **滚动锁定**：通过pageScrollLockCount精确管理滚动锁定状态
- **事件清理**：自动清理媒体查询监听器
- **DOM优化**：延迟创建面板元素，避免不必要的DOM操作

## 故障排除指南

### 常见问题

#### 主题切换无效
1. 检查localStorage权限
2. 验证CSS变量定义
3. 确认[data-theme]属性正确设置

#### 字体调整不生效
1. 检查globalFontSize存储值
2. 验证CSS字体大小计算
3. 确认UI更新逻辑执行

#### 状态栏颜色不同步
1. 检查Capacitor StatusBar插件
2. 验证原生权限设置
3. 确认颜色值格式正确

### 调试工具

系统提供开发者模式和错误日志功能：

- **开发者模式**：localStorage.cx_dev_mode控制
- **错误日志**：localStorage.cx_error_log存储
- **原生崩溃日志**：localStorage.cx_native_crash存储

**章节来源**
- [theme-toggle.js:58-187](file://src/static/js/theme-toggle.js#L58-187)

## 结论

主题API系统提供了完整的个性化体验解决方案，具有以下特点：

1. **完整性**：涵盖主题切换、字体调节、颜色管理等核心功能
2. **易用性**：简洁的API设计，易于集成和使用
3. **可扩展性**：模块化架构支持功能扩展
4. **可靠性**：完善的错误处理和持久化机制

该系统为用户提供流畅的个性化体验，同时保持良好的性能表现和代码可维护性。