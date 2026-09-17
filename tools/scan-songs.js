'use strict';
const fs = require('fs');
const path = require('path');

// app_config.json 根目录版本已被删除（936456e），main.py 只生成 output/app_config.json；
// 根目录缺失时回退读取 output/app_config.json，保证 `python main.py --rescan` 可直接运行
const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG_CANDIDATES = [
  path.join(ROOT_DIR, 'app_config.json'),
  path.join(ROOT_DIR, 'output', 'app_config.json'),
];
let APP_VERSION = '1.0.0';
for (let i = 0; i < CONFIG_CANDIDATES.length; i++) {
  try {
    const appConfig = JSON.parse(fs.readFileSync(CONFIG_CANDIDATES[i], 'utf8'));
    APP_VERSION = appConfig.version || APP_VERSION;
    break;
  } catch (e) { /* 尝试下一个候选路径 */ }
}

let pdfParse;
try { pdfParse = require('pdf-parse'); } catch(e) { pdfParse = null; }

const ROOT = path.resolve(__dirname, '..');
const RESOURCE_DIR = path.join(ROOT, 'resource');
const OUTPUT_DIR = path.join(ROOT, 'output', 'songs');
const CATEGORY_ORDER = ['\u5927\u672c', '\u8865\u5145\u672c', '\u65b0\u6b4c\u9882\u548f', '\u9752\u5e74\u8bd7\u6b4c', '\u5150\u7ae5\u8bd7\u6b4c', '\u5531\u8bd7\u4eba', '\u7279\u4f1a\u6807\u8bed'];

// 不参与扫描的目录：非诗歌分类的资源目录，以及由其他脚本生成的分类
const SKIP_DIRS = ['MP3', 'white', 'raw', '\u7efc\u5408\u5305', '.temp', '\u5531\u8bd7\u4eba\u9009\u8f91', '\u7279\u4f1a\u6807\u8bed\u8bd7\u6b4c', '\u6bd5\u4e1a\u8bd7\u6b4c'];

// 不是 scan-songs 生成、但需要并入 index.json 元信息的分类（如唱诗人选辑由 scan-xuanji.js 生成）
const EXTERNAL_CATS = ['\u5531\u8bd7\u4eba\u9009\u8f91', '\u7279\u4f1a\u6807\u8bed\u8bd7\u6b4c', '\u6bd5\u4e1a\u8bd7\u6b4c'];

// 不属于本次扫描分类、但 output/songs/ 已存在的其他分类 JSON（保留它们的元信息）
function mergeExternalCats(categories) {
  var existing = categories.map(function (c) { return c.name; });
  if (!fs.existsSync(OUTPUT_DIR)) return categories;
  fs.readdirSync(OUTPUT_DIR).forEach(function (f) {
    if (!/\.json$/.test(f)) return;
    var name = path.basename(f, '.json');
    if (name === 'index' || name === 'authors' || name === 'verses') return;
    if (existing.indexOf(name) !== -1) return;
    try {
      var data = JSON.parse(fs.readFileSync(path.join(OUTPUT_DIR, f), 'utf8'));
      if (data && data.id && data.name && typeof data.total === 'number') {
        categories.push({ id: data.id, name: data.name, total: data.total });
        existing.push(data.name);
      }
    } catch (e) {}
  });
  return categories;
}

function parseSongNumber(filename) {
  var base = path.basename(filename, '.pdf');
  var m = base.match(/^(-?\d+)(?:-(\d+))?$/);
  if (!m) return null;
  return { no: parseInt(m[1], 10), noStr: m[1], variant: m[2] != null ? parseInt(m[2], 10) : null };
}

async function extractText(filePath) {
  if (!pdfParse) return { hasText: false };
  try {
    var buf = fs.readFileSync(filePath);
    // 临时屏蔽 pdf-parse/pdfjs 的字体警告（glyf table not found 等）
    var _errWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = function(chunk) {
      var s = typeof chunk === 'string' ? chunk : chunk.toString();
      if (/glyf|font|recover|WARNING/i.test(s)) return true;
      return _errWrite(chunk);
    };
    var data = await pdfParse(buf, { max: 0 });
    process.stderr.write = _errWrite;
    var text = (data.text || '').replace(/\s+/g, ' ').trim();
    return text.length >= 10 ? { hasText: true, rawText: text } : { hasText: false };
  } catch(e) { return { hasText: false }; }
}

