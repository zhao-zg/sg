# 错误日志API

<cite>
**本文档引用的文件**
- [theme-toggle.js](file://src/static/js/theme-toggle.js)
- [dev-console.js](file://src/static/js/dev-console.js)
- [AGENTS.md](file://AGENTS.md)
- [index.html](file://src/templates/index.html)
- [output/index.html](file://output/index.html)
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

本文档详细介绍了window.CX命名空间下的错误日志API，包括errorLog.get()、errorLog.clear()、nativeCrashLog.get()、nativeCrashLog.clear()等方法。这些API提供了完整的错误收集和日志管理功能，支持同步错误捕获、Promise未处理异常处理以及原生崩溃日志的收集和解析。

该系统采用localStorage作为持久化存储，实现了智能的日志版本管理和清理策略，确保错误日志的准确性和有效性。同时，系统还提供了开发者友好的调试控制台功能，便于在开发阶段进行问题诊断。

## 项目结构

错误日志API主要分布在以下文件中：

```mermaid
graph TB
subgraph "前端JavaScript模块"
TT[theme-toggle.js<br/>错误日志收集器]
DC[dev-console.js<br/>开发者调试控制台]
end
subgraph "配置文件"
IH[index.html<br/>脚本加载配置]
OH[output/index.html<br/>构建后脚本顺序]
AM[AGENTS.md<br/>项目文档]
end
subgraph "window.CX命名空间"
EL[errorLog<br/>错误日志API]
NCL[nativeCrashLog<br/>原生崩溃日志API]
OD[openDialog<br/>对话框系统]
BS[backStack<br/>返回栈管理]
end
TT --> EL
TT --> NCL
TT --> OD
TT --> BS
IH --> TT
OH --> TT
AM --> TT
```

**图表来源**
- [theme-toggle.js:58-187](file://src/static/js/theme-toggle.js#L58-L187)
- [index.html:370-384](file://src/templates/index.html#L370-L384)
- [output/index.html:370-384](file://output/index.html#L370-L384)

**章节来源**
- [theme-toggle.js:58-187](file://src/static/js/theme-toggle.js#L58-L187)
- [AGENTS.md:117-118](file://AGENTS.md#L117-L118)

## 核心组件

### window.CX.errorLog API

errorLog命名空间提供了完整的JavaScript错误日志管理功能：

| 方法 | 参数 | 返回值 | 描述 |
|------|------|--------|------|
| get() | 无 | Array | 获取当前版本的所有错误日志条目 |
| clear() | 无 | void | 清除所有错误日志和版本标记 |

每个错误日志条目包含以下字段：
- `t`: 时间戳（毫秒级）
- `m`: 错误消息（最大250字符）
- `s`: 源文件信息（格式："文件名:行号"）

### window.CX.nativeCrashLog API

nativeCrashLog命名空间专门处理原生崩溃日志（APK专用）：

| 方法 | 参数 | 返回值 | 描述 |
|------|------|--------|------|
| get() | 无 | String | 获取原生崩溃日志内容 |
| clear() | 无 | void | 清除原生崩溃日志和版本标记 |

原生崩溃日志采用文本格式，包含完整的堆栈跟踪信息和版本信息。

**章节来源**
- [theme-toggle.js:127-131](file://src/static/js/theme-toggle.js#L127-L131)
- [theme-toggle.js:183-186](file://src/static/js/theme-toggle.js#L183-L186)

## 架构概览

错误日志系统的整体架构如下：

```mermaid
graph TB
subgraph "错误捕获层"
SE[同步错误捕获<br/>window.onerror]
PRE[Promise未处理异常<br/>unhandledrejection]
UE[未捕获异常<br/>error事件]
end
subgraph "日志处理层"
AL[appendLog<br/>日志追加]
VV[版本验证<br/>getCurrentVersion]
CS[清理策略<br/>clearStaleErrorLog]
end
subgraph "存储层"
LS[localStorage<br/>持久化存储]
LK[cx_error_log<br/>错误日志键]
LV[cx_error_log_ver<br/>版本键]
CK[cx_native_crash<br/>原生崩溃键]
CV[cx_native_crash_ver<br/>原生版本键]
end
subgraph "API接口层"
ELG[errorLog.get]
ELC[errorLog.clear]
NCG[nativeCrashLog.get]
NCC[nativeCrashLog.clear]
end
SE --> AL
PRE --> AL
UE --> AL
AL --> VV
VV --> CS
AL --> LS
CS --> LS
LS --> LK
LS --> LV
LS --> CK
LS --> CV
LK --> ELG
LV --> ELG
CK --> NCG
CV --> NCG
LK --> ELC
LV --> ELC
CK --> NCC
CV --> NCC
```

**图表来源**
- [theme-toggle.js:102-124](file://src/static/js/theme-toggle.js#L102-L124)
- [theme-toggle.js:87-100](file://src/static/js/theme-toggle.js#L87-L100)
- [theme-toggle.js:74-84](file://src/static/js/theme-toggle.js#L74-L84)

## 详细组件分析

### 错误日志收集器

错误日志收集器是一个独立的IIFE模块，负责捕获和管理JavaScript运行时错误：

```mermaid
sequenceDiagram
participant Browser as 浏览器
participant ErrorCollector as 错误收集器
participant Storage as localStorage
participant API as errorLog API
Browser->>ErrorCollector : window.onerror触发
ErrorCollector->>ErrorCollector : 过滤噪音消息
ErrorCollector->>ErrorCollector : 构建日志条目
ErrorCollector->>Storage : appendLog(JSON字符串)
Storage-->>ErrorCollector : 存储成功
ErrorCollector->>API : 暴露get()方法
API->>Storage : 读取cx_error_log
Storage-->>API : 返回JSON数组
API-->>Browser : 返回错误日志数组
```

**图表来源**
- [theme-toggle.js:102-131](file://src/static/js/theme-toggle.js#L102-L131)

#### 错误类型处理

系统能够捕获多种类型的JavaScript错误：

1. **同步错误**：通过`window.onerror`捕获
2. **Promise未处理异常**：通过`unhandledrejection`事件捕获
3. **未捕获异常**：通过`error`事件捕获

#### 日志条目结构

每个日志条目遵循统一的数据结构：

```javascript
{
    t: Date.now(),           // 时间戳
    m: "错误消息",           // 错误描述（截断至250字符）
    s: "文件名:行号"        // 源文件信息
}
```

**章节来源**
- [theme-toggle.js:102-124](file://src/static/js/theme-toggle.js#L102-L124)

### 原生崩溃日志收集器

原生崩溃日志收集器专为APK版本设计，处理原生代码崩溃：

```mermaid
flowchart TD
Start([应用启动]) --> CheckBridge{检查Capacitor桥接}
CheckBridge --> |存在| FetchCrash[调用CrashLogPlugin.getLastCrash]
CheckBridge --> |不存在| Skip[跳过原生日志]
FetchCrash --> ParseLog{解析崩溃日志}
ParseLog --> ExtractVer[提取版本信息]
ExtractVer --> StoreLog[存储到localStorage]
StoreLog --> SetVersion[设置版本标记]
SetVersion --> Done([完成])
Skip --> Done
ParseLog --> |解析失败| StoreEmpty[存储空日志]
StoreEmpty --> Done
```

**图表来源**
- [theme-toggle.js:143-159](file://src/static/js/theme-toggle.js#L143-L159)

#### 版本管理机制

系统实现了智能的版本清理策略：

1. **版本检测**：自动检测当前应用版本（APK或PWA）
2. **版本对比**：比较日志版本与当前版本
3. **自动清理**：当版本不匹配时自动清理旧日志

**章节来源**
- [theme-toggle.js:161-172](file://src/static/js/theme-toggle.js#L161-L172)

### 开发者调试控制台

开发者调试控制台提供了额外的错误监控能力：

```mermaid
classDiagram
class DevConsole {
+_origConsole : Object
+_devLogBuf : Array
+init() void
+destroy() void
+_hook(level) Function
+_buildLogRow(entry) Element
}
class ConsoleInterceptor {
+log() void
+warn() void
+error() void
+info() void
+debug() void
}
class UncaughtErrorHandler {
+error事件监听
+unhandledrejection事件监听
}
DevConsole --> ConsoleInterceptor : "包装"
DevConsole --> UncaughtErrorHandler : "扩展"
ConsoleInterceptor --> DevConsole : "缓冲日志"
UncaughtErrorHandler --> DevConsole : "捕获异常"
```

**图表来源**
- [dev-console.js:11-176](file://src/static/js/dev-console.js#L11-L176)

**章节来源**
- [dev-console.js:1-178](file://src/static/js/dev-console.js#L1-L178)

## 依赖关系分析

### 脚本加载依赖

错误日志API的正确工作依赖于特定的脚本加载顺序：

```mermaid
graph LR
subgraph "脚本加载顺序"
IU[image-utils.js]
LF[localforage.min.js]
DC[dev-console.js]
CT[theme-toggle.js]
FF[fflate.min.js]
RP[resource-pack.js]
SP[speech.js]
NS[nav-stack.js]
SR[song-resources.js]
SPLY[song-player.js]
SA[song-app.js]
AU[app-update.js]
end
IU --> DC
DC --> CT
CT --> FF
CT --> RP
CT --> SP
CT --> NS
CT --> SR
CT --> SPLY
CT --> SA
CT --> AU
```

**图表来源**
- [index.html:373](file://src/templates/index.html#L373)
- [output/index.html:373](file://output/index.html#L373)

### API依赖关系

```mermaid
graph TB
subgraph "window.CX命名空间"
EL[errorLog]
NCL[nativeCrashLog]
OD[openDialog]
BS[backStack]
LSC[lockOverlayScroll]
end
subgraph "外部依赖"
LC[localStorage]
CAP[Capacitor Plugins]
DOC[document]
WIN[window]
end
EL --> LC
NCL --> LC
NCL --> CAP
OD --> BS
OD --> LSC
BS --> DOC
BS --> WIN
```

**图表来源**
- [theme-toggle.js:127-186](file://src/static/js/theme-toggle.js#L127-L186)

**章节来源**
- [AGENTS.md:117-118](file://AGENTS.md#L117-L118)

## 性能考虑

### 内存管理

系统采用了多项内存优化策略：

1. **日志数量限制**：最多保留40条错误日志
2. **字符串截断**：错误消息截断至250字符
3. **增量存储**：使用localStorage进行增量存储
4. **自动清理**：版本升级时自动清理旧日志

### 存储优化

- **键值设计**：使用简洁的键名（如`cx_error_log`）
- **JSON序列化**：高效的JSON格式存储
- **版本隔离**：不同版本的日志相互隔离

### 异步处理

- **Promise处理**：原生崩溃日志通过Promise异步获取
- **事件监听**：使用事件驱动的方式处理错误
- **非阻塞操作**：所有日志操作都是非阻塞的

## 故障排除指南

### 常见问题诊断

#### 1. 错误日志无法获取

**症状**：调用`window.CX.errorLog.get()`返回空数组

**可能原因**：
- localStorage被禁用或空间不足
- 错误日志尚未生成
- 版本清理导致日志被清除

**解决方案**：
```javascript
// 检查localStorage状态
if (typeof(Storage) === "undefined") {
    console.error("浏览器不支持localStorage");
}

// 验证日志是否存在
const errorLog = window.CX.errorLog.get();
console.log("错误日志数量:", errorLog.length);

// 检查版本标记
const version = localStorage.getItem('cx_error_log_ver');
console.log("日志版本:", version);
```

#### 2. 原生崩溃日志为空

**症状**：调用`window.CX.nativeCrashLog.get()`返回空字符串

**可能原因**：
- Capacitor桥接未就绪
- 应用未发生崩溃
- 崩溃日志已被清除

**解决方案**：
```javascript
// 检查Capacitor状态
if (window.Capacitor && 
    window.Capacitor.Plugins && 
    window.Capacitor.Plugins.CrashLog) {
    
    const crashLog = window.CX.nativeCrashLog.get();
    console.log("原生崩溃日志:", crashLog);
} else {
    console.warn("Capacitor崩溃插件不可用");
}
```

#### 3. 版本不匹配问题

**症状**：错误日志显示来自旧版本

**解决方案**：
```javascript
// 手动清理旧日志
window.CX.errorLog.clear();
window.CX.nativeCrashLog.clear();

// 验证版本信息
const currentVersion = localStorage.getItem('cx_apk_version') || 
                      localStorage.getItem('cx_pwa_version');
console.log("当前版本:", currentVersion);
```

### 生产环境最佳实践

#### 1. 错误监控集成

```javascript
// 基础错误监控
function setupErrorMonitoring() {
    // 检查API可用性
    if (!window.CX || !window.CX.errorLog) {
        console.warn("CX错误日志API不可用");
        return;
    }
    
    // 获取当前错误日志
    const errorLogs = window.CX.errorLog.get();
    
    if (errorLogs.length > 0) {
        console.log(`发现${errorLogs.length}个错误日志`);
        
        // 限制日志数量（生产环境建议）
        const recentLogs = errorLogs.slice(-10);
        return recentLogs;
    }
    
    return [];
}

// 使用示例
const errors = setupErrorMonitoring();
```

#### 2. 崩溃日志收集

```javascript
// 崩溃日志收集函数
function collectCrashLogs() {
    if (!window.CX || !window.CX.nativeCrashLog) {
        return "";
    }
    
    const crashLog = window.CX.nativeCrashLog.get();
    
    if (crashLog) {
        console.log("检测到原生崩溃日志");
        return crashLog;
    }
    
    return "";
}

// 在应用退出时调用
window.addEventListener('beforeunload', function() {
    const crashLog = collectCrashLogs();
    if (crashLog) {
        console.log("原生崩溃日志:", crashLog.substring(0, 200) + "...");
    }
});
```

#### 3. 日志清理策略

```javascript
// 定期清理过期日志
function cleanupOldLogs() {
    const MAX_AGE_DAYS = 7;
    const cutoffTime = Date.now() - (MAX_AGE_DAYS * 24 * 60 * 60 * 1000);
    
    if (!window.CX || !window.CX.errorLog) {
        return;
    }
    
    const errorLogs = window.CX.errorLog.get();
    const recentLogs = errorLogs.filter(log => log.t > cutoffTime);
    
    if (recentLogs.length < errorLogs.length) {
        console.log(`清理了${errorLogs.length - recentLogs.length}条过期日志`);
    }
}

// 定时执行（每天凌晨执行）
setTimeout(cleanupOldLogs, 3600000); // 1小时后执行
```

**章节来源**
- [theme-toggle.js:1072-1120](file://src/static/js/theme-toggle.js#L1072-L1120)

## 结论

window.CX命名空间下的错误日志API提供了一个完整、可靠的错误监控解决方案。系统的主要优势包括：

1. **全面的错误捕获**：支持同步错误、Promise未处理异常和原生崩溃
2. **智能版本管理**：自动处理版本升级和日志清理
3. **高性能设计**：采用localStorage存储和内存优化策略
4. **易于集成**：简单的API接口和清晰的使用模式

在生产环境中使用时，建议结合应用的具体需求制定合适的日志收集和清理策略，确保既能有效监控错误，又不会对应用性能造成影响。通过合理使用这些API，开发者可以显著提升应用的稳定性和用户体验。