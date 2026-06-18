# 离线存储API

<cite>
**本文档引用的文件**
- [song-resources.js](file://src/static/js/song-resources.js)
- [song-app.js](file://src/static/js/song-app.js)
- [sw.js](file://src/static/sw.js)
- [main_sw.js](src/templates/main_sw.js)
- [package.json](package.json)
- [capacitor.config.json](capacitor.config.json)
- [scan-songs.js](tools/scan-songs.js)
- [pack-resources.js](tools/pack-resources.js)
</cite>

## 更新摘要
**变更内容**
- 新增知识卡导出索引文件功能的详细说明
- 扩展离线存储API能力，支持更丰富的离线内容类型
- 增强备份和恢复功能，支持综合包和知识卡内容
- 更新数据库操作API，支持多类型资源管理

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

本文档详细介绍了诗歌应用的离线存储管理系统，重点涵盖IndexedDB数据库的使用、文件存储和检索机制。该系统提供了完整的离线资源管理功能，包括音频文件、PDF乐谱的下载、存储和访问。

**更新** 系统现已扩展支持知识卡导出索引文件功能，增强了离线存储API的能力，支持更丰富的离线内容类型，包括综合包和个人收集的内容。

系统采用IndexedDB作为主要的离线存储解决方案，结合Service Worker缓存策略，实现了高效的数据持久化和快速的资源访问。核心功能包括：

- IndexedDB数据库操作API（idbGet、idbPut、idbPutFiles）
- 断点续传下载机制
- ZIP文件流式解压和存储
- 资源完整性验证和清理
- 备份和恢复功能
- 知识卡导出索引文件功能

## 项目结构

离线存储系统主要分布在以下文件中：

```mermaid
graph TB
subgraph "前端JavaScript模块"
SR[song-resources.js<br/>离线存储核心]
SA[song-app.js<br/>应用集成]
SW[sw.js<br/>基础Service Worker]
MSW[main_sw.js<br/>主应用Service Worker]
END
subgraph "配置文件"
PJ[package.json<br/>依赖管理]
CC[capacitor.config.json<br/>Capacitor配置]
END
subgraph "存储结构"
IDB[IndexedDB数据库<br/>sg-resources v2]
FILES[FILES对象存储<br/>文件数据]
PACKS[PACKS对象存储<br/>包元数据]
TEMP[TEMP对象存储<br/>临时数据]
END
subgraph "工具模块"
SCAN[scan-songs.js<br/>索引生成]
PACK[pack-resources.js<br/>资源打包]
END
SR --> IDB
SA --> SR
SW --> SR
MSW --> SR
IDB --> FILES
IDB --> PACKS
IDB --> TEMP
SCAN --> SA
PACK --> SR
```

**图表来源**
- [song-resources.js:1-50](file://src/static/js/song-resources.js#L1-L50)
- [song-app.js:1770-1820](file://src/static/js/song-app.js#L1770-L1820)

**章节来源**
- [song-resources.js:1-100](file://src/static/js/song-resources.js#L1-L100)
- [package.json:1-37](file://package.json#L1-L37)

## 核心组件

### IndexedDB数据库配置

系统使用IndexedDB作为主要的离线存储，配置如下：

- **数据库名称**: `sg-resources`
- **数据库版本**: `2`
- **对象存储**:
  - `files`: 存储实际的文件数据（ArrayBuffer）
  - `packs`: 存储包的元数据和安装状态
  - `download-temp`: 存储下载过程中的临时数据

### 主要API函数

#### 数据库连接管理

```mermaid
flowchart TD
Start([函数调用]) --> CheckDB{"数据库连接<br/>是否存在"}
CheckDB --> |是| UseExisting[使用现有连接]
CheckDB --> |否| CreateNew[创建新连接]
CreateNew --> OpenDB[打开IndexedDB]
OpenDB --> UpgradeNeeded{"需要升级？"}
UpgradeNeeded --> |是| CreateStores[创建对象存储]
UpgradeNeeded --> |否| Success[连接成功]
CreateStores --> Success
UseExisting --> Success
Success --> End([返回Promise])
```

**图表来源**
- [song-resources.js:69-90](file://src/static/js/song-resources.js#L69-L90)

#### 基础数据库操作

系统提供了三个核心的数据库操作函数：

1. **idbGet()**: 从指定对象存储中获取数据
2. **idbPut()**: 向指定对象存储写入数据  
3. **idbPutFiles()**: 批量写入多个文件

**章节来源**
- [song-resources.js:92-146](file://src/static/js/song-resources.js#L92-L146)

## 架构概览

离线存储系统采用分层架构设计，确保了良好的可维护性和扩展性：

```mermaid
graph TB
subgraph "应用层"
UI[用户界面]
APP[应用逻辑]
KC[知识卡导出]
END
subgraph "存储管理层"
RES[资源管理器]
DB[数据库接口]
CACHE[缓存管理]
BACKUP[备份恢复]
END
subgraph "底层存储"
IDB[IndexedDB]
FS[文件系统]
SW[Service Worker缓存]
END
UI --> APP
APP --> RES
RES --> DB
RES --> CACHE
RES --> BACKUP
DB --> IDB
CACHE --> SW
BACKUP --> FS
KC --> BACKUP
```

**图表来源**
- [song-resources.js:2758-2776](file://src/static/js/song-resources.js#L2758-L2776)

系统的核心优势在于其模块化的设计，每个组件都有明确的职责分工：

- **资源管理器**: 负责资源的下载、存储和检索
- **数据库接口**: 提供统一的IndexedDB访问接口
- **缓存管理**: 管理Service Worker缓存和内存缓存
- **备份恢复**: 支持知识卡导出和索引文件管理
- **存储适配层**: 支持多种存储后端（IndexedDB、文件系统）

## 详细组件分析

### 数据库操作API详解

#### idbGet() - 数据获取

idbGet()函数提供了安全的数据库读取操作：

```mermaid
sequenceDiagram
participant Caller as 调用者
participant DB as 数据库
participant TX as 事务
participant Store as 对象存储
Caller->>DB : idbGet(store, key)
DB->>DB : openDb()
DB->>TX : 创建只读事务
TX->>Store : 获取对象存储
Store->>Store : 执行get(key)
Store-->>TX : 返回结果
TX-->>DB : 事务完成
DB-->>Caller : Promise结果
```

**图表来源**
- [song-resources.js:92-101](file://src/static/js/song-resources.js#L92-L101)

#### idbPut() - 数据写入

idbPut()函数负责数据的原子性写入：

```mermaid
flowchart TD
Start([调用idbPut]) --> OpenDB[打开数据库连接]
OpenDB --> CreateTX[创建读写事务]
CreateTX --> GetStore[获取对象存储]
GetStore --> PutData[执行put操作]
PutData --> CheckError{"检查错误"}
CheckError --> |有错误| Reject[拒绝Promise]
CheckError --> |无错误| Resolve[解决Promise]
Resolve --> Complete([完成])
Reject --> Complete
```

**图表来源**
- [song-resources.js:103-112](file://src/static/js/song-resources.js#L103-L112)

#### idbPutFiles() - 批量写入

批量写入功能通过单个事务处理多个文件，提高了性能：

**章节来源**
- [song-resources.js:134-146](file://src/static/js/song-resources.js#L134-L146)

### 下载和存储流程

系统实现了完整的下载、解压和存储流程：

```mermaid
sequenceDiagram
participant User as 用户
participant App as 应用
participant Net as 网络
participant Unzip as 解压器
participant DB as 数据库
User->>App : 请求下载资源包
App->>Net : 下载ZIP文件
Net-->>App : 返回ZIP数据流
App->>Unzip : 初始化解压器
Unzip->>Unzip : 注册解压处理器
loop 流式处理每个文件
App->>Unzip : 处理下一个文件
Unzip->>Unzip : 解压文件数据
Unzip->>DB : 写入文件到IndexedDB
DB-->>Unzip : 写入完成
end
Unzip-->>App : 所有文件处理完成
App->>DB : 写入包元数据
DB-->>App : 元数据写入完成
App-->>User : 下载完成
```

**图表来源**
- [song-resources.js:294-435](file://src/static/js/song-resources.js#L294-L435)

### 断点续传机制

系统支持智能断点续传，通过检查点机制实现：

```mermaid
flowchart TD
Start([开始下载]) --> LoadCheckpoint[加载检查点]
LoadCheckpoint --> CheckSupport{"Range支持？"}
CheckSupport --> |支持| RangedDownload[范围下载]
CheckSupport --> |不支持| StreamDownload[流式下载]
RangedDownload --> ParseCD[解析中央目录]
ParseCD --> FindMissing[找出缺失文件]
FindMissing --> DownloadMissing[下载缺失文件]
StreamDownload --> ExtractFiles[流式解压文件]
ExtractFiles --> WriteFiles[写入文件到数据库]
DownloadMissing --> WriteFiles
WriteFiles --> SaveCheckpoint[保存检查点]
SaveCheckpoint --> CheckComplete{"下载完成？"}
CheckComplete --> |否| LoadCheckpoint
CheckComplete --> |是| Finalize[完成并清理]
```

**图表来源**
- [song-resources.js:605-857](file://src/static/js/song-resources.js#L605-L857)

**章节来源**
- [song-resources.js:868-918](file://src/static/js/song-resources.js#L868-L918)

### 资源解析和访问

系统提供了高效的资源解析机制：

```mermaid
flowchart TD
Request[资源访问请求] --> CheckCache{"检查内存缓存"}
CheckCache --> |命中| ReturnURL[返回ObjectURL]
CheckCache --> |未命中| CheckIDB[检查IndexedDB]
CheckIDB --> IDBHit{"IDB中存在？"}
IDBHit --> |是| CreateBlob[创建Blob对象]
IDBHit --> |否| CheckNetwork[检查网络可用性]
CreateBlob --> CreateURL[创建ObjectURL]
CreateURL --> CacheURL[缓存URL]
CacheURL --> ReturnURL
CheckNetwork --> NetworkOK{"网络可用？"}
NetworkOK --> |是| ReturnRemote[返回远程URL]
NetworkOK --> |否| ReturnNull[返回null]
CheckIDB --> |异常| ReturnNull
```

**图表来源**
- [song-resources.js:1094-1114](file://src/static/js/song-resources.js#L1094-L1114)

**章节来源**
- [song-resources.js:1076-1158](file://src/static/js/song-resources.js#L1076-L1158)

### 备份和恢复功能

系统提供了完整的数据备份和恢复能力：

```mermaid
sequenceDiagram
participant User as 用户
participant Backup as 备份功能
participant Export as 导出器
participant Zip as ZIP压缩器
participant DB as 数据库
User->>Backup : 触发备份
Backup->>Export : 创建导出器
Export->>DB : 读取所有文件
DB-->>Export : 返回文件数据
Export->>Zip : 添加文件到ZIP
Zip-->>Export : 返回ZIP块
Export-->>Backup : 返回ZIP数据
Backup-->>User : 提供下载链接
User->>Backup : 触发恢复
Backup->>DB : 写入文件数据
DB-->>Backup : 写入完成
Backup-->>User : 恢复完成
```

**图表来源**
- [song-resources.js:2370-2448](file://src/static/js/song-resources.js#L2370-L2448)

**章节来源**
- [song-resources.js:2250-2614](file://src/static/js/song-resources.js#L2250-L2614)

### 知识卡导出索引文件功能

**新增** 系统现已支持知识卡导出索引文件功能，扩展了离线存储API的能力：

```mermaid
flowchart TD
Start([知识卡导出]) --> LoadManifest[加载资源清单]
LoadManifest --> FilterPacks[过滤已安装包]
FilterPacks --> GenerateIndex[生成索引文件]
GenerateIndex --> ExportZip[导出ZIP包]
ExportZip --> SaveFile[保存文件]
SaveFile --> Complete[导出完成]
```

**图表来源**
- [song-resources.js:1304-1547](file://src/static/js/song-resources.js#L1304-L1547)

**章节来源**
- [song-resources.js:1296-1547](file://src/static/js/song-resources.js#L1296-L1547)

### 索引文件生成工具

系统提供了专门的工具来生成索引文件：

```mermaid
flowchart TD
Scan[扫描资源目录] --> ParsePDF[解析PDF文件]
ParsePDF --> ExtractText[提取文本内容]
ExtractText --> BuildIndex[构建索引结构]
BuildIndex --> WriteFiles[写入JSON文件]
WriteFiles --> GenerateIndex[生成index.json]
GenerateIndex --> Complete[生成完成]
```

**图表来源**
- [scan-songs.js:69-104](file://tools/scan-songs.js#L69-L104)

**章节来源**
- [scan-songs.js:1-104](file://tools/scan-songs.js#L1-104)

### 资源打包和分发

系统支持多种类型的资源打包和分发：

```mermaid
flowchart TD
Resource[资源文件] --> ScanDir[扫描目录]
ScanDir --> CollectFiles[收集文件列表]
CollectFiles --> BuildZip[构建ZIP包]
BuildZip --> SplitPacks[拆分资源包]
SplitPacks --> GenerateManifest[生成清单文件]
GenerateManifest --> Deploy[部署到CDN]
Deploy --> Complete[打包完成]
```

**图表来源**
- [pack-resources.js:74-423](file://tools/pack-resources.js#L74-L423)

**章节来源**
- [pack-resources.js:1-423](file://tools/pack-resources.js#L1-L423)

## 依赖关系分析

### 外部依赖

系统依赖以下关键库：

```mermaid
graph LR
subgraph "核心依赖"
IDX[indexedDB API]
PDF[pdfjs-dist]
ZIP[jszip/fflate]
END
subgraph "平台集成"
CAP[Capacitor]
SW[Service Worker]
PWA[PWA特性]
END
subgraph "应用功能"
SR[SongResources]
SA[SongApp]
SWJS[sw.js]
MSWJS[main_sw.js]
END
subgraph "工具链"
SCAN[scan-songs.js]
PACK[pack-resources.js]
END
SR --> IDX
SR --> ZIP
SA --> PDF
SWJS --> SW
MSWJS --> SW
CAP --> SR
PWA --> SR
SCAN --> SA
PACK --> SR
```

**图表来源**
- [package.json:16-26](file://package.json#L16-L26)

### 内部模块依赖

```mermaid
graph TB
subgraph "核心模块"
SR[song-resources.js]
SA[song-app.js]
END
subgraph "工具模块"
SW[sw.js]
MSW[main_sw.js]
CFG[配置文件]
SCAN[scan-songs.js]
PACK[pack-resources.js]
END
subgraph "存储模块"
IDB[IndexedDB]
CACHE[缓存]
FS[文件系统]
END
SR --> IDB
SR --> CACHE
SA --> SR
SW --> CACHE
MSW --> CACHE
CFG --> SR
SCAN --> SA
PACK --> SR
```

**图表来源**
- [song-resources.js:2758-2776](file://src/static/js/song-resources.js#L2758-L2776)

**章节来源**
- [package.json:1-37](file://package.json#L1-L37)
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)

## 性能考虑

### 内存优化策略

系统采用了多项内存优化技术：

1. **流式处理**: 使用ReadableStream和流式解压器，避免一次性加载大量数据
2. **背压控制**: 在导出和导入过程中实现背压机制，控制内存峰值
3. **及时释放**: 及时释放不再使用的ArrayBuffer和Blob引用
4. **增量写入**: 批量操作通过单个事务完成，减少数据库开销

### 缓存策略

```mermaid
flowchart TD
Request[资源请求] --> CheckMemory{"检查内存缓存"}
CheckMemory --> |命中| ReturnMem[返回内存缓存]
CheckMemory --> |未命中| CheckIDB{"检查IndexedDB"}
CheckIDB --> |命中| LoadIDB[从IndexedDB加载]
CheckIDB --> |未命中| CheckSW{"检查Service Worker缓存"}
LoadIDB --> CreateBlob[创建Blob对象]
CreateBlob --> CacheMem[缓存到内存]
CacheMem --> ReturnMem
CheckSW --> |命中| LoadSW[从SW缓存加载]
CheckSW --> |未命中| LoadNetwork[从网络加载]
LoadSW --> CacheBoth[缓存到内存和SW]
LoadNetwork --> CacheBoth
CacheBoth --> ReturnMem
```

**图表来源**
- [song-resources.js:1094-1114](file://src/static/js/song-resources.js#L1094-L1114)

### 存储配额管理

系统通过以下方式管理存储配额：

1. **持久化存储请求**: 向浏览器请求持久化存储权限
2. **数据清理策略**: 定期检查和清理无效数据
3. **完整性验证**: 检测系统驱动的存储清理并相应调整状态

### 知识卡导出优化

**新增** 知识卡导出功能采用了专门的优化策略：

1. **选择性导出**: 支持按资源包选择导出，减小文件体积
2. **流式写入**: 使用File System Access API进行流式写入
3. **内存控制**: 限制内存峰值，避免大文件导出时的内存溢出
4. **进度反馈**: 提供详细的导出进度和状态反馈

**章节来源**
- [song-resources.js:19-25](file://src/static/js/song-resources.js#L19-L25)
- [song-resources.js:2674-2747](file://src/static/js/song-resources.js#L2674-L2747)

## 故障排除指南

### 常见问题诊断

#### IndexedDB不支持

**症状**: 控制台出现"不支持IndexedDB"错误

**解决方案**:
1. 检查浏览器兼容性
2. 确认HTTPS环境
3. 验证浏览器隐私设置

#### 下载中断和恢复

**症状**: 下载过程中断，重新开始

**排查步骤**:
1. 检查网络连接稳定性
2. 查看断点检查点数据
3. 验证Range请求支持

#### 存储空间不足

**症状**: 写入操作失败，抛出QuotaExceededError

**处理方法**:
1. 清理不需要的资源包
2. 检查系统存储空间
3. 优化资源包大小

#### 知识卡导出失败

**新增** 症状**: 知识卡导出过程中出现错误

**排查步骤**:
1. 检查已安装的资源包数量
2. 验证File System Access API支持
3. 确认足够的磁盘空间
4. 检查ZIP压缩过程中的内存使用

### 调试工具

系统提供了多种调试和监控工具：

```mermaid
flowchart TD
Debug[调试模式] --> Log[日志输出]
Debug --> Metrics[性能指标]
Debug --> State[状态监控]
Log --> Console[浏览器控制台]
Metrics --> Perf[性能分析]
State --> Monitor[实时监控]
Console --> DevTools[开发者工具]
Perf --> Timeline[时间线分析]
Monitor --> UI[可视化界面]
```

**图表来源**
- [song-resources.js:2005-2047](file://src/static/js/song-resources.js#L2005-L2047)

**章节来源**
- [song-resources.js:2050-2143](file://src/static/js/song-resources.js#L2050-L2143)

### 性能监控

系统内置了完善的性能监控机制：

1. **下载进度跟踪**: 实时显示下载进度和速度
2. **内存使用监控**: 监控ArrayBuffer和Blob的内存使用
3. **数据库性能**: 跟踪事务执行时间和成功率
4. **网络性能**: 监控请求延迟和成功率
5. **知识卡导出监控**: 跟踪导出过程的内存和时间消耗

## 结论

离线存储管理系统通过精心设计的架构和优化策略，为诗歌应用提供了可靠的离线访问能力。系统的主要特点包括：

1. **可靠性**: 通过断点续传和完整性验证确保数据完整性
2. **性能**: 采用流式处理和内存优化技术，提供流畅的用户体验
3. **可维护性**: 模块化设计使得代码易于理解和维护
4. **扩展性**: 支持新的存储后端和功能扩展
5. **丰富性**: 新增的知识卡导出索引文件功能，支持更丰富的离线内容类型

**更新** 该系统现已扩展支持知识卡导出功能，为移动设备上的离线应用提供了更加全面的参考实现，特别是在处理大文件、复杂数据结构和多样化内容类型方面展现了出色的性能和可靠性。