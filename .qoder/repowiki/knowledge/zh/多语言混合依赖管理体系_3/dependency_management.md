该项目采用多语言混合的依赖管理策略，分别针对前端 PWA、原生 Android 应用和构建脚本使用不同的包管理系统。

### 1. 前端与构建工具 (Node.js/npm)
- **核心系统**：使用 `npm` 作为包管理器，通过 `package.json` 声明依赖，`package-lock.json` 锁定版本以确保构建一致性。
- **关键依赖**：
  - **Capacitor 生态**：使用 `@capacitor/core`, `@capacitor/android`, `@capacitor/cli` 等实现 Web 到原生的桥接。
  - **功能库**：`jszip` 用于资源包处理，`pdfjs-dist` 用于 PDF 渲染，`@aws-sdk/client-s3` 用于云端资源上传。
- **脚本编排**：通过 `scripts` 字段定义自动化流程，如 `build:data`（扫描与合并诗歌元数据）和 `android:build`（同步 Capacitor 并触发 Gradle 构建）。

### 2. 原生 Android 应用 (Gradle)
- **核心系统**：位于 `lovehymn-dev2/` 目录，使用 Gradle 7.4.2+ 插件管理依赖。
- **仓库配置**：在 `app/build.gradle` 中配置了多个 Maven 仓库，包括 `google()`, `mavenCentral()`, `jcenter()` (已废弃但仍在用), `jitpack.io` 以及自定义的 TarsosDSP 仓库。
- **依赖声明**：
  - **本地依赖**：通过 `implementation fileTree(dir: 'libs', include: ['*.jar'])` 引用本地 JAR 包（如 `TarsosDSP-Android-2.0.jar`）。
  - **远程依赖**：引入 `androidx.appcompat`, `material`, `flexbox`, `android-pdf-viewer` 等常用 UI 和功能库。
  - **私有/快照依赖**：引用了 `pri.prepare.jar.common:util:1.4.3-SNAPSHOT`，表明存在内部或私有的 Maven 仓库配置（可能通过 `mavenLocal()` 或全局 `settings.xml` 解析）。
- **版本对齐**：`gradle-wrapper.properties` 指定了 Gradle 发行版 URL（使用阿里云镜像加速），确保构建环境统一。

### 3. Python 构建脚本
- **极简策略**：`requirements.txt` 仅声明了 `pyyaml`，其余脚本（如 `main.py`, `generate_version.py`）均仅使用 Python 标准库，减少了环境配置的复杂度。

### 4. 开发者规范
- **版本锁定**：前端必须提交 `package-lock.json`；Android 项目应确保 `gradle-wrapper.properties` 中的分发地址稳定。
- **私有依赖处理**：若涉及 `pri.prepare.jar.common` 等私有库，需确保本地 Maven 仓库 (`~/.m2/repository`) 已正确安装对应快照版本。
- **跨端同步**：修改前端依赖后，需运行 `npm run cap:sync` 将变更同步至 `android/` 目录下的原生工程中。