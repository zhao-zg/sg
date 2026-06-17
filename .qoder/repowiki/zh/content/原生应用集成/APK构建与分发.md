# APK构建与分发

<cite>
**本文引用的文件**
- [capacitor.config.json](file://capacitor.config.json)
- [package.json](file://package.json)
- [MainActivity.java](file://android/app/src/main/java/com/hymn/offline/MainActivity.java)
- [DEPLOYMENT.md](file://DEPLOYMENT.md)
- [release.bat](file://release.bat)
- [generate_version.py](file://generate_version.py)
- [update_changelog.py](file://update_changelog.py)
- [config.yaml](file://config.yaml)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能考量](#性能考量)
8. [故障排除指南](#故障排除指南)
9. [结论](#结论)
10. [附录](#附录)

## 简介
本指南面向希望将基于 Capacitor 的 Web 应用打包为 Android APK 并进行自动化发布的团队与个人开发者。文档覆盖从源码准备、Gradle 构建配置、资源打包与签名、发布版本配置与混淆、性能优化、签名证书管理（调试与发布）、应用商店发布流程与审核要点，以及 CI/CD 集成与常见问题排查。

本项目采用 Capacitor 作为跨平台桥接层，前端资源通过 Capacitor 同步到原生 Android 工程，并通过 Gradle 进行构建与签名。发布流程由脚本驱动，结合 GitHub Releases 实现 APK 的自动化产出与分发。

## 项目结构
该项目采用“前端 Web 应用 + Capacitor 桥接 + Android 原生工程”的混合架构。前端资源位于根目录的静态文件与模板中，Capacitor 配置定义应用元数据与插件行为；构建脚本与发布脚本位于根目录；Android 原生工程位于 android 子目录中。

```mermaid
graph TB
A["前端资源<br/>src/static, src/templates"] --> B["Capacitor 同步<br/>npx cap sync"]
B --> C["Android 工程<br/>android/app"]
C --> D["Gradle 构建<br/>assembleRelease"]
D --> E["APK 产物<br/>app/build/outputs/apk/release"]
E --> F["发布与分发<br/>GitHub Releases"]
```

图示来源
- [package.json:13-14](file://package.json#L13-L14)
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)

章节来源
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)
- [package.json:1-37](file://package.json#L1-L37)

## 核心组件
- Capacitor 配置：定义应用 ID、应用名称、Web 资源目录、Android 专属参数与插件配置。
- 构建脚本：通过 NPM scripts 调用 Capacitor CLI 与 Gradle，实现一键同步与构建。
- 原生入口 Activity：注册自定义插件与系统窗口行为，保证 WebView 与状态栏显示一致性。
- 发布脚本：自动化版本号更新、变更日志维护、Git Tag 创建与推送、触发 CI/CD 流水线。
- 版本信息生成：在输出目录生成版本 JSON，便于前端或服务端识别当前 APK 版本与文件名。
- 变更日志工具：交互式与非交互式维护 changelog.json，支撑发布公告与用户沟通。

章节来源
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)
- [package.json:5-14](file://package.json#L5-L14)
- [MainActivity.java:11-44](file://android/app/src/main/java/com/hymn/offline/MainActivity.java#L11-L44)
- [release.bat:1-137](file://release.bat#L1-L137)
- [generate_version.py:10-53](file://generate_version.py#L10-L53)
- [update_changelog.py:161-214](file://update_changelog.py#L161-L214)

## 架构总览
下图展示了从 Web 应用到 Android APK 的整体流程：前端构建产物经 Capacitor 同步至 Android 工程，随后由 Gradle 执行构建与签名，最终生成 APK 并通过发布脚本与 CI/CD 完成分发。

```mermaid
sequenceDiagram
participant Dev as "开发者"
participant NPM as "NPM 脚本"
participant CAP as "Capacitor CLI"
participant AND as "Android 工程"
participant GRD as "Gradle"
participant APK as "APK 产物"
participant REL as "发布脚本/CI"
Dev->>NPM : 触发 android : build
NPM->>CAP : cap sync
CAP->>AND : 同步前端资源与配置
NPM->>GRD : assembleRelease
GRD->>APK : 生成签名 APK
APK->>REL : 上传到 GitHub Releases
REL-->>Dev : 发布完成通知
```

图示来源
- [package.json:13-14](file://package.json#L13-L14)
- [release.bat:127-131](file://release.bat#L127-L131)

## 详细组件分析

### Capacitor 配置与插件
- 应用标识与名称：用于生成 Android 包名与应用显示名。
- Web 目录：指定前端构建输出目录，Capacitor 将其作为应用的静态资源根目录。
- Android 专属参数：允许混合内容与调试开关等。
- 插件配置：启动屏插件参数控制启动页行为与视觉效果。

章节来源
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)

### 构建脚本与 Gradle 集成
- NPM 脚本职责：
  - 同步：调用 Capacitor 同步前端资源到 Android 工程。
  - 构建：在 android 子目录执行 Gradle 的 assembleRelease 任务生成发布包。
  - 开发：打开 Android Studio 进行本地调试。
- Gradle 任务：通过 Gradle Wrapper 执行发布构建，生成 APK。

章节来源
- [package.json:5-14](file://package.json#L5-L14)

### 原生入口 Activity 与系统窗口
- 插件注册：在 onCreate 中尽早注册自定义插件，确保生命周期内可用。
- 系统窗口适配：针对不同 Android 版本调整状态栏颜色与图标样式，避免 WebView 与状态栏叠加导致的视觉问题。

章节来源
- [MainActivity.java:11-44](file://android/app/src/main/java/com/hymn/offline/MainActivity.java#L11-L44)

### 发布脚本与变更日志
- 版本号管理：读取 package.json 的版本号，支持交互式或非交互式更新。
- 变更日志维护：交互式编辑 changelog.json，支持新增、优化、修复三类条目。
- Git Tag：创建并推送版本标签，触发 CI/CD 流水线。
- CI/CD 触发：脚本注释说明 GitHub Actions 将自动构建 APK、创建 Release 并上传 APK。

章节来源
- [release.bat:10-30](file://release.bat#L10-L30)
- [release.bat:51-56](file://release.bat#L51-L56)
- [release.bat:106-120](file://release.bat#L106-L120)
- [update_changelog.py:161-214](file://update_changelog.py#L161-L214)

### 版本信息生成
- 生成逻辑：从 package.json 读取版本号，生成 version.json，包含 APK 版本与文件名等必要字段。
- 输出位置：写入输出目录，供前端或服务端识别当前版本。

章节来源
- [generate_version.py:10-53](file://generate_version.py#L10-L53)

### 配置文件与环境
- config.yaml：项目通用配置文件，可用于 CI/CD 或其他工具的参数注入。

章节来源
- [config.yaml](file://config.yaml)

## 依赖关系分析
下图展示关键文件之间的依赖关系：package.json 定义构建与发布脚本；capacitor.config.json 提供 Capacitor 配置；MainActivity.java 注册插件并处理系统窗口；release.bat 负责版本与发布；generate_version.py 与 update_changelog.py 分别负责版本信息与变更日志。

```mermaid
graph LR
pkg["package.json"] --> cap["capacitor.config.json"]
pkg --> act["MainActivity.java"]
pkg --> rel["release.bat"]
rel --> cl["update_changelog.py"]
rel --> gv["generate_version.py"]
pkg --> gradle["Gradle 构建链路"]
gradle --> apk["APK 产物"]
apk --> rel
```

图示来源
- [package.json:1-37](file://package.json#L1-L37)
- [capacitor.config.json:1-20](file://capacitor.config.json#L1-L20)
- [MainActivity.java:11-22](file://android/app/src/main/java/com/hymn/offline/MainActivity.java#L11-L22)
- [release.bat:106-120](file://release.bat#L106-L120)
- [generate_version.py:10-53](file://generate_version.py#L10-L53)
- [update_changelog.py:161-214](file://update_changelog.py#L161-L214)

## 性能考量
- 启动屏优化：通过启动屏插件参数减少首屏等待时间，提升用户体验。
- WebView 与系统窗口：合理设置状态栏颜色与图标样式，避免过度绘制与闪烁。
- 资源体积：前端资源应按需加载与压缩，减少 APK 体积与冷启动时间。
- 构建缓存：利用 Gradle 的增量构建与缓存机制，缩短重复构建时间。
- 签名与混淆：发布版本建议开启混淆与对齐优化，提高安全性与运行效率。

## 故障排除指南
- 构建失败
  - 检查 Capacitor 同步是否成功，确认 webDir 指向的输出目录存在且包含前端资源。
  - 确认 Gradle 环境与 Android SDK 版本满足项目要求。
- 签名相关
  - 若未配置签名信息，Gradle 将生成调试签名 APK；发布前务必替换为正式签名。
  - 确保签名密钥库路径与密码正确，避免构建时报签名错误。
- 插件冲突
  - 检查 MainActivity 中插件注册顺序与生命周期，避免在 super.onCreate 之后注册插件。
- 发布脚本
  - 确认 Git 用户与远程仓库权限，避免 Tag 推送失败。
  - 若 CI/CD 未触发，检查脚本注释中提到的 Actions 配置与触发条件。

章节来源
- [package.json:13-14](file://package.json#L13-L14)
- [MainActivity.java:11-22](file://android/app/src/main/java/com/hymn/offline/MainActivity.java#L11-L22)
- [release.bat:106-120](file://release.bat#L106-L120)

## 结论
本指南提供了从 Web 应用到 Android APK 的完整构建与分发路径，涵盖配置、构建、签名、发布与 CI/CD 集成的关键环节。通过规范化的脚本与流程，可以显著降低发布成本并提升稳定性。建议在生产环境中进一步完善安全策略（如混淆、加固）与监控体系（如崩溃上报、性能指标采集）。

## 附录

### Google Play Store 与其他应用商店发布流程
- 准备材料
  - 应用截图、视频、隐私政策链接、开发者联系信息。
  - 应用描述、关键词与分类选择。
- 提交与审核
  - 提交 APK 或 App Bundle，填写商店页面信息。
  - 审核周期通常为数个工作日至一周，关注邮件与商店后台通知。
- 上架与更新
  - 审核通过后自动上架，后续版本可通过相同流程提交更新。

### 自动化构建脚本使用方法与 CI/CD 集成
- 本地构建
  - 使用 NPM 脚本触发 Capacitor 同步与 Gradle 构建。
- CI/CD 集成
  - 在 CI 环境中配置 Android SDK、JDK 与 Gradle。
  - 执行发布脚本，自动创建并推送 Git Tag，触发 Actions 构建 APK 并上传到 GitHub Releases。
- 环境变量
  - 在 CI 环境中配置必要的环境变量（如签名密钥库信息、仓库访问令牌等）。

章节来源
- [package.json:13-14](file://package.json#L13-L14)
- [release.bat:127-131](file://release.bat#L127-L131)