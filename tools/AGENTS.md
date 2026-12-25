# TOOLS — Node.js Data Pipeline

## OVERVIEW

Six scripts forming the song data and deployment pipeline. Run via `npm run` scripts or directly. No shared modules — each script is standalone.

## SCRIPTS

| Script | npm Command | Purpose |
|--------|------------|---------|
| `scan-songs.js` | `npm run scan:songs` | Reads PDFs from `resource/` → writes `src/static/songs/*.json` |
| `merge-hymn-info.js` | `npm run merge:hymns` | Merges `resource/raw/*.txt` → enriches songs JSON with author/lyrics/background/verses/score |
| `pack-resources.js` | `npm run pack:resources` | Packages song resources into `.zip` packs in `cdn-dist/` |
| `pack-resources.js` | `npm run pack:combined` | Combined-only pack (`--combined-only` flag) |
| `upload-r2.js` | (direct) | Uploads `cdn-dist/` to Cloudflare R2 via AWS SDK S3-compat API |
| `upload-pages.js` | (direct) | Uploads `resource/` directory directly to Cloudflare Pages |
| `split_white_pdfs.py` | (direct: `python tools/split_white_pdfs.py`) | Splits `resource/white/*.pdf` → per-song PDFs in `resource/white/split/{letter}/{NNN}.pdf` |
| `pack-jianpu.py` | (direct: `python -X utf8 tools/pack-jianpu.py`) | Merges/slims `resource/jianpu-json/{蓝版,白版}/` → **v4 单版本** 按书合集 JSON in `src/static/jianpu/{letter}.json`（`{v,letter,book,songs:{stem:单曲对象}}`，供 PWA 安装清单整包缓存）+ `index.json`：**歌词/歌谱以白版为主**（白版可解码且单遍音高流与蓝版单联可信时，白版音符/时值/小节线/和弦/歌词/副歌为内容主体）；**蓝版只保留「一联一联」逐节展开编排（每联重复白版整遍谱面）与「有副歌时每一联都有副歌」的逐联副歌标记**；白版不可解码/扫描件或音高流差异过大时回落蓝版逐节展开底座；白版单联/等音高时仍按音高对齐铺和弦；蓝基底回落曲旧整首前缀对齐漏行时，按「蓝版单系统音高流→白版全谱」系统级匹配补回白版和弦（白版和弦行按最近上方行唯一归属谱行、放宽行距带与 13.5pt 字号；双声部按「有和弦=主旋律/无和弦且紧邻=低声部」识别）；首联白版自带歌词经蓝版同位置歌词校验后才采用，防白版旧提取器错行（带副歌起头的行原样保留）；双声部白版（主旋律+紧邻低声部）低声部不挂和弦/歌词，歌词只在主旋律声部对齐，且与蓝版按「主/低声部」成对分别对齐；节词/出处/标题（songs 索引全量 title）合入；随 App 静态打包；歌词繁转简；**verseTexts 打包期清洗（`clean_verse_texts`：去空行/调号/括号/标题重复噪声，按 verse/page 合并成一节并重编号，副歌仍交 `split_verse_choruses` 拆表）**；需 `.temp/pylibs` 下 zhconv；末段调用 `chord_gen.attach_all` 为全部曲目挂 `chordInfo`（来源/扫描矢量标识/疑似原因）与 `chordGen`（脚本生成和弦），逐事件来源由 `ChordProv` 追踪；跨类延迟复用后读取 `_chord_ref.json` 为无原谱和弦曲目按歌词匹配同曲借和弦（`tune-ref`，音高对齐覆盖≥0.85 且映射≥4 条） |
| `white_extract/pipeline.py` | (direct: `python -X utf8 tools/white_extract/pipeline.py --book q [--force]`) | **白版识别提取 v2**：页面分型（text / vector / raster / **jianpu**）→ 分源提取 → `resource/jianpu-json/白版-提取/<书>/<stem>.json`（含 source/status/conf/fullScore）；扫描页含自适应和弦带、多字体模板+语法束搜索、时值/小节线估计；**音符行判定**按数字模板距离 + 行内间距（排除和弦行/歌词行，见 `scan.find_digit_rows`/`_row_features`）；文本层直接读和弦 token；矢量页字形簇+和弦语法；**JianPu 专用字体文本层走 `white_extract/jianpu_text.py`（textj 优先，真文本数字 1.0 置信）**；矢量页和弦用**横向压缩多尺度模板**（scale 1.0/0.8/0.65/0.52/0.42，ar_w=0.12，适应该类原谱字形宽高比约 0.55）且字形按中心 x 排序（防止上标 # 排到 m 后把 F#m 读成 Fm）；`--scan-only` 强制整谱兜底。pack-jianpu 优先读新目录，旧 `白版-矢量` 仅兜底；对齐先按 (音级,八度)，覆盖 <0.70 时对「只用音级」的对齐回退（≥0.85 才采用），白版多出的音符（对齐 insert）上挂的和弦吸附到相邻映射音符 |
| `white_extract/jianpu_text.py` | (module) | **《新詩_新歌》真文本白版解码**：`JianPu` 字体字符编码 `a/s/d/f/g/h/j/k=1..7/0`，`;`/`:`=延长线，`’‘'"“”`=小节线，`x/c`=单层减时线，`b/n`=双层减时线，`v`=低八度+单层，`m`=低八度+双层，`r/R/z/Z`=八/十六度点，`l/L`=附点，`q/w/e`=升降还原，`t/u/y`=连线弧（忽略）；和弦用 `text.extract_text_chords` 并按坐标锚定（上方 4–75pt 全部系统，兼容双行分节谱）；输出与 scan 同构 v2 JSON（notes 的 cx 为 PDF pt，conf=1.0），并返回页头 `key/mode/time/capo/shapeKey` 与 `meta` |
| `xinshi_extract.py` | (direct: `python -X utf8 tools/xinshi_extract.py [--books q,c,x] [--dry-run]`) | **《新詩_新歌_2022》端到端提取**：页标题曲号解码（可读 ASCII / DFLiSong 乱码控制码 chr(9+d)）→ 目录标题匹配（同名多章节时多候选，按与蓝版音符流对齐率挑选；未编号「其他」用 483–568 页音符流兜底；人工订正表 FIX）→ 每首 1–3 个调/变调夹版本择优（非变调夹、调号一致优先）→ 和弦按蓝版 `meta.key` 移调 → 写 `resource/white/xs_split/<letter>/<stem>.pdf`（忽略目录）+ `白版-提取/<书>/<stem>.json` + `resource/jianpu-json/_xinshi_manifest.json`；旧 vj 首次覆盖前备份 `.temp/xinshi_backup/白版-提取/`。当前命中：q 103 / c 43 / x 14（x 143–156 无白版缺口） |
| `chord_gen.py` | (direct: `python -X utf8 tools/chord_gen.py --eval \| --audit \| --check`)；`pack-jianpu.py` 末段 `import chord_gen` 调用 `attach_all` | **脚本生成和弦 v2 + 原谱来源/疑似信息**：输入调性+歌谱（旋律/拍号/小节），按实际小节时值拆槽（4 拍→2 槽）；大调 do 式 `MAJ`，小调 la 式 `LA=[3,5,7,8,10,0,2]`（数据实测小调 1=关系大调、6=主音）；有效和弦调/调式由印刷和弦+旋律匹配联合估计（消解关系大小调，兼容 C/G 指法转调）；分调式 HMM（转移+发射+完整和弦音规则+联首/联末/行首先验，按 `verse` 联分组独立维特比，重复联一致；状态上限 12），为**所有**曲目写 `chordGen{v,key,mode,keySrc,modeSrc,conf,s[]}`（不改写 `systems[].chords`）；同时写 `chordInfo{src[],tags['scan'\|'vector'\|'text'\|'partial'],suspect['noisyToken'\|'lowDiatonic'\|'weakMelody'\|'sparse'],stats{diat,fit,bars,chords,cov,noisy,dup,lowVoice,evSrc{来源:事件数}}}`；`chordGen.v=1`（异常兜底时带 `fb:1`）。扫描/矢量标识来自 pack-jianpu 逐事件 `ChordProv` 来源追踪（同 `i` 首条生效；`vj.source` → `vj-scan`/`vj-vector`/`vj-text`；复用/同调借用继承来源；白版双声部低声部不计 partial/cov）。留出法（md5%5==0：测试 406 / 训练 1656 干净曲）：槽级根 59.4% / 根+性质 52.0%（恒主和弦 40.9%/39.7%），小节级根 64.0% / 精确 56.4% / 本小节任一 52.2%（恒主和弦 44.7%）、小调较弱（槽根 46.9%/精确 37.3%）；生成和弦旋律 fit 0.905 vs 原谱 0.846。`--eval` 写 `resource/jianpu-json/_chord_gen_eval.json`，`--audit` 写 `docs/reports/2026-12-22-chord-audit.csv` + `_chord_gen_summary.json`，`--check` 校验打包不变量；单测 `tests/test_chord_gen.py` |
| `chord_infer.py` | (direct: `python -X utf8 tools/chord_infer.py --eval --suggest [--letters q,c,x,e,xuanji]`) | **旧版歌谱推测和弦（参考）**：罗马数字 HMM（d+b 训练），`load_all` 已兼容 v4 按书合集；留出法根 48.4% / 精确 41.7% / 任一 53.5%。已被 `tools/chord_gen.py` 取代（不进 App），保留作参考与纯函数单测 |
| `match-lyrics.py` | (direct: `python -X utf8 tools/match-lyrics.py [--apply] [--verbose]`) | **按歌词（不按歌名）跨本匹配同一首诗歌并补简谱/和弦**：歌词归一（繁→简、NFKC、只留汉字、祂→他）→ 3-gram 预筛 → `SequenceMatcher`（`contain`=匹配字符/较短歌词，`ratio`）；同曲判定 `contain≥0.85 且 ratio≥0.50` 或 `ratio≥0.80`；① 缺失简谱曲（扫描件/旧式白版）命中 → 追加 `_reuse.json` 整份复用；② 无和弦曲（有简谱无原谱和弦；已借入 `evSrc` 仅 tune-ref 不计，排除 `TUNE_REF_SONGS`）命中带和弦同曲 → 逐候选 `apply_vector_chords` 音高对齐验证（覆盖≥0.85、映射≥4、源无疑似）→ 写 `resource/jianpu-json/_chord_ref.json`（`目标letter/stem → 源letter/stem`）；幂等；缺失 117→复用 3（biye 042/059/064）/ 无和弦 259→借和弦 138（未过对齐 3）；报告 `.temp/lyric-match-report.json`；单测 `tests/test_match_lyrics.py` |
| `csr_extract.py` | (direct: `python -X utf8 tools/csr_extract.py [--jobs 6] [--dry-run]`) | **《唱诗人合辑》P2 提取**：页定位（标题检测：Heavy 字体/大字文本或顶部矢量字形；203 始页/20 续页/4 空白与目录顺序映射）→ 候选：唱诗人选辑 64 + q 补遗 10 + c 补遗 6；每页 text/vector/scan 三路各跑并分别与基准谱面（蓝版 > 白版 > 同内容复用源的已打包谱面）做 `apply_vector_chords` 对齐 → 取覆盖率/映射和弦数最优；无任何基准时按整谱兜底（fullScore，取自带和弦最多的路由）；仅当覆盖≥0.60 且映射和弦>0 且不少于现状时写 `白版-提取/<书>/<stem>.json`；清单 `resource/jianpu-json/_csr_manifest.json`。pack-jianpu 在复用分支（含延迟复用）把复用目标的 vj 和弦合入克隆谱面，且复用目标不被 vj 整谱抢先成包 |
| `lyric_align.py` | (direct: `python -X utf8 tools/lyric_align.py --letters q,biye,xuanji [--stems 148] [--dry-run]`) | **扫描/文本白版歌词字对位到音符（内嵌 syls `{c,i}`，修复有谱无词）**：songs 索引 lyrics 节解析（`parse_stanzas`：节标独占行/「一、」内联/(副)(尾声)/注：终止）；扫描路由渲染栅格 + `white_extract/lyrics.py` 检测歌词行（和弦行排除：与下方系统和弦 x 对齐≥0.75 且 tol 27px；节词行数按节数上限截断谱下文字块/漏网和弦行）；文本路由直接读文本层（pt 坐标，繁简归一 zhconv t2s + 祂→他）；**节词归属按系统内行序（行 j → 第 j+1 节；行数不足众数的混合系统=旋律尾段延续归末尾几节，119 末系统；行数全体一致且少于节数=合辑页只印第 1 节归第 1 节）**；宽度加权布点 + DP 单调对音符（休止符间隙惩罚）；多节全对位→逐联展开（verse=N、副歌每联重复、起头系统标 chorus，对齐 q/100 形态，无 verseTexts 卡）；部分对位（209/144 两段谱面只印部分节、合辑转移曲只印第 1 节+副歌）→单遍直出 + verseTexts 补卡（副歌变体以「副」内嵌末节）；转移路由：biye/021←合辑 p34 内存探针（filter_spurious 过滤误读系统）、xuanji/7_12←p63、8_12←p77（既有 csr vj 加 trust_vj 不过滤，与 legacy wj 1:1）；版面订正表 OVERRIDES（148 页顶附录曲切片、209 sections 节→段映射、147 反复尾行 row_pick + 双遍尾句 chorus_slices、115 meta 补值、合辑页尾文字块 row_caps）；真跑写回 `白版-提取/<书>/<stem>.json`（多节展开）与 legacy `白版/` wj（write_target，单遍幂等）；**注意：对已逐联展开写回的 vj 不可重复运行**（需先 git 恢复原始提取产物）；pack-jianpu vj-only 分支用 `slim_verse_texts` 拾取 vj verseTexts；单测 `tests/test_lyric_align.py` |

