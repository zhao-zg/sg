# Android配置

<cite>
**本文引用的文件**
- [capacitor.config.json](file://capacitor.config.json)
- [AndroidManifest.xml](file://lovehymn-dev2/app/src/main/AndroidManifest.xml)
- [build.gradle](file://lovehymn-dev2/app/build.gradle)
- [strings.xml](file://lovehymn-dev2/app/src/main/res/values/strings.xml)
- [styles.xml](file://lovehymn-dev2/app/src/main/res/values/styles.xml)
- [android-release-offline.yml](file://.github/workflows/android-release-offline.yml)
- [apk-build-workflow.md](file://.github/skills/capacitor-apk-build/references/apk-build-workflow.md)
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
本文件面向Android平台的Capacitor应用配置，围绕应用标识、应用名称、Web目录、Android专属安全与性能设置、启动屏插件参数、权限与网络安全配置以及与Android Studio的集成与调试方法进行系统化说明。读者可据此快速理解并调整Capacitor在Android上的运行行为与外观表现。

## 项目结构
Android相关配置主要分布在以下位置：
- Capacitor根级配置文件定义应用基础信息与Android专属选项
- Android原生清单与构建脚本定义权限、主题、版本与打包策略
- 资源文件定义应用名称与样式主题
- CI工作流文件展示自动化签名、版本注入与构建流程

```mermaid
graph TB
A["Capacitor配置<br/>capacitor.config.json"] --> B["Android清单<br/>AndroidManifest.xml"]
A --> C["启动屏插件配置<br/>SplashScreen 参数"]
B --> D["构建脚本<br/>build.gradle"]
B --> E["资源字符串<br/>strings.xml"]
B --> F["应用样式<br/>styles.xml"]
D --> G["CI工作流<br/>.github/workflows/android-release-offline.yml"]
G --> H["APK构建参考<br/>apk-build-workflow.md"]
```

**图表来源**
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)
- [AndroidManifest.xml:1-88](file://lovehymn-dev2/app/src/main/AndroidManifest.xml#L1-L88)
- [build.gradle:1-74](file://lovehymn-dev2/app/build.gradle#L1-L74)
- [strings.xml:1-22](file://lovehymn-dev2/app/src/main/res/values/strings.xml#L1-L22)
- [styles.xml:1-106](file://lovehymn-dev2/app/src/main/res/values/styles.xml#L1-L106)
- [android-release-offline.yml:134-614](file://.github/workflows/android-release-offline.yml#L134-L614)
- [apk-build-workflow.md:5-198](file://.github/skills/capacitor-apk-build/references/apk-build-workflow.md#L5-L198)

**章节来源**
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)
- [AndroidManifest.xml:1-88](file://lovehymn-dev2/app/src/main/AndroidManifest.xml#L1-L88)
- [build.gradle:1-74](file://lovehymn-dev2/app/build.gradle#L1-L74)
- [strings.xml:1-22](file://lovehymn-dev2/app/src/main/res/values/strings.xml#L1-L22)
- [styles.xml:1-106](file://lovehymn-dev2/app/src/main/res/values/styles.xml#L1-L106)
- [android-release-offline.yml:134-614](file://.github/workflows/android-release-offline.yml#L134-L614)
- [apk-build-workflow.md:5-198](file://.github/skills/capacitor-apk-build/references/apk-build-workflow.md#L5-L198)

## 核心组件
- 应用标识与名称
  - 应用ID：用于包名唯一性与签名绑定
  - 应用名称：显示在系统任务切换器与安装界面
  - Web目录：静态资源输出目录，供WebView加载
- Android专属设置
  - 混合内容允许：允许HTTP与HTTPS混合加载
  - Web内容调试：启用WebView调试能力
- 启动屏插件
  - 自动隐藏、背景色、淡出时长、启动旋转器、全屏沉浸式等

**章节来源**
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)

## 架构总览
下图展示了从配置到运行的关键路径：Capacitor配置驱动WebView行为与启动屏；Android清单声明权限与网络策略；构建脚本控制版本与签名；CI工作流自动化注入版本与签名并产出APK。

```mermaid
sequenceDiagram
participant Dev as "开发者"
participant Config as "Capacitor配置"
participant Manifest as "Android清单"
participant Gradle as "构建脚本"
participant CI as "CI工作流"
participant Device as "设备"
Dev->>Config : 设置应用ID/名称/Web目录/Android选项
Dev->>Manifest : 配置权限/网络/Provider
Dev->>Gradle : 设置版本/签名/编译目标
CI->>Gradle : 注入版本/签名/资源压缩
Gradle-->>Device : 生成APK并安装
Device-->>Manifest : 加载应用并按权限/网络策略运行
Device-->>Config : WebView按配置加载Web目录内容
```

**图表来源**
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)
- [AndroidManifest.xml:1-88](file://lovehymn-dev2/app/src/main/AndroidManifest.xml#L1-L88)
- [build.gradle:1-74](file://lovehymn-dev2/app/build.gradle#L1-L74)
- [android-release-offline.yml:134-614](file://.github/workflows/android-release-offline.yml#L134-L614)

## 详细组件分析

### 应用基础配置（应用ID、应用名称、Web目录）
- 应用ID（package）：决定应用在设备上的唯一标识与签名绑定
- 应用名称（app_name）：系统UI中显示的应用标题
- Web目录（webDir）：静态资源输出目录，Capacitor通过该目录提供WebView内容

建议
- 应用ID应与发布渠道一致，避免混淆
- Web目录需与前端构建产物输出路径匹配

**章节来源**
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)
- [strings.xml:1-22](file://lovehymn-dev2/app/src/main/res/values/strings.xml#L1-L22)

### Android专属安全与性能设置
- 混合内容允许（allowMixedContent）
  - 允许WebView同时加载HTTP与HTTPS内容
  - 安全风险：可能引入中间人攻击
  - 建议：仅在必要场景开启，并确保资源来源可信
- Web内容调试（webContentsDebuggingEnabled）
  - 启用后可通过Chrome DevTools调试WebView
  - 生产环境建议关闭以降低泄露风险

**章节来源**
- [capacitor.config.json:5-8](file://capacitor.config.json#L5-L8)

### 启动屏插件配置（SplashScreen）
- launchAutoHide：启动后是否自动隐藏
- backgroundColor：启动屏背景色
- launchFadeOutDuration：淡出持续时间（毫秒）
- showSpinner：是否显示启动旋转器
- splashFullScreen：是否全屏显示
- splashImmersive：是否沉浸式显示

建议
- 与主题样式保持一致，避免视觉割裂
- 合理设置淡出时长，兼顾体验与性能

**章节来源**
- [capacitor.config.json:9-18](file://capacitor.config.json#L9-L18)

### 权限配置
- 基础权限：网络访问、存储读写、前台服务等
- 特殊权限：安装包管理、查询所有包、管理外部存储
- FileProvider：用于分享文件的安全授权机制

最佳实践
- 仅申请必要权限
- 对于存储权限，遵循目标平台限制（例如maxSdkVersion）

**章节来源**
- [AndroidManifest.xml:6-18](file://lovehymn-dev2/app/src/main/AndroidManifest.xml#L6-L18)

### 网络安全配置
- networkSecurityConfig：指向网络安全策略XML
- requestLegacyExternalStorage：兼容旧版外部存储访问
- 支持Rtl与主题：提升国际化与主题一致性

建议
- 在开发阶段使用宽松策略，生产阶段收紧规则
- 结合FileProvider与安全授权，避免明文共享

**章节来源**
- [AndroidManifest.xml:20-28](file://lovehymn-dev2/app/src/main/AndroidManifest.xml#L20-L28)

### 应用元数据与样式
- 应用标签（label）与图标（icon/roundIcon）
- 主题（theme）：包含启动页主题与通用主题
- 字符串资源：应用名称与交互文案

**章节来源**
- [AndroidManifest.xml:20-28](file://lovehymn-dev2/app/src/main/AndroidManifest.xml#L20-L28)
- [strings.xml:1-22](file://lovehymn-dev2/app/src/main/res/values/strings.xml#L1-L22)
- [styles.xml:1-106](file://lovehymn-dev2/app/src/main/res/values/styles.xml#L1-L106)

### 构建与版本管理
- 编译SDK/目标SDK/最小SDK：统一平台兼容性
- 版本号：versionCode与versionName
- 签名配置：storeFile、storePassword、keyAlias、keyPassword
- 资源压缩：minifyEnabled与shrinkResources

**章节来源**
- [build.gradle:4-38](file://lovehymn-dev2/app/build.gradle#L4-L38)
- [android-release-offline.yml:134-151](file://.github/workflows/android-release-offline.yml#L134-L151)
- [android-release-offline.yml:542-567](file://.github/workflows/android-release-offline.yml#L542-L567)
- [android-release-offline.yml:570-614](file://.github/workflows/android-release-offline.yml#L570-L614)

### CI与自动化构建
- 提取版本号并注入到构建脚本
- 自动化签名配置与资源压缩
- 生成并上传APK产物

**章节来源**
- [apk-build-workflow.md:5-198](file://.github/skills/capacitor-apk-build/references/apk-build-workflow.md#L5-L198)
- [android-release-offline.yml:134-614](file://.github/workflows/android-release-offline.yml#L134-L614)

## 依赖关系分析
- 配置层（Capacitor）决定WebView行为与启动屏
- 清单层（AndroidManifest）决定权限与网络策略
- 构建层（build.gradle）决定版本、签名与优化
- 流水线层（CI）决定自动化注入与产物交付

```mermaid
graph LR
Config["Capacitor配置"] --> WebView["WebView加载"]
Config --> SplashScreen["启动屏"]
Manifest["Android清单"] --> Permissions["权限与Provider"]
Manifest --> Network["网络安全策略"]
Gradle["构建脚本"] --> Version["版本与签名"]
Gradle --> Optimize["资源压缩"]
CI["CI工作流"] --> Gradle
CI --> Artifact["APK产物"]
```

**图表来源**
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)
- [AndroidManifest.xml:1-88](file://lovehymn-dev2/app/src/main/AndroidManifest.xml#L1-L88)
- [build.gradle:1-74](file://lovehymn-dev2/app/build.gradle#L1-L74)
- [android-release-offline.yml:134-614](file://.github/workflows/android-release-offline.yml#L134-L614)

**章节来源**
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)
- [AndroidManifest.xml:1-88](file://lovehymn-dev2/app/src/main/AndroidManifest.xml#L1-L88)
- [build.gradle:1-74](file://lovehymn-dev2/app/build.gradle#L1-L74)
- [android-release-offline.yml:134-614](file://.github/workflows/android-release-offline.yml#L134-L614)

## 性能考虑
- 关闭WebView调试以减少开销
- 启用资源压缩与代码混淆，减小APK体积
- 合理设置启动屏淡出时长，避免阻塞主线程
- 仅在开发阶段使用高权限与宽松网络策略

## 故障排除指南
- WebView混合内容加载失败
  - 检查allowMixedContent开关与网络策略
  - 确认资源URL协议与策略一致
- 启动屏不消失或闪烁
  - 调整launchAutoHide与launchFadeOutDuration
  - 确认主题与全屏/沉浸式设置一致
- 存储权限导致崩溃
  - 检查目标平台权限要求与maxSdkVersion
  - 确认FileProvider authority与路径配置正确
- CI构建签名失败
  - 核对storeFile路径与密码
  - 确认签名块被正确注入到buildTypes.release

**章节来源**
- [capacitor.config.json:5-8](file://capacitor.config.json#L5-L8)
- [capacitor.config.json:9-18](file://capacitor.config.json#L9-L18)
- [AndroidManifest.xml:6-18](file://lovehymn-dev2/app/src/main/AndroidManifest.xml#L6-L18)
- [build.gradle:14-18](file://lovehymn-dev2/app/build.gradle#L14-L18)
- [android-release-offline.yml:542-567](file://.github/workflows/android-release-offline.yml#L542-L567)

## 结论
通过合理配置Capacitor与Android原生层，可在保证安全性的同时获得良好的用户体验。建议在开发阶段充分测试权限与网络策略，在生产阶段收紧策略并启用资源压缩与签名保护。

## 附录

### Android Studio集成与调试步骤
- 打开工程：选择根目录作为项目根
- 同步构建：执行同步以应用最新配置
- 设备连接：通过USB或模拟器连接设备
- 运行应用：选择目标设备并运行
- WebView调试：在生产环境关闭调试，在开发环境通过Chrome DevTools连接
- 日志查看：使用Logcat过滤应用ID定位日志

**章节来源**
- [apk-build-workflow.md:5-198](file://.github/skills/capacitor-apk-build/references/apk-build-workflow.md#L5-L198)
- [capacitor.config.json:5-8](file://capacitor.config.json#L5-L8)