async function scanCategory(catName) {
  var catDir = path.join(RESOURCE_DIR, catName);
  if (!fs.existsSync(catDir)) return null;
  var songs = [];
  var subDirs = fs.readdirSync(catDir).filter(function(d) {
    return fs.statSync(path.join(catDir, d)).isDirectory();
  });
  for (var si = 0; si < subDirs.length; si++) {
    var sub = subDirs[si];
    var subDir = path.join(catDir, sub);
    var files = fs.readdirSync(subDir).filter(function(f) { return /\.pdf$/i.test(f); });
    for (var fi = 0; fi < files.length; fi++) {
      var file = files[fi];
      var parsed = parseSongNumber(file);
      if (!parsed) { console.warn('  [\u8df3\u8fc7] ' + catName + '/' + sub + '/' + file); continue; }
      var relPath = '../resource/' + catName + '/' + sub + '/' + file;
      var fullPath = path.join(subDir, file);
      var textInfo = await extractText(fullPath);
      var song = { no: parsed.no, noStr: parsed.noStr, path: relPath, hasText: textInfo.hasText };
      if (textInfo.rawText) song.rawText = textInfo.rawText;
      if (parsed.variant !== null) song.variant = parsed.variant;
      songs.push(song);
    }
  }
  songs.sort(function(a, b) { return a.no !== b.no ? a.no - b.no : (a.variant||0) - (b.variant||0); });
  return { id: catName, name: catName, total: songs.length, songs: songs };
}

async function main() {
  if (!pdfParse) console.warn('[WARNING] pdf-parse \u672a\u5b89\u88c5\uff0c\u5c06\u8df3\u8fc7\u6587\u5b57\u63d0\u53d6\u3002\u8fd0\u884c: npm install pdf-parse');
  var available = fs.readdirSync(RESOURCE_DIR).filter(function(d) {
    if (SKIP_DIRS.indexOf(d) !== -1) return false;
    return fs.statSync(path.join(RESOURCE_DIR, d)).isDirectory();
  });
  var ordered = [
    ...CATEGORY_ORDER.filter(function(c) { return available.includes(c); }),
    ...available.filter(function(c) { return !CATEGORY_ORDER.includes(c); }),
  ];
  var categories = []; var total = 0;
  if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  for (var i = 0; i < ordered.length; i++) {
    var catName = ordered[i];
    process.stdout.write('扫描 ' + catName + ' ...');
    var cat = await scanCategory(catName);
    if (!cat || cat.total === 0) { console.log(' (空)'); continue; }
    // 写入分类文件
    fs.writeFileSync(path.join(OUTPUT_DIR, catName + '.json'), JSON.stringify(cat), 'utf8');
    // 索引只保留不含 songs 数组的元信息
    categories.push({ id: cat.id, name: cat.name, total: cat.total });
    total += cat.total;
    console.log(' ' + cat.total + ' 首');
  }
  // 无任何分类时不覆盖已有 index.json（保留预提交数据）
  if (total > 0) {
    // 合并外部生成的分类（如 唱诗人选辑，由 scan-xuanji.js 生成）
    categories = mergeExternalCats(categories);
    total = categories.reduce(function (s, c) { return s + (c.total || 0); }, 0);
    var index = { version: APP_VERSION, generated: new Date().toISOString().slice(0,10), total: total, categories: categories };
    fs.writeFileSync(path.join(OUTPUT_DIR, 'index.json'), JSON.stringify(index), 'utf8');
  }
  console.log('');
  console.log('共 ' + total + ' 首，' + categories.length + ' 个集');
  categories.forEach(function(c) { console.log('   ' + c.name + ': ' + c.total + ' 首'); });
  console.log('已写入 output/songs/index.json + 各分类 JSON');
}

main().catch(function(e) { console.error(e); process.exit(1); });
