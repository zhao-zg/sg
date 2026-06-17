# 下载包API

<cite>
**本文档引用的文件**
- [song-resources.js](file://src/static/js/song-resources.js)
- [resource-pack.js](file://src/static/js/resource-pack.js)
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
本文档详细说明了 `downloadPack()` 方法的API设计与实现机制。该方法负责将Cloudflare R2上的资源包进行流式下载，并通过fflate库进行实时解压，同时支持断点续传、进度监控和错误处理。文档涵盖了参数配置、返回值、异常处理以及ZIP文件流式解压的内存管理策略。

## 项目结构
该项目采用前端JavaScript模块化架构，主要功能集中在 `song-resources.js` 文件中，通过IIFE模式暴露全局API接口。资源包管理采用IndexedDB进行持久化存储，支持多种资源类型的统一管理。

```mermaid
graph TB
subgraph "前端模块"
SR[SongResources<br/>资源管理核心]
RP[CXResourcePack<br/>资源包接口]
FFLATE[fflate<br/>ZIP解压库]
end
subgraph "存储层"
IDB[IndexedDB<br/>持久化存储]
CACHE[浏览器缓存<br/>ObjectURL]
end
subgraph "网络层"
R2[R2存储桶<br/>Cloudflare R2]
PAGES[Pages服务<br/>在线资源回退]
end
SR --> FFLATE
SR --> IDB
SR --> CACHE
SR --> R2
SR --> PAGES
RP --> SR
```

**图表来源**
- [song-resources.js:16-2779](file://src/static/js/song-resources.js#L16-L2779)
- [resource-pack.js:8-23](file://src/static/js/resource-pack.js#L8-L23)

## 核心组件
本项目的核心组件包括：

### SongResources 模块
- **资源清单管理**：获取和缓存资源清单
- **下载调度**：管理并发下载任务和状态跟踪
- **存储管理**：通过IndexedDB进行文件持久化
- **进度监控**：实时进度反馈和速度计算

### 资源包接口
- **downloadPack()**：核心下载方法
- **showDialog()**：资源管理界面
- **resolveAudio()/resolvePdf()**：资源解析

**章节来源**
- [song-resources.js:16-2779](file://src/static/js/song-resources.js#L16-L2779)

## 架构概览
系统采用分层架构设计，实现了高效的资源包下载和管理机制：

```mermaid
sequenceDiagram
participant Client as 客户端应用
participant SR as SongResources
participant R2 as Cloudflare R2
participant FFLATE as fflate解压库
participant IDB as IndexedDB
Client->>SR : downloadPack(pack, onProgress, opts)
SR->>SR : 获取清单和最佳R2节点
SR->>R2 : 发起流式下载请求
R2-->>SR : 流式返回ZIP数据
SR->>FFLATE : 实时解压ZIP文件
FFLATE-->>SR : 文件数据流
SR->>IDB : 异步写入文件数据
SR-->>Client : 进度回调通知
Note over SR,IDB : 支持断点续传和错误恢复
```

**图表来源**
- [song-resources.js:294-435](file://src/static/js/song-resources.js#L294-L435)

## 详细组件分析

### downloadPack() 方法详解

#### 方法签名与返回值
```javascript
function downloadPack(pack, onProgress, opts) {
    // 返回Promise<void>
}
```

#### 参数配置

**pack 对象结构**
- `id`: 资源包唯一标识符
- `type`: 资源类型（mp3/pdf/combined等）
- `bookLetter`: 诗歌本字母标识
- `file`: ZIP文件相对路径
- `sizeBytes`: 文件大小（字节）

**onProgress 回调函数**
- 参数：`(ratio, speedKBs, stage)`
- `ratio`: 下载进度比例（0-1）
- `speedKBs`: 实时下载速度（KB/s）
- `stage`: 当前阶段标识

**opts 选项对象**
- `signal`: AbortSignal（用于取消/暂停）
- `extractedFiles`: 已提取文件列表（断点续传）

#### 流式下载实现机制

```mermaid
flowchart TD
Start([开始下载]) --> Init["初始化解压器<br/>创建IDB写入队列"]
Init --> Fetch["发起fetch请求<br/>获取ReadableStream"]
Fetch --> Stream{"存在ReadableStream?"}
Stream --> |是| Pump["循环读取数据块<br/>实时推送解压器"]
Stream --> |否| Buffer["读取完整缓冲区<br/>推送解压器"]
Pump --> Progress["更新进度和速度<br/>计算下载速率"]
Progress --> Unzip["fflate实时解压<br/>边下边写"]
Buffer --> Unzip
Unzip --> Write["异步写入IndexedDB<br/>批量提交优化"]
Write --> Checkpoint["定期保存断点<br/>文件级checkpoint"]
Checkpoint --> Done{"下载完成?"}
Done --> |否| Pump
Done --> |是| Finalize["写入安装记录<br/>清理临时数据"]
Finalize --> End([完成])
```

**图表来源**
- [song-resources.js:341-435](file://src/static/js/song-resources.js#L341-L435)

#### ZIP文件流式解压过程

**解压器配置**
- 使用 `fflate.Unzip` 实例
- 注册 `UnzipInflate` 解压器
- 支持DEFLATE和STORE压缩算法

**内存管理策略**
- **零拷贝优化**：直接使用 `Uint8Array` 进行数据传输
- **分块处理**：避免一次性加载整个ZIP到内存
- **及时释放**：解压完成后立即释放临时缓冲区

**解压流程**
1. 监听 `unzip.onfile` 事件获取文件流
2. 对于已提取文件执行跳过逻辑
3. 收集文件数据块并合并
4. 异步写入IndexedDB存储
5. 定期保存断点信息

#### 断点续传机制

**checkpoint 策略**
- 文件级断点：记录已提取文件列表
- 定期保存：每处理10个文件保存一次
- 支持 v2/v3 格式兼容

**续传流程**
1. 读取断点数据
2. 构建已提取文件集合
3. 跳过已存在的文件
4. 继续下载剩余文件

#### 错误处理与异常恢复

**错误类型分类**
- **网络错误**：超时、连接失败
- **解压错误**：ZIP格式损坏
- **存储错误**：IndexedDB写入失败
- **用户中断**：AbortSignal触发

**恢复机制**
- 自动重试：最多2次重试间隔1.5秒
- 断点保留：错误发生时保存当前进度
- 用户中断：区分用户暂停和网络错误

**章节来源**
- [song-resources.js:294-435](file://src/static/js/song-resources.js#L294-L435)
- [song-resources.js:867-918](file://src/static/js/song-resources.js#L867-L918)

### 下载状态管理

#### 并发控制
- **任务队列**：按包顺序处理，避免并发冲突
- **进度聚合**：多包下载时计算总体进度
- **资源隔离**：每个包使用独立的AbortController

#### 状态跟踪
- **活跃下载表**：维护当前进行中的下载任务
- **UI绑定**：实时更新资源管理界面
- **悬浮指示器**：后台下载状态可视化

#### 网络异常恢复

```mermaid
stateDiagram-v2
[*] --> 下载中
下载中 --> 暂停中 : 用户中断
下载中 --> 网络错误 : 连接失败
下载中 --> 完成 : 正常结束
暂停中 --> 下载中 : 用户继续
网络错误 --> 重试中 : 自动重试
网络错误 --> 暂停中 : 用户取消
重试中 --> 下载中 : 重试成功
重试中 --> 暂停中 : 重试耗尽
完成 --> [*]
```

**图表来源**
- [song-resources.js:2004-2035](file://src/static/js/song-resources.js#L2004-L2035)

**章节来源**
- [song-resources.js:1948-2143](file://src/static/js/song-resources.js#L1948-L2143)

## 依赖关系分析

### 外部依赖
- **fflate**: ZIP解压库，提供流式解压能力
- **IndexedDB**: 浏览器原生数据库，用于文件存储
- **Fetch API**: 现代网络请求API
- **ReadableStream**: 浏览器流式数据处理

### 内部模块依赖

```mermaid
graph LR
SR[SongResources] --> FFLATE[fflate解压库]
SR --> IDB[IndexedDB封装]
SR --> UTIL[工具函数]
FFLATE --> UNZIP[Unzip类]
FFLATE --> INFLATE[UnzipInflate]
IDB --> OPEN[数据库打开]
IDB --> PUT[批量写入]
IDB --> GET[数据读取]
UTIL --> SPEED[速度计算]
UTIL --> CHECKPOINT[断点管理]
```

**图表来源**
- [song-resources.js:65-146](file://src/static/js/song-resources.js#L65-L146)

**章节来源**
- [song-resources.js:16-2779](file://src/static/js/song-resources.js#L16-L2779)

## 性能考虑

### 内存优化策略
- **流式处理**：避免一次性加载整个ZIP文件
- **分块读取**：使用4MB分块读取大型文件
- **及时释放**：解压完成后立即释放临时缓冲区
- **批量写入**：减少IndexedDB事务次数

### 网络优化
- **R2测速**：并发HEAD请求选择最优节点
- **断点续传**：避免重复下载已获取的数据
- **进度预估**：基于Content-Length计算准确进度

### 存储优化
- **零拷贝**：直接使用原始缓冲区避免复制
- **索引优化**：合理设计存储结构提高查询效率
- **垃圾回收**：及时清理不再使用的ObjectURL

## 故障排除指南

### 常见问题诊断

**下载卡住**
- 检查网络连接状态
- 验证R2存储桶可访问性
- 查看浏览器开发者工具Network面板

**解压失败**
- 验证ZIP文件完整性
- 检查fflate库版本兼容性
- 确认磁盘空间充足

**存储错误**
- 清理IndexedDB存储空间
- 检查浏览器隐私模式限制
- 验证存储权限配置

### 调试技巧
- 启用详细日志输出
- 使用浏览器性能分析工具
- 监控内存使用情况
- 检查断点数据完整性

**章节来源**
- [song-resources.js:428-435](file://src/static/js/song-resources.js#L428-L435)

## 结论
`downloadPack()` 方法实现了高效、可靠的资源包下载机制，通过流式处理、断点续传和智能错误恢复，为用户提供流畅的离线资源体验。其设计充分考虑了移动端设备的性能限制，采用了多项内存优化策略，确保在有限资源环境下也能稳定运行。

该API的设计体现了现代Web开发的最佳实践，结合了流式处理、异步编程和错误处理的成熟模式，为类似的应用场景提供了可复用的解决方案框架。