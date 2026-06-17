# 应用更新API

<cite>
**本文档引用的文件**
- [app-update.js](file://src/static/js/app-update.js)
- [main_sw.js](file://src/templates/main_sw.js)
- [main_manifest.json](file://src/templates/main_manifest.json)
- [capacitor.config.json](file://capacitor.config.json)
- [generate_version.py](file://generate_version.py)
- [changelog.json](file://changelog.json)
- [app_config.json](file://output/app_config.json)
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

本文档详细记录了应用更新和版本管理功能的API规范。该系统提供了完整的跨平台更新解决方案，支持PWA、APK和iOS等多种平台的更新机制。系统采用AppUpdate命名空间封装所有更新相关功能，包括版本检查、APK下载、安装提示和更新状态监控。

系统的核心特性包括：
- 自动更新配置和强制更新策略
- 多平台更新机制差异处理
- 用户友好的更新体验实现
- 更新失败处理和回退机制
- 版本比较和变更日志展示

## 项目结构

项目采用模块化设计，主要文件组织如下：

```mermaid
graph TB
subgraph "前端静态资源"
JS[src/static/js/app-update.js]
HTML[src/static/index.html]
end
subgraph "模板文件"
SW[src/templates/main_sw.js]
MANIFEST[src/templates/main_manifest.json]
end
subgraph "配置文件"
CAPACITOR[capacitor.config.json]
VERSION[generate_version.py]
APP_CONFIG[output/app_config.json]
end
subgraph "更新相关文件"
CHANGELOG[changelog.json]
SW_TEMPLATE[src/templates/main_sw.js]
end
JS --> SW
JS --> CAPACITOR
JS --> CHANGELOG
SW --> SW_TEMPLATE
VERSION --> APP_CONFIG
```

**图表来源**
- [app-update.js:1-1250](file://src/static/js/app-update.js#L1-L1250)
- [main_sw.js:1-183](file://src/templates/main_sw.js#L1-L183)
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)

**章节来源**
- [app-update.js:1-1250](file://src/static/js/app-update.js#L1-L1250)
- [main_sw.js:1-183](file://src/templates/main_sw.js#L1-L183)
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)

## 核心组件

### AppUpdate命名空间

AppUpdate是整个更新系统的核心命名空间，提供了完整的更新管理功能。该命名空间包含以下主要组件：

#### 版本检查组件
- `checkForUpdates()`: 检查应用是否有新版本
- `compareVersion()`: 比较两个版本号的大小
- `getCurrentVersion()`: 获取当前应用版本

#### 下载组件
- `downloadApk()`: 下载APK文件
- `downloadApkWithUI()`: 带UI的APK下载
- `downloadApkBlob()`: 下载APK文件为Blob对象

#### UI组件
- `showApkUpdateDialog()`: 显示APK更新对话框
- `showPwaUpdateDialog()`: 显示PWA更新对话框
- `showGitHubUpdateDialog()`: 显示GitHub更新对话框

#### 工具组件
- `cleanupOldApks()`: 清理旧的APK文件
- `loadConfig()`: 加载配置信息
- `fillChangelogPanel()`: 填充变更日志面板

**章节来源**
- [app-update.js:179-441](file://src/static/js/app-update.js#L179-L441)
- [app-update.js:443-800](file://src/static/js/app-update.js#L443-L800)

## 架构概览

系统采用分层架构设计，支持多平台更新机制：

```mermaid
graph TB
subgraph "用户界面层"
UI[用户界面]
Dialog[更新对话框]
Toast[更新提示]
end
subgraph "业务逻辑层"
AppUpdate[AppUpdate命名空间]
VersionChecker[版本检查器]
Downloader[下载器]
Installer[安装器]
end
subgraph "平台适配层"
Capacitor[Capacitor平台]
PWA[PWA平台]
GitHub[GitHub平台]
end
subgraph "数据存储层"
LocalStorage[本地存储]
FileSystem[文件系统]
Cache[缓存]
end
UI --> AppUpdate
AppUpdate --> VersionChecker
AppUpdate --> Downloader
AppUpdate --> Installer
AppUpdate --> Capacitor
AppUpdate --> PWA
AppUpdate --> GitHub
AppUpdate --> LocalStorage
AppUpdate --> FileSystem
AppUpdate --> Cache
```

**图表来源**
- [app-update.js:179-441](file://src/static/js/app-update.js#L179-L441)
- [main_sw.js:1-183](file://src/templates/main_sw.js#L1-L183)

## 详细组件分析

### 版本检查机制

版本检查是更新系统的核心功能，支持多种平台的版本检测：

#### 版本检查流程

```mermaid
sequenceDiagram
participant User as 用户
participant AppUpdate as AppUpdate
participant VersionChecker as 版本检查器
participant Server as 服务器
participant UI as 用户界面
User->>AppUpdate : 触发版本检查
AppUpdate->>VersionChecker : 检查当前平台
VersionChecker->>Server : 获取版本信息
Server-->>VersionChecker : 返回版本数据
VersionChecker->>VersionChecker : 比较版本号
VersionChecker->>UI : 显示更新结果
UI->>User : 展示更新选项
```

**图表来源**
- [app-update.js:964-1033](file://src/static/js/app-update.js#L964-L1033)
- [app-update.js:1036-1117](file://src/static/js/app-update.js#L1036-L1117)

#### 版本比较算法

版本比较采用语义化版本控制算法，支持数字版本号的智能比较：

```mermaid
flowchart TD
Start([开始版本比较]) --> ParseV1["解析版本号 v1"]
ParseV1 --> ParseV2["解析版本号 v2"]
ParseV2 --> SplitV1["分割版本段"]
SplitV2 --> SplitV2
SplitV1 --> CompareLoop["逐段比较"]
SplitV2 --> CompareLoop
CompareLoop --> CheckSegment{"版本段比较"}
CheckSegment --> |v1 > v2| Return1["返回 1 (v1 更新)"]
CheckSegment --> |v1 < v2| ReturnNeg1["返回 -1 (v2 更新)"]
CheckSegment --> |相等| NextSegment["比较下一段"]
NextSegment --> MoreSegments{"还有版本段?"}
MoreSegments --> |是| CompareLoop
MoreSegments --> |否| Return0["返回 0 (版本相同)"]
Return1 --> End([结束])
ReturnNeg1 --> End
Return0 --> End
```

**图表来源**
- [app-update.js:256-266](file://src/static/js/app-update.js#L256-L266)

**章节来源**
- [app-update.js:964-1117](file://src/static/js/app-update.js#L964-L1117)

### APK下载和安装机制

APK下载系统提供了完整的应用内下载和安装功能，支持多种下载策略：

#### 下载流程

```mermaid
sequenceDiagram
participant User as 用户
participant AppUpdate as AppUpdate
participant Downloader as 下载器
participant Mirror as 镜像站
participant FileSystem as 文件系统
participant Installer as 安装器
User->>AppUpdate : 开始下载APK
AppUpdate->>Downloader : 配置下载参数
Downloader->>Mirror : 选择最优下载源
Mirror-->>Downloader : 返回APK数据
Downloader->>FileSystem : 分块保存文件
FileSystem-->>Downloader : 返回文件URI
Downloader->>Installer : 触发安装
Installer-->>User : 安装完成
```

**图表来源**
- [app-update.js:268-440](file://src/static/js/app-update.js#L268-L440)

#### 下载策略

系统实现了智能的下载策略，包括：

1. **多源竞速**: 自动测试多个下载源的速度，选择最优源
2. **分块下载**: 大文件采用分块下载，避免内存溢出
3. **断点续传**: 支持下载中断后的续传
4. **镜像站支持**: 提供多个镜像站作为备选下载源

**章节来源**
- [app-update.js:268-440](file://src/static/js/app-update.js#L268-L440)

### PWA更新机制

PWA平台的更新机制基于Service Worker和缓存管理：

#### PWA更新流程

```mermaid
flowchart TD
Start([PWA启动]) --> CheckVersion["检查版本信息"]
CheckVersion --> FetchVersion["获取远程版本"]
FetchVersion --> CompareVersion{"版本比较"}
CompareVersion --> |需要更新| ShowToast["显示更新提示"]
CompareVersion --> |无需更新| End([结束])
ShowToast --> UserAction{"用户操作"}
UserAction --> |点击更新| ClearCache["清理缓存"]
UserAction --> |忽略| End
ClearCache --> Refresh["刷新页面"]
Refresh --> NewCache["建立新缓存"]
NewCache --> End
```

**图表来源**
- [app-update.js:1036-1117](file://src/static/js/app-update.js#L1036-L1117)
- [main_sw.js:18-35](file://src/templates/main_sw.js#L18-L35)

**章节来源**
- [main_sw.js:1-183](file://src/templates/main_sw.js#L1-L183)

### 变更日志系统

系统提供了完整的变更日志展示功能，支持版本间的变更追踪：

#### 变更日志处理流程

```mermaid
flowchart TD
LoadChangelog[加载变更日志] --> ParseJSON[解析JSON格式]
ParseJSON --> FilterVersions[筛选版本范围]
FilterVersions --> SortVersions[按版本排序]
SortVersions --> RenderHTML[渲染HTML内容]
RenderHTML --> DisplayPanel[显示在对话框中]
subgraph "版本过滤规则"
V1[fromVer < v <= toVer]
V2[版本号倒序排列]
end
FilterVersions --> V1
FilterVersions --> V2
```

**图表来源**
- [app-update.js:656-767](file://src/static/js/app-update.js#L656-L767)

**章节来源**
- [app-update.js:656-767](file://src/static/js/app-update.js#L656-L767)
- [changelog.json:1-14](file://changelog.json#L1-L14)

## 依赖关系分析

系统各组件之间的依赖关系如下：

```mermaid
graph TB
subgraph "核心依赖"
AppUpdate[AppUpdate命名空间]
Capacitor[Capacitor插件]
FileSystem[文件系统插件]
Http[HTTP插件]
end
subgraph "平台依赖"
Android[Android平台]
iOS[iOS平台]
Web[Web平台]
end
subgraph "外部服务"
GitHub[GitHub Releases]
Cloudflare[Cloudflare Pages]
Mirror[镜像站]
end
AppUpdate --> Capacitor
AppUpdate --> FileSystem
AppUpdate --> Http
Capacitor --> Android
Capacitor --> iOS
AppUpdate --> GitHub
AppUpdate --> Cloudflare
AppUpdate --> Mirror
```

**图表来源**
- [app-update.js:11-19](file://src/static/js/app-update.js#L11-L19)
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)

**章节来源**
- [app-update.js:11-19](file://src/static/js/app-update.js#L11-L19)
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)

## 性能考虑

系统在设计时充分考虑了性能优化：

### 内存管理
- **分块写入**: APK文件采用512KB分块写入，避免大文件导致的内存溢出
- **流式下载**: 优先使用流式下载，实时处理数据块
- **渐进式UI**: 进度条采用渐进式更新，减少DOM操作频率

### 网络优化
- **多源竞速**: 自动测试多个下载源，选择最优网络路径
- **镜像站支持**: 提供多个镜像站作为备选，提高下载成功率
- **超时控制**: 合理设置连接和读取超时时间

### 缓存策略
- **版本化缓存**: Service Worker使用版本化的缓存名称
- **智能清理**: 自动清理过期的缓存和临时文件
- **增量更新**: 支持增量更新，减少不必要的资源传输

## 故障排除指南

### 常见问题及解决方案

#### 下载失败处理
当APK下载失败时，系统会：
1. 显示详细的错误信息
2. 提供在浏览器中打开下载链接的选项
3. 尝试使用镜像站进行下载
4. 记录错误日志便于调试

#### 版本检查异常
版本检查失败时的处理流程：
1. 显示"检查失败"的错误信息
2. 在状态栏显示具体的错误原因
3. 提供重试机制
4. 降级到本地版本信息

#### 安装器问题
当自动安装失败时：
1. 弹出提示告知用户手动安装
2. 显示文件保存位置
3. 提供文件管理器快捷方式
4. 记录安装失败的具体原因

**章节来源**
- [app-update.js:436-440](file://src/static/js/app-update.js#L436-L440)
- [app-update.js:643-649](file://src/static/js/app-update.js#L643-L649)

## 结论

该应用更新系统提供了完整的跨平台更新解决方案，具有以下优势：

1. **统一的API设计**: 通过AppUpdate命名空间封装所有更新功能
2. **多平台支持**: 支持PWA、APK和iOS等多种平台的更新机制
3. **用户友好**: 提供直观的更新提示和进度显示
4. **可靠性强**: 包含完善的错误处理和回退机制
5. **性能优化**: 采用多种技术优化下载和安装性能

系统的设计充分考虑了实际应用场景的需求，能够满足不同类型应用的更新管理要求。通过合理的架构设计和实现细节，为用户提供了流畅的更新体验。