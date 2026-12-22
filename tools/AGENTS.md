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
| `pack-jianpu.py` | (direct: `python -X utf8 tools/pack-jianpu.py`) | Merges/slims `resource/jianpu-json/{蓝版,白版}/` → **v4 单版本** JSON in `src/static/jianpu/{letter}/{stem}.json` + `index.json`：蓝版逐节展开排版为基底；多节曲**白版与蓝版单节音高一致时，白版音符/和弦按节铺进蓝版每节（保留节号/歌词/连线，每节都带和弦）**；不一致时白版和弦按音高序列对齐映射并复用到相同各节；节词/出处/标题（songs 索引全量 title）合入；随 App 静态打包；歌词繁转简；**verseTexts 打包期清洗（`clean_verse_texts`：去空行/调号/括号/标题重复噪声，按 verse/page 合并成一节并重编号，副歌仍交 `split_verse_choruses` 拆表）**；需 `.temp/pylibs` 下 zhconv |
| `white_extract/pipeline.py` | (direct: `python -X utf8 tools/white_extract/pipeline.py --book q [--force]`) | **白版识别提取 v2**：页面分型（text / vector / raster / **jianpu**）→ 分源提取 → `resource/jianpu-json/白版-提取/<书>/<stem>.json`（含 source/status/conf/fullScore）；扫描页含自适应和弦带、多字体模板+语法束搜索、时值/小节线估计；**音符行判定**按数字模板距离 + 行内间距（排除和弦行/歌词行，见 `scan.find_digit_rows`/`_row_features`）；文本层直接读和弦 token；矢量页字形簇+和弦语法；**JianPu 专用字体文本层走 `white_extract/jianpu_text.py`（textj 优先，真文本数字 1.0 置信）**；`--scan-only` 强制整谱兜底。pack-jianpu 优先读新目录，旧 `白版-矢量` 仅兜底；对齐先按 (音级,八度)，覆盖 <0.70 时对「只用音级」的对齐回退（≥0.85 才采用），白版多出的音符（对齐 insert）上挂的和弦吸附到相邻映射音符 |
| `white_extract/jianpu_text.py` | (module) | **《新詩_新歌》真文本白版解码**：`JianPu` 字体字符编码 `a/s/d/f/g/h/j/k=1..7/0`，`;`/`:`=延长线，`’‘'"“”`=小节线，`x/c`=单层减时线，`b/n`=双层减时线，`v`=低八度+单层，`m`=低八度+双层，`r/R/z/Z`=八/十六度点，`l/L`=附点，`q/w/e`=升降还原，`t/u/y`=连线弧（忽略）；和弦用 `text.extract_text_chords` 并按坐标锚定（上方 4–75pt 全部系统，兼容双行分节谱）；输出与 scan 同构 v2 JSON（notes 的 cx 为 PDF pt，conf=1.0），并返回页头 `key/mode/time/capo/shapeKey` 与 `meta` |
| `xinshi_extract.py` | (direct: `python -X utf8 tools/xinshi_extract.py [--books q,c,x] [--dry-run]`) | **《新詩_新歌_2022》端到端提取**：页标题曲号解码（可读 ASCII / DFLiSong 乱码控制码 chr(9+d)）→ 目录标题匹配（同名多章节时多候选，按与蓝版音符流对齐率挑选；未编号「其他」用 483–568 页音符流兜底；人工订正表 FIX）→ 每首 1–3 个调/变调夹版本择优（非变调夹、调号一致优先）→ 和弦按蓝版 `meta.key` 移调 → 写 `resource/white/xs_split/<letter>/<stem>.pdf`（忽略目录）+ `白版-提取/<书>/<stem>.json` + `resource/jianpu-json/_xinshi_manifest.json`；旧 vj 首次覆盖前备份 `.temp/xinshi_backup/白版-提取/`。当前命中：q 103 / c 43 / x 14（x 143–156 无白版缺口） |
| `chord_infer.py` | (direct: `python -X utf8 tools/chord_infer.py --eval --suggest [--letters q,c,x,e,xuanji]`) | **歌谱推测和弦（参考级）**：用现库 1247 首“有和弦 + 小节时值自洽”的歌曲训练罗马数字 HMM（状态转移 + 条件发射：旋律音级|和弦状态 + 和弦音规则），按小节维特比解码并输出每小节和弦建议；留出法（训练 d+b / 测试其余 829 首）：根音 48.4%、根音+性质 41.7%、小节内任一 53.5%（恒主和弦基线 39.4%），仅作参考草稿。评估写 `resource/jianpu-json/_chord_infer_eval.json`；`--suggest` 为无和弦曲写 `resource/jianpu-json/chord_suggest/<letter>/<stem>.json`（独立目录，不进 App 谱面、不被 pack-jianpu 读取）+ `_chord_suggest_manifest.json` |
| `csr_extract.py` | (direct: `python -X utf8 tools/csr_extract.py [--jobs 6] [--dry-run]`) | **《唱诗人合辑》P2 提取**：页定位（标题检测：Heavy 字体/大字文本或顶部矢量字形；203 始页/20 续页/4 空白与目录顺序映射）→ 候选：唱诗人选辑 64 + q 补遗 10 + c 补遗 6；每页 text/vector/scan 三路各跑并分别与基准谱面（蓝版 > 白版 > 同内容复用源的已打包谱面）做 `apply_vector_chords` 对齐 → 取覆盖率/映射和弦数最优；无任何基准时按整谱兜底（fullScore，取自带和弦最多的路由）；仅当覆盖≥0.60 且映射和弦>0 且不少于现状时写 `白版-提取/<书>/<stem>.json`；清单 `resource/jianpu-json/_csr_manifest.json`。pack-jianpu 在复用分支（含延迟复用）把复用目标的 vj 和弦合入克隆谱面，且复用目标不被 vj 整谱抢先成包 |

