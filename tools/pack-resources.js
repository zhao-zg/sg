#!/usr/bin/env node
/**
 * pack-resources.js — 将 MP3 / PDF 资源按诗歌本分包，每包 ≤25 MB
 *
 * 输出：
 *   cdn-dist/packs/{type}-{letter}-part{n}.zip
 *   cdn-dist/resource-packs.json
 *   cdn-dist/_headers
 *
 * 用法：
 *   node tools/pack-resources.js [--dry-run]
 */

'use strict';

const fs   = require('fs');
const path = require('path');
const crypto = require('crypto');

// ── 需要 archiver（npm install archiver）────────────────────────────────────
let archiver;
try { archiver = require('archiver'); }
catch (e) {
  console.error('❌ 请先安装依赖: npm install archiver');
  process.exit(1);
}

// ── 常量 ───────────────────────────────────────────────────────────────────

const ROOT         = path.resolve(__dirname, '..');
const RESOURCE     = path.join(ROOT, 'resource');
const SONGS_DIR    = path.join(ROOT, 'src', 'static', 'songs'); // 歌曲数据 JSON 源目录
const CDN_DIST     = path.join(ROOT, 'cdn-dist');
const R2_PACKS_DIR = path.join(CDN_DIST, 'r2-packs'); // → 全部上传 Cloudflare R2

const DRY_RUN      = process.argv.includes('--dry-run');
const COMBINED_ONLY = process.argv.includes('--combined-only');

// 诗歌本 letter → 中文名
const LETTER_MAP = {
  d: '大本',
  b: '补充本',
  x: '新歌颂咏',
  q: '青年诗歌',
  e: '儿童诗歌',
  c: '唱诗人',
};

// ── 工具 ───────────────────────────────────────────────────────────────────

function fmtMB(bytes) {
  return (bytes / 1024 / 1024).toFixed(2) + ' MB';
}

/**
 * 计算某分类资源目录的版本指纹（md5 前 8 位）。
 * 指纹由「每个文件的相对路径 + 字节大小 + 内容 md5」汇总而成；
 * 任何文件新增/删除/修改都会改变指纹，客户端据此检测资源包更新。
 */
/**
 * 计算某分类资源目录的版本指纹（md5 前 8 位）。
 * 指纹由「每个文件的相对路径 + 字节大小 + 内容 md5」汇总而成；
 * 若传入 catNames，则将 src/static/songs/ 下对应的歌曲数据 JSON 也纳入指纹——
 * 这样歌词/作者/背景等元数据变更也能触发资源包版本更新。
 */
function dirFingerprint(dir, catNames) {
  var files = collectFiles(dir).filter(function (f) {
    var rel = f.relPath.replace(/\\/g, '/');
    if (rel.split('/')[0] === '.temp') return false;
    if (/\/Thumbs\.db$/i.test(rel)) return false;
    return true;
  }).sort(function (a, b) { return a.relPath < b.relPath ? -1 : 1; });
  var hash = crypto.createHash('md5');
  files.forEach(function (f) {
    hash.update(f.relPath.replace(/\\/g, '/') + ':' + f.size + ':');
    hash.update(fs.readFileSync(f.absPath));
  });
  // 歌曲数据 JSON 纳入指纹：元数据变更也能触发资源包更新
  if (catNames) {
    catNames.forEach(function (cat) {
      var jsonPath = path.join(SONGS_DIR, cat + '.json');
      if (fs.existsSync(jsonPath)) {
        var stat = fs.statSync(jsonPath);
        hash.update('songs/' + cat + '.json:' + stat.size + ':');
        hash.update(fs.readFileSync(jsonPath));
      }
    });
  }
  return hash.digest('hex').slice(0, 8);
}

/**
 * 将 src/static/songs/ 下的歌曲数据 JSON 追加到 zip 文件列表。
 * zipEntry 为 songs/{分类名}.json，与客户端 IDB STORE_FILES 的 key 一致。
 * 客户端 zip 解压时自动按 zipEntry name 存入 IDB，loadCat 已有 IDB 优先读取逻辑。
 */
