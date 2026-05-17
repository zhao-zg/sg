---
description: "Use when editing Python build scripts (main.py, generate_version.py, update_changelog.py, etc.). Covers UTF-8 encoding, stdlib-only rule, and output/ generation contract."
applyTo: "**/*.py"
---

# Python 构建脚本约定

## 文件编码

- 所有文件写入必须指定 `encoding='utf-8'`（无 BOM）
- 禁止使用 PowerShell 文件 cmdlet（`Set-Content`、`Out-File`、`>`、`>>`）写入源文件

## 依赖

- `main.py` 及配套脚本：**仅使用 Python 标准库**
- 唯一允许的第三方依赖：`pyyaml`（已在 `requirements.txt` 声明）
- 禁止在运行时引入新的 pip 包

## output/ 目录

- `output/` 由 `python main.py` 全量生成，**禁止手动修改**
- 版本号唯一来源：`package.json` `.version`，禁止手动更新 `app_config.json` 或 `version.json`
- 服务器 URL 唯一来源：`config.yaml`，通过 `inject_servers()` 注入 index.html

## index.html 占位符

- `src/static/index.html` 必须保留 `/* CX_SERVERS_INJECT */` 占位符，构建时会被替换为服务器配置

## 参考

完整构建流程见 [AGENTS.md](../../AGENTS.md)。
