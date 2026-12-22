# 脚本生成和弦与保底切换 — 设计方案

日期：2026-12-22　·　状态：v2（已按首轮审查意见修订）

## 1. 目标与范围

为 App 简谱视图增加「脚本生成和弦」层，满足四个要求：

1. **根据调性（声调）与歌谱（旋律/拍号/小节）生成和弦**：不依赖本曲原谱印刷和弦，输入 `meta.key/mode/time` + 谱行音符与小节线，输出每小节（4/4 可到半小节）一个和弦。
2. **所有诗歌可来回切换**：每首歌同时携带「原谱和弦（print）」与「脚本生成和弦（gen）」两套数据；用户在简谱显示面板中切换 `自动 / 原谱 / 生成`，随时来回，不额外联网、不额外请求文件（随按书合集一起缓存离线）。
3. **保底**：原谱无和弦 → 默认用生成和弦；原谱和弦疑似有误 → 默认改用生成并提示原因；生成缺失或失败时仍可回退原谱。
4. **标识扫描件/矢量描边页来源的和弦**：打包期以最终渲染有效的和弦事件为单位追踪来源（白版 JSON / 蓝版 JSON / `白版-提取` 的 scan、vector、text 路由 / 复用 / 同调借用 / 补齐），含扫描页或矢量描边页识别所得和弦的曲目在数据、界面与审计清单中显式标识。

不在本次范围：回写修正原谱印刷和弦、修改 `songs/*.json` 索引结构、修改 PDF 视图、把生成和弦同步到原谱 PDF、服务端在线生成。

## 2. 数据现状（2026-12-22 实测，含审查勘误）

| 指标 | 数量 |
|---|---:|
| 简谱曲目总数（9 个分类合集） | 2425 |
| 有原谱和弦 | 2168 |
| 整首无原谱和弦 | 257（q 44 / c 83 / xuanji 79 / biye 47 / tehui 4） |
| 部分谱行缺原谱和弦 | 62（b 11 / x 3 / q 23 / c 1 / e 12 / xuanji 7 / biye 3 / tehui 2） |
| 缺 `meta.key` | 170（其中 97 首有原谱和弦） |
| 缺 `meta.mode` | 163 |
| 缺 `meta.time` | 29（全部有 `bars[]`） |
| 无可渲染音符 | 0 |
| 白版双声部低声部谱行（按约定不挂和弦） | 如 `b/815`、`b/857` 等（`partial` 统计需排除） |

关键事实（审查后核实）：

- `systems[].bars[].at` 是「小节边界 = 下一小节首音索引」：小节为 `[cur, at)`，`at=0` 为行首线，末尾无 `at` 的小节延伸到 `len(notes)`（渲染器 `splitMeasures` 口径）。94 个系统无 `bars`；28 首部分系统无 `bars`。**实测小节时值常不等于名义拍号**（如 4/4 有 22,155/97,361 段偏离 4.0；6/8 多为 1.5；2/2 多为 8.0），因此切槽必须按**实际区段时值**，不能按 `meta.time` 名义小节长。
- 原谱和弦来源现状：蓝版 JSON 和弦数为 0；d 769 首/ `白版-矢量` 旧矢量提取（+17 首 `白版-提取`）、e 329 首全部旧矢量；b 513 首白版 JSON 就地有和弦；x 142 首白版 JSON + 19 首 vj；q 234 首主要来自 `白版-提取`（scan / text-jianpu / vector 等）；c 43 首 `text-jianpu`。**扫描/矢量标识会覆盖大量 d/e 曲目**，这是数据事实而非误报，界面必须如实标识。
- `白版-提取` 的 `source` 实测值：`text-jianpu`(175)、`scan`(108+20)、`vector`(31+15)、`csr-scan`(18+1)、`csr-text`(14+1)、`csr-vector`(2)、`text`(10+3+2+1)。映射必须完整覆盖这些值；旧 `白版-矢量` 无 source → 按矢量页。
- 数据中存在同 `i` 多条和弦（121 首、694 处）；渲染器 `indexBy(...,'c')` **取首条**。来源追踪必须以「渲染器实际生效的首条和弦」为准。
- 小调记谱约定：`meta.mode='小调'` 的 117 首中 90 首末音为音级 6（**la 式小调：1=关系大调，6=小调主音**），旋律相对小调主音音阶为 `[3,5,7,8,10,0,2]`；另有约 20 首 `mode` 为陈旧标记（和弦实为大调），需按和弦/旋律一致度判定。旧 `chord_infer.py` 的 `MIN` 映射及 `load_all()`（按曲目录读取，当前 v4 为按书合集）均已失效，不可直接当基线。
- 吉他和弦可能已转成 C/G 指法书写调（已发现 414 首在整体移调后匹配度变化 > 0.15）。旋律音级是相对音级，与和弦「相对其自身调的主音音级」天然同构，可在**功能音级空间**归一，无需绝对移调搜索。