## PIPELINE ORDER

```
resource/*.pdf  → scan-songs.js → src/static/songs/*.json
resource/raw/*.txt → merge-hymn-info.js → (enriches same JSON)
src/static/songs/*.json → pack-resources.js → cdn-dist/*.zip
cdn-dist/*.zip → upload-r2.js → Cloudflare R2
resource/white/*.pdf → split_white_pdfs.py → resource/white/split/{letter}/{NNN}.pdf
resource/ → upload-pages.js → Cloudflare Pages (direct resource hosting)
resource/jianpu-json/{蓝版,白版}/ → pack-jianpu.py（逐事件 ChordProv 来源追踪 + chord_gen.attach_all 生成 chordGen/chordInfo）→ src/static/jianpu/{letter}.json（按书合集，随 App 打包，无需上传）
resource/white/split/<letter>/ → white_extract/pipeline.py → resource/jianpu-json/白版-提取/<书>/*.json → pack-jianpu.py
resource/white/xinshi/新詩_新歌_2022.pdf → xinshi_extract.py → resource/white/xs_split/<letter>/*.pdf + 白版-提取/{青年诗歌,唱诗人,新歌颂咏}/*.json → pack-jianpu.py
resource/white/xinshi/唱诗人合辑.pdf → csr_extract.py → 白版-提取/{唱诗人选辑,青年诗歌,唱诗人}/*.json → pack-jianpu.py
（缺词扫描曲）白版-提取/{青年诗歌,毕业诗歌,唱诗人选辑}/*.json → lyric_align.py --letters q,biye,xuanji（歌词字对位写回 vj syls / legacy wj）→ pack-jianpu.py
（打包前可选）match-lyrics.py --apply → _reuse.json（缺失简谱曲按歌词整份复用）+ _chord_ref.json（无和弦曲按歌词+音高对齐借和弦）→ pack-jianpu.py
```