function addSongsJson(files, catNames) {
  catNames.forEach(function (cat) {
    var jsonPath = path.join(SONGS_DIR, cat + '.json');
    if (fs.existsSync(jsonPath)) {
      var stat = fs.statSync(jsonPath);
      files.push({
        absPath: jsonPath,
        zipEntry: 'songs/' + cat + '.json',
        size: stat.size,
      });
    }
  });
  return files;
}

/** 递归收集目录下所有文件，返回 [{absPath, relPath, size}] */
function collectFiles(dir, baseDir) {
  baseDir = baseDir || dir;
  var result = [];
  if (!fs.existsSync(dir)) return result;
  fs.readdirSync(dir).forEach(function (name) {
    var full = path.join(dir, name);
    var stat = fs.statSync(full);
    if (stat.isDirectory()) {
      result = result.concat(collectFiles(full, baseDir));
    } else {
      result.push({
        absPath: full,
        relPath: path.relative(baseDir, full).replace(/\\/g, '/'),
        size: stat.size,
      });
    }
  });
  return result;
}

// ── ZIP 构建 ────────────────────────────────────────────────────────────────

/**
 * 将 files 写成 zip 包（zipPath），zip 内路径为 file.zipEntry
 * 返回 Promise<{ zipPath, sizeBytes }>
 */
function buildZip(zipPath, files) {
  return new Promise(function (resolve, reject) {
    if (DRY_RUN) {
      var est = files.reduce(function (s, f) { return s + f.size; }, 0);
      resolve({ zipPath: zipPath, sizeBytes: est });
      return;
    }
    fs.mkdirSync(path.dirname(zipPath), { recursive: true });
    var output = fs.createWriteStream(zipPath);
    var arc = archiver('zip', { zlib: { level: 0 } }); // MP3/PDF 已压缩，不再二次压缩
    arc.on('error', reject);
    output.on('close', function () { resolve({ zipPath: zipPath, sizeBytes: arc.pointer() }); });
    arc.pipe(output);
    files.forEach(function (f) {
      arc.file(f.absPath, { name: f.zipEntry });
    });
    arc.finalize();
  });
}

// ── 分包逻辑 ────────────────────────────────────────────────────────────────



// ── MP3 打包 ────────────────────────────────────────────────────────────────

/**
 * 打包某分类的人声版 MP3（resource/MP3/{letter}/）为独立包。
 * 返回 pack 定义数组（无文件时返回空数组）。
 */
async function packMp3(letter) {
  var bookName = LETTER_MAP[letter] || letter;
  var mp3Dir   = path.join(RESOURCE, 'MP3', letter);
  var files    = collectFiles(mp3Dir);
  if (files.length === 0) {
    console.log('  [MP3/' + letter + '] 无文件，跳过');
    return [];
  }
  files.forEach(function (f) {
    f.zipEntry = 'resource/MP3/' + letter + '/' + f.relPath;
  });
  var resourceCount = files.length; // 资源文件数（不含 songs JSON）
  addSongsJson(files, [bookName]);   // 追加歌曲数据 JSON
  var zipName = 'mp3-' + letter + '.zip';
  var zipPath = path.join(R2_PACKS_DIR, zipName);
  var estSize = files.reduce(function (s, f) { return s + f.size; }, 0);
  process.stdout.write('  打包 MP3/' + letter + ' 人声版 (' + files.length + ' 文件, ~' + fmtMB(estSize) + ')...');
  var info = await buildZip(zipPath, files);
  console.log(' → ' + fmtMB(info.sizeBytes));
  return [{
    id: 'mp3-' + letter,
    type: 'mp3',
    book: bookName,
    bookLetter: letter,
    file: zipName,
    version: dirFingerprint(mp3Dir, [bookName]),
    fileCount: resourceCount,
    sizeBytes: info.sizeBytes,
    storage: 'r2',
  }];
}

/**
 * 打包某分类的伴奏版 MP3（resource/MP3/{letter}-gqbz/）为独立包。
 * 仅当该分类存在伴奏目录时产出包；无伴奏的分类（如新歌颂咏 x、青年 q、儿童 e）返回空数组。
 */