## 3. 数据模型（随打包 JSON 内嵌，向后兼容）

每条曲目对象（`src/static/jianpu/<letter>.json` 的 `songs[stem]`）新增两个**可选**字段；原 `systems[].chords` 保持原样（原谱和弦不被改写）。`v` 仍为 4，`index.json` 不变，旧客户端忽略新增字段。

### 3.1 `chordInfo`（原谱和弦来源与质量）

```jsonc
"chordInfo": {
  "src": ["white", "vj-vector"],    // 参与最终有效和弦的来源集合（按事件数降序、去重；无和弦为 []）
  "tags": ["vector", "partial"],    // vector|scan|text + partial（部分主旋律行缺原谱和弦）
  "suspect": ["weakMelody"],        // 疑似错误原因，[] 表示无疑点
  "stats": {"diat": 0.94, "fit": 0.71, "bars": 32, "chords": 40, "cov": 0.86}
}
```

- `src` 取值：`white`（白版 JSON）、`blue`（蓝版 JSON，保留兼容）、`vj-scan`、`vj-vector`、`vj-text`（`白版-提取` / 旧 `白版-矢量`）、`reuse`（同内容复用）、`tune-ref`（同调借和弦）、`fill`（跨系统补齐复制，归并时继承本曲其它来源，通常不单独出现）。
- `tags`：
  - `scan`：最终有效和弦中含 `vj-scan` 事件；`vector`：含 `vj-vector` 事件；`text`：含 `vj-text` 事件（文字层提取）；
  - `partial`：有音符的**主旋律**谱行中存在无原谱和弦的行（排除白版双声部低声部行；整首全无和弦时不打 `partial`，改为 `src=[]`）。
- `stats.cov` = 有和弦的主旋律谱行 / 有音符的主旋律谱行；`diat` = 相对和弦有效调（§5 估计）的调内根音比例；`fit` = 相对功能音级的旋律-和弦音匹配度（§5）。保留 2 位小数；无和弦曲目固定为 `{src:[],tags:partial?[],suspect:[],stats:{...}}`。
- 曲目同时输出 `chordInfo.stats.lowVoice`（白版低声部系统数，便于审计；可为 0）。

### 3.2 `chordGen`（脚本生成和弦）

```jsonc
"chordGen": {
  "v": 1,
  "key": "bE", "mode": "大调",
  "keySrc": "meta",                 // meta | chords | default
  "modeSrc": "chords",              // meta | chords | melody
  "conf": 0.72,                     // 平均后验置信度 0..1
  "s": ["0:Eb,8:Ab,12:Bb", "", "0:Bb,8:Eb"] // 与 systems 下标一一对应
}
```

- 每行字符串 = 该谱行生成事件，格式 `音符索引:和弦名` 逗号分隔，事件按 `i` 升序且 `i` 唯一、在 `notes` 范围内；仅在该行**首个有音高的和弦槽**以及之后和弦名变化处落事件；`""` 表示该行无和弦（整行无有音高音符）。
- 和弦写法为实际调（`meta.key` 存在时）或推定调（缺失时）：`key` 保留规范化 `meta.key`（`bE`/`#C` 前缀风格），缺失且由和弦估计时按调号拼写、否则默认 `C`；降/升拼写按调号（降调名 `C Db D Eb E F Gb G Ab A Bb B`，升调表 `C C# D D# E F F# G G# A A# B`）。
- 生成事件数 `generate` 时实际测量写入报告；预估 2425 首约 2–2.5 MB JSON 增量（`chordGen` 1.2–1.8 MB + `chordInfo` 0.3–0.5 MB），验收以实测为准。

## 4. 生成算法（`tools/chord_gen.py`，v2 混合模型）

输入只用本曲歌谱与调性信息（不使用本曲原谱和弦作为生成特征），在**功能音级空间**建模。

### 4.1 调性、调式与记谱约定

定义记谱读法：
- 大调（do 式）：音级 1..7 → 相对主音 `[0,2,4,5,7,9,11]`，即 `MAJ`；
- 小调（la 式，1=关系大调，6=小调主音）：音级 1..7 → 相对小调主音 `[3,5,7,8,10,0,2]`，即 `LA`；升降号 `acc` 再 ±1。

和弦「有效调/调式」（用于把印刷和弦归一到功能音级）：遍历 12 个主音 × {大调, 小调}，按「调内和弦（根音在音阶内 + 性质符合）比例 + 首尾主和弦加分 + 旋律-和弦音匹配度」综合评分取最优（必须同时用旋律匹配消解关系大小调歧义，避免 149 首主调被误判为关系小调）。`chordInfo.stats.diat` 按该有效调的调内根音比例计算。

