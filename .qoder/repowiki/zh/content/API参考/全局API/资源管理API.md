# 资源管理API

<cite>
**本文档引用的文件**
- [song-resources.js](file://src/static/js/song-resources.js)
- [resource-pack.js](file://src/static/js/resource-pack.js)
- [song-app.js](file://src/static/js/song-app.js)
- [sw.js](file://src/static/sw.js)
- [index.html](file://src/static/index.html)
- [pack-resources.js](file://tools/pack-resources.js)
- [main_manifest.json](file://src/templates/main_manifest.json)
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
10. [附录](#附录)

## 简介

资源管理API是诗歌应用的核心功能模块，负责管理离线资源的下载、缓存、存储和访问。该API通过window.SongResources命名空间暴露，提供了完整的资源生命周期管理能力。

该系统采用混合存储策略，结合IndexedDB持久化存储、Service Worker缓存和PWA离线功能，为用户提供可靠的离线体验。系统支持多种资源类型（MP3音频、PDF文档、综合包），并具备智能断点续传、进度监控、缓存清理等高级功能。

## 项目结构

项目采用模块化架构，资源管理功能主要分布在以下文件中：

```mermaid
graph TB
subgraph "前端核心"
A[index.html] --> B[song-app.js]
B --> C[song-resources.js]
C --> D[resource-pack.js]
end
subgraph "缓存层"
E[sw.js] --> F[Service Worker]
G[main_manifest.json] --> H[PWA配置]
end
subgraph "构建工具"
I[pack-resources.js] --> J[资源打包]
K[tools/] --> L[打包脚本]
end
C --> M[IndexedDB]
F --> N[缓存存储]
O[CDN/R2] --> C
```

**图表来源**
- [index.html:370-373](file://src/static/index.html#L370-L373)
- [song-resources.js:1-50](file://src/static/js/song-resources.js#L1-L50)
- [sw.js:1-22](file://src/static/sw.js#L1-L22)

**章节来源**
- [index.html:1-800](file://src/static/index.html#L1-L800)
- [song-resources.js:1-200](file://src/static/js/song-resources.js#L1-L200)

## 核心组件

### window.SongResources 命名空间

资源管理API通过window.SongResources暴露以下核心方法：

#### 资源状态查询
- `getManifest()` - 获取资源清单
- `getBookStatus(bookLetter)` - 查询书籍状态
- `isPackInstalled(packId)` - 检查包是否已安装

#### 资源下载管理
- `downloadPack(pack, onProgress, opts)` - 下载资源包
- `deletePack(packId)` - 删除资源包
- `promptDownload(bookLetter, type)` - 弹出下载提示

#### 资源解析与访问
- `resolveAudio(relPath)` - 解析音频资源
- `resolvePdf(relPath)` - 解析PDF资源
- `revokeUrl(url)` - 释放URL

#### 用户界面交互
- `showDialog()` - 显示资源管理对话框
- `getDynamicCats()` - 获取动态分类
- `resolveSongData(catName)` - 解析歌曲数据

**章节来源**
- [song-resources.js:1-15](file://src/static/js/song-resources.js#L1-L15)
- [song-resources.js:250-270](file://src/static/js/song-resources.js#L250-L270)
- [song-resources.js:920-963](file://src/static/js/song-resources.js#L920-L963)

## 架构概览

资源管理系统采用分层架构设计，确保高可用性和可扩展性：

```mermaid
graph TB
subgraph "应用层"
A[歌曲应用] --> B[资源管理API]
B --> C[对话框界面]
end
subgraph "业务逻辑层"
D[清单管理] --> E[下载引擎]
E --> F[断点续传]
G[缓存管理] --> H[存储策略]
end
subgraph "数据存储层"
I[IndexedDB] --> J[文件存储]
I --> K[包状态]
I --> L[临时数据]
end
subgraph "网络层"
M[R2 CDN] --> N[快速选择]
N --> O[范围下载]
O --> P[流式传输]
end
B --> I
E --> M
G --> I
```

**图表来源**
- [song-resources.js:65-90](file://src/static/js/song-resources.js#L65-L90)
- [song-resources.js:190-246](file://src/static/js/song-resources.js#L190-L246)
- [song-resources.js:294-435](file://src/static/js/song-resources.js#L294-L435)

## 详细组件分析

### IndexedDB 存储架构

系统使用IndexedDB作为主要存储后端，采用多对象存储模式：

```mermaid
erDiagram
SONG_RESOURCES {
string DB_NAME
number DB_VERSION
string STORE_FILES
string STORE_PACKS
string STORE_TEMP
}
FILES {
string key
ArrayBuffer value
}
PACKS {
string packId
number installedAt
}
TEMP {
string packId
object received
ArrayBuffer buf
}
SONG_RESOURCES ||--o{ FILES : stores
SONG_RESOURCES ||--o{ PACKS : tracks
SONG_RESOURCES ||--o{ TEMP : checkpoints
```

**图表来源**
- [song-resources.js:37-41](file://src/static/js/song-resources.js#L37-L41)
- [song-resources.js:69-90](file://src/static/js/song-resources.js#L69-L90)

#### 存储策略特点
- **持久化存储**：请求持久化权限以提高可靠性
- **版本管理**：数据库版本2确保向后兼容
- **事务处理**：批量写入提升性能
- **前缀删除**：支持按前缀批量清理

**章节来源**
- [song-resources.js:19-25](file://src/static/js/song-resources.js#L19-L25)
- [song-resources.js:134-146](file://src/static/js/song-resources.js#L134-L146)
- [song-resources.js:148-164](file://src/static/js/song-resources.js#L148-L164)

### 资源下载引擎

下载引擎支持两种下载模式：Range断点续传和流式下载：

```mermaid
sequenceDiagram
participant App as 应用
participant SR as SongResources
participant RD as Range下载
participant FD as 流式下载
participant IDB as IndexedDB
App->>SR : downloadPack(pack, onProgress)
SR->>RD : 尝试Range下载
RD->>RD : 获取中央目录
RD->>RD : 计算缺失文件
RD->>RD : 发送Range请求
RD->>IDB : 写入文件数据
RD-->>SR : 下载完成
alt Range失败
SR->>FD : 降级到流式下载
FD->>FD : 创建Unzip实例
FD->>FD : 流式解压
FD->>IDB : 边下边写
FD-->>SR : 下载完成
end
SR-->>App : 回调完成
```

**图表来源**
- [song-resources.js:594-604](file://src/static/js/song-resources.js#L594-L604)
- [song-resources.js:605-857](file://src/static/js/song-resources.js#L605-L857)
- [song-resources.js:294-435](file://src/static/js/song-resources.js#L294-L435)

#### 断点续传机制

系统实现智能断点续传，支持多种恢复场景：

```mermaid
flowchart TD
Start([开始下载]) --> CheckPartial["检查断点数据"]
CheckPartial --> HasPartial{"有断点数据?"}
HasPartial --> |是| LoadPartial["加载断点记录"]
HasPartial --> |否| NewDownload["全新下载"]
LoadPartial --> CheckVersion{"断点版本"}
CheckVersion --> |v3| UseCD["使用CD记录"]
CheckVersion --> |v2| ParseCD["解析CD记录"]
CheckVersion --> |无| NewDownload
UseCD --> CalcMissing["计算缺失文件"]
ParseCD --> CalcMissing
NewDownload --> CalcMissing
CalcMissing --> Download["开始下载"]
Download --> WriteFiles["写入文件"]
WriteFiles --> SaveCheckpoint["保存断点"]
SaveCheckpoint --> CheckComplete{"下载完成?"}
CheckComplete --> |否| CalcMissing
CheckComplete --> |是| Complete["完成"]
```

**图表来源**
- [song-resources.js:868-918](file://src/static/js/song-resources.js#L868-L918)
- [song-resources.js:115-132](file://src/static/js/song-resources.js#L115-L132)

**章节来源**
- [song-resources.js:437-592](file://src/static/js/song-resources.js#L437-L592)
- [song-resources.js:868-918](file://src/static/js/song-resources.js#L868-L918)

### 资源包组织结构

系统支持多种资源包类型，每种类型都有特定的组织结构：

#### MP3资源包
- **路径格式**：`resource/MP3/{letter}/`
- **文件组织**：按序号分目录存储
- **大小限制**：每个包不超过25MB

#### PDF资源包
- **蓝版PDF**：`resource/{bookName}/`
- **白版PDF**：`resource/white/split/`
- **合集包**：`resource/{bookName}/` + `resource/MP3/{letter}/`

#### 综合包
- **命名规则**：以拼音命名的独立包
- **内容组成**：包含MP3和PDF文件
- **元数据**：通过load-*.txt文件定义

**章节来源**
- [pack-resources.js:106-133](file://tools/pack-resources.js#L106-L133)
- [pack-resources.js:149-211](file://tools/pack-resources.js#L149-L211)
- [pack-resources.js:226-322](file://tools/pack-resources.js#L226-L322)

### 缓存管理策略

系统采用多层次缓存策略确保最佳性能：

```mermaid
graph TB
subgraph "缓存层次"
A[内存缓存] --> B[IndexedDB缓存]
B --> C[Service Worker缓存]
C --> D[浏览器缓存]
end
subgraph "缓存策略"
E[对象URL缓存] --> F[文件内容缓存]
G[清单缓存] --> H[网络可达性缓存]
I[断点缓存] --> J[包状态缓存]
end
A --> E
B --> F
C --> G
D --> H
```

**图表来源**
- [song-resources.js:1082-1114](file://src/static/js/song-resources.js#L1082-L1114)
- [song-resources.js:168-187](file://src/static/js/song-resources.js#L168-L187)

#### 缓存失效处理

系统实现了智能的缓存失效检测和处理机制：

```mermaid
flowchart TD
Request[资源请求] --> CheckCache["检查缓存"]
CheckCache --> CacheHit{"缓存命中?"}
CacheHit --> |是| ReturnCache["返回缓存"]
CacheHit --> |否| CheckEviction["检查驱逐"]
CheckEviction --> Evicted{"被系统驱逐?"}
Evicted --> |是| ClearRecord["清除包记录"]
Evicted --> |否| RemoteFallback["远程回退"]
ClearRecord --> RebuildURL["重建URL"]
RemoteFallback --> ReturnRemote["返回远程资源"]
RebuildURL --> ReturnCache
ReturnRemote --> ReturnCache
```

**图表来源**
- [song-resources.js:1116-1149](file://src/static/js/song-resources.js#L1116-L1149)

**章节来源**
- [song-resources.js:1076-1158](file://src/static/js/song-resources.js#L1076-L1158)
- [song-resources.js:1116-1149](file://src/static/js/song-resources.js#L1116-L1149)

## 依赖关系分析

### 外部依赖

系统依赖以下关键外部组件：

```mermaid
graph LR
subgraph "核心依赖"
A[fflate] --> B[ZIP解压]
C[localforage] --> D[异步存储]
E[jszip] --> F[ZIP处理]
end
subgraph "PWA相关"
G[Service Worker] --> H[缓存管理]
I[Manifest] --> J[PWA配置]
K[Cordova/ Capacitor] --> L[原生功能]
end
subgraph "CDN服务"
M[Cloudflare R2] --> N[对象存储]
O[Cloudflare Workers] --> P[边缘计算]
end
A --> Q[资源下载]
G --> R[离线缓存]
M --> S[资源分发]
```

**图表来源**
- [index.html:27-27](file://src/static/index.html#L27-L27)
- [sw.js:17-21](file://src/static/sw.js#L17-L21)
- [package.json:24-25](file://package.json#L24-L25)

### 内部模块依赖

```mermaid
graph TB
subgraph "资源管理模块"
A[song-resources.js] --> B[resource-pack.js]
A --> C[song-app.js]
end
subgraph "工具模块"
D[pack-resources.js] --> E[构建脚本]
F[scan-songs.js] --> G[数据扫描]
H[merge-hymn-info.js] --> I[信息合并]
end
subgraph "配置模块"
J[main_manifest.json] --> K[PWA配置]
L[capacitor.config.json] --> M[原生配置]
N[config.yaml] --> O[部署配置]
end
A --> D
C --> F
B --> H
```

**图表来源**
- [song-resources.js:1-7](file://src/static/js/song-resources.js#L1-L7)
- [resource-pack.js:1-7](file://src/static/js/resource-pack.js#L1-L7)
- [pack-resources.js:1-12](file://tools/pack-resources.js#L1-L12)

**章节来源**
- [package.json:16-36](file://package.json#L16-L36)
- [index.html:370-373](file://src/static/index.html#L370-L373)

## 性能考虑

### 内存优化策略

系统采用了多项内存优化技术：

1. **流式处理**：下载过程中采用流式解压，避免内存峰值
2. **分块写入**：批量文件写入减少事务开销
3. **渐进式加载**：支持断点续传避免重复下载
4. **智能缓存**：对象URL缓存避免重复创建

### 网络优化

```mermaid
flowchart TD
Start([网络请求]) --> SpeedTest["R2服务器测速"]
SpeedTest --> Fastest["选择最快服务器"]
Fastest --> RangeCheck["检查Range支持"]
RangeCheck --> |支持| RangeDownload["Range下载"]
RangeCheck --> |不支持| StreamDownload["流式下载"]
RangeDownload --> MemoryOpt["内存优化"]
StreamDownload --> MemoryOpt
MemoryOpt --> Progress["进度反馈"]
```

**图表来源**
- [song-resources.js:190-246](file://src/static/js/song-resources.js#L190-L246)
- [song-resources.js:446-511](file://src/static/js/song-resources.js#L446-L511)

### 存储优化

- **压缩存储**：MP3和PDF文件已压缩，避免二次压缩
- **增量更新**：支持部分文件更新
- **智能清理**：按前缀批量删除避免碎片化

## 故障排除指南

### 常见问题诊断

#### 下载失败处理

```mermaid
flowchart TD
Error[下载错误] --> CheckNetwork["检查网络连接"]
CheckNetwork --> NetworkOK{"网络正常?"}
NetworkOK --> |否| RetryLater["稍后重试"]
NetworkOK --> |是| CheckServer["检查服务器"]
CheckServer --> ServerOK{"服务器正常?"}
ServerOK --> |否| SwitchServer["切换服务器"]
ServerOK --> |是| CheckAuth["检查认证"]
CheckAuth --> AuthOK{"认证通过?"}
AuthOK --> |否| Reauth["重新认证"]
AuthOK --> |是| RetryDownload["重试下载"]
SwitchServer --> RetryDownload
Reauth --> RetryDownload
RetryDownload --> Success["下载成功"]
```

#### 缓存问题解决

1. **缓存失效**：系统自动检测并清除失效的包记录
2. **存储空间不足**：提供缓存清理功能
3. **数据损坏**：支持断点续传恢复

**章节来源**
- [song-resources.js:2023-2046](file://src/static/js/song-resources.js#L2023-L2046)
- [song-resources.js:1116-1149](file://src/static/js/song-resources.js#L1116-L1149)

### 错误处理机制

系统实现了完善的错误处理和恢复机制：

- **自动重试**：网络错误自动重试最多2次
- **断点续传**：支持从上次中断处继续下载
- **进度回滚**：下载失败时自动回滚到上一个稳定状态
- **用户通知**：通过对话框提供清晰的错误信息

**章节来源**
- [song-resources.js:868-918](file://src/static/js/song-resources.js#L868-L918)
- [song-resources.js:2023-2046](file://src/static/js/song-resources.js#L2023-L2046)

## 结论

资源管理API为诗歌应用提供了完整的离线资源管理解决方案。通过精心设计的架构和优化策略，系统能够在各种网络环境下提供可靠的离线体验。

### 主要优势

1. **高可靠性**：多重缓存策略和断点续传确保下载成功率
2. **高性能**：流式处理和智能缓存优化内存使用
3. **易扩展**：模块化设计支持新资源类型的添加
4. **用户体验**：直观的界面和实时进度反馈

### 技术特色

- **智能断点续传**：支持多种断点格式和恢复策略
- **多层缓存**：结合内存、磁盘和网络缓存
- **PWA集成**：完整的离线支持和更新机制
- **CDN优化**：智能服务器选择和负载均衡

该系统为移动应用的离线资源管理提供了优秀的参考实现，具有良好的可维护性和扩展性。

## 附录

### API使用示例

#### 基本使用模式

```javascript
// 显示资源管理对话框
if (window.SongResources && window.SongResources.showDialog) {
    window.SongResources.showDialog();
}

// 下载资源包
function downloadSongPack(packId, onProgress) {
    const pack = {
        id: packId,
        type: 'mp3',
        bookLetter: 'd'
    };
    
    window.SongResources.downloadPack(pack, onProgress)
        .then(() => console.log('下载完成'))
        .catch(error => console.error('下载失败:', error));
}

// 检查资源状态
function checkResourceStatus() {
    window.SongResources.getBookStatus('d')
        .then(status => {
            console.log('大本状态:', status);
        });
}
```

#### 高级功能集成

```javascript
// 处理下载进度
function handleDownloadProgress(ratio, speed, stage) {
    const progress = Math.round(ratio * 100);
    const status = {
        download: '下载中',
        unzip: '解压中',
        write: '写入中',
        done: '完成'
    };
    
    console.log(`${status[stage] || '未知'}: ${progress}% (${speed} KB/s)`);
}

// 错误处理最佳实践
function safeDownload(pack, onProgress) {
    return window.SongResources.downloadPack(pack, onProgress)
        .catch(error => {
            if (error.aborted) {
                console.log('用户取消下载');
            } else if (error.message.includes('HTTP')) {
                console.log('网络错误，请检查连接');
            } else {
                console.log('其他错误:', error.message);
            }
            throw error;
        });
}
```

### 配置选项

#### 服务器配置

```javascript
// 在index.html中配置服务器
window.CX_SERVERS = {
    r2: [
        'https://pub-xxx.r2.dev',
        'https://mirror.example.com'
    ],
    resourcePages: [
        'https://cdn.example.com'
    ]
};
```

#### 缓存配置

```javascript
// PWA缓存配置
window.CX.pwaCache.install('install', (ratio, done, total) => {
    console.log(`缓存进度: ${Math.round(ratio * 100)}%`);
});
```

**章节来源**
- [index.html:370-373](file://src/static/index.html#L370-L373)
- [song-app.js:629-647](file://src/static/js/song-app.js#L629-L647)
- [song-resources.js:1706-1888](file://src/static/js/song-resources.js#L1706-L1888)