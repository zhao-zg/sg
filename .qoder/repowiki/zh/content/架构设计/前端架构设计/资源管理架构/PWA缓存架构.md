# PWA缓存架构

<cite>
**本文档引用的文件**
- [sw.js](file://src/static/sw.js)
- [main_sw.js](file://src/templates/main_sw.js)
- [index.html](file://src/static/index.html)
- [app-update.js](file://src/static/js/app-update.js)
- [song-resources.js](file://src/static/js/song-resources.js)
- [song-app.js](file://src/static/js/song-app.js)
- [resource-pack.js](file://src/static/js/resource-pack.js)
- [main_manifest.json](file://src/templates/main_manifest.json)
- [package.json](file://package.json)
- [capacitor.config.json](file://capacitor.config.json)
</cite>

## 更新摘要
**变更内容**
- 更新离线功能架构：实现IndexedDB和Cache API的深度集成
- 新增多层缓存策略：预缓存、动态缓存、离线降级的完整体系
- 增强版本化缓存管理：支持自动清理机制和缓存版本控制
- 优化离线资源管理：实现断点续传、批量写入和持久化存储
- 完善缓存清理策略：支持Selective Cache API清理和IndexedDB清理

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

## 简介
本文件系统性梳理该诗歌应用的PWA缓存架构，重点覆盖：
- Service Worker注册与生命周期
- 缓存策略配置（预缓存、动态缓存、离线回退）
- 离线模式实现机制（导航请求降级、离线页面展示）
- 资源预缓存与动态缓存更新
- 缓存版本管理与强制更新
- 缓存清理策略与性能优化
- 网络探测与资源回退策略
- **新增**：IndexedDB与Cache API深度集成的多层缓存架构

## 项目结构
该应用采用"前端静态资源 + Service Worker + 应用脚本 + 离线存储"的组合架构，核心文件分布如下：
- Service Worker：双份实现，分别服务于不同场景
  - 面向PWA的静态资源缓存：[sw.js](file://src/static/sw.js)
  - 面向主应用的动态缓存与离线管理：[main_sw.js](file://src/templates/main_sw.js)
- 应用入口与注册：[index.html](file://src/static/index.html)
- 离线资源管理（IndexedDB + R2）：[song-resources.js](file://src/static/js/song-resources.js)
- APK更新与下载（Capacitor环境）：[app-update.js](file://src/static/js/app-update.js)
- Manifest与构建配置：[main_manifest.json](file://src/templates/main_manifest.json)、[package.json](file://package.json)、[capacitor.config.json](file://capacitor.config.json)

```mermaid
graph TB
A["index.html<br/>注册Service Worker"] --> B["sw.js<br/>PWA静态缓存"]
A --> C["main_sw.js<br/>动态缓存/离线管理"]
A --> D["song-resources.js<br/>离线资源管理"]
A --> E["app-update.js<br/>APK更新"]
F["main_manifest.json<br/>PWA清单"] --> A
G["package.json<br/>构建脚本"] --> A
H["capacitor.config.json<br/>Capacitor配置"] --> E
I["IndexedDB<br/>持久化存储"] --> D
J["Cache API<br/>浏览器缓存"] --> C
```

**图表来源**
- [index.html:569-577](file://src/static/index.html#L569-L577)
- [sw.js:1-74](file://src/static/sw.js#L1-L74)
- [main_sw.js:1-183](file://src/templates/main_sw.js#L1-L183)
- [song-resources.js:1-200](file://src/static/js/song-resources.js#L1-L200)
- [app-update.js:1-120](file://src/static/js/app-update.js#L1-L120)
- [main_manifest.json:1-37](file://src/templates/main_manifest.json#L1-L37)
- [package.json:1-37](file://package.json#L1-L37)
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)

**章节来源**
- [index.html:569-577](file://src/static/index.html#L569-L577)
- [sw.js:1-74](file://src/static/sw.js#L1-L74)
- [main_sw.js:1-183](file://src/templates/main_sw.js#L1-L183)

## 核心组件
- Service Worker（PWA静态缓存）：负责预缓存核心资源、拦截同域请求、缓存优先策略、激活期清理旧缓存。
- Service Worker（动态缓存/离线管理）：基于版本号的缓存命名、URL规范化、网络优先/缓存优先混合策略、超时控制、离线页面降级。
- 应用入口与注册：在非原生环境下注册sw.js；内置PWA缓存管理器，负责全量缓存、版本检查与更新。
- 离线资源管理：通过IndexedDB持久化存储离线资源，结合R2测速与断点续传，支持MP3/PDF离线播放。
- APK更新：在Capacitor环境中提供APK下载、安装与版本比较能力。

**章节来源**
- [sw.js:1-74](file://src/static/sw.js#L1-L74)
- [main_sw.js:1-183](file://src/templates/main_sw.js#L1-L183)
- [index.html:579-741](file://src/static/index.html#L579-L741)
- [song-resources.js:1-200](file://src/static/js/song-resources.js#L1-L200)
- [app-update.js:1-120](file://src/static/js/app-update.js#L1-L120)

## 架构总览
该应用的PWA缓存架构分为两条主线：
- PWA主线：通过sw.js实现静态资源的预缓存与拦截缓存；通过index.html中的pwaCache模块实现全量缓存与版本管理。
- 动态离线主线：通过main_sw.js实现更灵活的URL规范化、网络优先策略、超时与离线降级；配合song-resources.js实现离线资源的IndexedDB存储与R2下载。

```mermaid
sequenceDiagram
participant U as "用户"
participant H as "index.html"
participant SW as "sw.js/main_sw.js"
participant C as "浏览器缓存"
participant IDB as "IndexedDB"
participant R2 as "R2存储"
U->>H : 访问应用
H->>SW : 注册Service Worker
alt PWA静态缓存
SW->>C : 预缓存核心资源
U->>SW : 发起请求
SW->>C : 命中则返回缓存
SW->>R2 : 未命中则网络获取
else 动态离线缓存
SW->>SW : URL规范化/网络优先策略
SW->>C : 写入缓存
SW-->>U : 返回响应
opt 离线降级
SW-->>U : 返回离线页面
end
end
U->>IDB : 离线资源管理MP3/PDF
IDB->>R2 : 断点续传下载
```

**图表来源**
- [index.html:569-577](file://src/static/index.html#L569-L577)
- [sw.js:24-73](file://src/static/sw.js#L24-L73)
- [main_sw.js:76-135](file://src/templates/main_sw.js#L76-L135)
- [song-resources.js:1-200](file://src/static/js/song-resources.js#L1-L200)

## 详细组件分析

### Service Worker（PWA静态缓存）：sw.js
- 预缓存策略
  - 缓存名固定，核心资源列表明确，包括HTML、CSS、JS、图标、JSON等。
  - 安装阶段一次性addAll，保证首次加载性能。
- 激活策略
  - 激活时清理旧缓存，确保版本切换后资源一致性。
- 请求拦截策略
  - 跨域请求直接放行，避免跨域拦截导致的问题。
  - PDF文件直接走网络，避免缓存大体积二进制文件。
  - 同域JSON分类资源采用"缓存优先 + 后台刷新"策略，提升交互响应。
  - 其余同域资源采用"缓存优先 + 网络回写"，保证离线可用且能及时更新。

```mermaid
flowchart TD
Start(["请求进入"]) --> CheckOrigin["是否同域?"]
CheckOrigin --> |否| Pass["放行网络"]
CheckOrigin --> |是| CheckPDF["是否PDF?"]
CheckPDF --> |是| Pass
CheckPDF --> |否| CheckJSON["是否分类JSON?"]
CheckJSON --> |是| CacheFirst["缓存优先 + 后台刷新"]
CheckJSON --> |否| Mixed["缓存优先 + 网络回写"]
CacheFirst --> End(["返回响应"])
Mixed --> End
Pass --> End
```

**图表来源**
- [sw.js:40-73](file://src/static/sw.js#L40-L73)

**章节来源**
- [sw.js:1-74](file://src/static/sw.js#L1-L74)

### Service Worker（动态缓存/离线管理）：main_sw.js
- 版本化缓存
  - 缓存名包含版本号，升级时自动淘汰旧缓存，强制取新资源。
- URL规范化
  - 处理中文路径、index.html省略、目录末尾斜杠等，提升缓存命中率。
- 请求拦截策略
  - 网络优先文件（版本/目录文件）：优先网络，失败时降级缓存。
  - 安装/更新时使用cache:'no-cache'的请求，避免双重写缓存竞争。
  - 其他请求：缓存优先，未命中则网络获取并写入缓存，支持超时控制。
- 离线降级
  - 导航请求失败时返回离线HTML，改善离线体验。
- 管理消息
  - 支持清理全部缓存、清理特定缓存、查询缓存状态等消息指令。

```mermaid
flowchart TD
S(["fetch事件"]) --> Method["是否GET请求?"]
Method --> |否| End1["忽略"]
Method --> |是| Normalize["URL规范化"]
Normalize --> NetOnly["是否网络优先文件?"]
NetOnly --> |是| NetFirst["网络优先 + 失败降级缓存"]
NetOnly --> |否| NoCache["是否no-cache请求?"]
NoCache --> |是| End2["忽略"]
NoCache --> |否| CacheFirst["缓存优先"]
CacheFirst --> Hit{"缓存命中?"}
Hit --> |是| ReturnCache["返回缓存"]
Hit --> |否| FetchNet["网络获取 + 超时控制"]
FetchNet --> WriteCache["写入缓存"]
WriteCache --> ReturnNet["返回网络响应"]
NetFirst --> CatchErr{"异常?"}
CatchErr --> |是| TryCache["尝试缓存/规范化缓存"]
TryCache --> ReturnFallback["返回离线页面(导航)"]
CatchErr --> |否| ReturnNet
ReturnCache --> End3["结束"]
ReturnNet --> End3
ReturnFallback --> End3
```

**图表来源**
- [main_sw.js:76-135](file://src/templates/main_sw.js#L76-L135)

**章节来源**
- [main_sw.js:1-183](file://src/templates/main_sw.js#L1-L183)

### 应用入口与注册：index.html
- Service Worker注册
  - 在非原生环境下注册sw.js，并尝试触发更新。
- PWA缓存管理器
  - buildUrlList：构建全量缓存URL列表（核心资源 + 各诗歌本JSON + 部分JS）。
  - cacheAll：遍历URL列表，使用no-cache获取并写入缓存，支持进度回调。
  - install：根据模式（安装/更新）清理旧缓存并全量缓存，最后写入本地版本。
  - checkOnStartup：启动时检查远端版本，首次安装自动弹出进度框，有新版本时提示更新。
  - clearCache：清理指定缓存名。
  - showUpdateProgress：展示安装/更新进度对话框。
- 页面记忆与离线横幅
  - 保存/恢复页面路由，离线横幅提示首次安装缓存。

```mermaid
sequenceDiagram
participant App as "应用初始化"
participant Cache as "pwaCache"
participant SW as "Service Worker"
participant Local as "本地存储"
App->>SW : 注册sw.js
App->>Cache : checkOnStartup()
Cache->>Cache : fetchRemoteVersion()
alt 首次安装
Cache->>Cache : showInstallProgress("install")
Cache->>Cache : cacheAll(onProgress)
Cache->>Local : setLocalVersion(version)
else 有新版本
Cache->>App : silentCheckUpdate()
end
```

**图表来源**
- [index.html:569-577](file://src/static/index.html#L569-L577)
- [index.html:579-741](file://src/static/index.html#L579-L741)

**章节来源**
- [index.html:569-752](file://src/static/index.html#L569-L752)

### 离线资源管理：song-resources.js
- 存储与持久化
  - 请求持久化存储，大幅降低iOS PWA下IndexedDB被系统回收的概率。
- 网络可达性探测
  - 启动时探测resourcePages，作为后续在线/离线行为的依据。
- IndexedDB操作
  - files/packs/temp三个对象仓库，支持批量写入、断点续传checkpoint、按前缀删除等。
- 清单与R2测速
  - 通过R2地址数组进行竞速选择，提升下载稳定性与速度。
- 断点续传与并发控制
  - 通过临时存储记录已接收字节，支持断点续传；批量写入提升性能。
- 多层缓存策略
  - **新增**：实现IndexedDB与Cache API的深度集成，支持离线资源的多层缓存管理。
  - **新增**：支持文件级断点续传（v2/v3格式），提升下载可靠性。
  - **新增**：实现ZIP Range断点续传，支持随机访问和续传。

```mermaid
flowchart TD
Init(["初始化"]) --> Persist["请求持久化存储"]
Persist --> Probe["探测网络可达性"]
Probe --> OpenDB["打开IndexedDB"]
OpenDB --> GetManifest["获取清单并测速R2"]
GetManifest --> Download["下载资源包"]
Download --> Checkpoint["写入断点续传checkpoint"]
Checkpoint --> BatchWrite["批量写入files仓库"]
BatchWrite --> Cleanup["清理临时记录"]
Cleanup --> Done(["完成"])
```

**图表来源**
- [song-resources.js:19-200](file://src/static/js/song-resources.js#L19-L200)

**章节来源**
- [song-resources.js:1-2779](file://src/static/js/song-resources.js#L1-L2779)

### APK更新（Capacitor环境）：app-update.js
- 下载策略
  - 优先使用fetch流式下载，支持实时进度与速度计算；失败时降级到CapacitorHttp。
  - GitHub URL支持多镜像竞速测速，选择最优线路。
- 文件写入
  - 分块写入Filesystem，避免大文件经Capacitor桥传输导致内存溢出。
- 安装与回退
  - 优先使用ApkInstaller插件；失败时引导用户手动安装。
- UI与对话框
  - 提供下载进度对话框、更新对话框、Changelog渲染等。

**章节来源**
- [app-update.js:1-1250](file://src/static/js/app-update.js#L1-L1250)

## 依赖关系分析
- Service Worker与应用入口
  - index.html注册sw.js并在启动时调用pwaCache进行版本检查与缓存。
- 离线资源与R2
  - song-resources.js通过R2地址数组进行测速与下载，结合IndexedDB持久化。
- Capacitor集成
  - app-update.js依赖Capacitor插件（Filesystem、App、SplashScreen等）实现APK下载与安装。
- 构建与发布
  - package.json定义构建脚本，capacitor.config.json配置Capacitor参数。

```mermaid
graph LR
Index["index.html"] --> SW1["sw.js"]
Index --> SW2["main_sw.js"]
Index --> PWA["pwaCache"]
PWA --> Caches["浏览器缓存"]
Index --> SR["song-resources.js"]
SR --> IDB["IndexedDB"]
SR --> R2["R2存储"]
AppUpdate["app-update.js"] --> FS["Filesystem"]
AppUpdate --> App["App"]
AppUpdate --> SS["SplashScreen"]
```

**图表来源**
- [index.html:569-752](file://src/static/index.html#L569-L752)
- [sw.js:1-74](file://src/static/sw.js#L1-L74)
- [main_sw.js:1-183](file://src/templates/main_sw.js#L1-L183)
- [song-resources.js:1-2779](file://src/static/js/song-resources.js#L1-L2779)
- [app-update.js:1-1250](file://src/static/js/app-update.js#L1-L1250)

**章节来源**
- [package.json:1-37](file://package.json#L1-L37)
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)

## 性能考量
- 缓存命中率优化
  - URL规范化减少缓存键差异，提升命中率。
  - 分类JSON采用缓存优先策略，结合后台刷新，兼顾响应与新鲜度。
- 超时与回退
  - fetch请求设置超时，避免长时间阻塞；导航失败时返回离线页面，保障用户体验。
- 离线资源管理
  - IndexedDB批量写入、断点续传、持久化存储，降低资源丢失风险。
  - **新增**：实现ZIP Range断点续传，支持随机访问和续传，提升下载效率。
  - **新增**：多层缓存策略，结合Cache API和IndexedDB，提升离线可用性。
- 下载优化
  - fetch流式下载与CapacitorHttp降级策略，结合竞速测速，提升下载稳定性。
- 构建与部署
  - 通过构建脚本自动化生成资源包与打包，减少人工干预。

## 故障排查指南
- Service Worker未生效
  - 检查index.html中的注册逻辑与作用域配置。
  - 确认HTTPS环境与正确的scope路径。
- 缓存未更新
  - 确认main_sw.js的版本化缓存命名与激活期清理逻辑。
  - 检查pwaCache的checkOnStartup流程与版本比较。
- 离线资源缺失
  - 检查song-resources.js的网络探测与R2测速结果。
  - 确认IndexedDB对象仓库创建与批量写入成功。
  - **新增**：检查断点续传checkpoint是否正确保存和恢复。
  - **新增**：验证ZIP Range断点续传功能是否正常工作。
- APK下载失败
  - 检查app-update.js的下载策略与镜像配置。
  - 确认Capacitor插件可用性与权限设置。

**章节来源**
- [index.html:569-752](file://src/static/index.html#L569-L752)
- [main_sw.js:23-35](file://src/templates/main_sw.js#L23-L35)
- [song-resources.js:1-2779](file://src/static/js/song-resources.js#L1-L2779)
- [app-update.js:1-1250](file://src/static/js/app-update.js#L1-L1250)

## 结论
该诗歌应用的PWA缓存架构通过双SW策略实现了静态资源与动态离线资源的协同管理：
- sw.js专注于PWA静态缓存与基础拦截；
- main_sw.js提供版本化、规范化、超时与离线降级的高级缓存能力；
- index.html中的pwaCache模块负责全量缓存与版本管理；
- song-resources.js通过IndexedDB与R2实现离线资源的可靠存储与高效下载，**新增**：实现多层缓存策略和断点续传功能；
- app-update.js在Capacitor环境下提供APK更新能力。

**新增特性总结**：
- **IndexedDB与Cache API深度集成**：实现离线资源的多层缓存管理
- **断点续传机制**：支持文件级和ZIP Range断点续传，提升下载可靠性
- **多层缓存策略**：预缓存、动态缓存、离线降级的完整体系
- **版本化缓存管理**：自动清理机制和缓存版本控制
- **持久化存储**：大幅降低iOS PWA下IndexedDB被系统回收的概率

整体架构在保证离线可用性的同时，兼顾了性能与用户体验，并提供了完善的故障排查与优化空间。