对本曲生成时：
1. **有原谱和弦且 `suspect` 为空**：用上述有效调/调式估计得到和弦调性；若与 `meta.mode` 不一致且旋律匹配明显更好（差值 ≥ 0.15），以和弦侧调式为准（`modeSrc="chords"`，覆盖陈旧 `小调` 标记）；否则沿用 `meta.mode`。
2. **无可靠和弦**：`mode` 取 `meta.mode`（`modeSrc="meta"`）；缺失时看末个有音高音符音级：`6 → 小调(la)`，其余 `→ 大调`（`modeSrc="melody"`，这是相对调式，不含绝对主音推断）。
3. **绝对主音 `key`**：优先 `meta.key`（`keySrc="meta"`，规范化 `bE`/`#C`）；缺失时用可信和弦有效主音（`keySrc="chords"`）；再无则默认 `C`（`keySrc="default"`，界面提示“调性未知，按 1=C 生成”）。不使用 Krumhansl 绝对主音搜索（简谱音级不含绝对音高）。
4. **拍号/小节**：一律按 `systems[].bars[].at` 归一化区段 `{0} ∪ 0<at<len ∪ {len}`，保留隐式尾段；无 `bars` 的系统：有 `meta.time` 时按时长按拍号均分，否则整行视为一个区段。

旋律归一：有音高音符（`n=1..7`，去 `n=0` 休止）音级→相对主音 pc：按选定读法（`MAJ` 或 `LA`）；权重 `w = d × 拍位系数`，拍位系数在所属小节区段内按实际区段时长计算：区段首 1.2、实际中点（半小节）1.1、整拍 0.6、其余 0.3。

### 4.2 小节 → 和弦槽（按实际区段时值）

- 每个小节区段（时长 `seg_dur`）按目标槽长 ≈ 2 拍拆分：`k = 1 if seg_dur < 3.4 else min(4, max(1, floor(seg_dur/2 + 0.5)))`；4.0→2 槽、3.0→1 槽、6.0→3 槽、8.0→4 槽。
- 槽边界：区段内按等时划分 `t_j = t0 + j*seg_dur/k`；**音符按起始时刻归属**到对应槽（跨槽长音只计入起始槽，不重复计入；其后的空槽视为无新起音）。
- **无有音高音符的槽**（空拍、全休止、长音延续）不参与发射打分、不进维特比，直接沿用上一槽和弦且不落新事件；整个谱行无有音高音符 → `s[si]=""`。
- 槽的首音索引（事件锚点）：该槽起始边界落入音符 `i`（`cum[i] <= t_j < cum[i+1]`）时，取 `i`（若该音符起始早于边界则取下一个音符 `i+1`）；保证锚点唯一且落在 `[a,b)`。

### 4.3 状态空间与训练语料

- **训练语料**：打包后全部曲目中「有原谱和弦、`suspect` 为空、和弦记号可解析噪声为 0、`diat ≥ 0.85`」的曲目（按质量过滤而非按来源整类排除：保留 `text-jianpu` 与质量合格的白版/矢量/扫描和弦；预计约 2100 首，覆盖全部书）。每首训练样本：
  - 状态标签 = 印刷和弦相对**该曲有效和弦调**的 `(根音偏移 0..11, 归并性质)`；
  - 旋律特征 = 按有效调式对应读法（大调 `MAJ` / 小调 `LA`）得到的相对主音音级。
  - 训练前剔除同 `i` 重复和弦中不被渲染器采用的条目（首条优先）。
- 状态空间：每调式取训练计数 ≥ 25 的 `(偏移, 性质)` 状态（强制包含主和弦与属/属七），取计数前 12 个（v2 实施校准：上限 12；实测 12 与 16 指标相同，Viterbi 更快）。
- 学习：起始分布、二元转移 `P(s_t|s_{t-1})`（加 0.5 平滑）、按 `(状态, 相对音级, 强/弱拍)` 加权计数的发射分布（权重同 §4.1 拍位系数含时值）；强拍 = 区段首/实际中点。

### 4.4 发射与转移打分（按联分组维特比）

- 每首曲按 `systems[].verse` 连续分组（同联为一个解码单元；无 `verse` 时全曲一组）**各自独立维特比**：每联重新应用起始先验、联末应用终止主和弦先验，保证逐节重复旋律解出相同和弦（满足“重复联/副歌和弦一致”）。
- 槽发射（仅含有音高音符的槽）：
  - 语料发射：`Σ w_i · log P(pc_i | s, strong_i)`（0.5 平滑）/ Σw；
  - 和弦音规则：完整和弦音集（M 根/三/五；m 小三；7 加七；m7；maj7 加大七；6 加六；m6；dim；dim7；sus4 含四度；sus2；7sus4；aug 含 #5）内记 `+1`，强拍非和弦音 `-0.9`，弱拍非和弦音 `-0.25`，按权重平均；
  - `E(s) = 0.55 × 语料发射 + 0.45 × 和弦音规则`。
