该项目采用多语言混合的依赖管理策略，分别针对前端 Web/PWA、原生 Android 应用以及构建脚本使用不同的包管理工具。

### 1. 前端与跨平台层 (Node.js / Capacitor)
- **包管理器**: 使用 `npm` 进行依赖管理，通过 `package.json` 声明依赖，并维护 `package-lock.json` 以确保版本锁定和可重现构建。
- **核心框架**: 基于 **Capacitor** (`@capacitor/core`, `@capacitor/cli`, `@capacitor/android`) 实现 Web 到原生的桥接。依赖包括 `@capacitor/app`, `@capacitor/filesystem`, `@capacitor/share` 等插件以访问原生能力。
- **业务依赖**: 
  - `pdfjs-dist`: 用于 PDF 渲染。
  - `jszip`: 用于资源包解压与管理。
  - `@aws-sdk/client-s3`: 用于构建脚本中的云存储交互（如资源上传）。
- **构建脚本**: `package.json` 中定义了 `scan:songs`, `pack:resources`, `cap:sync` 等脚本，协调数据扫描、资源打包与原生工程同步。

### 2. 原生 Android 层 (Gradle)
- **构建系统**: 使用 **Gradle** (版本 8.13，通过 Wrapper 管理) 构建原生 Android 应用。
- **依赖声明**: 在 `lovehymn-dev2/app/build.gradle` 中声明。
  - **远程仓库**: 配置了 `google()`, `mavenCentral()`, `jcenter()` (已废弃但仍在用), `jitpack.io` 以及自定义的 TarsosDSP 仓库。
  - **本地依赖**: 通过 `implementation fileTree(dir: 'libs', include: ['*.jar'])` 引入本地 JAR 包，并存在硬编码路径的依赖（如 `TarsosDSP-Android-2.0.jar`），这在团队协作中可能存在风险。
  - **私有/快照依赖**: 引入了 `pri.prepare.jar.common:util:1.4.3-SNAPSHOT`，表明项目依赖内部或私有的 Maven 仓库（需配置 `mavenLocal()` 或特定私服）。
- **冲突解决**: 通过 `configurations.all { exclude ... }` 排除特定的传递性依赖（如 `xmlpull`, `guava:listenablefuture`）以避免类冲突。

### 3. Python 构建工具链
- **依赖管理**: 使用 `requirements.txt` 管理 Python 脚本依赖。
- **现状**: 目前仅依赖 `pyyaml` 用于读取配置，其余脚本（如 `generate_version.py`）主要使用标准库。这表明 Python 部分主要用于轻量级的构建辅助。

### 4. 开发者规范与建议
- **版本锁定**: 前端修改 `package.json` 后必须提交 `package-lock.json`；Android 依赖版本应在 `build.gradle` 中明确指定，避免使用动态版本（如 `+`）。
- **本地依赖风险**: Android 模块中存在硬编码的绝对路径依赖（`C:\Users\wubb\...`），建议改为相对路径或纳入版本控制的 `libs` 目录，以提高项目可移植性。
- **同步流程**: 修改前端依赖或代码后，必须运行 `npm run cap:sync` 以将 Web 产物同步至 `android` 目录，确保原生工程包含最新资源。