# 网络资源API

<cite>
**本文档引用的文件**
- [song-resources.js](file://src/static/js/song-resources.js)
- [config.yaml](file://config.yaml)
- [main.py](file://main.py)
- [pack-resources.js](file://tools/pack-resources.js)
- [upload-r2.js](file://tools/upload-r2.js)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构概览](#架构概览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能考虑](#性能考虑)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)

## 简介
本文件为网络资源管理功能的详细API文档，重点阐述以下能力：
- pickFastestR2()：基于并发HEAD请求的R2服务器测速与最优节点选择
- getBookStatus()：按书册维度统计资源安装状态
- 网络可达性检测：启动时对在线资源CDN进行可达性探测
- 资源状态查询机制：结合清单与IndexedDB实现的离线状态判定
- CDN加速策略：多源R2地址、CORS头配置、缓存策略
- 负载均衡与故障转移：并发测速、失败降级、断点续传
- 使用示例与优化建议：如何正确调用API并获得最佳体验

## 项目结构
网络资源管理相关的核心文件分布如下：
- 前端资源管理：src/static/js/song-resources.js
- 服务器配置：config.yaml
- 构建注入：main.py（将服务器配置注入到HTML）
- 资源打包与清单生成：tools/pack-resources.js
- R2上传工具：tools/upload-r2.js

```mermaid
graph TB
subgraph "前端"
SR["song-resources.js<br/>资源管理与网络API"]
end
subgraph "构建与配置"
CFG["config.yaml<br/>服务器配置"]
MPY["main.py<br/>注入CX_SERVERS"]
end
subgraph "资源打包与CDN"
PR["pack-resources.js<br/>生成清单与分包"]
UR["upload-r2.js<br/>上传到R2"]
end
subgraph "CDN与存储"
R2["Cloudflare R2<br/>资源包与清单"]
CP["Cloudflare Pages<br/>在线资源CDN"]
end
CFG --> MPY
MPY --> SR
PR --> UR
UR --> R2
SR --> R2
SR --> CP
```

**图表来源**
- [song-resources.js](file://src/static/js/song-resources.js)
- [config.yaml](file://config.yaml)
- [main.py](file://main.py)
- [pack-resources.js](file://tools/pack-resources.js)
- [upload-r2.js](file://tools/upload-r2.js)

**章节来源**
- [song-resources.js](file://src/static/js/song-resources.js)
- [config.yaml](file://config.yaml)
- [main.py](file://main.py)
- [pack-resources.js](file://tools/pack-resources.js)
- [upload-r2.js](file://tools/upload-r2.js)

## 核心组件
本功能围绕以下核心API展开：

- pickFastestR2(manifest)：并发HEAD请求多个R2候选地址，返回最快可达的根URL
- getManifest()：获取资源清单，首次拉取时会先测速选择最优R2
- getBookStatus(bookLetter)：统计指定书册的MP3/PDF资源安装情况
- isPackInstalled(packId)：查询某资源包是否已安装
- downloadPack(pack, onProgress, opts)：流式下载并解压资源包，支持断点续传
- deletePack(packId)：删除指定资源包及其关联文件
- resolveAudio(relPath)/resolvePdf(relPath)：从IDB解析音频/PDF资源URL，必要时回退到在线CDN
- verifyIntegrity()：检测并修复因系统清理导致的数据缺失问题

这些API共同构成完整的离线优先、在线兜底的资源管理体系。

**章节来源**
- [song-resources.js](file://src/static/js/song-resources.js)

## 架构概览
整体架构采用“前端测速 + 清单驱动 + IndexedDB缓存 + CDN回退”的设计，确保在网络波动或部分CDN不可用时仍能稳定工作。

```mermaid
sequenceDiagram
participant UI as "界面"
participant SR as "SongResources"
participant FS as "文件系统(IDB)"
participant R2 as "R2存储"
participant CP as "在线CDN"
UI->>SR : 调用 getManifest()
SR->>SR : pickFastestR2(null)
SR->>R2 : HEAD /resource-packs.json
R2-->>SR : 200 OK
SR->>FS : 缓存清单
SR-->>UI : 返回清单
UI->>SR : 调用 getBookStatus("d")
SR->>FS : 读取清单
SR->>FS : 查询已安装包
FS-->>SR : 安装状态
SR-->>UI : 返回安装统计
UI->>SR : 调用 downloadPack(pack)
SR->>SR : pickFastestR2(manifest)
SR->>R2 : 下载 /r2-packs/{file}
R2-->>SR : 流式响应
SR->>FS : 边下边写入IDB
SR-->>UI : 进度回调
```

**图表来源**
- [song-resources.js](file://src/static/js/song-resources.js)

## 详细组件分析

### pickFastestR2() 测速算法
- 输入：可选的manifest对象（用于附加r2BaseUrl）
- 策略：
  - 收集候选：CX_SERVERS.r2数组 + manifest.r2BaseUrl（去重）
  - 单候选：直接返回
  - 多候选：对每个候选执行HEAD请求，最先收到200/304响应的即为最优
  - 失败：若全部不可达，抛出错误
- 结果：缓存最优地址，用于后续资源请求

```mermaid
flowchart TD
Start(["开始 pickFastestR2"]) --> Collect["收集候选地址<br/>CX_SERVERS.r2 + manifest.r2BaseUrl"]
Collect --> Count{"候选数量"}
Count --> |0| Err["抛出未配置错误"]
Count --> |1| Return1["返回唯一候选"]
Count --> |>1| Probe["并发HEAD探测"]
Probe --> FirstOK{"首个成功响应？"}
FirstOK --> |是| Cache["缓存最优地址<br/>记录耗时标签"]
FirstOK --> |否| NextProbe["继续探测"]
NextProbe --> AllFail{"全部失败？"}
AllFail --> |是| Fail["抛出不可达错误"]
AllFail --> |否| Probe
Cache --> Done(["结束"])
Return1 --> Done
Err --> Done
Fail --> Done
```

**图表来源**
- [song-resources.js](file://src/static/js/song-resources.js)

**章节来源**
- [song-resources.js](file://src/static/js/song-resources.js)

### getManifest() 清单获取
- 作用：获取资源清单，首次调用会先测速选择最优R2地址
- 流程：
  - 若已有缓存，直接返回
  - 否则调用pickFastestR2(null)，随后GET /resource-packs.json
  - 成功后缓存清单并返回
- 特性：禁用缓存以保证清单实时性

**章节来源**
- [song-resources.js](file://src/static/js/song-resources.js)

### getBookStatus() 资源状态查询
- 输入：书册字母标识（如"d","b","x"等）
- 流程：
  - 获取清单，筛选类型为mp3/pdf且书册匹配的包
  - 对每个包查询是否已安装（IDB中是否存在对应记录）
  - 统计已安装数量与总数，分别返回mp3与pdf的结果
- 输出：包含installed、totalParts的对象

**章节来源**
- [song-resources.js](file://src/static/js/song-resources.js)

### 网络可达性检测
- 启动时对CX_SERVERS.resourcePages进行HEAD探测
- 若未配置或探测失败，标记为不可达
- 后续在IDB数据缺失时，若网络不可达则不走在线回退

**章节来源**
- [song-resources.js](file://src/static/js/song-resources.js)

### 资源解析与在线回退
- resolveAudio()/resolvePdf()：
  - 优先从IDB读取，若存在则生成ObjectURL
  - 若不存在且网络可达，回退到resourcePages域名下的对应路径
  - iOS PWA后台回收时自动清理ObjectURL并重建
- 驱逐检测：若包标记为已安装但文件缺失，自动清除包记录并刷新UI

**章节来源**
- [song-resources.js](file://src/static/js/song-resources.js)

### 下载与断点续传
- downloadPack(pack, onProgress, opts)：
  - 先测速选择R2地址，再GET /r2-packs/{file}
  - 流式下载 + fflate解压 + 边下边写IDB
  - 支持AbortSignal暂停/取消
- Range断点续传（_downloadPackRanged）：
  - 通过ZIP Central Directory定位未下载文件
  - 从最小localHeaderOffset开始Range下载，支持v3 checkpoint
- 自动重试（_downloadPackWithRetry）：
  - 最多2次重试，网络错误延迟1.5秒后重试
  - 用户主动取消（AbortError）不重试

```mermaid
sequenceDiagram
participant UI as "界面"
participant DL as "downloadPack"
participant R2 as "R2"
participant FS as "IDB"
participant Z as "Zip解压器"
UI->>DL : 请求下载
DL->>R2 : GET /r2-packs/{file}
R2-->>DL : 流式响应
DL->>Z : 推送数据
Z-->>DL : 触发文件解压
DL->>FS : 写入文件数据
DL-->>UI : 进度回调
UI->>DL : 暂停/取消
DL->>FS : 保存checkpoint
DL-->>UI : 中断/完成
```

**图表来源**
- [song-resources.js](file://src/static/js/song-resources.js)

**章节来源**
- [song-resources.js](file://src/static/js/song-resources.js)

### 资源删除与完整性校验
- deletePack(packId)：
  - 根据包类型计算文件前缀集合，批量删除IDB中匹配的文件
  - 删除对应的包元数据记录
- verifyIntegrity()：
  - 检查已标记为安装的包是否仍有对应文件
  - 发现缺失则清除包记录并回收ObjectURL

**章节来源**
- [song-resources.js](file://src/static/js/song-resources.js)

## 依赖关系分析
- 配置注入：main.py从config.yaml读取servers配置，注入到index.html中的window.CX_SERVERS
- 清单生成：pack-resources.js生成resource-packs.json与_headers，供前端测速与下载使用
- 上传部署：upload-r2.js将cdn-dist内容上传至R2，配合CORS与缓存头

```mermaid
graph LR
CFG["config.yaml"] --> MPY["main.py"]
MPY --> HTML["index.html<br/>CX_SERVERS注入"]
HTML --> SR["song-resources.js"]
PR["pack-resources.js"] --> MAN["resource-packs.json"]
MAN --> SR
UR["upload-r2.js"] --> R2["R2存储"]
SR --> R2
```

**图表来源**
- [config.yaml](file://config.yaml)
- [main.py](file://main.py)
- [pack-resources.js](file://tools/pack-resources.js)
- [upload-r2.js](file://tools/upload-r2.js)
- [song-resources.js](file://src/static/js/song-resources.js)

**章节来源**
- [config.yaml](file://config.yaml)
- [main.py](file://main.py)
- [pack-resources.js](file://tools/pack-resources.js)
- [upload-r2.js](file://tools/upload-r2.js)
- [song-resources.js](file://src/static/js/song-resources.js)

## 性能考虑
- 并发测速：pickFastestR2()使用HEAD请求并发探测，减少首屏等待时间
- 流式处理：下载与解压采用流式，避免一次性占用大量内存
- 断点续传：Range请求与checkpoint机制显著降低弱网重传成本
- 缓存策略：清单与静态资源配置CORS与immutable缓存，提升重复访问性能
- iOS持久化：请求持久化存储以降低系统回收概率

[本节为通用指导，无需特定文件引用]

## 故障排查指南
- 测速失败：检查CX_SERVERS.r2配置是否正确，确认网络可达
- 清单获取失败：确认R2中resource-packs.json可访问，检查CORS头
- 下载中断：查看是否触发自动重试，确认AbortSignal状态
- 驱逐检测：若出现“已安装但数据缺失”，调用verifyIntegrity()自动修复
- 在线回退：若IDB数据缺失且resourcePages未配置或不可达，不会回退

**章节来源**
- [song-resources.js](file://src/static/js/song-resources.js)

## 结论
本网络资源API通过“并发测速 + 清单驱动 + 流式处理 + 断点续传 + 在线回退”的组合，实现了高可靠、高性能的离线优先资源管理方案。配合CDN与合理的缓存策略，可在复杂网络环境下提供稳定的用户体验。