- 转移 `T = log P(s_t|s_{t-1})` 外加：
  - 联首槽：主和弦 `+2.0`；
  - 联末槽：主和弦 `+2.5`；若末槽为主和弦，倒数槽为属（根 7，`M/7`，小调允许 `V/V7`）`+0.8`；
  - 谱行首槽（联首除外）：主/下属/属稳定和弦 `+0.4`。
- 维特比输出最优路径；`conf` 用沿最优路径前态的局部后验（softmax over 转移+发射+节点先验，O(nK)）近似（v2 校准：全前向-后向在 2425 首上耗时超预算，改局部后验；只影响展示置信度，不参与解码）。

### 4.5 输出与不变量

- 逐槽转和弦名：`(绝对主音 pc + 状态根偏移) % 12`，按 §3.2 拼写；后缀 `M→''、m→m、7→7、m7→m7、dim→dim、sus4→sus4、aug→aug` 等。小调属和弦输出 `V` 大三和弦（或 V7），不输出减三和弦降级写法，除非语料状态含之。
- 事件规则：每谱行首个有音高槽落事件；同谱行内仅当和弦名变化且槽内有新音高时落事件；`i` 升序唯一；无音高系统 `""`。
- 兜底：单曲生成异常（无音符、解析失败、模型异常）时降级为「主和弦贯穿该曲有音高行」并在审计中记 `genFallback`，不因一首歌中断打包。

## 5. 疑似错误原谱和弦检测（打包期计算，用于保底）

仅对有原谱和弦的曲目计算；基于有效和弦调（§4.1）与功能音级匹配度：

| 代码 | 条件 | 含义 |
|---|---|---|
| `noisyToken` | 不可解析/噪声和弦记号（支持 `Cb/Fb/E#/B#` 等音与括号/转位/`sus/add/9/11/13` 等合法后缀）占比 > 0.10 | 识别噪声 |
| `lowDiatonic` | 「可接受根音」（调内根音 + 大调常见借用 bVII/bIII/bVI）比例 `< 0.65` 且调内根+性质一致（含属7）比例 `< 0.50` | 调外和弦异常集中；大调允许 Db in bE 等常见借用根音，避免误判 |
| `weakMelody` | `fit < 0.45`（按每音符下「最近上方和弦」相对功能音级匹配，la 读法已修，兼容 C/G 指法转调） | 和弦与旋律严重不符 |
| `sparse` | 小节数 ≥ 8 且（有效和弦数 < 3 或 和弦数/小节数 < 0.25） | 和弦过稀/漏行 |

- 阈值已由全库 2168 首有原谱和弦曲实测校准：命中 17 首（weakMelody 10、sparse 7；noisyToken/lowDiatonic 0），清单见审计 CSV 与实施报告；不再把 Db in bE 等 bVII/bIII 借用的 13 首误判为可疑。
- 命中原因写入 `chordInfo.suspect`（可多条）；`chordInfo.stats` 同时保留 `fit/diat` 供审计。
- 同 `i` 重复和弦（渲染器只显示首条）不作为 suspect，但在审计 CSV 单列 `dupChord` 计数。

## 6. 打包期来源追踪（`tools/pack-jianpu.py`，逐事件 provenance）

在 `build_letter()` 内为每首曲维护临时 `ChordProv`（不写 JSON）：以**渲染器实际生效的和弦映射**（每系统按 `chords` 列表顺序，同 `i` 首条优先）为准，记录 `{ (系统下标, 音符索引): (和弦名, 来源标签) }`。

- 每次写和弦的步骤调用 `prov.sync(systems, label)`：对比同步前后有效映射；新出现或和弦名变化的条目归因为 `label`；已删除或不再一致的条目移除；未变化的条目保留原归因。
- 各调用点显式传入正确标签（解决首轮审查指出的误归因）：

