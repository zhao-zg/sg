# 《新詩_新歌_2022》+《唱诗人合辑》白版提取实施记录

日期：2026-12-21　·　对应评估报告：`docs/reports/2026-12-21-新詩新歌与唱诗人合辑-白版识别评估.html`

## 1. 新增/改动

| 文件 | 作用 |
|---|---|
| `tools/white_extract/jianpu_text.py` | `JianPu` 字体真文本解码：数字 `a/s/d/f/g/h/j/k=1..7/0`，延长线 `;`/`:`，小节线 `’‘'\"“”`，单层减时线 `x`/`c`，双层 `b`/`n`，低八度+单层 `v`，低八度+双层 `m`，八度点 `r/R`（高）、`z/Z`（低），附点 `l`/`L`，升降 `q/w/e`，连线弧 `t/u/y` 忽略；和弦复用 `text.extract_text_chords` 并按坐标锚定（上方 4–75pt 的全部系统，兼容双行分节谱）；解析页头 `key/mode/time/capo/shapeKey`；输出与 scan 同构的 v2 JSON（notes 的 `cx` 为 PDF pt，`conf=1.0`） |
| `tools/white_extract/pipeline.py` | 增加 `textj`（jianpu 文本解码）分路，优先级 `textj > text > vector > scan` |
| `tools/white_extract/common.py` | `page_kind` 新增 `jianpu` 分型（JianPu 字体中字母数字 ≥4） |
| `tools/xinshi_extract.py` | 《新詩_新歌_2022.pdf》端到端：页标题曲号解码（ASCII / 乱码控制码 `chr(9+d)`）→ 目录标题匹配（同名多章节多候选按音符流对齐率选；未编号「其他」用 p483–568 音符流兜底；FIX 订正表；SKIP 已知误配）→ 版本择优（非变调夹、调号一致优先）→ 和弦移调到蓝版 `meta.key` → 写 `resource/white/xs_split/<letter>/<stem>.pdf`（忽略）与 `resource/jianpu-json/白版-提取/<书>/<stem>.json` + `_xinshi_manifest.json` |
| `tools/csr_extract.py` | 《唱诗人合辑.pdf》P2：页定位（文本标题/矢量标题字形检测 → 203 始页/20 续页/4 空白顺序映射）→ 候选（选辑 64、q 补遗 10、c 补遗 6）→ 每页 text/vector/scan 三路与基准谱面（蓝版 > 白版 > 同内容复用源的已打包谱面）做 `apply_vector_chords` 对齐择优；无任何基准时按整谱兜底（fullScore，取自带和弦最多的路由）；仅覆盖 ≥0.60、映射和弦 >0 且不少于现状时写入 → `_csr_manifest.json` |
| `tools/pack-jianpu.py` | ① 蓝/白 meta 缺失时用 vj 自带 `meta` 补缺（如 x/146 蓝版无调号）；② 仅白曲（有 `wj` 谱面、无蓝版）也把 vj 和弦映射合入白版谱面；③ 复用分支（含延迟复用）克隆源谱后，若复用目标自带 vj，也把 vj 和弦对齐合入克隆谱面；④ 复用目标不再因仅有 vj 整谱而抢先成包（保留复用源歌词/对位） |
| `tests/test_xinshi_text.py` | 11 项纯函数单测：伴随符号语义、标题曲号解码、调号规范化/移调、csr 归一与目录号匹配、页头解析（合成 PDF） |

## 2. 运行命令

```bash
python -X utf8 tools/xinshi_extract.py            # q 103 / c 43 / x 14 → 白版-提取
python -X utf8 tools/csr_extract.py --jobs 6      # 候选 80 → 写入 36（选辑 32 + q 4）
python -X utf8 tools/pack-jianpu.py               # 重建 src/static/jianpu
python -X utf8 tests/test_xinshi_text.py
python -X utf8 tests/test_white_extract.py
python -X utf8 main.py                            # 同步 output
```

源 PDF 副本放在 `resource/white/xinshi/`（`resource/white/` 为忽略目录）。旧 `白版-提取` 文件首次覆盖前备份到 `.temp/xinshi_backup/白版-提取/`；清理该目录前请确认新结果已验收。

## 3. 结果