## WHEN TO RUN

- **After editing `resource/raw/*.txt`**: `npm run merge:hymns`
- **After adding/removing PDF files**: `npm run merge:hymns` (or `python main.py --rescan` for full rebuild)
- **After merge**: commit updated `src/static/songs/*.json` — CI uses pre-committed JSON
- **For CDN resource packs**: `npm run pack:resources` → then run `node tools/upload-r2.js`
- **For Cloudflare Pages resource hosting**: `node tools/upload-pages.js`
- **For white PDF splitting**: `python tools/split_white_pdfs.py` (once; incremental — skips existing files)
- **After re-running white extraction for all q pages** (`pipeline.py --book q --force`): 4 首整谱兜底曲（193/203/205/263）会因 text/vector 路径胜出而丢掉 `fullScore` → 需补跑 `python -X utf8 tools/white_extract/pipeline.py --book q --stems 193,203,205,263 --force --scan-only`，再 `python -X utf8 tools/pack-jianpu.py`（否则 203/205 及复用目标 -4/-8 不进包，q 从 289 曲掉到 285 曲）
- **After new extraction / songs data changes**: `python -X utf8 tools/match-lyrics.py --apply`（刷新 `_reuse.json` / `_chord_ref.json`）→ `python -X utf8 tools/pack-jianpu.py`
- **After white re-extraction touching 缺词曲**（或 songs 歌词文本变更）: `python -X utf8 tools/lyric_align.py --letters q,biye,xuanji`（歌词对位写回 vj syls；多节展开写回后的 vj 不能重复跑，重跑前先 `git restore` 对应提取产物）→ `python -X utf8 tools/pack-jianpu.py`