| 调用位置 | 标签 |
|---|---|
| `white_primary_systems` 胜出（整体替换 systems） | 新建 prov，标签 `white` |
| 蓝版基底初始自带和弦 | 标签 `blue` |
| `expand_white_over_stanzas` / `align_chords` 写入 | `white` |
| `supplement_chords_from_white`（1367/1374 行传 wsys） | `white` |
| `supplement_chords_from_white`（1383/1406 行实际传 vsys） / `apply_vector_chords`（1382/1405） | 按 `vec_label[key]`：`vj-scan` / `vj-vector` / `vj-text` |
| `apply_vector_chords` 在复用克隆（1475）/ 延迟复用（1599） | 按目标 vj 文件 source 映射同上（无 source 或缺省为 `vj-vector` 仅当来自旧矢量目录） |
| `replicate_chords_to_equal_stanzas` / `fill_empty_chord_systems` | 复制补齐：新事件继承该曲当前多数来源标签（无则 `fill`） |
| `TUNE_REF_SONGS`（1497/1498） | 新写入/变化事件标签 `tune-ref`，并继承源曲 `src` 集合（含其 scan/vector/text 标识） |
| `_reuse.json` 复用（含延迟复用） | 深拷贝源曲 prov；目标自身 vj 再写入时按目标 vj 标签覆盖变化事件 |
| 仅白分支（`wj` 无 `bj`） | 基底 `white`；随后 vj 写入按上表 |
| 蓝版整首有误 `WHITE_BASE_SONGS` 走仅白/fullScore 分支 | 按实际写入路径归因 |
| fullScore（`vj.fullScore` 无蓝白） | 按 vj source 标签（`scan`→`vj-scan` 等） |

- `vj.source → vec_label`：`scan/csr-scan/csr-scan-fullscore` → `vj-scan`；`vector/csr-vector` 及旧 `白版-矢量`（无 source）→ `vj-vector`；`text/text-jianpu/csr-text/csr-text-fullscore` → `vj-text`。
- 最终 `src` = 有效事件标签计数去重排序（`fill` 不单列）；`tags` 中 `scan`/`vector`/`text` 由 `src` 含对应 `vj-*` 决定；`partial/cov` 统计剔除白版低声部系统（`white_low_voice_flags` 在构建时记录系统下标带入后处理，不写进 JSON）。
- 若白版为主胜出但最终无任何和弦事件，则不在 `src` 记 `white`。

### 6.1 构建顺序

`pack-jianpu.py` 末尾（所有分类 + 延迟复用全部完成后、写合集之前）`import chord_gen` 执行后处理：

1. 汇总每曲 `trace`（prov 事件、来源、低声部下标）；
2. `chord_gen.analyze`：计算 `chordInfo`（有效调/调式、stats、suspect、tags）；
3. 用干净语料（§4.3）训练模型；
4. 对**所有** 2425 首生成 `chordGen`（含原谱已有和弦者，供切换）；
5. 挂 `chordInfo`、`chordGen` 后写 `<letter>.json`，**重新统计各书 bytes**（修正旧统计在挂字段前计算的问题）；
6. 打印统计：生成曲数、`keySrc/modeSrc` 分布、`scan/vector` 标识曲数、`suspect` 曲数与原因分布、生成耗时。

`tools/chord_gen.py` 独立命令：
- `--eval`：读 `src/static/jianpu/*.json`，按 `md5(letter/stem) % 5 == 0` 留出约 20%，用排除测试集的干净语料重训模型，在同留出集评估；写 `resource/jianpu-json/_chord_gen_eval.json`。
- `--audit`：输出 `docs/reports/2026-12-22-chord-audit.csv`（列固定：id,title,src,event_by_src,tags,suspect,partial,cov,diat,fit,dupChord,key,keySrc,mode,modeSrc,conf,genEvents,genFallback）与 `resource/jianpu-json/_chord_gen_summary.json`。

## 7. 前端切换与保底（`jianpu-renderer.js` / `song-app.js`）

### 7.1 渲染器纯函数与边界

```js
CXJianpu.resolveChordSource(data, pref) // pref: 'auto'|'print'|'gen'
// → { pref, src: 'print'|'gen'|'none', reason, hasPrint, hasGen, tags, suspect, info }
```

完整决策矩阵：

| pref | 有原谱且无疑点 | 有原谱但 suspect | 无原谱 |
|---|---|---|---|
| `auto`（默认） | `print` | **`gen`（保底）**；无 gen 时回退 `print` 并标 suspect | `gen`；无 gen 时 `none` |
| `print` | `print` | `print`（提示疑似有误） | 有 gen → `gen`（reason `fallback-no-print`）；否则 `none` |
| `gen` | `gen` | `gen` | 有 gen → `gen`；无 gen → 回退 `print`；否则 `none` |

