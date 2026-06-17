# 播放器API

<cite>
**本文档引用的文件**
- [song-player.js](file://src/static/js/song-player.js)
- [song-app.js](file://src/static/js/song-app.js)
- [song-resources.js](file://src/static/js/song-resources.js)
- [resource-pack.js](file://src/static/js/resource-pack.js)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能考量](#性能考量)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)
10. [附录](#附录)

## 简介
本文件为“音频播放功能”的API文档，聚焦于 SongPlayer 命名空间提供的播放控制接口，涵盖播放、暂停、停止、音量控制、播放进度管理、音频格式支持、播放队列与循环模式、播放状态监听、错误处理与播放完成回调机制，并提供集成示例与自定义播放器实现指南。  
SongPlayer 作为独立模块，通过 Audio 元素驱动播放，结合 MediaSession 提供锁屏控制与后台播放能力，并与 SongResources 协作实现离线/在线资源解析与缓存。

## 项目结构
围绕音频播放的关键文件与职责如下：
- song-player.js：暴露 window.SongPlayer，封装播放控制、进度管理、模式切换、MediaSession 集成与 DOM 控件绑定。
- song-app.js：应用层负责分类与歌曲列表、翻页导航、白版/蓝版切换，并通过 SongPlayer 实现播放控制。
- song-resources.js：资源层，提供 resolveAudio/resolvePdf 等资源解析与缓存能力，支持离线包与在线回退。
- resource-pack.js：资源包对话框入口，委托给 SongResources 展示与管理资源。

```mermaid
graph TB
subgraph "应用层"
SA["song-app.js<br/>分类/导航/白版切换"]
end
subgraph "播放层"
SP["song-player.js<br/>Audio控制/MediaSession/DOM绑定"]
end
subgraph "资源层"
SR["song-resources.js<br/>IDB/ZIP/在线回退"]
RP["resource-pack.js<br/>资源包对话框入口"]
end
SA --> SP
SP --> SR
RP --> SR
```

图表来源
- [song-player.js:1-416](file://src/static/js/song-player.js#L1-L416)
- [song-app.js:1-2321](file://src/static/js/song-app.js#L1-L2321)
- [song-resources.js:1-2779](file://src/static/js/song-resources.js#L1-L2779)
- [resource-pack.js:1-23](file://src/static/js/resource-pack.js#L1-L23)

章节来源
- [song-player.js:1-416](file://src/static/js/song-player.js#L1-L416)
- [song-app.js:1-2321](file://src/static/js/song-app.js#L1-L2321)
- [song-resources.js:1-2779](file://src/static/js/song-resources.js#L1-L2779)
- [resource-pack.js:1-23](file://src/static/js/resource-pack.js#L1-L23)

## 核心组件
- SongPlayer（window.SongPlayer）
  - 负责：加载音频、切歌、播放/暂停、模式切换、进度条交互、播放状态同步、MediaSession 控制。
  - 关键状态：当前歌曲、播放模式、是否显示播放条、拖拽进度标志、当前 MP3 相对路径。
  - 事件：canplay、ended、play、pause、timeupdate、loadedmetadata、durationchange、error。
- SongResources（window.SongResources）
  - 负责：资源清单、离线包安装/删除、IDB 存取、ZIP 解压与断点续传、在线回退（Cloudflare Pages）、资源解析（resolveAudio/resolvePdf）。
- SongApp（song-app.js）
  - 负责：分类与歌曲列表渲染、左右滑动导航、白版/蓝版切换、播放条与工具栏显示/隐藏、与 SongPlayer 的集成。

章节来源
- [song-player.js:1-416](file://src/static/js/song-player.js#L1-L416)
- [song-resources.js:1-2779](file://src/static/js/song-resources.js#L1-L2779)
- [song-app.js:1-2321](file://src/static/js/song-app.js#L1-L2321)

## 架构总览
播放链路概览：应用层选择歌曲 → SongPlayer 解析 MP3 路径 → SongResources 解析资源（IDB/ZIP/在线）→ Audio 播放 → MediaSession 同步状态 → UI 进度与按钮联动。

```mermaid
sequenceDiagram
participant App as "song-app.js"
participant Player as "SongPlayer"
participant Res as "SongResources"
participant Audio as "HTMLAudioElement"
participant Media as "MediaSession"
App->>Player : load(song, autoPlay, onNavigate, catSongList)
Player->>Player : 解析MP3相对路径
Player->>Res : resolveAudio(mp3RelPath)
Res-->>Player : 本地URL或null
alt 有本地URL
Player->>Audio : 设置src并load
opt autoPlay
Player->>Audio : play()
end
else 无本地URL
Player->>App : 隐藏播放条/提示下载
end
Audio-->>Player : canplay/loadedmetadata/timeupdate/ended/error
Player->>Media : 更新元数据/动作处理器
Player-->>App : 切歌回调(onNavigate)
```

图表来源
- [song-player.js:245-277](file://src/static/js/song-player.js#L245-L277)
- [song-player.js:283-322](file://src/static/js/song-player.js#L283-L322)
- [song-player.js:154-227](file://src/static/js/song-player.js#L154-L227)
- [song-player.js:127-151](file://src/static/js/song-player.js#L127-L151)
- [song-app.js:1337-1363](file://src/static/js/song-app.js#L1337-L1363)

## 详细组件分析

### SongPlayer API 总览
- load(song, autoPlay, onNavigate, catSongList)
  - 作用：初始化播放器，解析 MP3 路径，尝试解析本地音频，必要时自动播放。
  - 参数：
    - song：歌曲对象（含 path/label/title/author/catName 等）
    - autoPlay：是否自动播放
    - onNavigate：function(delta)，上下首回调
    - catSongList：当前分类歌曲列表（随机播放需要）
  - 行为要点：
    - 解析 MP3 相对路径；若无法解析，隐藏播放条。
    - 通过 SongResources.resolveAudio 获取本地 URL；若无本地资源，隐藏导航播放按钮。
    - 成功后设置 Audio 源并可自动播放。
  - 章节来源
    - [song-player.js:245-277](file://src/static/js/song-player.js#L245-L277)

- updateSong(song, catSongList, autoPlay)
  - 作用：切歌时更新音频源，根据播放状态决定是否自动播放。
  - 行为要点：
    - 与 load 类似，解析 MP3 并尝试解析本地音频。
    - 若 shouldPlay（曾播放/显式 autoPlay/_autoPlayNext），则显示播放条并等待 canplay 后播放。
    - 若无本地资源且 shouldPlay，则提示下载对应资源包。
  - 章节来源
    - [song-player.js:283-322](file://src/static/js/song-player.js#L283-L322)

- togglePlay()
  - 作用：播放/暂停切换；若当前无音频源且有歌曲信息，触发下载提示。
  - 章节来源
    - [song-player.js:324-341](file://src/static/js/song-player.js#L324-L341)

- toggleMode()
  - 作用：在“单次/顺序/单曲循环/随机”之间循环切换，持久化到 localStorage。
  - 章节来源
    - [song-player.js:351-356](file://src/static/js/song-player.js#L351-L356)

- initControls()
  - 作用：初始化播放条控件事件（模式、上一首、下一首、进度拖拽）。
  - 章节来源
    - [song-player.js:359-397](file://src/static/js/song-player.js#L359-L397)

- isActive()
  - 作用：返回播放条是否已显示（播放器是否处于活跃状态）。
  - 章节来源
    - [song-player.js:410](file://src/static/js/song-player.js#L410)

- registerCat(name, letter)
  - 作用：注册分类映射（如“大本”→“d”），扩展支持的分类。
  - 章节来源
    - [song-player.js:412](file://src/static/js/song-player.js#L412)

- 内部接口（由 song-app.js 注入）
  - _navigateTo(song, autoPlay)：随机播放时由应用层注入，定位到指定歌曲并更新播放。
  - 章节来源
    - [song-player.js:399-402](file://src/static/js/song-player.js#L399-L402)
    - [song-app.js:578-600](file://src/static/js/song-app.js#L578-L600)

### 播放模式与循环播放
- 模式枚举：once（单次）、seq（顺序）、loop（单曲循环）、random（随机）。
- 模式切换：toggleMode 更新状态并持久化；initControls 绑定按钮事件。
- 切歌策略：
  - once：结束时不自动切歌。
  - loop：结束时重置时间轴并继续播放。
  - seq/random：结束时调用 _navigateByMode，随机模式通过 _pickRandom 选择下一首，顺序/单曲循环通过 onNavigate(delta)。
- 章节来源
  - [song-player.js:77-84](file://src/static/js/song-player.js#L77-L84)
  - [song-player.js:176-203](file://src/static/js/song-player.js#L176-L203)
  - [song-player.js:167-173](file://src/static/js/song-player.js#L167-L173)

### 播放进度管理与UI联动
- 进度条控件：支持 touchstart/mousedown/input/change/touchend，拖拽时暂停 timeupdate 更新，拖拽结束时设置 currentTime。
- 时间显示：timeupdate 更新当前时间，loadedmetadata/durationchange 更新总时长。
- 进度填充：根据 seek.max/value 计算渐变背景。
- 章节来源
  - [song-player.js:376-396](file://src/static/js/song-player.js#L376-L396)
  - [song-player.js:208-227](file://src/static/js/song-player.js#L208-L227)

### 音频格式支持与资源解析
- 格式：MP3（音频），PDF（乐谱，非音频）。
- 路径映射：根据歌曲 path 推导 MP3 相对路径（基于分类字母映射）。
- 资源解析：SongResources.resolveAudio(mp3RelPath) → 优先 IDB/ZIP，失败时可回退到在线资源（Cloudflare Pages）。
- 章节来源
  - [song-player.js:67-75](file://src/static/js/song-player.js#L67-L75)
  - [song-resources.js:10](file://src/static/js/song-resources.js#L10)
  - [song-app.js:975-985](file://src/static/js/song-app.js#L975-L985)

### 播放状态监听与错误处理
- 状态监听：
  - canplay：显示导航播放按钮，更新播放/暂停状态。
  - play/pause：更新按钮图标与标签。
  - ended：根据模式执行重置/自动切歌。
  - timeupdate：更新进度与时间显示。
  - loadedmetadata/durationchange：更新总时长与进度最大值。
- 错误处理：
  - error：隐藏播放条（无 MP3 资源时）。
  - 切歌时若无本地资源：隐藏播放条并提示下载对应资源包。
- 章节来源
  - [song-player.js:154-164](file://src/static/js/song-player.js#L154-L164)
  - [song-player.js:193-203](file://src/static/js/song-player.js#L193-L203)
  - [song-player.js:208-227](file://src/static/js/song-player.js#L208-L227)
  - [song-player.js:304-321](file://src/static/js/song-player.js#L304-L321)

### MediaSession 集成与后台播放
- 设置元数据：标题、艺术家、专辑。
- 动作处理器：play/pause/previoustrack/nexttrack。
- 章节来源
  - [song-player.js:127-151](file://src/static/js/song-player.js#L127-L151)

### 与应用层的集成
- 打开歌曲：openPdf → SongPlayer.load（false，不自动播放）。
- 切歌：navigateSong → SongPlayer.updateSong（更新源与播放状态）。
- 随机播放：SongPlayer._navigateTo（由 song-app 注入）→ 定位到随机歌曲并更新 UI。
- 章节来源
  - [song-app.js:649-678](file://src/static/js/song-app.js#L649-L678)
  - [song-app.js:1337-1363](file://src/static/js/song-app.js#L1337-L1363)
  - [song-app.js:578-600](file://src/static/js/song-app.js#L578-L600)

### 类图（SongPlayer 与关键依赖）
```mermaid
classDiagram
class SongPlayer {
+load(song, autoPlay, onNavigate, catSongList)
+updateSong(song, catSongList, autoPlay)
+togglePlay()
+toggleMode()
+initControls()
+isActive() bool
+registerCat(name, letter)
-_navigateTo(song, autoPlay)
}
class Audio {
+src
+currentTime
+duration
+paused
+play()
+pause()
+load()
}
class SongResources {
+resolveAudio(relPath) Promise<string|null>
+resolvePdf(relPath) Promise<string|null>
+showDialog()
+promptDownload(letter, type)
}
class MediaSession {
+setActionHandler(action, handler)
+metadata
}
SongPlayer --> Audio : "控制"
SongPlayer --> SongResources : "解析音频"
SongPlayer --> MediaSession : "锁屏控制"
```

图表来源
- [song-player.js:245-413](file://src/static/js/song-player.js#L245-L413)
- [song-resources.js:10](file://src/static/js/song-resources.js#L10)
- [song-player.js:127-151](file://src/static/js/song-player.js#L127-L151)

## 依赖关系分析
- SongPlayer 依赖：
  - Audio：底层播放引擎。
  - SongResources：资源解析与缓存。
  - DOM：播放条、按钮、进度条等元素。
  - MediaSession：锁屏控制。
- 应用层依赖：
  - SongPlayer：播放控制。
  - SongResources：资源解析与对话框。
- 资源层依赖：
  - IndexedDB：文件缓存。
  - ZIP 解压：离线包解压。
  - 在线回退：Cloudflare Pages。

```mermaid
graph LR
SP["SongPlayer"] --> A["Audio"]
SP --> SR["SongResources"]
SP --> MS["MediaSession"]
SA["song-app"] --> SP
SA --> SR
RP["resource-pack"] --> SR
```

图表来源
- [song-player.js:21-22](file://src/static/js/song-player.js#L21-L22)
- [song-resources.js:37-41](file://src/static/js/song-resources.js#L37-L41)
- [resource-pack.js:11-15](file://src/static/js/resource-pack.js#L11-L15)

章节来源
- [song-player.js:21-22](file://src/static/js/song-player.js#L21-L22)
- [song-resources.js:37-41](file://src/static/js/song-resources.js#L37-L41)
- [resource-pack.js:11-15](file://src/static/js/resource-pack.js#L11-L15)

## 性能考量
- 预加载策略：Audio.preload = 'auto'，提升首次播放体验。
- 拖拽进度：拖拽期间暂停 timeupdate，减少DOM更新频率。
- 资源解析：优先 IDB/ZIP，失败回退在线，避免重复下载。
- 缓存与预取：应用层对分类与页面进行缓存与预取，间接提升播放体验。
- 建议：
  - 控制同时播放的音频数量，避免频繁切换导致的抖动。
  - 在弱网环境下优先使用本地资源，减少在线回退带来的延迟。
  - 合理使用 MediaSession，确保后台播放时系统能正确调度。

## 故障排查指南
- 无音频播放
  - 检查歌曲 path 是否可推导出 MP3 相对路径。
  - 检查 SongResources.resolveAudio 是否返回本地 URL。
  - 若无本地资源，播放条会被隐藏；可通过提示下载对应资源包。
  - 章节来源
    - [song-player.js:248-270](file://src/static/js/song-player.js#L248-L270)
    - [song-player.js:304-321](file://src/static/js/song-player.js#L304-L321)

- 切歌后不自动播放
  - 确认 wasPlaying/autoPlay/_autoPlayNext 任一为真。
  - 章节来源
    - [song-player.js:287-289](file://src/static/js/song-player.js#L287-L289)

- 模式切换无效
  - 检查 toggleMode 是否被调用，以及本地存储是否被持久化。
  - 章节来源
    - [song-player.js:351-356](file://src/static/js/song-player.js#L351-L356)

- 进度条不更新
  - 确认 timeupdate/loadedmetadata/durationchange 事件是否触发。
  - 拖拽过程中不会更新，需释放拖拽后再观察。
  - 章节来源
    - [song-player.js:208-227](file://src/static/js/song-player.js#L208-L227)
    - [song-player.js:376-396](file://src/static/js/song-player.js#L376-L396)

## 结论
SongPlayer 提供了完整的音频播放控制能力，结合 SongResources 的资源解析与缓存机制，实现了离线优先、在线回退的稳健播放体验。通过 MediaSession 与应用层的紧密协作，支持锁屏控制与后台播放。开发者可基于现有 API 快速集成播放功能，并通过扩展模式与资源包机制满足多样化的使用场景。

## 附录

### API 一览（SongPlayer）
- load(song, autoPlay, onNavigate, catSongList)
- updateSong(song, catSongList, autoPlay)
- togglePlay()
- toggleMode()
- initControls()
- isActive()
- registerCat(name, letter)

章节来源
- [song-player.js:404-413](file://src/static/js/song-player.js#L404-L413)

### 集成示例（伪代码）
- 打开歌曲并准备播放
  - 调用 SongPlayer.load(currentSong, false, navigateSong, catSongList)
- 切歌
  - 调用 SongPlayer.updateSong(nextSong, catSongList, false)
- 播放/暂停
  - 调用 SongPlayer.togglePlay()
- 切换播放模式
  - 调用 SongPlayer.toggleMode()

章节来源
- [song-app.js:649-678](file://src/static/js/song-app.js#L649-L678)
- [song-app.js:1337-1363](file://src/static/js/song-app.js#L1337-L1363)

### 自定义播放器实现指南
- 资源解析
  - 使用 SongResources.resolveAudio/resolvePdf 获取本地 URL。
- 播放控制
  - 基于 Audio API 实现播放/暂停/停止/进度设置。
- UI 与交互
  - 绑定进度条拖拽事件，处理拖拽开始/结束与实时更新。
- 状态同步
  - 监听 canplay/ended/play/pause/timeupdate/loadedmetadata/durationchange，同步 UI。
- MediaSession
  - 设置元数据与动作处理器，提供锁屏控制。
- 错误处理
  - 监听 error 事件，隐藏播放条并提示下载资源包。

章节来源
- [song-resources.js:10](file://src/static/js/song-resources.js#L10)
- [song-player.js:154-227](file://src/static/js/song-player.js#L154-L227)
- [song-player.js:127-151](file://src/static/js/song-player.js#L127-L151)