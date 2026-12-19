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
| `pack-jianpu.py` | (direct: `python -X utf8 tools/pack-jianpu.py`) | Merges/slims `resource/jianpu-json/{蓝版,白版}/` → v3 dual-edition JSON (`editions.blue`=投影逐节展开 / `editions.white`=吉他手单遍+和弦) in `src/static/jianpu/{letter}/{stem}.json` + `index.json`（随 App 静态打包；歌词繁转简；需 `.temp/pylibs` 下 zhconv） |

## PIPELINE ORDER

```
resource/*.pdf  → scan-songs.js → src/static/songs/*.json
resource/raw/*.txt → merge-hymn-info.js → (enriches same JSON)
src/static/songs/*.json → pack-resources.js → cdn-dist/*.zip
cdn-dist/*.zip → upload-r2.js → Cloudflare R2
resource/white/*.pdf → split_white_pdfs.py → resource/white/split/{letter}/{NNN}.pdf
resource/ → upload-pages.js → Cloudflare Pages (direct resource hosting)
resource/jianpu-json/{蓝版,白版}/ → pack-jianpu.py → src/static/jianpu/{letter}/*.json（随 App 打包，无需上传）
```

## WHEN TO RUN

- **After editing `resource/raw/*.txt`**: `npm run merge:hymns`
- **After adding/removing PDF files**: `npm run merge:hymns` (or `python main.py --rescan` for full rebuild)
- **After merge**: commit updated `src/static/songs/*.json` — CI uses pre-committed JSON
- **For CDN resource packs**: `npm run pack:resources` → then run `node tools/upload-r2.js`
- **For Cloudflare Pages resource hosting**: `node tools/upload-pages.js`
- **For white PDF splitting**: `python tools/split_white_pdfs.py` (once; incremental — skips existing files)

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
