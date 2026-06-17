# 资源清单API

<cite>
**本文档引用的文件**
- [song-resources.js](file://src/static/js/song-resources.js)
- [pack-resources.js](file://tools/pack-resources.js)
- [upload-pages.js](file://tools/upload-pages.js)
- [main_manifest.json](file://src/templates/main_manifest.json)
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
本文件面向资源清单管理功能，聚焦 getManifest() 方法的实现原理与使用说明，涵盖：
- 清单文件获取流程与缓存机制
- R2 服务器测速选择逻辑
- 清单数据结构与版本管理
- 错误处理策略、清单更新流程与缓存失效机制
- 网络异常处理与最佳实践

## 项目结构
资源清单相关代码主要分布在前端 JavaScript 模块与工具脚本中：
- 前端资源管理模块：负责清单获取、缓存、R2 测速与资源下载
- 打包工具：生成清单与资源包元数据
- 上传工具：将资源上传至 Cloudflare Pages/R2 并生成清单

```mermaid
graph TB
subgraph "前端"
SR["song-resources.js<br/>资源管理与清单API"]
end
subgraph "工具链"
PR["pack-resources.js<br/>生成清单与资源包"]
UP["upload-pages.js<br/>上传资源与清单"]
end
subgraph "CDN/R2"
CDN["Cloudflare Pages/R2<br/>静态资源与清单"]
end
SR --> CDN
PR --> CDN
UP --> CDN
```

图表来源
- [song-resources.js:166-187](file://src/static/js/song-resources.js#L166-L187)
- [pack-resources.js:366-381](file://tools/pack-resources.js#L366-L381)
- [upload-pages.js:528-571](file://tools/upload-pages.js#L528-L571)

章节来源
- [song-resources.js:1-80](file://src/static/js/song-resources.js#L1-L80)
- [pack-resources.js:1-100](file://tools/pack-resources.js#L1-L100)
- [upload-pages.js:1-100](file://tools/upload-pages.js#L1-L100)

## 核心组件
- getManifest(): 获取并缓存资源清单，内部调用 pickFastestR2() 选择最优 R2 服务器，随后拉取 resource-packs.json。
- pickFastestR2(): 并发 HEAD 测速，返回最快可用的 R2 根 URL，并缓存结果。
- IndexedDB 存储：持久化文件与包记录，支持断点续传与驱逐检测。
- ZIP Range 断点续传：基于 ZIP 中央目录的高效下载与续传。
- 备份/恢复：基于清单的资源备份与恢复流程。

章节来源
- [song-resources.js:166-187](file://src/static/js/song-resources.js#L166-L187)
- [song-resources.js:200-246](file://src/static/js/song-resources.js#L200-L246)

## 架构概览
前端通过 getManifest() 获取清单，清单中包含 packs 列表与 r2BaseUrl。下载资源时，先测速选择 R2，再从 r2BaseUrl + /r2-packs/{file} 下载 ZIP 包，使用 fflate 流式解压并写入 IndexedDB。

```mermaid
sequenceDiagram
participant UI as "调用方"
participant SR as "SongResources"
participant R2 as "R2/CDN"
participant IDB as "IndexedDB"
UI->>SR : 调用 getManifest()
SR->>SR : 检查 _manifestCache
alt 未命中缓存
SR->>SR : pickFastestR2(null)
SR->>R2 : HEAD /resource-packs.json
R2-->>SR : 200 OK + JSON
SR->>SR : 缓存 _manifestCache
else 命中缓存
SR-->>UI : 返回缓存清单
end
UI->>SR : 下载资源包
SR->>SR : pickFastestR2(manifest)
SR->>R2 : GET /r2-packs/{file}
R2-->>SR : ZIP 流
SR->>SR : 流式解压 + 写入 IDB
SR->>IDB : 存储文件与包记录
SR-->>UI : 返回下载结果
```

图表来源
- [song-resources.js:166-187](file://src/static/js/song-resources.js#L166-L187)
- [song-resources.js:200-246](file://src/static/js/song-resources.js#L200-L246)

## 详细组件分析

### getManifest() 方法详解
- 缓存策略：首次调用时测速并拉取清单，随后缓存到 _manifestCache，后续调用直接返回缓存。
- 测速逻辑：pickFastestR2(null) 并发 HEAD /resource-packs.json，首个响应成功的 R2 地址即为最优。
- 清单来源：R2 根 URL + /resource-packs.json，请求附加时间戳参数以避免浏览器缓存。
- 错误处理：网络异常时记录错误并拒绝 Promise，调用方可据此降级或提示用户。

```mermaid
flowchart TD
Start(["调用 getManifest()"]) --> CheckCache{"_manifestCache 是否存在？"}
CheckCache --> |是| ReturnCache["返回缓存清单"]
CheckCache --> |否| PickR2["pickFastestR2(null)"]
PickR2 --> Fetch["fetch /resource-packs.json<br/>?t=当前时间戳"]
Fetch --> Ok{"HTTP 成功？"}
Ok --> |否| Reject["记录错误并拒绝 Promise"]
Ok --> |是| Parse["解析 JSON"]
Parse --> SaveCache["_manifestCache = 数据"]
SaveCache --> ReturnData["返回清单"]
```

图表来源
- [song-resources.js:166-187](file://src/static/js/song-resources.js#L166-L187)

章节来源
- [song-resources.js:166-187](file://src/static/js/song-resources.js#L166-L187)

### pickFastestR2() 服务器测速
- 候选地址来源：CX_SERVERS.r2 配置 + manifest.r2BaseUrl（若不在列表中则追加）。
- 并发测速：对所有候选地址发起 HEAD 请求，首个返回 200/304 的即为最优，缓存到 _r2BestCache。
- 缓存与回退：命中缓存直接返回；无候选或全部失败时抛出错误，调用方可提示用户手动输入地址。

```mermaid
flowchart TD
Start(["调用 pickFastestR2(manifest)"]) --> BuildCandidates["收集候选地址<br/>CX_SERVERS.r2 + manifest.r2BaseUrl"]
BuildCandidates --> HasCandidates{"候选数量 > 0？"}
HasCandidates --> |否| ThrowErr["抛出未配置错误"]
HasCandidates --> |是| OneCandidate{"候选数量 == 1？"}
OneCandidate --> |是| CacheOne["缓存并返回唯一地址"]
OneCandidate --> |否| Concurrency["并发 HEAD 测速"]
Concurrency --> FirstOK{"首个成功？"}
FirstOK --> |是| CacheBest["缓存 _r2BestCache 并返回"]
FirstOK --> |否| AllFail{"全部失败？"}
AllFail --> |是| ThrowAll["抛出全部不可达错误"]
AllFail --> |否| WaitMore["等待其他响应"]
```

图表来源
- [song-resources.js:200-246](file://src/static/js/song-resources.js#L200-L246)

章节来源
- [song-resources.js:200-246](file://src/static/js/song-resources.js#L200-L246)

### 清单数据结构与版本管理
- 清单文件：resource-packs.json，位于 R2 根 URL 根路径。
- 清单字段：
  - generated: 生成日期（YYYY-MM-DD）
  - r2BaseUrl: R2 存储桶公开访问根 URL（可被 CX_SERVERS.r2 覆盖）
  - packs: 资源包数组，每项包含 id、type、book、bookLetter、file、fileCount、sizeBytes、storage 等
- 版本管理：清单生成时包含 generated 字段，便于追踪版本；下载流程中通过 r2BaseUrl 控制资源来源，支持多镜像与自定义域名。

章节来源
- [pack-resources.js:366-381](file://tools/pack-resources.js#L366-L381)
- [song-resources.js:36-36](file://src/static/js/song-resources.js#L36-L36)

### IndexedDB 与断点续传
- 存储结构：
  - files: 资源文件键值对（相对路径 → ArrayBuffer）
  - packs: 已安装包记录（packId → { packId, installedAt }）
  - download-temp: 断点续传临时记录（packId → { v, cdEntries?, extractedFiles? }）
- 断点续传：
  - v3：缓存 cdEntries 与 extractedFiles，支持 ZIP Range 续传
  - v2：仅缓存 extractedFiles，触发 CD 重解析
- 驱逐检测：若文件不在 IDB 但包标记为已安装，则清除该包记录并回收 ObjectURL。

章节来源
- [song-resources.js:37-41](file://src/static/js/song-resources.js#L37-L41)
- [song-resources.js:114-132](file://src/static/js/song-resources.js#L114-L132)
- [song-resources.js:1116-1149](file://src/static/js/song-resources.js#L1116-L1149)

### ZIP Range 断点续传与流式下载
- Range 续传：解析 ZIP 中央目录，计算缺失文件，从最小 localHeaderOffset 开始 Range 请求，边下边写。
- 流式下载：作为降级方案，逐块读取 ZIP 流并解压写入，支持断点续传 checkpoint。
- 自动重试：下载失败自动重试（最多 2 次），网络中断时暂停并保留 checkpoint。

章节来源
- [song-resources.js:605-857](file://src/static/js/song-resources.js#L605-L857)
- [song-resources.js:868-918](file://src/static/js/song-resources.js#L868-L918)

### 清单更新流程与缓存失效
- 更新流程：打包工具生成 resource-packs.json 与 _headers，上传至 CDN/R2；部署后由 getManifest() 拉取最新清单。
- 缓存失效：
  - getManifest()：通过时间戳参数 ?t=Date.now() 强制绕过浏览器缓存
  - pickFastestR2()：缓存 _r2BestCache，首次测速后复用
  - 手动输入地址：在 UI 中输入自定义 R2 地址，清空 _manifestCache 并重新加载
- 备份/恢复：基于清单的资源备份与恢复，支持断点续传与进度展示。

章节来源
- [song-resources.js:173-182](file://src/static/js/song-resources.js#L173-L182)
- [song-resources.js:1844-1855](file://src/static/js/song-resources.js#L1844-L1855)
- [pack-resources.js:375-407](file://tools/pack-resources.js#L375-L407)

## 依赖关系分析
- 前端依赖：
  - fflate：ZIP 流式解压与压缩
  - IndexedDB：本地持久化
  - fetch：HTTP 请求（HEAD/GET）
- 工具链依赖：
  - pack-resources.js：生成 resource-packs.json 与 _headers
  - upload-pages.js：上传资源与清单至 Cloudflare Pages/R2

```mermaid
graph LR
SR["song-resources.js"] --> FF["fflate"]
SR --> IDB["IndexedDB"]
SR --> FETCH["fetch"]
PR["pack-resources.js"] --> OUT["resource-packs.json/_headers"]
UP["upload-pages.js"] --> CDN["Cloudflare Pages/R2"]
OUT --> CDN
```

图表来源
- [song-resources.js:274-283](file://src/static/js/song-resources.js#L274-L283)
- [pack-resources.js:375-407](file://tools/pack-resources.js#L375-L407)
- [upload-pages.js:528-571](file://tools/upload-pages.js#L528-L571)

章节来源
- [song-resources.js:274-283](file://src/static/js/song-resources.js#L274-L283)
- [pack-resources.js:375-407](file://tools/pack-resources.js#L375-L407)
- [upload-pages.js:528-571](file://tools/upload-pages.js#L528-L571)

## 性能考量
- 测速并发：pickFastestR2() 并发 HEAD 请求，减少初始化延迟
- 流式解压：ZIP 流式解压，内存峰值约等于单文件大小，避免全量 ZIP 缓冲
- 断点续传：v3 缓存 cdEntries，显著减少重复解析开销
- 缓存策略：清单与 R2 最优地址缓存，降低重复请求成本
- 网络重试：下载失败自动重试，提升稳定性

## 故障排查指南
- getManifest 失败：
  - 检查 R2 地址配置（CX_SERVERS.r2）与网络可达性
  - 查看控制台错误日志，确认 HTTP 状态码
  - 使用“手动输入地址”功能重试
- R2 测速失败：
  - 确认候选地址可 HEAD 访问
  - 检查 CDN 防火墙与 CORS 配置
- 下载中断：
  - 检查网络状态，查看暂停提示
  - 重试或继续下载，断点续传会自动恢复
- 驱逐检测：
  - 若包标记为已安装但文件丢失，系统会自动清除记录并回收 URL

章节来源
- [song-resources.js:183-186](file://src/static/js/song-resources.js#L183-L186)
- [song-resources.js:237-243](file://src/static/js/song-resources.js#L237-L243)
- [song-resources.js:902-918](file://src/static/js/song-resources.js#L902-L918)
- [song-resources.js:1116-1149](file://src/static/js/song-resources.js#L1116-L1149)

## 结论
getManifest() 通过缓存与 R2 测速优化清单获取体验，结合 ZIP Range 断点续传与流式解压实现高效的资源下载。清单数据结构清晰，版本管理明确，配合工具链自动化生成与上传，形成完整的资源管理闭环。建议在生产环境中：
- 配置多个 R2 候选地址以提升可用性
- 使用断点续传与自动重试增强稳定性
- 定期更新清单并验证 CDN 可达性

## 附录

### API 使用示例与最佳实践
- 获取清单并显示资源管理对话框
  - 调用 getManifest() 获取清单
  - 调用 showDialog() 渲染资源管理界面
  - 下载资源时自动测速并选择最优 R2
- 断点续传与暂停/继续
  - 下载过程中支持暂停与继续，断点信息保存在 IndexedDB
  - 网络异常时自动暂停并保留 checkpoint
- 备份/恢复
  - 通过备份导出将已安装资源打包为 ZIP
  - 通过恢复导入将 ZIP 中的资源还原到本地

章节来源
- [song-resources.js:1706-1888](file://src/static/js/song-resources.js#L1706-L1888)
- [song-resources.js:1890-2048](file://src/static/js/song-resources.js#L1890-L2048)
- [song-resources.js:2250-2360](file://src/static/js/song-resources.js#L2250-L2360)