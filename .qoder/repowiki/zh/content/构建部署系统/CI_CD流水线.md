# CI/CD流水线

<cite>
**本文引用的文件**
- [DEPLOYMENT.md](file://DEPLOYMENT.md)
- [QUICK_START.md](file://QUICK_START.md)
- [main.py](file://main.py)
- [requirements.txt](file://requirements.txt)
- [package.json](file://package.json)
- [generate_version.py](file://generate_version.py)
- [update_changelog.py](file://update_changelog.py)
- [.github/skills/capacitor-apk-build/references/apk-build-workflow.md](file://.github/skills/capacitor-apk-build/references/apk-build-workflow.md)
- [.github/skills/cloudflare-pages-deploy/assets/starter/.github/workflows/deploy.yml](file://.github/skills/cloudflare-pages-deploy/assets/starter/.github/workflows/deploy.yml)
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
本文件面向CI/CD流水线的实施与运维，围绕GitHub Actions与Cloudflare Pages的自动化部署进行系统化技术文档编制。内容覆盖触发机制（推送与手动触发）、构建与测试、部署与验证、环境变量与依赖管理、缓存策略、多分支部署策略（主分支、预览）、最佳实践（并行测试、代码质量与安全扫描）、调试与回滚操作等。

## 项目结构
该项目采用“前端静态站点 + 云托管”的架构，核心构建逻辑集中在Python脚本中，通过Cloudflare Pages实现零配置自动部署。关键文件与职责如下：
- 构建入口与产物生成：main.py负责复制静态资源、生成模板文件、扫描与合并资源、注入服务器配置、混淆JS，并输出至output目录
- 依赖声明：requirements.txt声明运行时依赖（主要用于本地开发与工具链），package.json声明前端与Capacitor相关脚本与依赖
- 部署说明：DEPLOYMENT.md提供Cloudflare Pages一键部署设置、环境变量、回滚与预览URL等
- 工作流参考：GitHub Skills中提供了APK构建与Cloudflare Pages部署的工作流模板，可作为扩展参考

```mermaid
graph TB
A["源代码仓库<br/>GitHub"] --> B["Cloudflare Pages<br/>自动构建与部署"]
A --> C["GitHub Actions 工作流<br/>可选：APK构建/发布"]
D["main.py<br/>构建脚本"] --> E["output/<br/>静态产物"]
E --> B
F["package.json<br/>前端与工具脚本"] --> D
G["requirements.txt<br/>Python依赖"] --> D
```

图表来源
- [DEPLOYMENT.md:1-157](file://DEPLOYMENT.md#L1-L157)
- [main.py:1-239](file://main.py#L1-L239)
- [package.json:1-37](file://package.json#L1-L37)
- [requirements.txt:1-9](file://requirements.txt#L1-L9)

章节来源
- [DEPLOYMENT.md:1-157](file://DEPLOYMENT.md#L1-L157)
- [main.py:1-239](file://main.py#L1-L239)
- [package.json:1-37](file://package.json#L1-L37)
- [requirements.txt:1-9](file://requirements.txt#L1-L9)

## 核心组件
- 构建脚本（main.py）
  - 从package.json读取应用版本，生成app_config.json
  - 复制静态资源与模板，生成sw.js、manifest.json、version.json
  - 扫描诗歌资源（可选重扫PDF），合并富数据，同步回src/static/songs
  - 注入config.yaml中的服务器配置到index.html
  - 可选混淆JS文件
- 依赖与工具
  - requirements.txt：声明运行时依赖（本地开发与工具链）
  - package.json：前端与Capacitor相关脚本（如打包、Android构建）
- 部署与回滚
  - Cloudflare Pages自动部署，支持预览URL与回滚
  - 支持手动触发与标签发布触发APK构建（参考工作流模板）

章节来源
- [main.py:18-239](file://main.py#L18-L239)
- [requirements.txt:1-9](file://requirements.txt#L1-L9)
- [package.json:1-37](file://package.json#L1-L37)
- [DEPLOYMENT.md:111-116](file://DEPLOYMENT.md#L111-L116)

## 架构总览
下图展示从代码推送至最终部署的端到端流程，以及可选的APK构建与发布链路：

```mermaid
sequenceDiagram
participant Dev as "开发者"
participant GH as "GitHub 仓库"
participant GA as "GitHub Actions"
participant CF as "Cloudflare Pages"
participant APK as "APK 构建工作流"
Dev->>GH : 推送代码/打标签
GH-->>GA : 触发工作流push/workflow_dispatch/tag
GA->>GA : 执行构建步骤安装依赖/运行构建脚本
GA-->>CF : 上传/推送构建产物
CF-->>Dev : 部署完成生产/预览URL
Note over GA,APK : 可选：基于标签触发APK构建与发布
```

图表来源
- [DEPLOYMENT.md:41-56](file://DEPLOYMENT.md#L41-L56)
- [.github/skills/capacitor-apk-build/references/apk-build-workflow.md:10-197](file://.github/skills/capacitor-apk-build/references/apk-build-workflow.md#L10-L197)

## 详细组件分析

### 触发与控制流
- 推送触发
  - Cloudflare Pages直接监听main分支推送，自动触发构建与部署
  - 参考：DEPLOYMENT.md中关于自动部署与构建命令的说明
- 手动触发
  - GitHub Actions支持workflow_dispatch，可在Actions页面手动触发
  - 参考：工作流模板中对workflow_dispatch的配置
- 标签触发（APK构建）
  - 基于git tag v*.*.*触发APK构建工作流，随后可联动部署

```mermaid
flowchart TD
Start(["开始"]) --> Push["收到推送/手动触发/标签事件"]
Push --> Decision{"事件类型？"}
Decision --> |推送(main)| Build["执行构建脚本<br/>生成output/"]
Decision --> |workflow_dispatch| Build
Decision --> |标签(tag)| TagBuild["APK构建工作流"]
Build --> Upload["上传/推送至Cloudflare Pages"]
TagBuild --> Release["创建Release并附带APK"]
Upload --> Done(["完成"])
Release --> Done
```

图表来源
- [DEPLOYMENT.md:41-56](file://DEPLOYMENT.md#L41-L56)
- [.github/skills/capacitor-apk-build/references/apk-build-workflow.md:10-197](file://.github/skills/capacitor-apk-build/references/apk-build-workflow.md#L10-L197)

章节来源
- [DEPLOYMENT.md:41-56](file://DEPLOYMENT.md#L41-L56)
- [.github/skills/capacitor-apk-build/references/apk-build-workflow.md:10-197](file://.github/skills/capacitor-apk-build/references/apk-build-workflow.md#L10-L197)

### 构建与测试流程
- 构建步骤
  - 安装Python依赖（requirements.txt）
  - 运行main.py生成静态产物（output/）
  - 可选：运行前端脚本（如打包、扫描等）
- 测试流程
  - 仓库未提供标准测试脚本，建议在工作流中增加单元/集成测试步骤
  - 可利用并行矩阵（matrix）加速多环境测试

```mermaid
flowchart TD
S(["开始"]) --> Py["安装Python依赖"]
Py --> RunMain["运行构建脚本 main.py"]
RunMain --> Out["生成 output/ 产物"]
Out --> Test{"是否需要测试？"}
Test --> |是| Unit["执行测试任务"]
Test --> |否| Skip["跳过测试"]
Unit --> Report["生成测试报告"]
Skip --> Report
Report --> End(["结束"])
```

图表来源
- [requirements.txt:1-9](file://requirements.txt#L1-L9)
- [main.py:223-239](file://main.py#L223-L239)

章节来源
- [requirements.txt:1-9](file://requirements.txt#L1-L9)
- [main.py:223-239](file://main.py#L223-L239)

### 部署与验证
- 生产部署
  - Cloudflare Pages监听main分支，自动执行构建命令并部署
- 预览部署
  - 每个分支生成独立预览URL，便于联调与评审
- 部署验证
  - 通过Cloudflare Dashboard查看部署状态与日志
  - 支持回滚至上一个成功版本

```mermaid
sequenceDiagram
participant CF as "Cloudflare Pages"
participant Dash as "Dashboard"
participant User as "用户"
CF-->>Dash : 部署状态更新
Dash-->>User : 显示绿色勾号/黄色圆圈/红色叉号
User->>Dash : 查看日志与状态
User->>Dash : 回滚到指定版本
```

图表来源
- [DEPLOYMENT.md:78-116](file://DEPLOYMENT.md#L78-L116)

章节来源
- [DEPLOYMENT.md:78-116](file://DEPLOYMENT.md#L78-L116)

### 环境变量与依赖管理
- 环境变量
  - Cloudflare Pages侧：PYTHON_VERSION、DEBIAN_FRONTEND等
  - GitHub Actions侧：可通过Secrets注入敏感变量
- 依赖安装
  - Python依赖：requirements.txt
  - 前端依赖：package.json（npm install）
- 缓存策略
  - 建议缓存pip与npm依赖以提升构建速度（具体缓存键可按依赖清单哈希设定）

章节来源
- [DEPLOYMENT.md:31-34](file://DEPLOYMENT.md#L31-L34)
- [requirements.txt:1-9](file://requirements.txt#L1-L9)
- [package.json:1-37](file://package.json#L1-L37)

### 多分支部署策略
- 主分支（production）
  - 自动构建与部署，使用生产URL
- 预览环境（preview）
  - 每个分支生成独立预览URL，便于并行评审
- 测试环境（staging）
  - 可通过额外工作流或Pages项目配置实现（建议在Cloudflare Pages中为特定分支配置）

章节来源
- [DEPLOYMENT.md:105-109](file://DEPLOYMENT.md#L105-L109)

### 最佳实践
- 并行测试
  - 使用GitHub Actions矩阵并行运行多套测试组合
- 代码质量与安全扫描
  - 建议引入ESLint/Prettier、Bandit/安全扫描等步骤
- 产物校验
  - 校验output/目录完整性与关键文件存在性
- 发布与变更记录
  - update_changelog.py用于维护changelog.json，release流程可结合该脚本

章节来源
- [update_changelog.py:1-218](file://update_changelog.py#L1-L218)

### 调试技巧与回滚
- 调试
  - 查看Cloudflare Pages构建日志与函数日志
  - 在本地复现构建命令，定位依赖或脚本问题
- 回滚
  - 在Cloudflare Pages的Deployments标签中选择历史成功版本进行回滚

章节来源
- [DEPLOYMENT.md:129-134](file://DEPLOYMENT.md#L129-L134)
- [DEPLOYMENT.md:98-104](file://DEPLOYMENT.md#L98-L104)

## 依赖关系分析
- 构建脚本依赖
  - main.py依赖package.json中的版本信息与工具脚本
  - 依赖requirements.txt中的Python库（主要用于本地开发与工具链）
- 工具链依赖
  - Node/npm用于前端脚本与Capacitor相关任务
  - Python用于静态站点生成与版本信息生成

```mermaid
graph LR
Pkg["package.json"] --> Main["main.py"]
Req["requirements.txt"] --> Main
Main --> Out["output/"]
Npm["npm 脚本"] --> Main
```

图表来源
- [package.json:1-37](file://package.json#L1-L37)
- [requirements.txt:1-9](file://requirements.txt#L1-L9)
- [main.py:18-239](file://main.py#L18-L239)

章节来源
- [package.json:1-37](file://package.json#L1-L37)
- [requirements.txt:1-9](file://requirements.txt#L1-L9)
- [main.py:18-239](file://main.py#L18-L239)

## 性能考量
- 依赖缓存
  - 缓存pip与npm依赖，减少重复安装时间
- 并行化
  - 将测试与构建拆分为多个job并行执行
- 产物最小化
  - 仅上传必要文件，避免上传大型中间产物

## 故障排除指南
- 部署失败
  - 检查Cloudflare Pages日志，关注Python版本、依赖安装与构建命令
- 本地与线上差异
  - 在本地执行与线上一致的构建命令，确保环境一致性
- 回滚操作
  - 通过Cloudflare Pages的Deployments界面选择历史版本回滚

章节来源
- [DEPLOYMENT.md:120-127](file://DEPLOYMENT.md#L120-L127)
- [DEPLOYMENT.md:129-134](file://DEPLOYMENT.md#L129-L134)

## 结论
本项目通过Cloudflare Pages实现了零配置的静态站点自动部署，配合GitHub Actions可扩展实现APK构建与发布。建议在现有基础上补充测试、质量与安全扫描，并完善多分支预览与回滚策略，以进一步提升交付效率与稳定性。

## 附录
- 快速开始与高级配置
  - 参考Quick Start文档中的工作流修改与环境变量配置说明
- APK构建参考
  - 参考GitHub Skills中的APK构建工作流模板，理解标签触发与发布流程

章节来源
- [QUICK_START.md:156-174](file://QUICK_START.md#L156-L174)
- [.github/skills/capacitor-apk-build/references/apk-build-workflow.md:10-197](file://.github/skills/capacitor-apk-build/references/apk-build-workflow.md#L10-L197)