- 老 v3 `editions`/v2 数据无 `chordInfo/chordGen`：按原行为（有原谱用原谱，无则 `none`），`pref='gen'` 无 gen 数据回退原逻辑。
- `hasGenChords(data)`：`chordGen.s` 中至少包含一条合法非空 `i:和弦` 事件；空/非法返回 false。
- `parseGenChords(str)`：容错解析 `"i:Chord,j:Chord"`：去空项、越界/非整数 `i` 过滤、同 `i` 去重（首发优先）、按 `i` 升序；非法和弦名过滤规则与 `parseChordToken` 一致；返回 `[{c,i}]`。
- 渲染流程：先按 `resolveChordSource` 得到 `src`；构造**有效系统数组** `effectiveSystems`（`print` 用原 `sys.chords`，`gen` 用 `chordGen.s[si]` 解析结果为该行 `chords`，不改写原 `data`/`systems`）；`hasChords/dataHasChords`、`buildCapoCtx`、`appendSystem`、胶囊判定全部基于有效系统；`chordMode`（full/easy/capo/off）与 `layout` 照常作用于所选和弦。`opts.chordSource` 缺省 `'auto'`。
- 胶囊文案（`chordNoteText(mode, ctx, info)`）：
  - 默认（print、无 tag、full）保持 `原谱和弦`（兼容现有测试）；
  - print + scan/vector → `原谱和弦 · 扫描页识别` / `原谱和弦 · 矢量页识别`；print + suspect（用户强制原谱）→ `原谱和弦 · 疑似有误`；
  - gen + full → `生成和弦`；gen 且原谱 suspect（auto 保底）→ `生成和弦 · 原谱有疑`；
  - easy/capo/off 保持原模式文案，gen 时前缀改 `生成·`（如 `生成·简化和弦`）。
  - 无和弦数据（`src==='none'`）仍不渲染胶囊；根元素写 `data-chord-src="print|gen|none"`。

### 7.2 App 状态与 UI（`song-app.js`）

- 新增全局偏好 `sg_chord_src`（`auto|print|gen`，默认 `auto`）；`_jpRenderSlot` 两处 `CXJianpu.render` 传 `chordSource: _chordSrc`。
- 「简谱显示」面板新增分组「和弦来源」：三段控件 `自动 / 原谱 / 生成`，属性用独立 `data-chord-src-pref`（**不复用** `_syncSegOn` 默认分支与 `data-chord-mode` 点击关闭逻辑；`_syncSegOn` 增补分支）；切换不关闭面板、更新说明文字、立即重渲染保留滚动并轻提示。
- 「更多」面板和弦分区同样加入来源三段控件，使用事件委托/独立绑定（不能只靠现有 `[data-chord-mode]` 绑定）。
- 动态说明（`_jpChordNoteNow` 基于 `resolveChordSource`）：
  - auto + gen（无原谱）：`本曲原谱未印和弦，已用脚本按调性与旋律生成保底（仅供参考）`
  - auto + gen（suspect）：`原谱和弦疑似有误（{原因}），已用脚本生成和弦保底；可切回原谱核对`
  - 有 scan/vector/text 标识：`原谱和弦来自扫描页/矢量描边页识别（或文字层提取），可能有个别识别误差；可切换生成和弦`
  - 强制原谱且 suspect：`正在显示原谱和弦（疑似有误：{原因}），建议切到生成和弦`
  - 强制生成：`正在显示脚本生成和弦（依据调性与旋律推算，仅供参考）`
  - `keySrc==='default'` 时补充：`本曲调性未知，生成和弦按 1=C 记写`
  - partial：`部分谱行原谱未印和弦，可在原谱档看到留空，切「生成」可获全覆盖`
  - 通用说明：`自动：有可靠原谱时用原谱；无原谱或疑似有误时用脚本生成。`
- 原因文案：`lowDiatonic 调外和弦偏多 / weakMelody 与旋律不匹配 / sparse 和弦过少 / noisyToken 含可疑记号`；标识文案：`scan 扫描页识别 / vector 矢量页识别 / text 文字层提取`。
- `_jpHasChordsNow()` 改为 `resolveChordSource` 结果 `src !== 'none'`（所有有生成数据曲目和弦分区常可用）。
- 档位 `full` 的控件文案由「原谱和弦」调整为「完整和弦」（toast/面板口径与新「原谱/生成」来源区分，避免与来源选项同名；`chordNoteText` 胶囊默认仍返回 `原谱和弦` 以兼容既有断言）。同步更新涉及旧文案的测试断言。

## 8. 测试与验收

### 8.1 自动化测试