## PIPELINE ORDER

```
resource/*.pdf  → scan-songs.js → src/static/songs/*.json
resource/raw/*.txt → merge-hymn-info.js → (enriches same JSON)
src/static/songs/*.json → pack-resources.js → cdn-dist/*.zip
cdn-dist/*.zip → upload-r2.js → Cloudflare R2
resource/white/*.pdf → split_white_pdfs.py → resource/white/split/{letter}/{NNN}.pdf
resource/ → upload-pages.js → Cloudflare Pages (direct resource hosting)
resource/jianpu-json/{蓝版,白版}/ → pack-jianpu.py → src/static/jianpu/{letter}/*.json（随 App 打包，无需上传）
resource/white/split/<letter>/ → white_extract/pipeline.py → resource/jianpu-json/白版-提取/<书>/*.json → pack-jianpu.py
resource/white/xinshi/新詩_新歌_2022.pdf → xinshi_extract.py → resource/white/xs_split/<letter>/*.pdf + 白版-提取/{青年诗歌,唱诗人,新歌颂咏}/*.json → pack-jianpu.py
resource/white/xinshi/唱诗人合辑.pdf → csr_extract.py → 白版-提取/{唱诗人选辑,青年诗歌,唱诗人}/*.json → pack-jianpu.py
```

## WHEN TO RUN

- **After editing `resource/raw/*.txt`**: `npm run merge:hymns`
- **After adding/removing PDF files**: `npm run merge:hymns` (or `python main.py --rescan` for full rebuild)
- **After merge**: commit updated `src/static/songs/*.json` — CI uses pre-committed JSON
- **For CDN resource packs**: `npm run pack:resources` → then run `node tools/upload-r2.js`
- **For Cloudflare Pages resource hosting**: `node tools/upload-pages.js`
- **For white PDF splitting**: `python tools/split_white_pdfs.py` (once; incremental — skips existing files)
- **After re-running white extraction for all q pages** (`pipeline.py --book q --force`): 4 首整谱兜底曲（193/203/205/263）会因 text/vector 路径胜出而丢掉 `fullScore` → 需补跑 `python -X utf8 tools/white_extract/pipeline.py --book q --stems 193,203,205,263 --force --scan-only`，再 `python -X utf8 tools/pack-jianpu.py`（否则 203/205 及复用目标 -4/-8 不进包，q 从 289 曲掉到 285 曲）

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
