# 设计方案审查记录 — 脚本生成和弦与保底切换

审查对象：`docs/plans/2026-12-22-chord-generation-design.md` v1
审查方式：独立审查代理对照 `tools/pack-jianpu.py`、`tools/chord_infer.py`、`src/static/jianpu/*.json`、`src/static/js/jianpu-renderer.js`、`song-app.js` 与 `tests/` 实测核对
结论：v1 方向可行但存在阻断项，按意见修订为 v2 后进入实施

## 阻断项（v2 已处理）

1. **小调记谱约定错误**：数据中小调为 la 式（1=关系大调，6=主音，`d/130` 等 90/117 首末音为 6）；旧 `chord_infer` 用 `MIN` 映射 + 白版 C/G 指法转调未归一 → 改 `MAJ`/`LA` 双读法 + 有效和弦调消解关系大小调歧义，功能音级空间继承转调。
2. **训练语料估算不实**：d/e 白版和弦全部来自旧 `白版-矢量`，q 主要来自 `白版-提取`；按来源排除只剩约 700 首 → 改为质量过滤（suspect 空、diat≥0.85、无噪声），保留 `text-jianpu`，预计约 2100 首。
3. **评测口径/旧工具失效**：`chord_infer.load_all()` 读按曲目录得到 0 首；旧指标不可直接比较 → 新 `--eval` 读 v4 按书合集、同留出集、定义槽级/小节级 GT 与基线。
4. **来源追踪会漏分支/误归因**：`supplement_chords_from_white` 在 1383/1406 传的是 vj；仅白/fullScore/延迟复用/TUNE_REF/replicate/fill 未覆盖；同 `i` 重复和弦渲染器只取首条 → 改逐事件 `ChordProv`（基于生效首条映射）+ 调用点显式标签 + 复用/同调继承来源。
5. **切槽依赖名义拍号**：实测小节区段时值大面积偏离名义 `bl`（4/4 有 2.2 万段偏离，2/2 多为 8.0），且存在隐式尾段、无 bars 系统、长音跨槽 → 改为按实际区段时值拆槽、起始时刻归属、无音高槽跳过。
6. **疑似检测误报/过宽**：la 读法修正后小调恢复；合法等音（`Cb/Fb/E#/B#`）不应算噪声；12 移调搜索太宽松；和弦音集不全 → 完整和弦音集/解析、功能音级同构替代移调搜索、阈值全库校准并人工抽查。

## 重要项（v2 已处理）

- `partial/cov` 排除白版低声部（`b/815`、`b/857` 类）；`stats` 增加有效调信息；明确无和弦曲目 schema 与 `hasGenChords` 语义。
- `_syncSegOn`/`data-chord-mode` 与来源切换控件冲突 → 独立 `data-chord-src-pref` 属性与绑定；切换不关闭面板并更新说明；档位 `full` 文案改「完整和弦」避免与新「原谱」重名。
- `resolveChordSource` 全决策矩阵（gen 缺失回退、v3/v2 兼容）；渲染基于 `effectiveSystems`，`dataHasChords`、`buildCapoCtx` 一并切换。
- 完整 suffix 归并表与完整和弦音集（转位取根、括号取主体、`sus4` 命名）；保留 `meta.key` 拼写。
- 删除 Krumhansl 12 主音推断；缺 key 时和弦估计或默认 C，并如实标注 `keySrc`。
- 按 `verse` 联分组独立维特比保证重复联一致；评测按槽比较。
- 体积/耗时按实测报告并给降级预案；后处理完成后再统计各书 bytes。
- 补齐 trace 各分支、面板点击、打包数据不变量、`index.json`/原谱不变、旧工具加载等测试。

## 次要项（v2 采纳/记录）

- `blue` 来源当前不可达，保留兼容；界面只展示 scan/vector/text 标识。
- 相同 `i` 重复和弦在审计 CSV 单列 `dupChord`。
- 若半小节双槽体积/耗时/指标不理想，允许降级为每小节单槽 v1 并在报告记录。
- `at` 语义统一为小节边界（下一小节首音索引，`[a,b)`）。

详细修订对照见设计文档第 10 节。

> AI生成