async function packMp3Gqbz(letter) {
  var bookName = LETTER_MAP[letter] || letter;
  var gqbzDir  = path.join(RESOURCE, 'MP3', letter + '-gqbz');
  var files    = collectFiles(gqbzDir);
  if (files.length === 0) {
    console.log('  [MP3/' + letter + '-gqbz] 无伴奏版，跳过');
    return [];
  }
  files.forEach(function (f) {
    f.zipEntry = 'resource/MP3/' + letter + '-gqbz/' + f.relPath;
  });
  var resourceCount = files.length;
  addSongsJson(files, [bookName]);   // 伴奏版也携带歌曲数据 JSON（同分类）
  var zipName = 'mp3-' + letter + '-gqbz.zip';
  var zipPath = path.join(R2_PACKS_DIR, zipName);
  var estSize = files.reduce(function (s, f) { return s + f.size; }, 0);
  process.stdout.write('  打包 MP3/' + letter + '-gqbz 伴奏版 (' + files.length + ' 文件, ~' + fmtMB(estSize) + ')...');
  var info = await buildZip(zipPath, files);
  console.log(' → ' + fmtMB(info.sizeBytes));
  return [{
    id: 'mp3-' + letter + '-gqbz',
    type: 'mp3-gqbz',
    book: bookName,
    bookLetter: letter,
    file: zipName,
    version: dirFingerprint(gqbzDir, [bookName]),
    fileCount: resourceCount,
    sizeBytes: info.sizeBytes,
    storage: 'r2',
  }];
}

// ── PDF 打包 ────────────────────────────────────────────────────────────────

// catName → letter
const CAT_LETTER = {
  '大本':     'd',
  '补充本':   'b',
  '新歌颂咏': 'x',
  '青年诗歌': 'q',
  '儿童诗歌': 'e',
  '唱诗人':   'c',
};

// ── PDF 打包（蓝版合并为一包，白版单独一包）──────────────────────────────

async function packColoredPdf() {
  var allFiles = [];
  var cats = Object.keys(CAT_LETTER);
  cats.forEach(function (catName) {
    var catDir = path.join(RESOURCE, catName);
    if (!fs.existsSync(catDir)) return;
    var files = collectFiles(catDir);
    files.forEach(function (f) {
      f.zipEntry = 'resource/' + catName + '/' + f.relPath;
    });
    allFiles = allFiles.concat(files);
    console.log('  [PDF/' + catName + '] ' + files.length + ' 文件');
  });
  if (allFiles.length === 0) {
    console.log('  [PDF/蓝版] 无文件，跳过');
    return [];
  }
  var resourceCount = allFiles.length;
  addSongsJson(allFiles, cats);     // 蓝版合集包含全部 6 个分类的 songs JSON
  var estSize = allFiles.reduce(function (s, f) { return s + f.size; }, 0);
  var zipName = 'pdf-all.zip';
  var zipPath = path.join(R2_PACKS_DIR, zipName);
  process.stdout.write('  合并打包蓝版 PDF (' + allFiles.length + ' 文件, ~' + fmtMB(estSize) + ')...');
  var info = await buildZip(zipPath, allFiles);
  console.log(' → ' + fmtMB(info.sizeBytes));
  // 蓝版合集版本指纹：汇总六个分类目录（各含对应 songs JSON 指纹）
  var _allFp = crypto.createHash('md5');
  cats.forEach(function (catName) {
    var catDir = path.join(RESOURCE, catName);
    if (!fs.existsSync(catDir)) return;
    _allFp.update(catName + ':' + dirFingerprint(catDir, [catName]));
  });
  return [{
    id: 'pdf-all',
    type: 'pdf',
    book: '全本PDF（蓝版）',
    bookLetter: 'all',
    file: zipName,
    version: _allFp.digest('hex').slice(0, 8),
    fileCount: resourceCount,
    sizeBytes: info.sizeBytes,
    storage: 'r2',
  }];
}

