# 包状态查询API

<cite>
**本文档引用的文件**
- [song-resources.js](file://src/static/js/song-resources.js)
- [resource-pack.js](file://src/static/js/resource-pack.js)
- [main.py](file://main.py)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构概览](#架构概览)
5. [详细组件分析](#详细组件分析)
6. [依赖分析](#依赖分析)
7. [性能考虑](#性能考虑)
8. [故障排除指南](#故障排除指南)
9. [结论](#结论)

## 简介

包状态查询API是诗歌应用离线资源管理系统的核心功能模块，负责检查资源包安装状态、统计书籍状态和提供分类查询功能。该API基于IndexedDB实现持久化存储，支持异步状态查询、批量操作和智能缓存机制。

## 项目结构

```mermaid
graph TB
subgraph "前端JavaScript模块"
SR[SongResources<br/>资源管理核心]
RP[CXResourcePack<br/>资源包接口]
AR[AppUpdate<br/>应用更新]
end
subgraph "存储层"
IDB[IndexedDB<br/>持久化存储]
CACHE[Manifest缓存<br/>清单缓存]
R2[R2存储<br/>CDN源]
end
subgraph "配置层"
CS[CX_SERVERS<br/>服务器配置]
CFG[config.yaml<br/>应用配置]
end
SR --> IDB
SR --> CACHE
SR --> R2
RP --> SR
CS --> SR
CFG --> CS
```

**图表来源**
- [song-resources.js:16-47](file://src/static/js/song-resources.js#L16-L47)
- [resource-pack.js:8-22](file://src/static/js/resource-pack.js#L8-L22)

**章节来源**
- [song-resources.js:16-47](file://src/static/js/song-resources.js#L16-L47)
- [resource-pack.js:8-22](file://src/static/js/resource-pack.js#L8-L22)

## 核心组件

### 状态查询核心函数

包状态查询API包含两个核心状态查询方法：

#### isPackInstalled(packId)
- **功能**：检查指定资源包是否已安装
- **参数**：packId (string) - 资源包唯一标识符
- **返回值**：Promise<boolean> - 安装状态标志
- **实现机制**：通过IndexedDB查询STORE_PACKS存储对象

#### getBookStatus(bookLetter)
- **功能**：获取指定书籍的完整状态信息
- **参数**：bookLetter (string) - 书籍字母标识符
- **返回值**：Promise<object> - 包含安装统计的状态对象
- **实现机制**：基于清单文件过滤对应书籍的所有资源包

**章节来源**
- [song-resources.js:250-270](file://src/static/js/song-resources.js#L250-L270)

### 数据存储结构

```mermaid
erDiagram
STORE_PACKS {
string packId PK
number installedAt
}
STORE_FILES {
string relPath PK
ArrayBuffer buffer
}
STORE_TEMP {
string packId PK
object checkpoint
}
MANIFEST {
array packs
string r2BaseUrl
}
```

**图表来源**
- [song-resources.js:39-41](file://src/static/js/song-resources.js#L39-L41)

**章节来源**
- [song-resources.js:39-41](file://src/static/js/song-resources.js#L39-L41)

## 架构概览

```mermaid
sequenceDiagram
participant Client as 客户端应用
participant API as 包状态查询API
participant Manifest as 清单服务
participant IDB as IndexedDB存储
participant R2 as CDN源
Client->>API : isPackInstalled(packId)
API->>IDB : 查询STORE_PACKS
IDB-->>API : 返回安装状态
API-->>Client : Promise<boolean>
Client->>API : getBookStatus(bookLetter)
API->>Manifest : 获取清单
Manifest-->>API : 返回清单数据
API->>IDB : 批量查询包状态
IDB-->>API : 返回状态数组
API->>API : 统计安装数量
API-->>Client : Promise<状态对象>
```

**图表来源**
- [song-resources.js:250-270](file://src/static/js/song-resources.js#L250-L270)

## 详细组件分析

### 状态查询实现

#### isPackInstalled() 方法分析

```mermaid
flowchart TD
Start([函数调用]) --> GetManifest["获取清单缓存"]
GetManifest --> CheckCache{"清单缓存存在?"}
CheckCache --> |是| OpenDB["打开IndexedDB连接"]
CheckCache --> |否| LoadManifest["加载清单文件"]
LoadManifest --> OpenDB
OpenDB --> QueryPack["查询STORE_PACKS中的packId"]
QueryPack --> CheckResult{"查询结果存在?"}
CheckResult --> |是| ReturnTrue["返回true"]
CheckResult --> |否| ReturnFalse["返回false"]
ReturnTrue --> End([函数结束])
ReturnFalse --> End
```

**图表来源**
- [song-resources.js:250-252](file://src/static/js/song-resources.js#L250-L252)

#### getBookStatus() 方法分析

```mermaid
flowchart TD
Start([函数调用]) --> LoadManifest["加载清单文件"]
LoadManifest --> FilterPacks["过滤指定书籍的包"]
FilterPacks --> SplitTypes["分离MP3和PDF包"]
SplitTypes --> CountMp3["统计MP3包安装状态"]
SplitTypes --> CountPdf["统计PDF包安装状态"]
CountMp3 --> WaitAll1["等待所有MP3包状态"]
CountPdf --> WaitAll2["等待所有PDF包状态"]
WaitAll1 --> CombineResults["组合统计结果"]
WaitAll2 --> CombineResults
CombineResults --> ReturnObj["返回状态对象"]
ReturnObj --> End([函数结束])
```

**图表来源**
- [song-resources.js:254-270](file://src/static/js/song-resources.js#L254-L270)

**章节来源**
- [song-resources.js:250-270](file://src/static/js/song-resources.js#L250-L270)

### 缓存机制设计

#### 清单缓存策略

```mermaid
classDiagram
class ManifestCache {
+_manifestCache : object
+getManifest() : Promise<object>
+invalidate() : void
+getCached() : object
}
class NetworkProbe {
+_networkAvail : boolean
+probeNetwork() : Promise<boolean>
+isAvailable() : boolean
}
class R2Selection {
+_r2BestCache : string
+pickFastestR2() : Promise<string>
+cacheSelection() : void
}
ManifestCache --> NetworkProbe : "依赖"
ManifestCache --> R2Selection : "依赖"
```

**图表来源**
- [song-resources.js:168-187](file://src/static/js/song-resources.js#L168-L187)
- [song-resources.js:49-63](file://src/static/js/song-resources.js#L49-L63)
- [song-resources.js:191-246](file://src/static/js/song-resources.js#L191-L246)

#### 状态缓存优化

- **清单缓存**：getManifest()结果缓存，避免重复网络请求
- **R2地址缓存**：pickFastestR2()结果缓存，减少测速开销
- **网络可用性缓存**：全局_networkAvail状态，统一网络探测结果

**章节来源**
- [song-resources.js:168-187](file://src/static/js/song-resources.js#L168-L187)
- [song-resources.js:191-246](file://src/static/js/song-resources.js#L191-L246)
- [song-resources.js:49-63](file://src/static/js/song-resources.js#L49-L63)

### 异步处理和错误处理

#### 错误处理策略

```mermaid
flowchart TD
CallAPI[调用API] --> TryOperation{尝试操作}
TryOperation --> |成功| SuccessHandler[成功处理]
TryOperation --> |失败| ErrorHandler[错误处理]
ErrorHandler --> CheckErrorType{检查错误类型}
CheckErrorType --> |网络错误| RetryStrategy[重试策略]
CheckErrorType --> |IDB错误| FallbackHandler[降级处理]
CheckErrorType --> |其他错误| ThrowError[抛出错误]
RetryStrategy --> SuccessHandler
FallbackHandler --> SuccessHandler
ThrowError --> End([结束])
SuccessHandler --> End
```

**图表来源**
- [song-resources.js:868-918](file://src/static/js/song-resources.js#L868-L918)

#### 异步操作优化

- **Promise链式调用**：避免回调地狱，提高代码可读性
- **并发控制**：使用Promise.all()并行处理多个状态查询
- **超时处理**：网络请求设置合理的超时时间
- **错误恢复**：提供降级方案和重试机制

**章节来源**
- [song-resources.js:868-918](file://src/static/js/song-resources.js#L868-L918)

### 批量操作支持

#### 批量状态查询

```mermaid
sequenceDiagram
participant Client as 客户端
participant API as 批量查询API
participant IDB as IndexedDB
participant Manifest as 清单服务
Client->>API : 批量查询状态
API->>Manifest : 获取清单
Manifest-->>API : 返回清单
API->>IDB : 并行查询多个包状态
par 并行处理
IDB-->>API : 包1状态
IDB-->>API : 包2状态
IDB-->>API : 包N状态
end
API->>API : 组合结果
API-->>Client : 返回批量状态
```

**图表来源**
- [song-resources.js:259-268](file://src/static/js/song-resources.js#L259-L268)

**章节来源**
- [song-resources.js:259-268](file://src/static/js/song-resources.js#L259-L268)

## 依赖分析

### 外部依赖关系

```mermaid
graph TB
subgraph "核心依赖"
IDB[IndexedDB API]
FETCH[Fetch API]
PROMISE[Promise API]
end
subgraph "第三方库"
FF[fflate.js<br/>ZIP解压]
JSZIP[JSZip<br/>备用解压]
end
subgraph "平台特性"
CAP[Capacitor<br/>原生功能]
PWA[Service Worker<br/>离线缓存]
end
SongResources --> IDB
SongResources --> FETCH
SongResources --> PROMISE
SongResources --> FF
SongResources --> JSZIP
SongResources --> CAP
SongResources --> PWA
```

**图表来源**
- [song-resources.js:274-283](file://src/static/js/song-resources.js#L274-L283)

### 内部模块依赖

```mermaid
graph LR
ResourcePack[CXResourcePack] --> SongResources[SongResources]
SongResources --> IDBLayer[IndexedDB层]
SongResources --> CacheLayer[缓存层]
SongResources --> NetworkLayer[网络层]
SongResources --> StorageLayer[存储层]
```

**图表来源**
- [resource-pack.js:11-20](file://src/static/js/resource-pack.js#L11-L20)

**章节来源**
- [resource-pack.js:11-20](file://src/static/js/resource-pack.js#L11-L20)

## 性能考虑

### 内存优化策略

1. **流式处理**：使用流式API处理大型ZIP文件，避免内存峰值
2. **增量写入**：分块写入IndexedDB，减少内存占用
3. **对象URL管理**：及时清理不再使用的ObjectURL，防止内存泄漏

### 网络优化

1. **R2地址测速**：并发测速选择最优CDN节点
2. **缓存策略**：多层缓存减少网络请求
3. **断点续传**：支持ZIP文件断点续传，节省带宽

### 存储优化

1. **索引优化**：为常用查询建立合适的索引
2. **数据压缩**：存储时进行适当的压缩
3. **垃圾回收**：定期清理无效数据和过期记录

## 故障排除指南

### 常见问题诊断

#### 状态查询失败

**症状**：isPackInstalled()总是返回false
**排查步骤**：
1. 检查IndexedDB连接状态
2. 验证STORE_PACKS中是否存在对应记录
3. 确认数据库版本升级是否成功

#### 清单加载失败

**症状**：getBookStatus()返回错误
**排查步骤**：
1. 检查R2地址配置
2. 验证网络连通性
3. 确认清单文件格式正确

#### 内存使用过高

**症状**：应用出现内存警告
**解决方案**：
1. 检查流式处理是否正确实现
2. 确认及时释放ObjectURL
3. 优化批量操作的并发度

**章节来源**
- [song-resources.js:2674-2747](file://src/static/js/song-resources.js#L2674-L2747)

### 调试工具

#### 状态监控

```javascript
// 检查数据库状态
function debugDBStatus() {
    console.log('STORE_PACKS记录数:', STORE_PACKS.length);
    console.log('STORE_FILES记录数:', STORE_FILES.length);
    console.log('缓存命中率:', cacheStats);
}

// 监控网络状态
function monitorNetwork() {
    console.log('R2最佳选择:', _r2BestCache);
    console.log('网络可用性:', _networkAvail);
}
```

## 结论

包状态查询API通过精心设计的架构实现了高效的资源包状态管理。其核心优势包括：

1. **高性能**：基于IndexedDB的本地存储和多层缓存机制
2. **可靠性**：完善的错误处理和降级策略
3. **可扩展性**：模块化的架构支持功能扩展
4. **用户体验**：流畅的异步处理和状态反馈

该API为诗歌应用提供了稳定可靠的离线资源管理基础，支持大规模资源包的高效查询和管理。