## SONG JSON SCHEMA (src/static/songs/)

```
src/static/songs/
├── 大本.json        # 大本诗歌 category
├── 补充本.json      # 补充本 category
├── 新歌颂咏.json    # 新歌颂咏 category
├── 儿童诗歌.json    # Children's hymns
├── 青年诗歌.json    # Youth hymns
├── 唱诗人.json      # 唱诗人 category
├── index.json       # Song list index
├── authors.json     # Author biographies: { "中文名": {bio, age} }
└── verses.json      # Scripture verse texts: { "reference": "text" }
```

## R2 UPLOAD ENV VARS (upload-r2.js)

| Var | Purpose |
|-----|---------|
| `R2_ACCOUNT_ID` | Cloudflare account ID |
| `R2_ACCESS_KEY_ID` | R2 access key |
| `R2_SECRET_ACCESS_KEY` | R2 secret key |
| `R2_BUCKET` | Target R2 bucket name |

Run with `--dry-run` flag to validate without uploading.

## CI USAGE (deploy.yml / android-release-offline.yml)

- deploy.yml: runs `python main.py` → builds output/ → deploys to Cloudflare Pages via `wrangler`
- android-release-offline.yml: runs `python main.py` → `cap sync` → Gradle → produces signed APK
- CI secrets needed: `GITHUB_TOKEN`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, R2_* vars

## DEPENDENCIES

- `pdf-parse` — PDF text extraction (devDependency)
- `@aws-sdk/client-s3`, `@aws-sdk/lib-storage` — R2 upload (devDependencies)
- `archiver` — zip packaging (devDependency)
- `split_white_pdfs.py` requires: `PyMuPDF` (fitz) via `requirements.txt`

## ANTI-PATTERNS

- **Never edit `src/static/songs/*.json` by hand** — overwritten by merge-hymn-info.js
- **Never run scan-songs.js in CI** (no PDFs in repo) — CI uses pre-committed JSON
- **R2 credentials** expected via env vars — never hardcode in upload-r2.js
- **upload-pages.js** needs Cloudflare API Token in env — see `.env.example` if available
- **scan-songs.js 需要根目录 `app_config.json`**：脚本读取 `path.resolve(__dirname, '..', 'app_config.json')`，但 `main.py` 只生成 `output/app_config.json`；本地运行前须先执行 `python main.py`（生成 output/ 后手动复制或直接用 `python main.py --rescan`）

> AI生成
