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
const CDN_DIST     = path.join(ROOT, 'cdn-dist');
const R2_PACKS_DIR = path.join(CDN_DIST, 'r2-packs'); // → 全部上传 Cloudflare R2

const DRY_RUN = process.argv.includes('--dry-run');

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
  var zipName = 'mp3-' + letter + '.zip';
  var zipPath = path.join(R2_PACKS_DIR, zipName);
  var estSize = files.reduce(function (s, f) { return s + f.size; }, 0);
  process.stdout.write('  打包 MP3/' + letter + ' (' + files.length + ' 文件, ~' + fmtMB(estSize) + ')...');
  var info = await buildZip(zipPath, files);
  console.log(' → ' + fmtMB(info.sizeBytes));
  return [{
    id: 'mp3-' + letter,
    type: 'mp3',
    book: bookName,
    bookLetter: letter,
    file: zipName,
    fileCount: files.length,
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

async function packPdf(catName) {
  var letter  = CAT_LETTER[catName] || catName;
  var catDir  = path.join(RESOURCE, catName);
  var files   = collectFiles(catDir);
  if (files.length === 0) {
    console.log('  [PDF/' + catName + '] 无文件，跳过');
    return [];
  }
  files.forEach(function (f) {
    f.zipEntry = 'resource/' + catName + '/' + f.relPath;
  });
  var zipName = 'pdf-' + letter + '.zip';
  var zipPath = path.join(R2_PACKS_DIR, zipName);
  var estSize = files.reduce(function (s, f) { return s + f.size; }, 0);
  process.stdout.write('  打包 PDF/' + catName + ' (' + files.length + ' 文件, ~' + fmtMB(estSize) + ')...');
  var info = await buildZip(zipPath, files);
  console.log(' → ' + fmtMB(info.sizeBytes));
  return [{
    id: 'pdf-' + letter,
    type: 'pdf',
    book: catName,
    bookLetter: letter,
    file: zipName,
    fileCount: files.length,
    sizeBytes: info.sizeBytes,
    storage: 'r2',
  }];
}

// ── White PDF 打包 ─────────────────────────────────────────────────

async function packWhite() {
  var whiteDir = path.join(RESOURCE, 'white');
  var files    = collectFiles(whiteDir);
  if (files.length === 0) {
    console.log('  [white PDF] 无文件，跳过');
    return [];
  }
  files.forEach(function (f) {
    f.zipEntry = 'resource/white/' + f.relPath;
  });
  var totalSz  = files.reduce(function (s, f) { return s + f.size; }, 0);
  var zipName  = 'pdf-white.zip';
  var zipPath  = path.join(R2_PACKS_DIR, zipName);
  process.stdout.write('  打包 white PDFs (' + files.length + ' 文件, ~' + fmtMB(totalSz) + ')...');
  var info = await buildZip(zipPath, files);
  console.log(' → ' + fmtMB(info.sizeBytes));
  return [{
    id: 'pdf-white',
    type: 'pdf-white',
    book: '白版合集',
    bookLetter: 'white',
    part: 1,
    totalParts: 1,
    file: zipName,
    fileCount: files.length,
    sizeBytes: info.sizeBytes,
    storage: 'r2',
  }];
}

// ── 主流程 ──────────────────────────────────────────────────────────────────

async function main() {
  console.log('=== pack-resources.js' + (DRY_RUN ? ' [DRY RUN]' : '') + ' ===\n');

  if (!DRY_RUN) {
    fs.mkdirSync(R2_PACKS_DIR, { recursive: true });
  }

  var allPacks = [];

  // ── MP3 ──
  console.log('[MP3]');
  var letters = Object.keys(LETTER_MAP);
  for (var i = 0; i < letters.length; i++) {
    var packs = await packMp3(letters[i]);
    allPacks = allPacks.concat(packs);
  }

  // ── PDF ──
  console.log('\n[PDF]');
  var cats = Object.keys(CAT_LETTER);
  for (var j = 0; j < cats.length; j++) {
    // 只打包存在的目录
    if (fs.existsSync(path.join(RESOURCE, cats[j]))) {
      var pp = await packPdf(cats[j]);
      allPacks = allPacks.concat(pp);
    }
  }

  // ── White PDF ──
  console.log('\n[White PDF]');
  var wp = await packWhite();
  allPacks = allPacks.concat(wp);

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
    fs.writeFileSync(
      path.join(CDN_DIST, '_headers'),
      [
        '/*',
        '  Access-Control-Allow-Origin: *',
        '  Access-Control-Allow-Methods: GET, HEAD, OPTIONS',
        '  Cache-Control: public, max-age=31536000, immutable',
        '',
        '/resource-packs.json',
        '  Cache-Control: public, max-age=3600',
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