| 分类 | 有和弦曲目 | 和弦事件 | 变化 |
|---|---:|---:|---|
| q 青年诗歌 | 235 → 245 | 16594 → 17929 | +10 首 / +1335；60 首增加、39 首下降（清除旧扫描双记谱拆分伪影：`F(G)`→F+G、`C7`→C；复用目标 q -12/208/-6 经复用链合入和弦） |
| c 唱诗人 | 0 → 43 | 0 → 2872 | 43 首首次获得和弦 |
| x 新歌颂咏 | 133 → 147 | 8059 → 9067 | 补齐 143–156 共 14 首 |
| xuanji 唱诗人选辑 | 32 → 62 | 2654 → 3874 | csr 直写 32（24 对齐蓝/白基准 + 6 对齐复用源 + 2 整谱兜底）；打包 139 → 141 曲（9_05、12_12 补齐，缺包 6 → 4）；2 首随复用源略降 |

《新詩_新歌》命中情况：候选 167（q 108、c 45、x 14），写入 160（q 103、c 43、x 14，均 status=ok），7 首标题匹配但对齐 <0.80 保守跳过（q 023/045/179/188/234、c 003/097）。同名多章节选页全部按对齐率取最优；147 首对齐率 = 1.0，其余 2 首 0.89–0.90，11 首无蓝版（仅白）按版本优先级选取。
《唱诗人合辑》80 个候选：36 写入（选辑 32 + q 4：-12、192、208、237），44 跳过（页面无和弦印字，如 p12/p13/p146/p155/p169；或对齐不足/无增益）。其中 xuanji/5_05、6_01、6_10、8_04、8_10、9_04 以复用源谱面为基准对齐后，通过复用分支把 vj 和弦合入克隆谱面（保留歌词）；xuanji/9_05（40 和弦）、12_12（3 和弦）无任何基准与复用，按整谱兜底写入并补上原本缺包的两曲。

## 4. 已知限制

- 和弦移调只在蓝版 `meta.key` 存在时进行；无蓝版 key 的曲目（11 首）按页头调记录在 vj `meta.key`，`pack-jianpu` 仅在缺失时采用。
- csr 页面（多为矢量页）未解析调号，未做和弦移调；仅在明确产生映射增益时写入。
- 标题匹配同名的极少数（如「你的爱」误中「感谢你的爱(台)」）已用 SKIP 排除；其余弱匹配均经音符流对齐验证。
- vj 中 `syls` 不提供（沿用蓝版歌词）；`bars` 已解码但 vj 路径不使用。

> AI生成


## 5. 补充：q 下降复核与和弦推测（2026-12-21 续）

- **q 和弦数下降 39 首复核**：逐首核对后分为 ①旧页双记谱（`C(A)`/`F(G)`）被旧扫描拆成两枚 + `C7` 读成 C 的伪影清理（005/055/085/040/027/062/244 等）；②新 PDF 所选版面本身和弦更简或不同编配（109/151/152/036 等版本差异），非提取错误。清单：`docs/reports/q和弦数下降复核.csv`（39 行）。必要时可按该清单从 `.temp/xinshi_backup/白版-提取/青年诗歌/` 恢复旧 vj 并重打包。
- **和弦推测 `tools/chord_infer.py`**：语料驱动罗马数字 HMM（状态转移 + 旋律音级条件分布 + 和弦音规则），按小节维特比解码。留出法评估（训练 d+b 1247 首；测试其余 829 首 / 39914 小节）：根音命中 48.4%（恒主和弦基线 39.4%）、根音+性质 41.7%、小节内任一 53.5%；e 61.8%/56.9%、x 48.7%/41.8%、q 46.6%/39.6%、c 44.0%/40.0%、xuanji 42.1%/34.2%。仅适合作为参考建议，不宜直接入库。
  - 评估：`resource/jianpu-json/_chord_infer_eval.json`
  - 建议：现库 155 首无和弦曲（x 9、q 22、c 77、xuanji 47）→ `resource/jianpu-json/chord_suggest/<letter>/<stem>.json`（不进 App 谱面，不被 pack-jianpu 读取），清单 `_chord_suggest_manifest.json`
  - 单测：`tests/test_chord_infer.py` 7 项

> AI生成
