# UI组件架构

<cite>
**本文档引用的文件**
- [theme-toggle.js](file://src/static/js/theme-toggle.js)
- [speech.js](file://src/static/js/speech.js)
- [song-player.js](file://src/static/js/song-player.js)
- [style.css](file://src/static/css/style.css)
- [index.html](file://src/static/index.html)
- [song-app.js](file://src/static/js/song-app.js)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能考虑](#性能考虑)
8. [故障排除指南](#故障排除指南)
9. [结论](#结论)

## 简介
本技术文档聚焦于诗歌应用的UI组件架构，围绕以下关键主题展开：
- 主题切换系统（theme-toggle.js）：CSS变量管理、动态样式切换、用户偏好持久化与原生状态栏联动。
- PDF查看器组件：Canvas渲染优化、手势交互处理、缩放与翻页机制。
- 语音合成组件（speech.js）：引擎检测与回退、播放状态机、进度与循环控制。
- 音频播放器（song-player.js）：播放模式、进度条、MediaSession集成。
- 组件间通信机制、事件传播模式、状态同步策略。
- UI响应式设计原则、可访问性支持、性能优化技巧。

## 项目结构
应用采用“页面常驻 + 动态注入”的前端架构：
- index.html 作为根页面，负责环境检测、PWA缓存、全局变量注入与常驻UI（PDF查看器、播放条、目录弹框等）。
- 核心脚本按需动态注入，避免预解析器提前触发。
- CSS通过style.css集中管理，配合:data-theme属性实现主题切换。

```mermaid
graph TB
A["index.html<br/>根页面与常驻UI"] --> B["theme-toggle.js<br/>主题切换与设置面板"]
A --> C["speech.js<br/>语音合成控制"]
A --> D["song-player.js<br/>音频播放器"]
A --> E["song-app.js<br/>PDF查看器与应用逻辑"]
A --> F["style.css<br/>CSS变量与主题样式"]
```

图表来源
- [index.html:372-384](file://src/static/index.html#L372-L384)
- [theme-toggle.js:322-603](file://src/static/js/theme-toggle.js#L322-L603)
- [speech.js:129-745](file://src/static/js/speech.js#L129-L745)
- [song-player.js:7-416](file://src/static/js/song-player.js#L7-L416)
- [song-app.js:1-200](file://src/static/js/song-app.js#L1-L200)
- [style.css:8-232](file://src/static/css/style.css#L8-L232)

章节来源
- [index.html:1-800](file://src/static/index.html#L1-L800)

## 核心组件
- 主题切换系统（theme-toggle.js）
  - 通过[data-theme]属性与CSS变量实现主题切换，支持暖色/冷色/夜间模式。
  - 用户偏好持久化到localStorage，支持系统暗色模式适配。
  - 与原生StatusBar联动，动态同步主题色与图标风格。
  - 提供设置面板、开发者控制台、错误日志与原生崩溃日志收集。
- PDF查看器（song-app.js + index.html）
  - 基于PDF.js渲染，采用Canvas离屏预渲染与LRU缓存策略。
  - 支持手势缩放、翻页、滚动与骨架屏过渡。
  - 与播放条、目录弹框、搜索视图协同工作。
- 语音合成（speech.js）
  - 引擎检测：原生TTS（Android Foreground Service）优先，Web Speech API回退。
  - 播放状态机：空闲/播放/暂停，支持循环、速率调节、进度拖拽。
  - 电池优化提示与MediaSession集成（Web端）。
- 音频播放器（song-player.js）
  - 播放模式：单次/顺序/单曲循环/随机。
  - 进度条拖拽、MediaSession锁屏控制、与资源管理器集成。

章节来源
- [theme-toggle.js:322-603](file://src/static/js/theme-toggle.js#L322-L603)
- [style.css:8-232](file://src/static/css/style.css#L8-L232)
- [song-app.js:1-200](file://src/static/js/song-app.js#L1-L200)
- [speech.js:129-745](file://src/static/js/speech.js#L129-L745)
- [song-player.js:7-416](file://src/static/js/song-player.js#L7-L416)

## 架构总览
整体架构遵循“页面常驻 + 模块化脚本”的设计：
- index.html负责全局环境检测、PWA缓存、常驻UI与脚本注入。
- theme-toggle.js负责主题与设置面板，同时提供通用对话框与返回键调度。
- song-app.js承载PDF查看器、手势交互、渲染优化与应用状态管理。
- speech.js与song-player.js分别提供语音与音频能力，通过window暴露接口供其他模块调用。

```mermaid
graph TB
subgraph "页面层"
IDX["index.html"]
CSS["style.css"]
end
subgraph "主题与设置"
TT["theme-toggle.js"]
end
subgraph "应用逻辑"
APP["song-app.js"]
end
subgraph "媒体能力"
SPCH["speech.js"]
SONG["song-player.js"]
end
IDX --> TT
IDX --> APP
IDX --> SPCH
IDX --> SONG
IDX --> CSS
TT --> CSS
APP --> CSS
SPCH --> CSS
SONG --> CSS
```

图表来源
- [index.html:372-384](file://src/static/index.html#L372-L384)
- [theme-toggle.js:322-603](file://src/static/js/theme-toggle.js#L322-L603)
- [song-app.js:1-200](file://src/static/js/song-app.js#L1-L200)
- [speech.js:129-745](file://src/static/js/speech.js#L129-L745)
- [song-player.js:7-416](file://src/static/js/song-player.js#L7-L416)
- [style.css:8-232](file://src/static/css/style.css#L8-L232)

## 详细组件分析

### 主题切换系统（theme-toggle.js）
- CSS变量与[data-theme]策略
  - style.css定义:root与[data-theme="cool"/"warm"/"dark"]两套主题变量，实现全局色彩体系。
  - 主题切换通过设置<html>的data-theme属性，驱动所有组件样式变更。
- 用户偏好与系统适配
  - 优先读取localStorage中的readingTheme；若未设置，则根据prefers-color-scheme自动选择。
  - 支持theme-color meta标签与原生StatusBar联动，动态同步主题色与图标风格。
- 设置面板与通用工具
  - 动态创建设置面板、遮罩层与返回键调度（backStack），统一处理弹框关闭与历史记录。
  - 提供开发者控制台、错误日志与原生崩溃日志收集，便于诊断。
- 持久化与环境检测
  - 通过localStorage存储字体大小、播放模式、开发者模式等偏好。
  - 根据UA与Capacitor/PWA状态决定功能可用性（如安装到桌面、检查更新）。

```mermaid
sequenceDiagram
participant U as "用户"
participant TT as "theme-toggle.js"
participant DOM as "DOM/HTML"
participant CSS as "style.css"
participant SB as "原生StatusBar"
U->>TT : 点击设置按钮
TT->>DOM : 创建设置面板与遮罩
TT->>DOM : 绑定点击外部关闭与ESC键
U->>TT : 切换主题/字体大小
TT->>DOM : 设置[data-theme]属性
TT->>CSS : 读取并应用主题变量
TT->>SB : 同步主题色与图标风格
TT->>DOM : 持久化到localStorage
```

图表来源
- [theme-toggle.js:396-603](file://src/static/js/theme-toggle.js#L396-L603)
- [style.css:8-232](file://src/static/css/style.css#L8-L232)
- [index.html:7-11](file://src/static/index.html#L7-L11)

章节来源
- [theme-toggle.js:322-603](file://src/static/js/theme-toggle.js#L322-L603)
- [style.css:8-232](file://src/static/css/style.css#L8-L232)
- [index.html:7-11](file://src/static/index.html#L7-L11)

### PDF查看器组件（song-app.js + index.html）
- Canvas渲染与预渲染
  - 采用离屏Canvas预渲染（_pdfPageCache）与LRU缓存（_pdfDocCache/_docCacheOrder），减少主线程压力。
  - 首帧渲染后渐显#app，配合骨架屏提升感知性能。
- 手势交互与缩放
  - 通过手势事件计算缩放比例（_pdfZoom），结合Canvas变换实现平滑缩放。
  - 支持捏合缩放、双击放大/缩小、滚动翻页。
- 翻页与滚动
  - 通过页面容器（sg-pdf-inner）与滚动监听实现自然翻页体验。
  - 与播放条、目录弹框、搜索视图协作，提供一致的导航体验。
- 与播放器集成
  - PDF路径与MP3路径映射，支持一键播放对应音频（song-player.js）。

```mermaid
flowchart TD
Start(["开始渲染"]) --> LoadDoc["加载PDF文档<br/>getDocument()"]
LoadDoc --> Preload["离屏预渲染<br/>_pdfPageCache"]
Preload --> Render["主渲染到Canvas"]
Render --> Zoom["手势缩放<br/>更新_zoom"]
Zoom --> Scroll["滚动翻页<br/>页面容器"]
Scroll --> Cache["LRU缓存<br/>_pdfDocCache/_docCacheOrder"]
Cache --> End(["完成"])
```

图表来源
- [song-app.js:1-200](file://src/static/js/song-app.js#L1-L200)
- [index.html:112-131](file://src/static/index.html#L112-L131)

章节来源
- [song-app.js:1-200](file://src/static/js/song-app.js#L1-L200)
- [index.html:112-131](file://src/static/index.html#L112-L131)

### 语音合成组件（speech.js）
- 引擎检测与回退
  - 优先使用Capacitor NativeTTS（Android Foreground Service），支持后台安全播放。
  - Web Speech API作为回退方案，兼容浏览器/PWA环境。
- 播放状态机
  - 状态：idle/playing/paused；支持循环播放、速率调节、进度拖拽。
  - 通过分片（chunk）与定时器更新UI进度，保证跨引擎一致性。
- 电池优化与MediaSession
  - Android端引导用户将应用加入电池优化白名单，避免息屏中断。
  - Web端集成MediaSession，提供锁屏控制与元数据展示。

```mermaid
sequenceDiagram
participant U as "用户"
participant SP as "speech.js"
participant ENG as "引擎(Native/Web)"
participant UI as "UI控件"
U->>SP : 点击播放/暂停
SP->>ENG : speak()/cancel()
ENG-->>SP : 位置回调/完成事件
SP->>UI : 更新进度条/时间/循环按钮
U->>SP : 拖拽进度条
SP->>ENG : 重新定位/重启播放
SP->>UI : 实时进度更新
```

图表来源
- [speech.js:129-745](file://src/static/js/speech.js#L129-L745)

章节来源
- [speech.js:129-745](file://src/static/js/speech.js#L129-L745)

### 音频播放器（song-player.js）
- 播放模式与导航
  - 模式：单次/顺序/单曲循环/随机；通过localStorage持久化。
  - 随机播放基于当前分类歌曲列表，避免重复播放当前歌曲。
- 进度条与MediaSession
  - 进度条拖拽（seeking标记）避免timeupdate干扰；实时更新UI。
  - MediaSession集成，提供锁屏控制与元数据（标题/作者/专辑）。
- 与资源管理器集成
  - 通过resolveAudio获取本地URL，支持无资源时提示下载。

```mermaid
classDiagram
class SongPlayer {
+load(song, autoPlay, onNavigate, catSongList)
+updateSong(song, catSongList, autoPlay)
+togglePlay()
+toggleMode()
+initControls()
+isActive() bool
-_navigateByMode(delta, autoPlay)
-_pickRandom() Song
-_setAudioSrc(mp3RelPath, srcUrl)
}
class Audio {
+play() Promise
+pause() void
+load() void
+currentTime number
+duration number
}
SongPlayer --> Audio : "控制"
```

图表来源
- [song-player.js:238-322](file://src/static/js/song-player.js#L238-L322)
- [song-player.js:358-397](file://src/static/js/song-player.js#L358-L397)

章节来源
- [song-player.js:7-416](file://src/static/js/song-player.js#L7-L416)

### 组件间通信与事件传播
- 全局命名空间与事件
  - index.html注入window.CX、window.SongPlayer、window.CXSpeech等全局接口。
  - theme-toggle.js通过window.CX暴露通用工具（对话框、返回键、锁屏滚动）。
- 状态同步策略
  - localStorage用于跨页面偏好同步（主题、字体、播放模式、开发者模式）。
  - history.pushState与popstate配合backStack实现统一返回键处理。
- 与PDF查看器的协作
  - song-app.js与song-player.js通过路径映射（PDF→MP3）实现“查看器内播放”。

章节来源
- [index.html:388-424](file://src/static/index.html#L388-L424)
- [theme-toggle.js:193-231](file://src/static/js/theme-toggle.js#L193-L231)
- [song-app.js:1-200](file://src/static/js/song-app.js#L1-L200)

## 依赖关系分析
- 外部依赖
  - PDF.js：用于PDF渲染与文档加载。
  - Capacitor Plugins：NativeTTS、StatusBar、SplashScreen等。
  - Web Speech API：浏览器端语音合成回退。
- 内部模块耦合
  - theme-toggle.js与style.css强耦合（CSS变量与[data-theme]）。
  - song-app.js与song-player.js通过路径映射弱耦合。
  - speech.js与index.html通过window暴露接口松耦合。

```mermaid
graph LR
TT["theme-toggle.js"] --> CSS["style.css"]
APP["song-app.js"] --> PDFJS["PDF.js"]
APP --> SONG["song-player.js"]
SPCH["speech.js"] --> WEB["Web Speech API"]
SPCH --> CAP["Capacitor NativeTTS"]
IDX["index.html"] --> TT
IDX --> APP
IDX --> SPCH
IDX --> SONG
```

图表来源
- [index.html:372-384](file://src/static/index.html#L372-L384)
- [theme-toggle.js:322-603](file://src/static/js/theme-toggle.js#L322-L603)
- [song-app.js:1-200](file://src/static/js/song-app.js#L1-L200)
- [speech.js:210-233](file://src/static/js/speech.js#L210-L233)

章节来源
- [index.html:372-384](file://src/static/index.html#L372-L384)
- [theme-toggle.js:322-603](file://src/static/js/theme-toggle.js#L322-L603)
- [song-app.js:1-200](file://src/static/js/song-app.js#L1-L200)
- [speech.js:210-233](file://src/static/js/speech.js#L210-L233)

## 性能考虑
- 渲染优化
  - PDF查看器采用离屏Canvas预渲染与LRU缓存，降低主线程阻塞。
  - 骨架屏与渐显过渡提升感知性能，避免白屏。
- 事件与内存
  - backStack统一返回键处理，避免重复绑定与内存泄漏。
  - 预加载任务在新渲染开始前统一取消，防止资源浪费。
- 电池与网络
  - 语音合成引导用户配置电池优化，减少后台中断。
  - PWA缓存策略与版本号控制，减少重复下载与提升离线体验。

## 故障排除指南
- 主题切换无效
  - 检查[data-theme]属性是否正确设置，确认style.css变量生效。
  - 核对localStorage中readingTheme键值，必要时清除后重试。
- PDF渲染卡顿
  - 检查离屏缓存与LRU队列是否正常，适当降低缓存数量。
  - 确认手势缩放与滚动事件未被其他层拦截。
- 语音播放异常
  - Android端检查NativeTTS插件是否可用，必要时引导用户加入电池优化白名单。
  - 浏览器端检查Web Speech API权限与网络连通性。
- 音频播放问题
  - 检查resolveAudio返回的本地URL，确认资源已下载。
  - 确认MediaSession事件处理器未被覆盖或冲突。

章节来源
- [theme-toggle.js:322-603](file://src/static/js/theme-toggle.js#L322-L603)
- [song-app.js:1-200](file://src/static/js/song-app.js#L1-L200)
- [speech.js:555-583](file://src/static/js/speech.js#L555-L583)
- [song-player.js:238-322](file://src/static/js/song-player.js#L238-L322)

## 结论
该UI组件架构以CSS变量与[data-theme]为核心，结合模块化脚本与常驻UI，实现了主题切换、PDF查看、语音与音频播放的统一体验。通过离屏渲染、LRU缓存、手势交互与MediaSession集成，兼顾了性能与可访问性。建议后续持续优化缓存策略与错误日志收集，进一步提升稳定性与用户体验。