## 2026-05-16

- `config.yaml` 的 `servers` 配置已按现有风格扩展，`pages` 直接作为 YAML 列表占位即可。
- `main.py` 的 `inject_servers()` 会自动注入 `servers.*` 的所有键，因此新增字段不需要改 Python 代码。

- `song-resources.js` 的 `resolveFromIdb()` 在 IDB miss 时可以直接回退到 `window.CX_SERVERS.pages[0]`，且不应写入 `_objectUrls`，避免把普通 URL 当成可 revoke 的 ObjectURL。
