# API参考

<cite>
**本文档引用的文件**
- [song-app.js](file://src/static/js/song-app.js)
- [song-resources.js](file://src/static/js/song-resources.js)
- [theme-toggle.js](file://src/static/js/theme-toggle.js)
- [song-player.js](file://src/static/js/song-player.js)
- [app-update.js](file://src/static/js/app-update.js)
- [resource-pack.js](file://src/static/js/resource-pack.js)
- [nav-stack.js](file://src/static/js/nav-stack.js)
- [dev-console.js](file://src/static/js/dev-console.js)
- [image-utils.js](file://src/static/js/image-utils.js)
- [speech.js](file://src/static/js/speech.js)
- [main_manifest.json](file://src/templates/main_manifest.json)
- [main_sw.js](file://src/templates/main_sw.js)
- [capacitor.config.json](file://capacitor.config.json)
- [changelog.json](file://changelog.json)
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
本API参考面向诗歌应用的前端与原生桥接能力，系统性梳理了以下能力：
- 资源管理API：离线资源的清单获取、包下载、断点续传、本地解析与释放
- 主题切换与字体控制：暖色/冷色/暗色主题、字体大小、状态栏颜色同步、原生状态栏适配
- 音频播放：基于窗口PDF路径推导MP3路径、播放模式切换、后台媒体控制
- 应用更新：Capacitor APK内下载安装、PWA更新对话框、版本比较与变更日志
- 事件与交互：返回键/弹框栈、遮罩滚动锁定、对话框工厂、开发者控制台
- 其他工具：图片查看器、语音朗读引擎（Web Speech/Native TTS）

本参考严格依据仓库源码分析，所有接口定义、参数、返回值与行为均以源码为准。

## 项目结构
前端采用模块化JS组织，核心模块如下：
- 资源管理：window.SongResources（资源包管理、R2测速、IndexedDB持久化）
- 主题与设置：window.CX（backStack、openDialog、lockOverlayScroll）、主题切换与字体控制
- 音频播放：window.SongPlayer（播放控制、模式切换、MediaSession）
- 应用更新：window.AppUpdate（APK下载安装、PWA更新对话框）
- 导航与返回：window.CXNavStack（原生/浏览器返回键处理）
- 开发工具：window.CXDevConsole（开发控制台）
- 图片工具：window.CX.ImageViewer（图片查看器）
- 语音朗读：window.CXSpeech（Web Speech/Native TTS）
- PWA配置：manifest与service worker模板
- 原生配置：Capacitor配置

```mermaid
graph TB
subgraph "前端模块"
SA["song-app.js"]
SR["song-resources.js"]
TT["theme-toggle.js"]
SP["song-player.js"]
AU["app-update.js"]
RP["resource-pack.js"]
NS["nav-stack.js"]
DC["dev-console.js"]
IU["image-utils.js"]
SS["speech.js"]
end
subgraph "PWA配置"
MF["main_manifest.json"]
SW["main_sw.js"]
end
subgraph "原生配置"
CC["capacitor.config.json"]
end
SA --> SR
SA --> SP
TT --> SA
TT --> SR
TT --> AU
RP --> SR
NS --> TT
DC --> TT
IU --> TT
SS --> TT
MF --> SW
CC --> AU
```

图表来源
- [song-app.js:1-2321](file://src/static/js/song-app.js#L1-L2321)
- [song-resources.js:1-2779](file://src/static/js/song-resources.js#L1-L2779)
- [theme-toggle.js:1-1295](file://src/static/js/theme-toggle.js#L1-L1295)
- [song-player.js:1-416](file://src/static/js/song-player.js#L1-L416)
- [app-update.js:1-1250](file://src/static/js/app-update.js#L1-L1250)
- [resource-pack.js:1-23](file://src/static/js/resource-pack.js#L1-L23)
- [nav-stack.js:1-159](file://src/static/js/nav-stack.js#L1-L159)
- [dev-console.js:1-178](file://src/static/js/dev-console.js#L1-L178)
- [image-utils.js:1-251](file://src/static/js/image-utils.js#L1-L251)
- [speech.js:1-750](file://src/static/js/speech.js#L1-L750)
- [main_manifest.json:1-37](file://src/templates/main_manifest.json#L1-L37)
- [main_sw.js:1-183](file://src/templates/main_sw.js#L1-L183)
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)

章节来源
- [song-app.js:1-2321](file://src/static/js/song-app.js#L1-L2321)
- [song-resources.js:1-2779](file://src/static/js/song-resources.js#L1-L2779)
- [theme-toggle.js:1-1295](file://src/static/js/theme-toggle.js#L1-L1295)
- [song-player.js:1-416](file://src/static/js/song-player.js#L1-L416)
- [app-update.js:1-1250](file://src/static/js/app-update.js#L1-L1250)
- [resource-pack.js:1-23](file://src/static/js/resource-pack.js#L1-L23)
- [nav-stack.js:1-159](file://src/static/js/nav-stack.js#L1-L159)
- [dev-console.js:1-178](file://src/static/js/dev-console.js#L1-L178)
- [image-utils.js:1-251](file://src/static/js/image-utils.js#L1-L251)
- [speech.js:1-750](file://src/static/js/speech.js#L1-L750)
- [main_manifest.json:1-37](file://src/templates/main_manifest.json#L1-L37)
- [main_sw.js:1-183](file://src/templates/main_sw.js#L1-L183)
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)

## 核心组件
本节概述主要API命名空间与职责：
- window.SongResources：资源包管理与本地解析
- window.CX：全局工具与对话框、返回栈、遮罩滚动锁定
- window.SongPlayer：音频播放控制与播放模式
- window.AppUpdate：应用内APK下载安装与更新对话框
- window.CXNavStack：返回键与页面导航
- window.CXDevConsole：开发者调试控制台
- window.CX.ImageViewer：图片查看器
- window.CXSpeech：语音朗读（Web Speech/Native TTS）
- PWA配置：main_manifest.json、main_sw.js
- 原生配置：capacitor.config.json

章节来源
- [song-resources.js:1-2779](file://src/static/js/song-resources.js#L1-L2779)
- [theme-toggle.js:1-1295](file://src/static/js/theme-toggle.js#L1-L1295)
- [song-player.js:1-416](file://src/static/js/song-player.js#L1-L416)
- [app-update.js:1-1250](file://src/static/js/app-update.js#L1-L1250)
- [nav-stack.js:1-159](file://src/static/js/nav-stack.js#L1-L159)
- [dev-console.js:1-178](file://src/static/js/dev-console.js#L1-L178)
- [image-utils.js:1-251](file://src/static/js/image-utils.js#L1-L251)
- [speech.js:1-750](file://src/static/js/speech.js#L1-L750)
- [main_manifest.json:1-37](file://src/templates/main_manifest.json#L1-L37)
- [main_sw.js:1-183](file://src/templates/main_sw.js#L1-L183)
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)

## 架构总览
应用采用“模块化JS + PWA + Capacitor”的混合架构：
- 前端模块通过window命名空间暴露API，模块间通过全局对象相互协作
- 资源管理通过IndexedDB持久化，结合R2测速与断点续传
- 主题与设置通过localStorage持久化，状态栏颜色与原生状态栏联动
- 音频播放通过Audio标签与MediaSession，支持后台播放
- 应用更新在Capacitor环境下提供APK下载安装，在PWA环境下提供更新对话框
- PWA通过service worker进行缓存与离线兜底

```mermaid
sequenceDiagram
participant UI as "界面"
participant SA as "song-app.js"
participant SR as "SongResources"
participant SP as "SongPlayer"
participant AU as "AppUpdate"
UI->>SA : 打开目录/歌曲
SA->>SR : resolvePdf()/resolveAudio()
SR-->>SA : 本地URL/ObjectURL 或 null
SA->>SP : load()/updateSong()
SP-->>SA : 播放状态/进度
UI->>AU : 检查/下载更新
AU-->>UI : 进度/完成/错误
```

图表来源
- [song-app.js:624-678](file://src/static/js/song-app.js#L624-L678)
- [song-resources.js:1-2779](file://src/static/js/song-resources.js#L1-L2779)
- [song-player.js:245-322](file://src/static/js/song-player.js#L245-L322)
- [app-update.js:268-440](file://src/static/js/app-update.js#L268-L440)

## 详细组件分析

### 资源管理 API（window.SongResources）
- 功能概览
  - 获取资源清单与R2地址测速
  - 资源包下载与断点续传（ZIP Range/流式）
  - IndexedDB持久化存储（文件、包记录、临时断点）
  - 本地资源解析（resolvePdf/resolveAudio）与URL撤销（revokeUrl）
  - 资源对话框与下载提示（showDialog/promptDownload）
  - 书籍状态查询（getBookStatus/isPackInstalled）

- 关键API
  - getManifest() → Promise<manifest>
  - getBookStatus(bookLetter) → Promise<{mp3,pdf}>
  - isPackInstalled(packId) → Promise<bool>
  - downloadPack(pack, onProgress, opts) → Promise<void>
  - resolvePdf(relPath) → Promise<string|null>
  - resolveAudio(relPath) → Promise<string|null>
  - revokeUrl(url) → void
  - showDialog() → void
  - promptDownload(bookLetter) → void

- 参数与返回
  - onProgress回调：(ratio, speedKBs, stage) → ratio∈[0,1]，stage ∈ {'download','write','done'}
  - opts.signal：AbortSignal（支持暂停/取消）
  - opts.extractedFiles：已提取文件列表（断点续传跳过）
  - resolve*返回值：本地ObjectURL或null（无本地资源）

- 错误处理
  - 下载/解压过程抛出Error，支持err.aborted=true标识中断
  - R2测速失败时降级或报错
  - IndexedDB读写失败时重试或拒绝

- 断点续传机制
  - v2：{v,extractedFiles}
  - v3：{v,cdEntries,extractedFiles}
  - 通过STORE_TEMP记录checkpoint，支持ZIP Range与流式两种策略

- 版本兼容性
  - 兼容旧调用：downloadPack传数组时自动包装为v2格式
  - 服务端不支持Range时自动降级到流式下载

章节来源
- [song-resources.js:1-2779](file://src/static/js/song-resources.js#L1-L2779)

### 主题切换与字体控制（window.CX）
- 功能概览
  - 主题：暖色/冷色/暗色（localStorage持久化）
  - 字体大小：14–28px（localStorage持久化）
  - 状态栏颜色同步（meta theme-color与原生StatusBar）
  - 防滚动穿透与遮罩点击关闭（lockOverlayScroll）
  - 通用对话框工厂（openDialog）
  - 返回栈（backStack）：push/pop/size/setFallback/skipNext/abandon
  - 错误日志收集与原生崩溃日志采集
  - 笔记备份/恢复守卫（防止升级丢失）

- 关键API
  - openDialog(opts) → {mask,close}
  - lockOverlayScroll(overlay,onTapOverlay) → cleanup
  - backStack.push(fn)/pop()/size()/setFallback(fn)/skipNext()/abandon()
  - errorLog.get()/clear()
  - nativeCrashLog.get()/clear()

- 事件与回调
  - popstate统一消费backStack栈顶
  - 系统返回键（Capacitor）与PWA popstate兼容
  - 遮罩点击关闭与内部滚动穿透防护

- 版本兼容性
  - 通过localStorage记录版本，清理过期错误日志
  - 原生崩溃日志按版本清理，避免误报

章节来源
- [theme-toggle.js:1-1295](file://src/static/js/theme-toggle.js#L1-L1295)

### 音频播放 API（window.SongPlayer）
- 功能概览
  - 基于PDF路径推导MP3路径（../resource/大本/0/001.pdf → ../resource/MP3/d/0/001.mp3）
  - 播放模式：单次/顺序/单曲循环/随机
  - MediaSession：锁屏控制（播放/暂停/上一首/下一首）
  - 进度条拖拽（seeking）与timeupdate同步
  - 自动播放：切歌后根据模式与autoPlay参数决定

- 关键API
  - load(song, autoPlay, onNavigate, catSongList)
  - updateSong(song, catSongList, autoPlay)
  - togglePlay()
  - toggleMode()
  - initControls()
  - isActive() → boolean
  - registerCat(name, letter)

- 参数与返回
  - song：包含path/label/title/author/catName等
  - onNavigate(delta)：上/下首回调
  - autoPlay：是否自动播放
  - registerCat：动态注册分类字母映射

- 错误处理
  - 无MP3资源时隐藏播放条
  - ended事件按模式处理（单曲循环重播/切歌）

章节来源
- [song-player.js:1-416](file://src/static/js/song-player.js#L1-L416)

### 应用更新 API（window.AppUpdate）
- 功能概览
  - Capacitor APK内下载安装：fetch流式/降级CapacitorHttp、分块写入Filesystem、ApkInstaller安装
  - PWA更新对话框：版本比较、变更日志渲染、两面板（更新内容/历史版本）
  - GitHub镜像测速：竞速选择最快线路
  - 旧APK清理：启动时清理遗留APK

- 关键API
  - init()
  - downloadApk(url, onProgress, onComplete, onError)
  - downloadApkWithUI(url)
  - getCurrentVersion() → Promise<string>
  - silentCheckUpdate()（自动检查，受偏好设置影响）

- 参数与返回
  - onProgress：(message, progress, speed, downloaded)
  - onComplete/onError：回调函数
  - 版本比较：compareVersion(v1, v2) → -1/0/1或null

- 错误处理
  - CapacitorHttp不可用时降级到镜像站
  - 所有下载线路失败时抛出错误
  - 无法保存文件时抛出错误

- 版本兼容性
  - 通过capacitor.config.json配置原生插件
  - changelog.json提供变更日志数据

章节来源
- [app-update.js:1-1250](file://src/static/js/app-update.js#L1-L1250)
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)
- [changelog.json:1-14](file://changelog.json#L1-L14)

### 导航与返回（window.CXNavStack）
- 功能概览
  - Capacitor：backButton事件监听，优先消耗backStack
  - PWA：popstate统一兜底，过滤启动后短时间内的虚假事件
  - 显式层级跳转：章节视图→批次目录→主页→退出

- 关键API
  - initContentPage()/initDirectoryPage()/initHomePage()/initMottoPage()/initMottoSongPage()

章节来源
- [nav-stack.js:1-159](file://src/static/js/nav-stack.js#L1-L159)

### 开发者控制台（window.CXDevConsole）
- 功能概览
  - 无条件缓冲console输出（最多500条）
  - 开关开发者模式时创建/销毁可视化面板
  - 支持复制日志、清除日志

- 关键API
  - init()/destroy()

章节来源
- [dev-console.js:1-178](file://src/static/js/dev-console.js#L1-L178)

### 图片查看器（window.CX.ImageViewer）
- 功能概览
  - 双指缩放、双击还原、拖拽平移
  - 分享/保存：原生ImageSaver或Web Share API，否则触发下载
  - ESC关闭、遮罩点击关闭

- 关键API
  - open(src)/close()

章节来源
- [image-utils.js:1-251](file://src/static/js/image-utils.js#L1-L251)

### 语音朗读（window.CXSpeech）
- 功能概览
  - 引擎检测：NativeTTS（Android APK后台安全）/Web Speech API
  - 经文引用展开：将“太5:3”等展开为“马太福音第五章第三节”
  - 进度条拖拽、速率调节、循环播放、MediaSession
  - 电池优化提示（Android）

- 关键API
  - init({getText,lang,title,artist})
  - cancel()

章节来源
- [speech.js:1-750](file://src/static/js/speech.js#L1-L750)

### PWA配置
- manifest（main_manifest.json）
  - 名称、描述、图标、display、theme/background_color
- service worker（main_sw.js）
  - 缓存策略：版本化缓存名、离线HTML兜底、NETWORK_ONLY例外
  - 缓存清理：CLEAR_ALL_CACHES/CLEAR_CACHE消息通道
  - URL规范化：处理中文路径与目录补全

章节来源
- [main_manifest.json:1-37](file://src/templates/main_manifest.json#L1-L37)
- [main_sw.js:1-183](file://src/templates/main_sw.js#L1-L183)

## 依赖关系分析
- 模块耦合
  - song-app.js依赖SongResources与SongPlayer进行资源解析与播放控制
  - theme-toggle.js提供全局工具（backStack、openDialog、lockOverlayScroll）供各模块使用
  - app-update.js与capacitor.config.json配合实现Capacitor APK更新
  - resource-pack.js委托SongResources显示资源管理弹窗
  - speech.js与theme-toggle.js共同提供MediaSession与状态栏联动

```mermaid
graph LR
SA["song-app.js"] --> SR["song-resources.js"]
SA --> SP["song-player.js"]
TT["theme-toggle.js"] --> SA
TT --> SR
TT --> AU["app-update.js"]
RP["resource-pack.js"] --> SR
SS["speech.js"] --> TT
NS["nav-stack.js"] --> TT
```

图表来源
- [song-app.js:1-2321](file://src/static/js/song-app.js#L1-L2321)
- [song-resources.js:1-2779](file://src/static/js/song-resources.js#L1-L2779)
- [theme-toggle.js:1-1295](file://src/static/js/theme-toggle.js#L1-L1295)
- [song-player.js:1-416](file://src/static/js/song-player.js#L1-L416)
- [app-update.js:1-1250](file://src/static/js/app-update.js#L1-L1250)
- [resource-pack.js:1-23](file://src/static/js/resource-pack.js#L1-L23)
- [speech.js:1-750](file://src/static/js/speech.js#L1-L750)
- [nav-stack.js:1-159](file://src/static/js/nav-stack.js#L1-L159)

## 性能考量
- 资源管理
  - IndexedDB批量写入（idbPutFiles）提升写入性能
  - R2并发HEAD测速，首次拉清单前选择最优源
  - ZIP Range断点续传减少重复下载，v3 checkpoint避免崩溃丢失
- 音频播放
  - preload=auto，canplay后自动播放，避免首帧卡顿
  - MediaSession减少后台交互成本
- PWA
  - 版本化缓存名，升级时自动淘汰旧缓存
  - NETWORK_ONLY文件网络优先，离线时降级缓存

## 故障排查指南
- 资源管理
  - 下载失败：检查R2地址可用性与网络可达性；查看错误日志与断点checkpoint
  - 无本地资源：resolve*返回null，调用promptDownload提示下载
- 主题与设置
  - backStack无效：确认pushState调用与popstate监听
  - 遮罩滚动穿透：检查lockOverlayScroll绑定与事件传播
- 音频播放
  - 无MP3：隐藏播放条；检查PDF路径与分类字母映射
  - MediaSession无效：浏览器不支持或权限受限
- 应用更新
  - CapacitorHttp不可用：降级镜像站；检查ApkInstaller与Filesystem插件
  - 旧APK未清理：启动时自动清理，若失败需手动删除
- PWA
  - 缓存未命中：确认service worker拦截规则与缓存写入
  - 离线页面：检查offline HTML生成与message事件处理

章节来源
- [song-resources.js:1-2779](file://src/static/js/song-resources.js#L1-L2779)
- [theme-toggle.js:1-1295](file://src/static/js/theme-toggle.js#L1-L1295)
- [song-player.js:1-416](file://src/static/js/song-player.js#L1-L416)
- [app-update.js:1-1250](file://src/static/js/app-update.js#L1-L1250)
- [main_sw.js:1-183](file://src/templates/main_sw.js#L1-L183)

## 结论
本API参考系统梳理了诗歌应用的核心能力：资源管理、主题与设置、音频播放、应用更新、导航与返回、开发者工具与PWA配置。各模块通过window命名空间协同工作，具备良好的扩展性与兼容性。建议在集成时关注：
- 资源包下载的断点续传与错误恢复
- 主题与设置的持久化策略
- 音频播放的后台控制与MediaSession
- 应用更新的多环境适配（Capacitor/PWA）
- PWA缓存与离线兜底策略

## 附录
- API一览（按模块）
  - SongResources：getManifest/getBookStatus/isPackInstalled/downloadPack/resolvePdf/resolveAudio/revokeUrl/showDialog/promptDownload
  - CX：openDialog/lockOverlayScroll/backStack/errorLog/nativeCrashLog
  - SongPlayer：load/updateSong/togglePlay/toggleMode/initControls/isActive/registerCat
  - AppUpdate：init/downloadApk/downloadApkWithUI/getCurrentVersion
  - CXNavStack：initContentPage/initDirectoryPage/initHomePage/initMottoPage/initMottoSongPage
  - CXDevConsole：init/destroy
  - CX.ImageViewer：open/close
  - CXSpeech：init/cancel
- 版本与迁移
  - Capacitor配置：capacitor.config.json
  - PWA清单与SW：main_manifest.json、main_sw.js
  - 变更日志：changelog.json

章节来源
- [song-resources.js:1-2779](file://src/static/js/song-resources.js#L1-L2779)
- [theme-toggle.js:1-1295](file://src/static/js/theme-toggle.js#L1-L1295)
- [song-player.js:1-416](file://src/static/js/song-player.js#L1-L416)
- [app-update.js:1-1250](file://src/static/js/app-update.js#L1-L1250)
- [resource-pack.js:1-23](file://src/static/js/resource-pack.js#L1-L23)
- [nav-stack.js:1-159](file://src/static/js/nav-stack.js#L1-L159)
- [dev-console.js:1-178](file://src/static/js/dev-console.js#L1-L178)
- [image-utils.js:1-251](file://src/static/js/image-utils.js#L1-L251)
- [speech.js:1-750](file://src/static/js/speech.js#L1-L750)
- [main_manifest.json:1-37](file://src/templates/main_manifest.json#L1-L37)
- [main_sw.js:1-183](file://src/templates/main_sw.js#L1-L183)
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)
- [changelog.json:1-14](file://changelog.json#L1-L14)