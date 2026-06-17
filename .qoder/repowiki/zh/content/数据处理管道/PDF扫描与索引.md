# PDF扫描与索引

<cite>
**本文档引用的文件**
- [scan-songs.js](file://tools/scan-songs.js)
- [package.json](file://package.json)
- [app_config.json](file://output/app_config.json)
- [main.py](file://main.py)
- [merge-hymn-info.js](file://tools/merge-hymn-info.js)
- [song-app.js](file://src/static/js/song-app.js)
- [song-resources.js](file://src/static/js/speech.js)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能考虑](#性能考虑)
8. [故障排除指南](#故障排除指南)
9. [结论](#结论)
10. [附录](#附录)

## 简介
本文件面向“PDF扫描与索引”功能，聚焦于工具脚本 scan-songs.js 的工作原理与实现细节。内容涵盖：
- 如何递归扫描资源目录中的PDF文件
- 如何解析文件名中的数字编号与变体标识
- 如何提取文本内容并进行分类索引
- 扫描流程的实现细节（文件系统遍历、正则表达式匹配、异步处理机制、错误处理策略）
- 分类顺序配置、输出格式规范与索引文件结构
- PDF解析依赖的安装指南与故障排除方法

## 项目结构
与扫描与索引功能直接相关的文件与职责如下：
- tools/scan-songs.js：主扫描脚本，负责遍历资源目录、解析文件名、提取PDF文本、生成分类与索引文件
- package.json：定义脚本命令与依赖（含 pdf-parse）
- output/app_config.json：提供应用版本信息，用于索引文件的版本标注
- main.py：在构建流程中调用 scan-songs.js，并将输出同步回前端静态资源目录
- tools/merge-hymn-info.js：在扫描完成后合并富数据（来自 resource/raw/ 的元数据）
- src/static/js/song-app.js 与 src/static/js/speech.js：前端展示与排序逻辑，体现索引结构的使用方式

```mermaid
graph TB
A["tools/scan-songs.js<br/>扫描与索引主脚本"] --> B["output/songs/*.json<br/>分类索引文件"]
A --> C["output/songs/index.json<br/>全局索引文件"]
A --> D["output/app_config.json<br/>应用版本信息"]
E["main.py<br/>构建流程入口"] --> A
F["tools/merge-hymn-info.js<br/>富数据合并"] --> B
G["src/static/js/song-app.js<br/>前端排序与展示"] --> B
H["src/static/js/speech.js<br/>前端资源管理"] --> B
```

图表来源
- [scan-songs.js](file://tools/scan-songs.js)
- [main.py](file://main.py)
- [merge-hymn-info.js](file://tools/merge-hymn-info.js)
- [song-app.js](file://src/static/js/song-app.js)
- [speech.js](file://src/static/js/speech.js)

章节来源
- [scan-songs.js](file://tools/scan-songs.js)
- [package.json](file://package.json)
- [app_config.json](file://output/app_config.json)
- [main.py](file://main.py)

## 核心组件
- 扫描器（scan-songs.js）
  - 递归遍历资源目录，按分类顺序筛选有效目录
  - 解析PDF文件名中的编号与变体，构造歌曲对象
  - 异步提取PDF文本，过滤无文本或文本过短的文件
  - 生成每个分类的JSON文件与全局索引文件
- 构建流程（main.py）
  - 在需要时调用扫描脚本，随后合并富数据并同步输出到前端静态目录
- 前端展示（song-app.js、speech.js）
  - 展示索引文件中的分类与歌曲信息，支持排序与显示编号标签

章节来源
- [scan-songs.js](file://tools/scan-songs.js)
- [main.py](file://main.py)
- [song-app.js](file://src/static/js/song-app.js)
- [speech.js](file://src/static/js/speech.js)

## 架构总览
扫描与索引的整体流程如下：

```mermaid
sequenceDiagram
participant Dev as "开发者"
participant CLI as "npm 脚本"
participant Scan as "scan-songs.js"
participant FS as "文件系统"
participant Parser as "pdf-parse"
participant Merge as "merge-hymn-info.js"
participant Build as "main.py"
participant Front as "前端展示"
Dev->>CLI : 运行 npm run scan : songs
CLI->>Scan : 执行主函数 main()
Scan->>FS : 读取资源目录与子目录
Scan->>Scan : 解析文件名编号与变体
Scan->>Parser : 异步提取PDF文本
Parser-->>Scan : 返回文本结果
Scan->>FS : 写入分类JSON与全局索引
Dev->>Build : 触发构建可选 --rescan
Build->>Scan : 调用扫描脚本
Build->>Merge : 合并富数据
Merge-->>Build : 输出合并后的歌曲数据
Build->>Front : 同步输出到前端静态目录
```

图表来源
- [scan-songs.js](file://tools/scan-songs.js)
- [merge-hymn-info.js](file://tools/merge-hymn-info.js)
- [main.py](file://main.py)

## 详细组件分析

### 扫描器：scan-songs.js
- 目录与路径
  - 根目录与资源目录、输出目录均采用绝对路径拼接，确保跨平台一致性
  - 输出目录不存在时自动创建
- 分类顺序
  - 固定分类顺序数组，优先输出配置中的分类，再输出其他分类
- 文件系统遍历
  - 读取资源根目录下的一级子目录作为分类
  - 对每个分类下的二级子目录进行扫描，仅处理PDF文件
- 文件名解析
  - 使用正则表达式从文件名中提取编号与变体，支持负数与可选变体
  - 解析失败的文件会被跳过并记录警告
- 文本提取
  - 若未安装pdf-parse，则跳过文本提取并给出警告
  - 通过pdf-parse读取PDF文本，屏蔽特定字体相关警告
  - 文本长度阈值过滤，仅保留有效文本
- 排序与输出
  - 按编号与变体排序
  - 为每个分类生成独立JSON文件，包含分类元信息与歌曲列表
  - 生成全局索引文件，包含版本、日期、总数与分类摘要
- 错误处理
  - 依赖缺失时记录警告
  - 文本提取异常时返回无文本状态
  - 主流程捕获异常并退出

```mermaid
flowchart TD
Start(["开始"]) --> CheckDeps["检查 pdf-parse 依赖"]
CheckDeps --> ListCats["列出可用分类目录"]
ListCats --> OrderCats["按固定顺序排列分类"]
OrderCats --> LoopCats{"遍历分类"}
LoopCats --> ReadSubDirs["读取二级子目录"]
ReadSubDirs --> FilterPDF["筛选PDF文件"]
FilterPDF --> ParseName["正则解析编号与变体"]
ParseName --> ExtractText{"可提取文本？"}
ExtractText --> |是| BuildSong["构建歌曲对象含文本"]
ExtractText --> |否| BuildSongNoText["构建歌曲对象无文本"]
BuildSong --> Sort["按编号与变体排序"]
BuildSongNoText --> Sort
Sort --> WriteCat["写入分类JSON"]
WriteCat --> CollectIndex["收集分类摘要"]
CollectIndex --> LoopCats
LoopCats --> |结束| WriteIndex["写入全局索引JSON"]
WriteIndex --> End(["结束"])
```

图表来源
- [scan-songs.js](file://tools/scan-songs.js)

章节来源
- [scan-songs.js](file://tools/scan-songs.js)

### 构建流程：main.py
- 在构建过程中，根据参数决定是否重新扫描PDF文件系统
- 调用扫描脚本生成索引后，执行富数据合并脚本
- 将输出目录中的JSON文件同步到前端静态目录，便于提交与后续构建

```mermaid
sequenceDiagram
participant Build as "main.py"
participant Scan as "scan-songs.js"
participant Merge as "merge-hymn-info.js"
Build->>Build : 解析 --rescan 参数
alt 需要重新扫描
Build->>Scan : 执行扫描脚本
Scan-->>Build : 生成 output/songs/*
end
Build->>Merge : 合并富数据来自 resource/raw/
Merge-->>Build : 输出合并后的歌曲数据
Build->>Build : 同步 output/songs/* → src/static/songs/
```

图表来源
- [main.py](file://main.py)
- [scan-songs.js](file://tools/scan-songs.js)
- [merge-hymn-info.js](file://tools/merge-hymn-info.js)

章节来源
- [main.py](file://main.py)

### 前端展示：song-app.js 与 speech.js
- 前端排序与展示逻辑体现了索引结构的使用方式，包括编号与变体的排序规则
- 资源管理界面展示了蓝版PDF、白版PDF与MP3等资源的组织方式

章节来源
- [song-app.js](file://src/static/js/song-app.js)
- [speech.js](file://src/static/js/speech.js)

## 依赖关系分析
- 依赖声明
  - pdf-parse：用于从PDF中提取文本
  - pdfjs-dist：用于构建阶段复制PDF.js资源
- 脚本命令
  - npm run scan:songs：执行扫描脚本
  - npm run build:data：先扫描再合并富数据
- 版本信息
  - 从 app_config.json 读取应用版本，写入全局索引文件

```mermaid
graph LR
Pkg["package.json"] --> Dep1["pdf-parse"]
Pkg --> Dep2["pdfjs-dist"]
Scan["tools/scan-songs.js"] --> Dep1
Build["main.py"] --> Scan
Index["output/songs/index.json"] --> Ver["app_config.json: version"]
```

图表来源
- [package.json](file://package.json)
- [scan-songs.js](file://tools/scan-songs.js)
- [app_config.json](file://output/app_config.json)
- [main.py](file://main.py)

章节来源
- [package.json](file://package.json)
- [scan-songs.js](file://tools/scan-songs.js)
- [app_config.json](file://output/app_config.json)
- [main.py](file://main.py)

## 性能考虑
- 异步处理
  - 文本提取采用异步模式，避免阻塞事件循环
- 文本过滤
  - 仅保留有效文本（长度阈值），减少无效数据处理
- 日志与进度
  - 控制台输出扫描进度与统计信息，便于监控
- I/O优化
  - 一次性读取目录列表，减少重复I/O操作

## 故障排除指南
- 依赖缺失
  - 现象：启动时提示未安装 pdf-parse，跳过文本提取
  - 处理：安装依赖后重试
  - 参考：脚本内对依赖缺失的处理与警告输出
- 字体相关警告
  - 现象：控制台出现字体相关警告
  - 处理：脚本内部已屏蔽特定字体警告，不影响功能
- 文件名不符合规范
  - 现象：部分PDF被跳过
  - 处理：确保文件名为“编号[-变体].pdf”，编号支持负数
- 输出目录权限
  - 现象：无法写入索引文件
  - 处理：确认输出目录存在且具有写权限
- 构建流程中断
  - 现象：构建脚本执行失败
  - 处理：检查扫描脚本返回码，必要时添加 --rescan 参数重新扫描

章节来源
- [scan-songs.js](file://tools/scan-songs.js)
- [main.py](file://main.py)

## 结论
scan-songs.js 提供了完整的PDF扫描与索引能力，结合构建流程与前端展示，形成了从资源采集到用户呈现的闭环。其设计重点在于：
- 明确的分类顺序与稳定的输出结构
- 健壮的文件名解析与文本提取机制
- 清晰的错误处理与日志输出
- 与构建流程及前端展示的无缝衔接

## 附录

### 输出格式规范
- 分类文件（output/songs/{分类名}.json）
  - 包含 id、name、total、songs 数组
  - songs 数组元素包含 no、noStr、path、hasText、variant（可选）、rawText（可选）
- 全局索引文件（output/songs/index.json）
  - 包含 version、generated、total、categories
  - categories 数组元素包含 id、name、total

章节来源
- [scan-songs.js](file://tools/scan-songs.js)

### 安装与运行
- 安装依赖
  - 安装 pdf-parse 以启用PDF文本提取
- 运行扫描
  - 通过 npm run scan:songs 执行扫描
  - 通过 npm run build-data 执行扫描与富数据合并
- 构建流程
  - 使用 main.py 的 --rescan 参数触发重新扫描

章节来源
- [package.json](file://package.json)
- [scan-songs.js](file://tools/scan-songs.js)
- [main.py](file://main.py)