async function packWhitePdf() {
  // 白版已切割为逐页 PDF，从 split/ 子目录收集
  var whiteDir = path.join(RESOURCE, 'white', 'split');
  var files    = collectFiles(whiteDir);
  if (files.length === 0) {
    console.log('  [PDF/white] 无文件（split/ 目录为空），跳过');
    return [];
  }
  files.forEach(function (f) {
    f.zipEntry = 'resource/white/split/' + f.relPath;
  });
  var estSize = files.reduce(function (s, f) { return s + f.size; }, 0);
  var zipName = 'pdf-white.zip';
  var zipPath = path.join(R2_PACKS_DIR, zipName);
  process.stdout.write('  打包白版 PDF (' + files.length + ' 文件, ~' + fmtMB(estSize) + ')...');
  var info = await buildZip(zipPath, files);
  console.log(' → ' + fmtMB(info.sizeBytes));
  return [{
    id: 'pdf-white',
    type: 'pdf-white',
    book: '白版合集',
    bookLetter: 'white',
    file: zipName,
    version: dirFingerprint(whiteDir),
    fileCount: files.length,
    sizeBytes: info.sizeBytes,
    storage: 'r2',
  }];
}

// ── 主流程 ──────────────────────────────────────────────────────────────────

// ── 工具：解析 load-t.txt（key=value 格式）──────────────────────────────────
function parseLoadTxt(content) {
  var result = {};
  content.replace(/\r/g, '').split('\n').forEach(function (line) {
    var eq = line.indexOf('=');
    if (eq > 0) result[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  });
  return result;
}

// ── 综合包打包：扫描 resource/综合包/ 下含 res/load-*.txt 的子目录 ──────────
async function scanAndPackCombined() {
  var combinedRoot = path.join(RESOURCE, '综合包');
  var entries;
  try { entries = fs.readdirSync(combinedRoot); }
  catch (e) { return []; }

  var results = [];
  for (var i = 0; i < entries.length; i++) {
    var folderName = entries[i];
    var folderPath = path.join(combinedRoot, folderName);
    if (!fs.statSync(folderPath).isDirectory()) continue;

    // 兼容 load-t.txt（诗歌）和 load-p.txt（器乐）等命名
    var loadTxtPath = path.join(folderPath, 'res', 'load-t.txt');
    if (!fs.existsSync(loadTxtPath)) {
      var resDir = path.join(folderPath, 'res');
      if (!fs.existsSync(resDir)) continue;
      var found = fs.readdirSync(resDir).filter(function (f) { return /^load-\w+\.txt$/.test(f); });
      if (!found.length) continue;
      loadTxtPath = path.join(resDir, found[0]);
    }

    var content = fs.readFileSync(loadTxtPath, 'utf8');
    var meta    = parseLoadTxt(content);
    var pinyin  = meta.pinyin;
    var chinese = meta.chinese;
    var shortname = meta.shortname;

    if (!pinyin || !chinese || !shortname) {
      console.log('  [Combined/' + folderName + '] ' + path.basename(loadTxtPath) + ' 缺少 pinyin/chinese/shortname，跳过');
      continue;
    }

    console.log('\n[Combined] ' + chinese + ' (' + folderName + ')');
    var allFiles = [];

    // 1. MP3：{shortname}/X/NNN.mp3 → resource/MP3/{shortname}/X/NNN.mp3
    var mp3RootDir = path.join(folderPath, shortname);
    if (fs.existsSync(mp3RootDir)) {
      var mp3Files = collectFiles(mp3RootDir);
      mp3Files.forEach(function (f) {
        f.zipEntry = 'resource/MP3/' + shortname + '/' + f.relPath;
      });
      allFiles = allFiles.concat(mp3Files);
      console.log('  [MP3/' + shortname + '] ' + mp3Files.length + ' 文件');
    }

    // 2. PDF：{pinyin}/X/NNN.pdf → resource/{pinyin}/X/NNN.pdf
    //    目录名优先用 pinyin，若不存在则尝试 chinese（如钢琴曲目录用中文名）
    var pdfRootDir = path.join(folderPath, pinyin);
    if (!fs.existsSync(pdfRootDir)) pdfRootDir = path.join(folderPath, chinese);
    if (fs.existsSync(pdfRootDir)) {
      var pdfFiles = collectFiles(pdfRootDir);
      pdfFiles.forEach(function (f) {
        f.zipEntry = 'resource/' + pinyin + '/' + f.relPath;
      });
      allFiles = allFiles.concat(pdfFiles);
      console.log('  [PDF/' + pinyin + '] ' + pdfFiles.length + ' 文件');
    }

    // 3. res/：res/*.txt → resource/{pinyin}/res/*.txt
    var resDir = path.join(folderPath, 'res');
    if (fs.existsSync(resDir)) {
      var resFiles = collectFiles(resDir);
      resFiles.forEach(function (f) {
        f.zipEntry = 'resource/' + pinyin + '/res/' + f.relPath;
      });
      allFiles = allFiles.concat(resFiles);
      console.log('  [res] ' + resFiles.length + ' 文件');
    }

    if (allFiles.length === 0) {
      console.log('  无文件，跳过');
      continue;
    }

    var resourceCount = allFiles.length;
    addSongsJson(allFiles, [chinese]);     // combined 包按中文名匹配 songs JSON

    var estSize = allFiles.reduce(function (s, f) { return s + f.size; }, 0);
    var zipName = pinyin + '-pack.zip';
    var zipPath = path.join(R2_PACKS_DIR, zipName);
    process.stdout.write('  打包中 (' + allFiles.length + ' 文件, ~' + fmtMB(estSize) + ')...');
    var info = await buildZip(zipPath, allFiles);
    console.log(' → ' + fmtMB(info.sizeBytes));

    results.push({
      id:         pinyin,
      type:       'combined',
      book:       chinese,
      bookLetter: shortname,
      pinyin:     pinyin,
      file:       zipName,
      version:    dirFingerprint(folderPath, [chinese]),
      fileCount:  resourceCount,
      sizeBytes:  info.sizeBytes,
      storage:    'r2',
    });
  }
  return results;
}


// ── 唱诗人选辑打包（PDF + MP3 同目录，独立包）─────────────────────────────

async function packXuanji() {
  var xuanjiDir = path.join(RESOURCE, '唱诗人选辑');
  if (!fs.existsSync(xuanjiDir)) {
    console.log('  [唱诗人选辑] 目录不存在，跳过');
    return [];
  }
  // 收集所有文件（递归），跳过 .temp 备份目录与 Windows 缩略图缓存垃圾文件
  var allFiles = collectFiles(xuanjiDir);
  allFiles = allFiles.filter(function (f) {
    var rel = f.relPath.replace(/\\/g, '/');
    var topDir = rel.split('/')[0];
    if (topDir === '.temp') return false;
    if (/\/Thumbs\.db$/i.test(rel)) return false; // Windows 缩略图缓存
    return true;
  });
  if (allFiles.length === 0) {
    console.log('  [唱诗人选辑] 无文件，跳过');
    return [];
  }
  // zip 内路径：resource/唱诗人选辑/{各册}/{文件名}
  allFiles.forEach(function (f) {
    f.zipEntry = 'resource/唱诗人选辑/' + f.relPath.replace(/\\/g, '/');
  });
  var resourceCount = allFiles.length;
  addSongsJson(allFiles, ['唱诗人选辑']);
  var estSize = allFiles.reduce(function (s, f) { return s + f.size; }, 0);
  var zipName = 'xuanji-xuanji.zip';
  var zipPath = path.join(R2_PACKS_DIR, zipName);
  process.stdout.write('  打包唱诗人选辑 (' + allFiles.length + ' 文件, ~' + fmtMB(estSize) + ')...');
  var info = await buildZip(zipPath, allFiles);
  console.log(' → ' + fmtMB(info.sizeBytes));
  return [{
    id: 'xuanji-xuanji',
    type: 'xuanji',
    book: '唱诗人选辑',
    bookLetter: 'xuanji',
    file: zipName,
    version: dirFingerprint(xuanjiDir, ['唱诗人选辑']),
    fileCount: resourceCount,
    sizeBytes: info.sizeBytes,
    storage: 'r2',
  }];
}

// ── 特会标语诗歌 / 毕业诗歌打包（PDF 与 MP3 分目录，独立包）──────────────

function _packSloganStyle(catName) {
  var dir = path.join(RESOURCE, catName);
  if (!fs.existsSync(dir)) {
    console.log('  [' + catName + '] 目录不存在，跳过');
    return null;
  }
  // 收集所有文件（递归），跳过 .temp 备份目录与 Windows 缩略图缓存垃圾文件
  var allFiles = collectFiles(dir);
  allFiles = allFiles.filter(function (f) {
    var rel = f.relPath.replace(/\\/g, '/');
    var topDir = rel.split('/')[0];
    if (topDir === '.temp') return false;
    if (/\/Thumbs\.db$/i.test(rel)) return false;
    return true;
  });
  if (allFiles.length === 0) {
    console.log('  [' + catName + '] 无文件，跳过');
    return null;
  }
  // zip 内路径：resource/{分类}/{子目录}/{文件名}
  allFiles.forEach(function (f) {
    f.zipEntry = 'resource/' + catName + '/' + f.relPath.replace(/\\/g, '/');
  });
  return allFiles;
}

async function packTehui() {
  var allFiles = _packSloganStyle('特会标语诗歌');
  if (!allFiles) return [];
  var resourceCount = allFiles.length;
  addSongsJson(allFiles, ['特会标语诗歌']);
  var estSize = allFiles.reduce(function (s, f) { return s + f.size; }, 0);
  var zipName = 'tehui-tehui.zip';
  var zipPath = path.join(R2_PACKS_DIR, zipName);
  process.stdout.write('  打包特会标语诗歌 (' + allFiles.length + ' 文件, ~' + fmtMB(estSize) + ')...');
  var info = await buildZip(zipPath, allFiles);
  console.log(' → ' + fmtMB(info.sizeBytes));
  return [{
    id: 'tehui-tehui',
    type: 'tehui',
    book: '特会标语诗歌',
    bookLetter: 'tehui',
    file: zipName,
    version: dirFingerprint(path.join(RESOURCE, '特会标语诗歌'), ['特会标语诗歌']),
    fileCount: resourceCount,
    sizeBytes: info.sizeBytes,
    storage: 'r2',
  }];
}

async function packGrad() {
  var allFiles = _packSloganStyle('毕业诗歌');
  if (!allFiles) return [];
  var resourceCount = allFiles.length;
  addSongsJson(allFiles, ['毕业诗歌']);
  var estSize = allFiles.reduce(function (s, f) { return s + f.size; }, 0);
  var zipName = 'biye-biye.zip';
  var zipPath = path.join(R2_PACKS_DIR, zipName);
  process.stdout.write('  打包毕业诗歌 (' + allFiles.length + ' 文件, ~' + fmtMB(estSize) + ')...');
  var info = await buildZip(zipPath, allFiles);
  console.log(' → ' + fmtMB(info.sizeBytes));
  return [{
    id: 'biye-biye',
    type: 'grad',
    book: '毕业诗歌',
    bookLetter: 'biye',
    file: zipName,
    version: dirFingerprint(path.join(RESOURCE, '毕业诗歌'), ['毕业诗歌']),
    fileCount: resourceCount,
    sizeBytes: info.sizeBytes,
    storage: 'r2',
  }];
}

// ── 主流程 ──────────────────────────────────────────────────────────────────

async function main() {
  console.log('=== pack-resources.js' + (DRY_RUN ? ' [DRY RUN]' : '') + ' ===\n');

  if (!DRY_RUN) {
    fs.mkdirSync(R2_PACKS_DIR, { recursive: true });

    // 清理旧的按诗歌本分包的 PDF 文件（已合并为 pdf-all.zip + pdf-white.zip）
    var oldPdfLetters = ['d', 'b', 'x', 'q', 'e', 'c'];
    oldPdfLetters.forEach(function (l) {
      var old = path.join(R2_PACKS_DIR, 'pdf-' + l + '.zip');
      if (fs.existsSync(old)) {
        fs.unlinkSync(old);
        console.log('  [清理] 删除旧包: pdf-' + l + '.zip');
      }
    });
  }

  var allPacks = [];

  if (!COMBINED_ONLY) {
    // ── MP3（人声版 + 伴奏版）──
    console.log('[MP3]');
    var letters = Object.keys(LETTER_MAP);
    for (var i = 0; i < letters.length; i++) {
      var packs = await packMp3(letters[i]);
      allPacks = allPacks.concat(packs);
      var gz = await packMp3Gqbz(letters[i]);
      allPacks = allPacks.concat(gz);
    }

    // ── PDF（蓝版合并为一包，白版单独一包）──
    console.log('\n[PDF]');
    var cp = await packColoredPdf();
    allPacks = allPacks.concat(cp);
    var wp = await packWhitePdf();
    allPacks = allPacks.concat(wp);
  }

  // ── 综合包（扫描 resource/ 下含 res/load-t.txt 的目录）──
  console.log('\n[综合包]');
  var cp2 = await scanAndPackCombined();
  allPacks = allPacks.concat(cp2);

  // ── 唱诗人选辑（PDF + MP3 同目录，独立包）──
  console.log('\n[唱诗人选辑]');
  var xp = await packXuanji();
  allPacks = allPacks.concat(xp);

  // ── 特会标语诗歌（PDF 与 MP3 分目录，独立包）──
  console.log('\n[特会标语诗歌]');
  var tp = await packTehui();
  allPacks = allPacks.concat(tp);

  // ── 毕业诗歌（PDF 与 MP3 分目录，独立包；2026-09 拆分自特会标语诗歌）──
  console.log('\n[毕业诗歌]');
  var gp = await packGrad();
  allPacks = allPacks.concat(gp);

  // ── 生成清单 ──
  var manifest = {
    generated: new Date().toISOString().slice(0, 10),
    // 填入 R2 存储桶的公开访问根 URL（如 https://pub-xxx.r2.dev 或自定义域）
    // 也可在 index.html 的 CX_SERVERS.r2 中覆盖
    r2BaseUrl: process.env.R2_BASE_URL || '',
    packs: allPacks,
  };

  if (!DRY_RUN) {
    // resource-packs.json
    fs.writeFileSync(
      path.join(CDN_DIST, 'resource-packs.json'),
      JSON.stringify(manifest, null, 2),
      'utf8'
    );

    // _headers — 全站 CORS 允许跨域下载
    // 缓存策略：仅对带内容 hash 的资源 zip 启用长期缓存（immutable）；
    // manifest 与 _headers 本身必须短缓存/禁缓存，否则更新清单会被 CDN 边缘缓存，
    // 导致用户拉到旧清单、新资源包不可见（PWA/App 更新检测失效）。
    fs.writeFileSync(
      path.join(CDN_DIST, '_headers'),
      [
        '/*',
        '  Access-Control-Allow-Origin: *',
        '  Access-Control-Allow-Methods: GET, HEAD, OPTIONS',
        '  Cache-Control: public, max-age=0, must-revalidate',
        '',
        '/resource-packs.json',
        '  Cache-Control: public, max-age=0, must-revalidate',
        '',
      ].join('\n'),
      'utf8'
    );

    // 空 index.html 防止 404
    if (!fs.existsSync(path.join(CDN_DIST, 'index.html'))) {
      fs.writeFileSync(
        path.join(CDN_DIST, 'index.html'),
        '<!DOCTYPE html><html><body><p>sg-resources CDN</p></body></html>',
        'utf8'
      );
    }
  }

  // ── 汇总 ──
  console.log('\n=== 汇总 ===');
  var totalSize = allPacks.reduce(function (s, p) { return s + p.sizeBytes; }, 0);
  allPacks.forEach(function (p) {
    console.log('  [' + p.id + '] ' + p.book + ' — ' + fmtMB(p.sizeBytes) + ' (' + p.fileCount + ' 文件)');
  });
  console.log('\n共 ' + allPacks.length + ' 包，总计 ' + fmtMB(totalSize));
  if (!DRY_RUN) {
    console.log('清单已写出: cdn-dist/resource-packs.json');
    console.log('CORS 头已写出: cdn-dist/_headers');
  }
}

main().catch(function (e) { console.error(e); process.exit(1); });
