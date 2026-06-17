# 全局API

<cite>
**本文档引用的文件**
- [song-app.js](file://src/static/js/song-app.js)
- [theme-toggle.js](file://src/static/js/theme-toggle.js)
- [resource-pack.js](file://src/static/js/resource-pack.js)
- [song-resources.js](file://src/static/js/song-resources.js)
- [song-player.js](file://src/static/js/song-player.js)
- [app-update.js](file://src/static/js/app-update.js)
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

本文档为诗歌应用的全局API参考手册，专注于window.CX命名空间下的所有公共接口。该应用采用模块化设计，通过window.CX命名空间统一暴露核心功能，包括主题切换、资源管理、播放器控制和应用更新等功能。

应用采用IIFE（Immediately Invoked Function Expression）模式，确保全局命名空间的整洁性和模块间的松耦合。所有公共API都通过window.CX对象暴露，遵循严格的命名规范和接口设计原则。

## 项目结构

应用采用分层架构设计，主要文件组织如下：

```mermaid
graph TB
subgraph "核心模块"
A[song-app.js] --> B[主题切换]
A --> C[资源管理]
A --> D[播放器控制]
A --> E[应用更新]
end
subgraph "工具模块"
F[theme-toggle.js] --> G[CX命名空间]
F --> H[对话框管理]
F --> I[错误处理]
end
subgraph "扩展模块"
J[resource-pack.js] --> K[资源包管理]
L[song-player.js] --> M[音频播放]
N[app-update.js] --> O[应用更新]
end
G --> P[window.CX]
Q[song-resources.js] --> P
R[song-player.js] --> P
S[app-update.js] --> P
```

**图表来源**
- [song-app.js:1-50](file://src/static/js/song-app.js#L1-L50)
- [theme-toggle.js:1-50](file://src/static/js/theme-toggle.js#L1-L50)

**章节来源**
- [song-app.js:1-100](file://src/static/js/song-app.js#L1-L100)
- [theme-toggle.js:1-100](file://src/static/js/theme-toggle.js#L1-L100)

## 核心组件

### window.CX命名空间概述

window.CX是应用的核心命名空间，负责统一管理所有公共API。该命名空间采用惰性初始化模式，只有在需要时才创建相应的功能模块。

主要功能模块包括：
- **backStack**：统一对话框返回键调度器
- **openDialog**：通用弹框工厂
- **lockOverlayScroll**：弹框遮罩层防滚动穿透
- **errorLog**：错误日志收集器
- **nativeCrashLog**：原生崩溃日志收集
- **notesGuard**：笔记备份/恢复守卫

### API设计原则

1. **单一职责**：每个模块只负责特定领域的功能
2. **接口一致性**：所有公共方法遵循相同的参数和返回值模式
3. **错误处理**：统一的错误捕获和处理机制
4. **生命周期管理**：清晰的初始化和清理流程
5. **性能优化**：采用缓存和异步处理机制

**章节来源**
- [theme-toggle.js:16-55](file://src/static/js/theme-toggle.js#L16-L55)
- [theme-toggle.js:190-320](file://src/static/js/theme-toggle.js#L190-L320)

## 架构概览

应用采用模块化架构，通过window.CX命名空间实现功能解耦：

```mermaid
graph TD
subgraph "应用层"
A[song-app.js] --> B[主应用逻辑]
A --> C[PDF渲染]
A --> D[用户交互]
end
subgraph "工具层"
E[theme-toggle.js] --> F[CX命名空间]
F --> G[backStack]
F --> H[openDialog]
F --> I[lockOverlayScroll]
end
subgraph "功能层"
J[song-resources.js] --> K[资源管理]
L[song-player.js] --> M[播放器]
N[app-update.js] --> O[更新管理]
end
subgraph "外部接口"
P[window.CX] --> Q[主题切换API]
P --> R[资源管理API]
P --> S[播放器API]
P --> T[应用更新API]
end
U[resource-pack.js] --> R
V[window.SongPlayer] --> S
W[window.AppUpdate] --> T
```

**图表来源**
- [song-app.js:1052-1665](file://src/static/js/song-app.js#L1052-L1665)
- [theme-toggle.js:322-790](file://src/static/js/theme-toggle.js#L322-L790)

## 详细组件分析

### 主题切换API

#### CX.backStack - 返回键调度器

**方法签名**：
```javascript
window.CX.backStack = {
    push: function(fn) => void,
    pop: function() => void,
    size: function() => number,
    setFallback: function(fn) => void,
    skipNext: function() => void,
    abandon: function() => void
};
```

**参数说明**：
- `fn`: 关闭回调函数，接收要执行的关闭逻辑

**返回值**：
- `push/pop/size/setFallback/skipNext/abandon`: void

**使用示例**：
```javascript
// 注册对话框关闭回调
window.CX.backStack.push(function() {
    // 关闭逻辑
});

// 手动触发返回键效果
window.CX.backStack.pop();
```

**最佳实践**：
- 所有对话框必须通过push注册
- 配对使用push和pop确保历史记录正确
- 使用skipNext避免路由跳转时的误触发

#### CX.openDialog - 弹框工厂

**方法签名**：
```javascript
window.CX.openDialog = function(opts) => { mask, close } | null;
```

**参数说明**：
- `opts.id`: 对话框唯一标识符
- `opts.html`: 对话框HTML内容
- `opts.className`: 自定义CSS类名
- `opts.onClose`: 关闭回调函数
- `opts.noMaskDismiss`: 是否允许遮罩点击关闭

**返回值**：
- `{ mask, close }`: 对话框实例
- `null`: 重复打开时返回

**使用示例**：
```javascript
var dialog = window.CX.openDialog({
    id: 'myDialog',
    html: '<div>对话框内容</div>',
    onClose: function() {
        console.log('对话框已关闭');
    }
});

if (dialog) {
    // 手动关闭
    dialog.close();
}
```

#### CX.lockOverlayScroll - 防滚动穿透

**方法签名**：
```javascript
window.CX.lockOverlayScroll = function(overlay, onTapOverlay) => function;
```

**参数说明**：
- `overlay`: 要绑定的遮罩元素
- `onTapOverlay`: 遮罩点击回调函数

**返回值**：
- `cleanup`: 清理函数，用于移除事件监听

**使用示例**：
```javascript
var overlay = document.getElementById('myOverlay');
var cleanup = window.CX.lockOverlayScroll(overlay, function() {
    console.log('遮罩被点击');
});

// 清理事件监听
// cleanup();
```

**章节来源**
- [theme-toggle.js:190-320](file://src/static/js/theme-toggle.js#L190-L320)

### 资源管理API

#### SongResources - 资源管理核心

**方法签名**：
```javascript
window.SongResources = {
    getManifest: function() => Promise<object>,
    getBookStatus: function(bookLetter) => Promise<object>,
    isPackInstalled: function(packId) => Promise<boolean>,
    downloadPack: function(pack, onProgress) => Promise<void>,
    deletePack: function(packId) => Promise<void>,
    resolveAudio: function(relPath) => Promise<string|null>,
    resolvePdf: function(relPath) => Promise<string|null>,
    revokeUrl: function(url) => void,
    showDialog: function() => void,
    promptDownload: function(bookLetter) => void,
    exportBackup: function() => Promise<void>,
    importBackup: function() => Promise<void>,
    getDynamicCats: function() => Promise<Array>,
    resolveSongData: function(catName) => Promise<Array|object>
};
```

**参数说明**：
- `bookLetter`: 分类字母标识符（如'd', 'b', 'x'等）
- `pack`: 资源包对象，包含文件名和ID等信息
- `relPath`: 相对路径
- `onProgress`: 进度回调函数

**返回值**：
- Promise包装的各种数据类型

**使用示例**：
```javascript
// 获取资源清单
window.SongResources.getManifest().then(function(manifest) {
    console.log('资源清单:', manifest);
});

// 下载资源包
window.SongResources.downloadPack({
    id: 'd001',
    file: 'd001.zip'
}, function(progress) {
    console.log('下载进度:', progress);
});

// 检查PDF资源
window.SongResources.resolvePdf('../resource/大本/0/001.pdf')
    .then(function(localUrl) {
        if (localUrl) {
            console.log('PDF资源可用:', localUrl);
        }
    });
```

**最佳实践**：
- 使用resolveAudio和resolvePdf检查资源可用性
- 监听下载进度回调
- 处理资源不存在的情况
- 使用getDynamicCats动态获取分类

**章节来源**
- [song-resources.js:1-150](file://src/static/js/song-resources.js#L1-L150)
- [song-resources.js:294-435](file://src/static/js/song-resources.js#L294-L435)

### 播放器API

#### SongPlayer - 音频播放控制

**方法签名**：
```javascript
window.SongPlayer = {
    load: function(song, autoPlay, onNavigate, catSongList) => void,
    updateSong: function(song, catSongList, autoPlay) => void,
    togglePlay: function() => void,
    toggleMode: function() => void,
    initControls: function() => void,
    isActive: function() => boolean,
    registerCat: function(name, letter) => void,
    _navigateTo: function(song, autoPlay) => void
};
```

**参数说明**：
- `song`: 歌曲对象，包含路径、标签、标题等信息
- `autoPlay`: 是否自动播放布尔值
- `onNavigate`: 导航回调函数
- `catSongList`: 当前分类歌曲列表
- `name`: 分类名称
- `letter`: 分类字母标识

**返回值**：
- void（除isActive返回boolean）

**使用示例**：
```javascript
// 加载歌曲
window.SongPlayer.load({
    path: '../resource/大本/0/001.pdf',
    label: 'D001 诗歌标题',
    title: '诗歌标题',
    author: '作者'
}, true, function(delta) {
    // 导航回调
}, songList);

// 切歌
window.SongPlayer.updateSong(nextSong, songList, true);

// 播放/暂停
window.SongPlayer.togglePlay();

// 切换播放模式
window.SongPlayer.toggleMode();
```

**播放模式**：
- `once`: 单次播放
- `seq`: 顺序播放
- `loop`: 单曲循环
- `random`: 随机播放

**最佳实践**：
- 在buildViewer后调用initControls初始化按钮事件
- 使用registerCat注册自定义分类
- 监听播放状态变化
- 处理音频加载失败的情况

**章节来源**
- [song-player.js:245-322](file://src/static/js/song-player.js#L245-L322)
- [song-player.js:404-413](file://src/static/js/song-player.js#L404-L413)

### 应用更新API

#### AppUpdate - 应用更新管理

**方法签名**：
```javascript
window.AppUpdate = {
    showCloudflareUpdateDialog: function() => void,
    showGitHubUpdateDialog: function() => void,
    showPwaUpdateDialog: function(options) => void,
    downloadApkWithUI: function(url) => void,
    getCurrentVersion: function() => Promise<string>,
    silentCheckUpdate: function() => void,
    init: function() => void
};
```

**参数说明**：
- `options`: 配置选项对象
  - `root`: 应用根路径
  - `statusEl`: 状态元素引用

**返回值**：
- Promise包装的版本信息

**使用示例**：
```javascript
// 检查Cloudflare更新
window.AppUpdate.showCloudflareUpdateDialog();

// 检查GitHub更新
window.AppUpdate.showGitHubUpdateDialog();

// PWA更新检查
window.AppUpdate.showPwaUpdateDialog({
    root: './',
    statusEl: document.getElementById('updateStatus')
});

// 下载APK
window.AppUpdate.downloadApkWithUI('https://example.com/app.apk');
```

**更新类型**：
- **Cloudflare更新**: 适用于Capacitor APK环境
- **GitHub更新**: 适用于GitHub发布版本
- **PWA更新**: 适用于PWA Standalone模式

**最佳实践**：
- 自动检查更新（可配置）
- 显示详细的更新进度
- 处理网络异常情况
- 提供重新下载选项

**章节来源**
- [app-update.js:873-961](file://src/static/js/app-update.js#L873-L961)
- [app-update.js:1036-1117](file://src/static/js/app-update.js#L1036-L1117)

### 资源包管理API

#### CXResourcePack - 资源包快捷访问

**方法签名**：
```javascript
window.CXResourcePack = {
    showCachedDialog: function() => void,
    showPacksDialog: function() => void
};
```

**参数说明**：
- 无参数

**返回值**：
- void

**使用示例**：
```javascript
// 打开资源管理对话框
window.CXResourcePack.showCachedDialog();

// 打开资源包对话框
window.CXResourcePack.showPacksDialog();
```

**最佳实践**：
- 通过资源包管理器统一访问资源
- 处理资源下载和缓存
- 提供用户友好的界面

**章节来源**
- [resource-pack.js:17-20](file://src/static/js/resource-pack.js#L17-L20)

## 依赖关系分析

应用采用松耦合设计，各模块间通过window.CX命名空间进行通信：

```mermaid
graph LR
subgraph "模块依赖关系"
A[song-app.js] --> B[theme-toggle.js]
A --> C[song-resources.js]
A --> D[song-player.js]
E[theme-toggle.js] --> F[window.CX命名空间]
G[resource-pack.js] --> C
H[app-update.js] --> I[Capacitor插件]
F --> J[backStack]
F --> K[openDialog]
F --> L[lockOverlayScroll]
end
subgraph "外部依赖"
I --> M[Filesystem]
I --> N[ApkInstaller]
I --> O[CapacitorHttp]
end
subgraph "数据存储"
P[IndexedDB] --> C
Q[localStorage] --> E
R[cacheStorage] --> H
end
```

**图表来源**
- [song-app.js:211-274](file://src/static/js/song-app.js#L211-L274)
- [theme-toggle.js:58-132](file://src/static/js/theme-toggle.js#L58-L132)

**依赖特点**：
- **单向依赖**：模块间保持清晰的依赖方向
- **接口抽象**：通过window.CX统一接口
- **异步处理**：大量使用Promise处理异步操作
- **错误隔离**：各模块独立处理自己的错误

**章节来源**
- [song-app.js:314-332](file://src/static/js/song-app.js#L314-L332)
- [song-resources.js:69-90](file://src/static/js/song-resources.js#L69-L90)

## 性能考虑

### 缓存策略

应用实现了多层次的缓存机制：

1. **PDF文档缓存**：`_pdfDocCache` - 缓存已加载的PDF文档
2. **页面缓存**：`_pdfPageCache` - 预渲染的首屏canvas
3. **资源包缓存**：IndexedDB存储离线资源
4. **网络缓存**：浏览器缓存和CDN缓存

### 异步处理

- **流式下载**：支持大文件的流式下载和断点续传
- **并发控制**：限制同时进行的下载任务数量
- **进度监控**：实时显示下载进度和速度

### 内存管理

- **LRU缓存**：PDF文档缓存采用LRU算法
- **垃圾回收**：及时释放不再使用的资源
- **分块写入**：避免大文件导致的内存溢出

## 故障排除指南

### 常见问题及解决方案

#### 资源加载失败

**问题描述**：PDF或音频资源无法加载

**解决步骤**：
1. 检查网络连接状态
2. 验证资源路径正确性
3. 确认资源包已正确下载
4. 查看错误日志

**代码示例**：
```javascript
// 检查资源可用性
window.SongResources.resolvePdf(song.path)
    .then(function(localUrl) {
        if (!localUrl) {
            // 资源不存在，显示下载提示
            window.SongResources.promptDownload('d', 'pdf');
        }
    })
    .catch(function(error) {
        console.error('资源检查失败:', error);
    });
```

#### 播放器问题

**问题描述**：音频播放异常

**解决步骤**：
1. 检查MP3文件是否存在
2. 验证音频格式兼容性
3. 确认播放权限
4. 查看浏览器控制台错误

**代码示例**：
```javascript
// 检查音频资源
window.SongResources.resolveAudio(mp3Path)
    .then(function(localUrl) {
        if (!localUrl) {
            // 显示下载提示
            window.SongResources.promptDownload('d', 'mp3');
        }
    });
```

#### 更新失败

**问题描述**：应用更新下载失败

**解决步骤**：
1. 检查存储空间
2. 验证下载链接有效性
3. 确认网络连接稳定
4. 尝试重新下载

**代码示例**：
```javascript
// 处理下载错误
window.AppUpdate.downloadApkWithUI(url)
    .catch(function(error) {
        if (confirm('下载失败，是否在浏览器中打开链接？')) {
            window.open(url, '_blank');
        }
    });
```

**章节来源**
- [song-app.js:624-647](file://src/static/js/song-app.js#L624-L647)
- [song-player.js:161-164](file://src/static/js/song-player.js#L161-L164)
- [app-update.js:643-648](file://src/static/js/app-update.js#L643-L648)

## 结论

本文档详细介绍了诗歌应用的全局API体系，涵盖了window.CX命名空间下的所有公共接口。通过模块化设计和清晰的接口定义，应用实现了高度的可维护性和扩展性。

关键特性包括：
- **统一的命名空间**：通过window.CX集中管理所有公共API
- **模块化架构**：各功能模块职责明确，耦合度低
- **完善的错误处理**：统一的错误捕获和处理机制
- **性能优化**：多层次缓存和异步处理策略
- **用户体验**：友好的界面和流畅的操作体验

建议开发者在使用这些API时遵循最佳实践，注意错误处理和性能优化，确保应用的稳定运行和良好用户体验。