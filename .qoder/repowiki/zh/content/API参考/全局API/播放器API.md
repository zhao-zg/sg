# 播放器API

<cite>
**本文引用的文件**
- [song-player.js](file://src/static/js/song-player.js)
- [song-app.js](file://src/static/js/song-app.js)
- [song-resources.js](file://src/static/js/song-resources.js)
- [index.html](file://src/static/index.html)
- [main_manifest.json](file://src/templates/main_manifest.json)
- [package.json](file://package.json)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构概览](#架构概览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能考量](#性能考量)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)
10. [附录](#附录)

## 简介
本文件为“播放器API”的详细参考文档，聚焦 window.SongPlayer 命名空间下的音频播放接口，涵盖：
- 播放控制：播放/暂停、切歌、播放模式切换
- 音量调节：通过浏览器 Audio API 控制音量
- 播放状态监听：播放、暂停、时间更新、加载完成、结束、错误
- 初始化配置：播放模式持久化、媒体会话集成
- 媒体文件加载与播放：基于 SongResources 的本地/远程资源解析
- 音频格式支持与兼容性：MP3 为主，兼容浏览器与 Capacitor 环境
- 播放进度跟踪与错误处理：进度条拖拽、时间格式化、错误兜底
- 应用集成示例：如何在应用中接入播放器、处理状态变化与用户交互

## 项目结构
播放器相关的核心文件位于 src/static/js 目录，配合 HTML 模板与资源管理模块共同构成播放能力：
- 播放器核心：song-player.js
- 应用集成：song-app.js
- 资源管理：song-resources.js
- 页面模板：index.html
- PWA 清单：main_manifest.json
- 依赖声明：package.json

```mermaid
graph TB
subgraph "前端"
HTML["index.html<br/>播放条/底部导航/工具栏"]
SP["song-player.js<br/>window.SongPlayer"]
SA["song-app.js<br/>应用集成/导航/状态"]
SR["song-resources.js<br/>资源解析/下载/缓存"]
end
subgraph "运行环境"
Browser["浏览器/WebView"]
Capacitor["Capacitor 环境(Android)"]
PWA["PWA 缓存(Service Worker)"]
end
HTML --> SP
HTML --> SA
SP --> SR
SA --> SP
SA --> SR
Browser --> SP
Capacitor --> SP
PWA --> SR
```

图表来源
- [index.html:354-367](file://src/static/index.html#L354-L367)
- [song-player.js:1-416](file://src/static/js/song-player.js#L1-L416)
- [song-app.js:520-601](file://src/static/js/song-app.js#L520-L601)
- [song-resources.js:1076-1158](file://src/static/js/song-resources.js#L1076-L1158)

章节来源
- [index.html:354-367](file://src/static/index.html#L354-L367)
- [song-player.js:1-416](file://src/static/js/song-player.js#L1-L416)
- [song-app.js:520-601](file://src/static/js/song-app.js#L520-L601)
- [song-resources.js:1076-1158](file://src/static/js/song-resources.js#L1076-L1158)

## 核心组件
- window.SongPlayer：对外暴露的播放器 API，负责加载/更新歌曲、播放控制、播放模式切换、进度条交互、状态同步与媒体会话集成。
- SongResources：资源解析与缓存，提供 resolveAudio/resolvePdf、下载/删除包、断点续传、对象 URL 管理等。
- song-app：应用入口与集成层，负责构建视图、绑定事件、调用 SongPlayer、处理导航与播放条显示/隐藏。

章节来源
- [song-player.js:245-322](file://src/static/js/song-player.js#L245-L322)
- [song-resources.js:1076-1158](file://src/static/js/song-resources.js#L1076-L1158)
- [song-app.js:520-601](file://src/static/js/song-app.js#L520-L601)

## 架构概览
播放器工作流：
- 应用打开 PDF 歌词后，调用 SongPlayer.load(song, autoPlay, onNavigate, catSongList) 初始化播放器。
- SongPlayer 通过 SongResources.resolveAudio 将相对 MP3 路径解析为本地对象 URL 或远程 URL。
- Audio 元素加载资源，触发 canplay/loadedmetadata/timeupdate/ended/error 等事件，驱动 UI 更新与播放行为。
- 用户通过播放条按钮或 MediaSession 控制播放，SongPlayer 根据播放模式(seq/loop/random/once)与 onNavigate 回调实现切歌。
- 播放条与底部导航栏根据播放状态自动显示/隐藏，并在后台支持锁屏控制。

```mermaid
sequenceDiagram
participant App as "应用(song-app)"
participant Player as "播放器(SongPlayer)"
participant Res as "资源(SongResources)"
participant Audio as "Audio元素"
participant UI as "播放条/底部导航"
App->>Player : load(song, autoPlay, onNavigate, catSongList)
Player->>Res : resolveAudio(mp3RelPath)
Res-->>Player : 本地对象URL或远程URL
Player->>Audio : 设置src并load()
Audio-->>Player : canplay/loadedmetadata
Player->>UI : 更新标题/进度/按钮
UI->>Player : 用户点击播放/暂停/切歌
Player->>Audio : play()/pause()
Audio-->>Player : timeupdate/ended/error
Player->>UI : 更新进度/状态
Player->>App : onNavigate(delta) 切歌
```

图表来源
- [song-app.js:624-678](file://src/static/js/song-app.js#L624-L678)
- [song-player.js:245-322](file://src/static/js/song-player.js#L245-L322)
- [song-resources.js:1076-1158](file://src/static/js/song-resources.js#L1076-L1158)

## 详细组件分析

### window.SongPlayer API
- load(song, autoPlay, onNavigate, catSongList)
  - 功能：初始化播放器，解析 MP3 路径，设置标题，更新媒体元数据，按需自动播放。
  - 参数：
    - song：包含路径、标签、标题、作者、分类名等信息的对象
    - autoPlay：是否自动播放
    - onNavigate：function(delta) 切歌回调（delta=-1/1）
    - catSongList：当前分类歌曲列表（随机播放需要）
  - 行为要点：
    - 将 PDF 路径转换为 MP3 相对路径
    - 通过 SongResources.resolveAudio 获取本地对象 URL 或远程 URL
    - canplay 后显示播放条并按需播放
    - error 时隐藏播放条

- updateSong(song, catSongList, autoPlay)
  - 功能：切歌时更新音频源，维持播放状态或按需自动播放
  - 行为要点：
    - 记录 wasPlaying/autoPlay/_autoPlayNext 标志
    - resolveAudio 成功则设置 src 并在 canplay 后播放
    - resolveAudio 失败则隐藏播放条并提示下载

- togglePlay()
  - 功能：切换播放/暂停
  - 行为要点：
    - 若无音频源且存在 MP3 路径，触发资源提示（promptDownload）

- toggleMode()
  - 功能：循环切换播放模式（once/seq/loop/random）
  - 行为要点：
    - 更新本地存储的播放模式
    - 刷新按钮显示

- initControls()
  - 功能：初始化播放条按钮事件
  - 行为要点：
    - 绑定模式/上一首/下一首/进度条拖拽事件
    - 进度条拖拽期间暂停 timeupdate 更新

- isActive()
  - 功能：判断播放条是否已显示
  - 返回：布尔值

- registerCat(name, letter)
  - 功能：注册自定义分类映射（用于随机播放）
  - 用途：动态分类场景扩展

- 内部方法
  - _navigateByMode(delta, autoPlay)：按模式执行切歌
  - _pdfToMp3(pdfPath)：将 PDF 路径映射为 MP3 相对路径
  - _updateMediaSession(song)：更新 MediaSession 元数据与动作处理器
  - _setAudioSrc(mp3RelPath, srcUrl)：设置 Audio 源并加载

章节来源
- [song-player.js:245-322](file://src/static/js/song-player.js#L245-L322)
- [song-player.js:324-341](file://src/static/js/song-player.js#L324-L341)
- [song-player.js:351-356](file://src/static/js/song-player.js#L351-L356)
- [song-player.js:358-397](file://src/static/js/song-player.js#L358-L397)
- [song-player.js:404-413](file://src/static/js/song-player.js#L404-L413)

### 播放模式与状态
- 播放模式
  - once：单次播放，结束后停止
  - seq：顺序播放，结束后自动下一首
  - loop：单曲循环
  - random：随机播放，从当前分类列表中随机挑选不同歌曲
- 状态同步
  - canplay：显示播放按钮与导航按钮
  - play/pause：更新底部导航与播放条图标/标签
  - ended：根据模式执行循环或切歌
  - error：隐藏播放条，避免 UI 残留

章节来源
- [song-player.js:24-28](file://src/static/js/song-player.js#L24-L28)
- [song-player.js:77-84](file://src/static/js/song-player.js#L77-L84)
- [song-player.js:153-203](file://src/static/js/song-player.js#L153-L203)
- [song-player.js:94-103](file://src/static/js/song-player.js#L94-L103)

### 媒体会话与后台播放
- 通过 navigator.mediaSession 设置元数据与动作处理器（play/pause/previoustrack/nexttrack）
- 在 Capacitor Android WebView 环境天然支持后台音频，锁屏时仍可控制播放

章节来源
- [song-player.js:126-151](file://src/static/js/song-player.js#L126-L151)

### 进度跟踪与 UI 同步
- 进度条
  - 拖拽开始时设置 _seeking=true，暂停 timeupdate 更新
  - change/touchend/mousedown/touchstart 事件同步 currentTime
  - input 事件实时更新当前时间显示
- 时间格式化
  - _fmtTime(s) 将秒数格式化为 mm:ss
- 元数据与持续时间
  - loadedmetadata：设置 seek.max 与 duration 显示
  - durationchange：更新 duration

章节来源
- [song-player.js:48-55](file://src/static/js/song-player.js#L48-L55)
- [song-player.js:57-62](file://src/static/js/song-player.js#L57-L62)
- [song-player.js:208-227](file://src/static/js/song-player.js#L208-L227)

### 应用集成与用户交互
- 应用在打开 PDF 歌词时调用 SongPlayer.load，并传入 onNavigate 回调
- 底部导航“播放”按钮与播放条“播放/暂停”按钮均调用 togglePlay
- 播放条“上一首/下一首”按钮调用 _navigateByMode
- 播放条“模式”按钮调用 toggleMode
- 播放条显示/隐藏由 revealBars/hideBars 控制，结合 isActive 判断

章节来源
- [song-app.js:520-601](file://src/static/js/song-app.js#L520-L601)
- [song-app.js:624-678](file://src/static/js/song-app.js#L624-L678)
- [index.html:354-367](file://src/static/index.html#L354-L367)

### 音频格式支持与兼容性
- 格式支持
  - MP3：主要音频格式，通过 SongResources.resolveAudio 返回 audio/mpeg
  - PDF：用于歌词显示，MP3 与 PDF 路径映射规则明确
- 兼容性
  - 浏览器 Audio API：通用播放能力
  - Capacitor 环境：后台音频与 MediaSession 锁屏控制
  - PWA：Service Worker 缓存与资源离线可用性

章节来源
- [song-resources.js:1108-1110](file://src/static/js/song-resources.js#L1108-L1110)
- [song-player.js:126-151](file://src/static/js/song-player.js#L126-L151)
- [package.json:16-26](file://package.json#L16-L26)

### 错误处理机制
- Audio.error：隐藏播放条，避免 UI 残留
- 资源解析失败：resolveAudio 返回 null，隐藏播放条并提示下载
- iOS PWA 后台回收：visibilitychange 时清理对象 URL 缓存，避免失效链接
- 断点续传与重试：下载失败自动重试，支持文件级断点续传

章节来源
- [song-player.js:161-164](file://src/static/js/song-player.js#L161-L164)
- [song-resources.js:1084-1092](file://src/static/js/song-resources.js#L1084-L1092)
- [song-resources.js:894-918](file://src/static/js/song-resources.js#L894-L918)

## 依赖关系分析
- 模块耦合
  - SongPlayer 依赖 SongResources（resolveAudio）、DOM（播放条/按钮）、Audio 元素
  - song-app 作为集成层，依赖 SongPlayer 与 SongResources，并负责构建视图与事件绑定
- 外部依赖
  - 浏览器特性：Audio、MediaSession、IndexedDB、Service Worker
  - Capacitor 插件：用于原生能力（如后台音频）
- 可能的循环依赖
  - SongPlayer 与 song-app 通过回调（onNavigate）交互，未见直接循环导入

```mermaid
graph LR
SA["song-app.js"] --> SP["song-player.js"]
SP --> SR["song-resources.js"]
SP --> DOM["DOM(播放条/按钮)"]
SP --> AUDIO["Audio元素"]
SA --> DOM
SR --> IDB["IndexedDB"]
SR --> SW["Service Worker(PWA)"]
```

图表来源
- [song-app.js:520-601](file://src/static/js/song-app.js#L520-L601)
- [song-player.js:245-322](file://src/static/js/song-player.js#L245-L322)
- [song-resources.js:1076-1158](file://src/static/js/song-resources.js#L1076-L1158)

章节来源
- [song-app.js:520-601](file://src/static/js/song-app.js#L520-L601)
- [song-player.js:245-322](file://src/static/js/song-player.js#L245-L322)
- [song-resources.js:1076-1158](file://src/static/js/song-resources.js#L1076-L1158)

## 性能考量
- 预加载策略：Audio.preload = 'auto'，提升首次播放体验
- 进度更新节流：拖拽期间暂停 timeupdate，减少 UI 更新频率
- 对象 URL 管理：iOS PWA 回收后清理缓存，避免无效链接
- 资源下载：断点续传与 Range 请求，降低带宽占用与失败重试成本
- 事件监听：仅在必要时注册，避免过多监听器造成性能负担

章节来源
- [song-player.js:21-22](file://src/static/js/song-player.js#L21-L22)
- [song-player.js:48-55](file://src/static/js/song-player.js#L48-L55)
- [song-resources.js:1084-1092](file://src/static/js/song-resources.js#L1084-L1092)

## 故障排查指南
- 播放条不显示
  - 检查 resolveAudio 是否返回本地 URL；若返回 null，确认资源是否已下载或网络可达
  - 确认 onNavigate 回调正确传入
- 无法播放
  - 检查 Audio.error 事件是否触发；确认 MP3 路径映射正确
  - 确认 autoPlay 为 true 时已触发 _showBar
- 进度条不更新
  - 拖拽期间会暂停 timeupdate，确认拖拽结束事件是否触发
  - 检查 loadedmetadata 是否触发，确保 seek.max 设置正确
- iOS PWA 后台播放异常
  - 确认对象 URL 是否被系统回收；visibilitychange 时应清理缓存并重建
- 切歌无效
  - 确认 onNavigate 回调是否正确实现；随机播放需提供 catSongList

章节来源
- [song-player.js:161-164](file://src/static/js/song-player.js#L161-L164)
- [song-player.js:208-227](file://src/static/js/song-player.js#L208-L227)
- [song-resources.js:1084-1092](file://src/static/js/song-resources.js#L1084-L1092)

## 结论
window.SongPlayer 提供了简洁而强大的音频播放能力，结合 SongResources 的资源解析与缓存机制，实现了本地优先、远程兜底、断点续传与后台播放的综合方案。其事件驱动的 UI 同步与 MediaSession 集成，使得在不同平台（浏览器、PWA、Capacitor）下都能获得一致的用户体验。通过合理的错误处理与性能优化，播放器在复杂场景中仍能保持稳定与高效。

## 附录

### API 方法一览
- load(song, autoPlay, onNavigate, catSongList)
- updateSong(song, catSongList, autoPlay)
- togglePlay()
- toggleMode()
- initControls()
- isActive()
- registerCat(name, letter)

章节来源
- [song-player.js:245-322](file://src/static/js/song-player.js#L245-L322)
- [song-player.js:324-341](file://src/static/js/song-player.js#L324-L341)
- [song-player.js:351-356](file://src/static/js/song-player.js#L351-L356)
- [song-player.js:358-397](file://src/static/js/song-player.js#L358-L397)
- [song-player.js:404-413](file://src/static/js/song-player.js#L404-L413)

### 集成步骤（示例流程）
- 在打开 PDF 歌词时调用：
  - SongPlayer.load(currentSong, false, navigateSong, _catSongList)
- 在底部导航“播放”按钮点击时调用：
  - SongPlayer.togglePlay()
- 在播放条“上一首/下一首”按钮点击时调用：
  - _navigateByMode(+1/-1, false)
- 在播放条“模式”按钮点击时调用：
  - SongPlayer.toggleMode()

章节来源
- [song-app.js:624-678](file://src/static/js/song-app.js#L624-L678)
- [song-app.js:520-601](file://src/static/js/song-app.js#L520-L601)
- [song-player.js:358-397](file://src/static/js/song-player.js#L358-L397)