- 新增 `tests/test_chord_gen.py`（合成数据 + 打包数据不变量）：
  - 记谱读法：小调用 `LA=[3,5,7,8,10,0,2]`（以 `d/130` 末音 6=主音 或合成旋律验证）、大调 `MAJ`；
  - 有效调/调式估计消解关系大小调歧义（用 `b/129` 类 stale 小调标 / 合成进行测试）；
  - 小节切槽：4.0→2 槽、3.0→1 槽、6.0→3 槽、8.0→4 槽；`bars.at` 边界、隐式尾段；长音跨槽不重复计入；无音高槽不进 DP、整行空输出 `""`；
  - 和弦音集合完整（7/m7/maj7/6/sus4/aug/dim7）；和弦名拼写（`bE` 降调、`#C` 升调）；
  - 合成进行：C 大调主音结尾旋律 → 联末主和弦、倒数属/下属；G 大调转写正确；la 式小调旋律落主/属；
  - 重复联（相同旋律多个 verse）解出完全相同的和弦；
  - 疑似检测四条各构造 1 例 + `noisyToken` 合法等音 `Cb/Fb/E#` 不误报；
  - `vj.source` 全取值 → `vec_label` 映射（含 `白版-矢量` 无 source、`csr-*`、`fullscore`）；
  - provenance 分支：仅白、白版为主后被 vj 补入、`WHITE_BASE_SONGS`、fullScore、立即/延迟复用、`TUNE_REF`、`replicate`、`fill`、同 `i` 冲突（只按渲染首条归因）、蓝版基底 + supplement；用小型合成 systems 直接调用 `ChordProv.sync` 及 pack 辅助函数验证；
  - 打包后不变量（读 `src/static/jianpu/*.json`）：2425 首全部有 `chordGen`，`s` 长度 == systems 数、事件 `i` 合法且唯一升序、每行首事件锚点合法、和弦名合法；`chordInfo.tags.scan/vector/text` 与 `src` 一致；`partial` 曲目主旋律确有缺行；原 `systems[].chords` 深哈希与打包前一致（由 pack 内置校验输出摘要，测试抽样比对）。
- 更新/新增 Node 测试：
  - `tests/jianpu-chord-source.test.js`：`resolveChordSource` 完整矩阵（含 gen 缺失回退、v2/v3 无新字段、suspect 但无 gen）；`parseGenChords` 非法串/去重/越界；jsdom 渲染 `chordSource:'gen'` 后 `.jp-ch` 来自 `chordGen`；scan/vector/suspect 胶囊文案；easy/capo/off 对生成和弦生效；`hasChords` 含生成；`data-chord-src` 根属性；旧数据不报错；
  - 更新 `tests/jianpu-redesign.test.js`：`biye/001` 期望改为显示 `生成和弦` 胶囊；若断言 `原谱和弦/简化和弦/已隐藏和弦` 受档位文案调整影响则同步更新；
  - `tests/jianpu-chords.test.js` 原有用例保持通过（`resolveChordSource` 默认 auto 时对有可靠原谱曲目仍走 print）。
- 回归命令：`python -X utf8 tests/test_chord_gen.py`、`python -X utf8 tests/test_chord_infer.py`、`python -X utf8 tests/test_pack_jianpu_clean.py`、`python -X utf8 tests/test_white_extract.py`、`python -X utf8 tests/test_xinshi_text.py`、`node --test tests/*.test.js`。旧 `chord_infer.py` 修复 `load_all` 兼容 v4 或标注废弃（其纯函数单测保留）。
- 真实点击路径测试：jsdom 下载入 `song-app.js` 的片段或至少验证面板 HTML 含 `data-chord-src-pref` 与 `[data-chord-mode]` 事件不冲突（源码级断言 + 渲染器级断言；无法整页加载时在报告中说明）。

### 8.2 生成质量验收（`--eval` 留出法）

- 旧 `chord_infer.py` 指标（d+b 训练/其余 829 首测试，48.4% / 41.7% / 53.5%）因数据版本/切分不同**不可直接对比**，仅作背景；新评估在同留出集（约 420 首干净曲）上报告：
  - 槽级：根音命中、根+性质命中、小节内任一命中（预测按槽比较；GT 槽 = 该槽起点时活跃印刷和弦）；
  - 小节级（小节首槽）同样三项；
  - 生成和弦 vs 原谱印刷和弦的旋律-和弦音匹配度 `fit`（干净曲均值）；
  - 基线：恒主和弦、旧式规则（无）；分书 per-letter、分调式 per-mode 结果。
- 参考验收线：槽级根音 ≥ 50%、根+性质 ≥ 40%、小节内任一 ≥ 55%，且生成和弦平均 `fit` ≥ 原谱平均 `fit` − 0.05。未达线须在实施审查报告中说明原因，不得隐藏。
- 若 4/4 双槽导致体积/耗时超预算或指标提升有限，允许降级为「每小节单槽」v1，并在报告中记录实测对比。

### 8.3 数据/界面/性能验收

- 2425 首均有 `chordGen`（`genFallback` 计入审计，目标 0）；`chordInfo` 覆盖全部曲目；
- 无原谱的 257 首 `auto` 渲染生成、胶囊 `生成和弦`；
- suspect 清单（约 60–75 首）人工抽查并记录，`auto` 默认生成 + 胶囊 `生成和弦 · 原谱有疑`，切「原谱」可回看；
- 扫描/矢量标识曲目进入审计 CSV，界面胶囊/面板有 `扫描页识别 / 矢量页识别` 标识；
- `index.json` 字节级不变；`systems[].chords` 不被后处理改写（前后深哈希比对）；
- 生成后处理耗时与合集体积增量实测并写入报告（目标耗时 < 60s、增量 < 2.5 MB；超出则优化或调整）；
- 切换不产生新网络请求（数据在已加载按书合集内）。

