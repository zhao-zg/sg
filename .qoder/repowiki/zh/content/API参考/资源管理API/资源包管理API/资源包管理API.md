# 资源包管理API

<cite>
**本文档引用的文件**
- [resource-pack.js](file://src/static/js/resource-pack.js)
- [song-resources.js](file://src/static/js/song-resources.js)
- [pack-resources.js](file://tools/pack-resources.js)
- [main_sw.js](file://src/templates/main_sw.js)
- [package.json](file://package.json)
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

资源包管理系统是诗歌应用程序的核心功能模块，负责离线资源的下载、存储、管理和访问。该系统基于Cloudflare R2存储服务，采用IndexedDB进行本地持久化存储，支持断点续传、进度监控和错误恢复机制。

系统主要包含三个核心组件：
- **资源包管理器**：负责资源包的生命周期管理
- **下载引擎**：实现高效的流式下载和断点续传
- **存储层**：基于IndexedDB的本地数据存储

## 项目结构

资源包管理功能分布在多个文件中，采用模块化设计：

```mermaid
graph TB
subgraph "前端JavaScript模块"
RP[resource-pack.js<br/>资源包管理入口]
SR[song-resources.js<br/>核心资源管理器]
RD[resource-downloader.js<br/>下载引擎模块]
IDB[resource-idb.js<br/>IndexedDB操作层]
BK[resource-backup.js<br/>备份管理模块]
end
subgraph "工具模块"
PR[pack-resources.js<br/>资源打包工具]
UP[upload-pages.js<br/>静态资源部署]
end
subgraph "配置文件"
CFG[config.yaml<br/>服务器配置]
MAN[main_manifest.json<br/>PWA配置]
SW[main_sw.js<br/>Service Worker]
end
RP --> SR
SR --> RD
SR --> IDB
SR --> BK
PR --> CFG
UP --> CFG
```

**图表来源**
- [resource-pack.js:1-23](file://src/static/js/resource-pack.js#L1-L23)
- [song-resources.js:1-15](file://src/static/js/song-resources.js#L1-L15)
- [pack-resources.js:1-15](file://tools/pack-resources.js#L1-L15)

**章节来源**
- [resource-pack.js:1-23](file://src/static/js/resource-pack.js#L1-L23)
- [song-resources.js:1-15](file://src/static/js/song-resources.js#L1-L15)
- [pack-resources.js:1-15](file://tools/pack-resources.js#L1-L15)

## 核心组件

### 资源包管理器 (SongResources)

资源包管理器是系统的核心API，提供完整的资源包生命周期管理功能：

#### 主要API方法

| 方法名 | 参数 | 返回值 | 描述 |
|--------|------|--------|------|
| `getManifest()` | 无 | Promise<manifest> | 获取资源包清单 |
| `getBookStatus(bookLetter)` | bookLetter: string | Promise<object> | 获取书籍状态 |
| `isPackInstalled(packId)` | packId: string | Promise<boolean> | 检查资源包是否已安装 |
| `downloadPack(pack, onProgress, opts)` | pack: object, onProgress: function, opts: object | Promise<void> | 下载资源包 |
| `deletePack(packId)` | packId: string | Promise<void> | 删除资源包 |
| `resolveAudio(relPath)` | relPath: string | Promise<string|null> | 解析音频资源URL |
| `resolvePdf(relPath)` | relPath: string | Promise<string|null> | 解析PDF资源URL |
| `showDialog()` | 无 | void | 显示资源管理对话框 |

#### 资源包状态模型

```mermaid
stateDiagram-v2
[*] --> 未下载
未下载 --> 下载中 : downloadPack()
下载中 --> 已暂停 : 暂停下载
已暂停 --> 下载中 : 继续下载
下载中 --> 已安装 : 下载完成
已安装 --> 已删除 : deletePack()
已删除 --> 未下载 : 删除完成
下载中 --> 错误 : 网络错误
错误 --> 下载中 : 重试
错误 --> 未下载 : 放弃
```

**图表来源**
- [song-resources.js:1947-2000](file://src/static/js/song-resources.js#L1947-L2000)

**章节来源**
- [song-resources.js:5-15](file://src/static/js/song-resources.js#L5-L15)
- [song-resources.js:250-270](file://src/static/js/song-resources.js#L250-L270)

### 下载引擎

下载引擎实现了高级的下载管理功能，包括断点续传、进度监控和错误恢复：

#### 下载流程

```mermaid
sequenceDiagram
participant Client as 客户端
participant Engine as 下载引擎
participant R2 as Cloudflare R2
participant IDB as IndexedDB
participant Progress as 进度回调
Client->>Engine : downloadPack(pack, onProgress)
Engine->>Engine : pickFastestR2()
Engine->>R2 : HEAD 请求测速
R2-->>Engine : 返回最快服务器
Engine->>R2 : 开始下载资源包
R2-->>Engine : 流式数据传输
loop 每个数据块
Engine->>Engine : 解压ZIP数据
Engine->>IDB : 写入文件数据
Engine->>Progress : 更新下载进度
end
Engine->>IDB : 写入安装记录
Engine->>Engine : 清理临时数据
Engine-->>Client : 下载完成
```

**图表来源**
- [song-resources.js:294-435](file://src/static/js/song-resources.js#L294-L435)

**章节来源**
- [song-resources.js:294-435](file://src/static/js/song-resources.js#L294-L435)

### 存储层

系统采用三层存储架构：

1. **文件存储** (`files`): 存储解压后的文件数据
2. **包记录存储** (`packs`): 存储已安装资源包的信息
3. **临时存储** (`download-temp`): 存储断点续传的临时数据

**章节来源**
- [song-resources.js:39-41](file://src/static/js/song-resources.js#L39-L41)

## 架构概览

资源包管理系统的整体架构采用分层设计：

```mermaid
graph TB
subgraph "应用层"
UI[用户界面]
API[公共API]
end
subgraph "业务逻辑层"
SM[状态管理]
DM[下载管理]
VM[验证管理]
end
subgraph "数据访问层"
IDB[IndexedDB]
FS[文件系统]
end
subgraph "外部服务"
R2[Cloudflare R2]
Pages[Cloudflare Pages]
end
UI --> API
API --> SM
API --> DM
API --> VM
SM --> IDB
DM --> IDB
VM --> IDB
DM --> R2
VM --> Pages
```

**图表来源**
- [song-resources.js:16-47](file://src/static/js/song-resources.js#L16-L47)

**章节来源**
- [song-resources.js:16-47](file://src/static/js/song-resources.js#L16-L47)

## 详细组件分析

### 资源包生命周期管理

#### 下载过程详解

下载过程分为多个阶段，每个阶段都有相应的状态管理和错误处理：

```mermaid
flowchart TD
Start([开始下载]) --> Init["初始化下载参数<br/>- 设置进度回调<br/>- 准备断点续传数据<br/>- 验证资源包完整性"]
Init --> PickServer["选择最优服务器<br/>- 并发测速<br/>- 选择响应最快的R2实例"]
PickServer --> Download["流式下载<br/>- 使用ReadableStream<br/>- 边下载边解压<br/>- 实时更新进度"]
Download --> Extract["解压处理<br/>- fflate流式解压<br/>- 按文件粒度处理<br/>- 内存使用优化"]
Extract --> Write["写入存储<br/>- 批量写入提高性能<br/>- 分片处理避免内存峰值<br/>- 实时checkpoint保存"]
Write --> Verify["完整性验证<br/>- 校验文件数量<br/>- 验证文件哈希<br/>- 检查断点续传状态"]
Verify --> Complete["完成安装<br/>- 写入安装记录<br/>- 清理临时数据<br/>- 触发UI更新"]
Download --> |网络错误| Retry["重试机制<br/>- 最多重试3次<br/>- 1秒间隔递增<br/>- 保存断点状态"]
Retry --> Download
Verify --> |验证失败| Cleanup["清理操作<br/>- 删除部分数据<br/>- 清除安装记录<br/>- 重置断点状态"]
Cleanup --> Start
```

**图表来源**
- [song-resources.js:294-435](file://src/static/js/song-resources.js#L294-L435)

#### 断点续传机制

系统实现了智能的断点续传功能：

1. **文件级断点**：记录已成功提取的文件列表
2. **ZIP中央目录断点**：保存ZIP文件的中央目录信息
3. **进度百分比断点**：计算已完成的文件比例

**章节来源**
- [song-resources.js:114-132](file://src/static/js/song-resources.js#L114-L132)
- [song-resources.js:605-675](file://src/static/js/song-resources.js#L605-L675)

### 资源包状态查询

#### 状态检查流程

```mermaid
sequenceDiagram
participant Client as 客户端
participant Manager as 资源管理器
participant Manifest as 清单缓存
participant IDB as IndexedDB
participant Network as 网络探测
Client->>Manager : getBookStatus(bookLetter)
Manager->>Manifest : 检查清单缓存
Manifest-->>Manager : 返回清单或触发加载
alt 清单缓存可用
Manager->>Manager : 过滤指定书籍的资源包
Manager->>IDB : 检查每个资源包安装状态
IDB-->>Manager : 返回安装状态
Manager->>Manager : 计算安装统计
Manager-->>Client : 返回状态信息
else 清单缓存失效
Manager->>Network : 执行网络探测
Network-->>Manager : 返回网络状态
Manager->>Manager : 降级处理
Manager-->>Client : 返回基础状态
end
```

**图表来源**
- [song-resources.js:254-270](file://src/static/js/song-resources.js#L254-L270)

**章节来源**
- [song-resources.js:254-270](file://src/static/js/song-resources.js#L254-L270)

### 删除操作实现

删除操作采用安全的渐进式删除策略：

```mermaid
flowchart LR
Delete[删除请求] --> Check[检查资源包类型]
Check --> MP3[MP3资源包<br/>删除: resource/MP3/{letter}/]
Check --> PDFWhite[PDF白版<br/>删除: resource/white/]
Check --> Combined[综合包<br/>删除: resource/MP3/{letter}/<br/>删除: resource/{pinyin}/]
Check --> PDFAll[蓝版PDF合集<br/>删除: resource/{所有书籍}/]
Check --> Other[其他类型<br/>删除: resource/{book}/]
MP3 --> CleanUp[清理ObjectURL缓存]
PDFWhite --> CleanUp
Combined --> CleanUp
PDFAll --> CleanUp
Other --> CleanUp
CleanUp --> RemoveRecord[删除安装记录]
RemoveRecord --> Complete[删除完成]
```

**图表来源**
- [song-resources.js:920-963](file://src/static/js/song-resources.js#L920-L963)

**章节来源**
- [song-resources.js:920-963](file://src/static/js/song-resources.js#L920-L963)

## 依赖关系分析

### 外部依赖

系统依赖的关键外部组件：

| 依赖项 | 版本 | 用途 | 重要性 |
|--------|------|------|--------|
| Cloudflare R2 | - | 资源存储 | 核心 |
| IndexedDB | - | 本地存储 | 核心 |
| fflate | - | ZIP解压 | 核心 |
| PDF.js | - | PDF渲染 | 核心 |
| Capacitor | - | 原生功能 | 可选 |

### 内部模块依赖

```mermaid
graph TD
SR[song-resources.js] --> RD[resource-downloader.js]
SR --> IDB[resource-idb.js]
SR --> BK[resource-backup.js]
RD --> IDB
BK --> IDB
PR[pack-resources.js] --> R2[Cloudflare R2]
UP[upload-pages.js] --> Pages[Cloudflare Pages]
```

**图表来源**
- [song-resources.js:1-15](file://src/static/js/song-resources.js#L1-L15)

**章节来源**
- [package.json:16-35](file://package.json#L16-L35)

## 性能考虑

### 内存优化策略

1. **流式处理**：使用ReadableStream避免一次性加载整个ZIP文件
2. **批量写入**：将多个文件写入操作合并为单个事务
3. **内存峰值控制**：通过分片处理将内存峰值控制在单个文件大小范围内

### 网络优化

1. **服务器选择**：并发HEAD请求选择最优服务器
2. **缓存策略**：合理利用浏览器缓存和Service Worker缓存
3. **连接复用**：重用HTTP连接减少握手开销

### 存储优化

1. **索引优化**：为常用查询建立合适的索引
2. **数据压缩**：对存储的数据进行适当的压缩
3. **垃圾回收**：定期清理无效数据和过期记录

## 故障排除指南

### 常见问题及解决方案

#### 下载失败

**症状**：下载过程中断，重新开始

**原因分析**：
- 网络连接不稳定
- 服务器响应超时
- 断点续传数据损坏

**解决步骤**：
1. 检查网络连接稳定性
2. 查看服务器状态
3. 清理断点续传数据
4. 重新下载

#### 存储空间不足

**症状**：下载过程中出现存储空间不足错误

**解决步骤**：
1. 清理已删除资源包的残留数据
2. 检查系统存储空间
3. 调整资源包存储策略

#### 数据完整性问题

**症状**：资源包安装后无法正常使用

**解决步骤**：
1. 验证文件完整性
2. 重新下载资源包
3. 检查磁盘空间

**章节来源**
- [song-resources.js:897-918](file://src/static/js/song-resources.js#L897-L918)

### 调试工具

系统提供了多种调试工具：

1. **进度回调**：实时监控下载进度
2. **错误日志**：详细的错误信息记录
3. **状态查询**：检查资源包安装状态
4. **网络探测**：测试服务器连通性

## 结论

资源包管理系统是一个功能完整、性能优异的离线资源管理解决方案。其核心特点包括：

1. **完整的生命周期管理**：从下载到删除的全流程自动化
2. **智能断点续传**：支持文件级和ZIP级断点续传
3. **高性能处理**：流式处理和内存优化确保流畅体验
4. **健壮的错误处理**：完善的错误恢复和重试机制
5. **灵活的扩展性**：模块化设计便于功能扩展

该系统为用户提供可靠的离线资源访问能力，同时为开发者提供了清晰的API接口和完善的开发工具链。通过合理的架构设计和性能优化，系统能够在各种设备和网络环境下提供稳定的服务。