## 9. 风险与限制

- 生成和弦是统计/规则推算，非权威和声；界面标注「脚本生成，仅供参考」，不覆盖原谱。
- 语料大小调仍不均衡、小调样本少，按调式分别报告。
- 原谱和弦识别（扫描/矢量/文字层）可能存在个别错误，仅做标识与可疑检测/保底，不自动改写原谱。
- 部分谱行缺原谱（62 首）默认仍用原谱（缺行留空），打 `partial` 标识；切「生成」可全覆盖。
- 首次打包挂字段会增大合集与耗时；若指标/体积/耗时超限将降级为单槽或减少状态数，并在实施报告中说明。

## 10. 审查记录

首轮独立审查（对照代码与数据实测）提出 6 项阻断、8 项重要、6 项次要意见，均已核对并在 v2 处理：

| 审查意见 | 处理 |
|---|---|
| 小调用 do 式 `MIN` 映射错误（数据为 la 式，6=主音；另有陈旧 mode 标记）；训练需按和弦书写调归一 | §4.1 定义 `MAJ`/`LA` 读法；按有效和弦调+旋律匹配消解歧义；功能音级空间继承 capo 转调；加入 `d/130`、`b/016`、`b/129` 类测试 |
| 训练语料「排除 scan/vector/text 后 1900 首」不实（d/e 全是旧矢量、q 多 scan）；`text-jianpu` 是真文本 | §4.3 改为质量过滤（不排除来源），保留真文本；预计约 2100 首；评估按来源分布报告 |
| 旧评测 `load_all` 读按曲目录失效、口径未定义、旧基线不可比 | §8.2 新评估读 v4 合集、留出同批对照、定义槽级/小节级 GT 与基线；旧工具修复或标注废弃 |
| 来源 trace 用「签名变化+步骤归因」会漏分支/误归因（`supplement` 实际传 vsys、仅白/fullScore/延迟复用/复用/TUNE_REF/replicate 缺；同 `i` 重复和弦已被渲染器首条覆盖） | §6 改为逐事件 `ChordProv`（以渲染器首条有效映射为准）+ 调用点显式标签 + 复用/同调继承来源；低频/重复冲突处理；补分支单测 |
| 切槽依赖名义 `bl` 与实际 `bars` 不符、隐式尾段/无 bars/长音跨槽/矛盾定义 | §4.2 按实际区段时值拆槽（4→2、3→1、6→3、8→4）、隐式尾段、起始时刻归属、无音高槽跳过、整行空；补测试 |
| 疑似检测误报小调/借用、12 移调过宽、合法等音算噪声、和弦音不全 | §5 修 la 读法；完整和弦音集；`noisyToken` 支持 `Cb/Fb/E#/B#`/括号/转位；去除 12 移调搜索改功能音级同构；阈值用全库实测校准并人工抽查清单 |
| `partial/cov` 未排除白版低声部；缺 `bestFit`/有效调/无和弦 schema；`hasGenChords` 语义 | §3.1 补 `lowVoice`、无和弦默认 schema；§5 保留 stats；§7.1 定义 `hasGenChords/parseGenChords` |
| `_syncSegOn` 与 `data-chord-mode` 绑定冲突；档位 `full` 与新来源「原谱」重名 | §7.2 新属性 `data-chord-src-pref`、独立绑定、不关面板、同步说明；档位文案改「完整和弦」 |
| `resolveChordSource` 缺边界；渲染 `dataHasChords`/`buildCapoCtx` 未基于生效和弦 | §7.1 完整决策矩阵、构造 `effectiveSystems`、不原地改写、老数据兼容 |
| 和弦性质/拼写/和弦音未对齐现有 token 分布 | §4.4/§3.2/§5 完整归并表、完整和弦音集、`sus4` 命名、保留 `meta.key` 拼写 |
| Krumhansl 用相对音级推断 12 主音不成立 | §4.1 删除；缺 key 时和弦估计或默认 `C`，`keySrc` 如实标注 |
| 逐节重复联不保证相同和弦；行首重发影响评估 | §4.4 按联分组独立解码；§4.5 评估按槽比较；补重复联测试 |
| 体积/耗时估计偏乐观；bytes 统计在挂字段前 | §3.2/§8.3 改为实测目标与降级预案；§6.1 后处理后重算 bytes |
| 测试缺口（trace 分支、面板真实点击、gen 不变量、index/原谱不变、旧工具失效） | §8.1 逐项补齐 |

> AI生成