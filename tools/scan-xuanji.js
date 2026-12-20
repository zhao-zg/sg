#!/usr/bin/env node
/**
 * scan-xuanji.js — 扫描《唱诗人选辑》资源并生成分类 JSON
 *
 * 资源结构（2026-09 蓝版独立分槽后）：
 *   唱诗人选辑 N xxx/{NN} {歌名}.mp3        # MP3（分册目录，扫描驱动源）
 *   xuanjiblue/{册}_{首}.pdf               # 蓝版歌谱（双版歌作主 path）
 *   xuanjiwhite/w/{册}_{首}.pdf            # 白版歌谱（纯白版歌作主 path；双版歌作 whitePdf）
 *
 *   蓝版槽与白版槽同规则命名（{册}_{首}.pdf），与分册目录不再混放；
 *   分册目录仅存 MP3。蓝版缺口直接往 xuanjiblue/ 丢 1_XX.pdf 即可补齐。
 *
 * 编号规则（已与用户确认）：
 *   「册-首」：如第一册第一首 = "1-01"
 *   song.no 使用跨册全局编号（1..145）以便排序/搜索；
 *   同时写入 bookNo（册号）与 inBookNo（册内号）供前端渲染 "1-01"。
 *
 * 输出：
 *   output/songs/唱诗人选辑.json   （含 index.json 分类元信息由本脚本一并维护）
 *
 * 旁路歌词（xuanji-lyrics-extra.json）：
 *   部分分册为扫描图 PDF，pdf-parse 提取不到文本；
 *   该文件由 tools/merge-xuanji-lyrics.js 生成，按「册-首」(如 "8-01")
 *   在提取为空时注入歌词。
 *
 * 用法：
 *   node tools/scan-xuanji.js [--dry-run]
 */

'use strict';

const fs   = require('fs');
const path = require('path');

let pdfParse;
try { pdfParse = require('pdf-parse'); } catch (e) { pdfParse = null; }

// 繁→简转换（与 merge-xuanji-lyrics.js 同源同配置）
// 选辑 PDF 文本层为台湾福音书房繁体，需统一转简体
let OpenCC;
try { OpenCC = require('opencc-js'); } catch (e) { OpenCC = null; }
const t2s = OpenCC ? OpenCC.Converter({ from: 'tw', to: 'cn' }) : function (s) { return s; };

// 最终规范化表：opencc-js 词典未覆盖的异体字与台湾用法词
//   甦→苏 / 餧→喂：异体字；藉→借、豫备/豫定→预备/预定：台湾用字习惯；甚么→什么：旧用法
//   注意「豫」单字不可全转（河南简称），仅按词转换
var T2S_FINAL = [
  [/甦/g, '苏'],
  [/餧/g, '喂'],
  [/藉/g, '借'],
  [/豫备/g, '预备'],
  [/豫定/g, '预定'],
  [/豫见/g, '预见'],
  [/甚么/g, '什么'],
];
function normalizeSimplified(text) {
  if (!text) return text;
  for (var i = 0; i < T2S_FINAL.length; i++) {
    text = text.replace(T2S_FINAL[i][0], T2S_FINAL[i][1]);
  }
  return text;
}

const ROOT         = path.resolve(__dirname, '..');
const CAT_NAME     = '唱诗人选辑';
const SRC_DIR      = path.join(ROOT, 'resource', CAT_NAME);
const OUTPUT_DIR   = path.join(ROOT, 'output', 'songs');
const DRY_RUN      = process.argv.includes('--dry-run');

// 蓝白双版（2026-09）：蓝版与白版分槽存放，分册目录仅存 MP3
// 文件名规则：{册号}_{册内序号}.pdf（如 1_09.pdf），蓝白同规则
//   纯白版歌（蓝版槽无对应 PDF）：白版作主 path
//   双版歌（蓝版槽有对应 PDF）：蓝版主槽 + whitePdf → 白版槽
const WHITE_SUB = 'xuanjiwhite/w';
const WHITE_DIR = path.join(SRC_DIR, WHITE_SUB);
const BLUE_SUB  = 'xuanjiblue';
const BLUE_DIR  = path.join(SRC_DIR, BLUE_SUB);

// 旁路歌词源：扫描版 PDF（纯图片）无法提取文本时按「册-首」注入
// 由 tools/merge-xuanji-lyrics.js 生成（mygoodland 抓取 + OCR 两路来源）
const EXTRA_PATH = path.join(__dirname, 'xuanji-lyrics-extra.json');
var LYRICS_EXTRA = {};
try { LYRICS_EXTRA = JSON.parse(fs.readFileSync(EXTRA_PATH, 'utf8')); }
catch (e) { /* 文件缺失时静默跳过旁路注入 */ }

// 歌词替换表：部分选辑歌在大本/补充本/新歌颂咏/青年诗歌/唱诗人中有同名且更完整规整的版本
// （用户已确认「以名字为准」原则：同标题即同首，选辑 PDF 可能装错内容或提取质量差）
// 运行时从对应分类 JSON 实时取歌词（不复制文本，避免双份维护）
// 格式：{ "册-首": { "cat": "分类名", "no": 编号 } }
const REPLACE_PATH = path.join(__dirname, 'xuanji-lyrics-replace.json');
var LYRICS_REPLACE = {};
try { LYRICS_REPLACE = JSON.parse(fs.readFileSync(REPLACE_PATH, 'utf8')); }
catch (e) { /* 文件缺失时静默跳过替换 */ }
var REPLACE_CAT_SONGS = {};   // 懒加载缓存：cat -> { no -> song }
function getReplaceSong(cat, no) {
  if (!REPLACE_CAT_SONGS[cat]) {
    var p = path.join(OUTPUT_DIR, cat + '.json');
    if (!fs.existsSync(p)) return null;
    try {
      var data = JSON.parse(fs.readFileSync(p, 'utf8'));
      var idx = {};
      (data.songs || []).forEach(function (s) { idx[s.no] = s; });
      REPLACE_CAT_SONGS[cat] = idx;
    } catch (e) { REPLACE_CAT_SONGS[cat] = {}; }
  }
  return REPLACE_CAT_SONGS[cat][no] || null;
}

// 分册目录 → 册号（按目录名中第一个数字取）
function parseBookNo(dirName) {
  var m = dirName.match(/(\d+)/);
  return m ? parseInt(m[1], 10) : null;
}

/** 提取 PDF 文本（复用 scan-songs.js 的字体警告屏蔽策略） */
async function extractText(filePath) {
  if (!pdfParse) return '';
  try {
    var buf = fs.readFileSync(filePath);
    var _errWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = function (chunk) {
      var s = typeof chunk === 'string' ? chunk : chunk.toString();
      if (/glyf|font|recover|WARNING/i.test(s)) return true;
      return _errWrite(chunk);
    };
    var data = await pdfParse(buf, { max: 0 });
    process.stderr.write = _errWrite;
    return (data.text || '').trim();
  } catch (e) {
    return '';
  }
}

/** 清洗 PDF 提取文本：保留中文歌词行，丢弃简谱符号行/页码/版权声明等噪声 */
function cleanLyrics(rawText) {
  if (!rawText) return '';
  // 繁→简统一（PDF 文本层为繁体，extra 旁路源已预转简体不受影响）
  rawText = t2s(rawText);
  var out = [];
  rawText.split(/\r?\n/).forEach(function (line) {
    var t = line.trim();
    if (!t) return;
    // 丢弃：版权声明行（台湾福音书房 PDF 水印，两种变体）
    if (/^本诗歌由台湾福音书房影音美地(网站)?提供$/.test(t)) return;
    // 丢弃：纯数字/符号、含大量音乐符号、字母音名、无中文的行
    if (/^[0-9|%\^&*()\-=\s，。、]*$/.test(t)) return;
    if (/[0-9a-zA-Z]{3,}/.test(t) && !/[\u4e00-\u9fff]/.test(t)) return;
    if (/^[A-Ga-g](?:[#b♯♭]?[0-9]?)+$/.test(t)) return;
    // 丢弃调号行（D大调 / bB大调 / a小调 / 降E大调 / 大调 / Ｄ大调，字母可全角）与附/副标记行（附3、副歌等）
    if (/^降?\s*[A-Ga-gＡ-Ｇａ-ｇ]?[#b♭♯ｂ]?\s*(?:大调|小调)\s*$/.test(t)) return;
    if (/^(附|副|副歌)\s*\d*\s*$/.test(t)) return;
    // 计算中文字符占比
    var cn = (t.match(/[\u4e00-\u9fff]/g) || []).length;
    var total = t.length;
    if (cn === 0) return;                 // 无中文行丢弃
    if (cn / total < 0.35) return;        // 中文字符占比过低（简谱噪声行）
    // 清理中文间伪空格（PDF 提取的字符间距被误读为空格，如 "你 好" → "你好"）
    t = t.replace(/(?<=[\u4e00-\u9fff，。、；：？！“”‘’])\s+(?=[\u4e00-\u9fff，。、；：？！“”‘’])/g, '');
    out.push(t);
  });
  return out.join('\n');
}

async function main() {
  if (!pdfParse) {
    console.warn('[WARNING] pdf-parse 未安装，歌词提取将跳过。运行: npm install pdf-parse');
  }

  var bookDirs = [];
  if (fs.existsSync(SRC_DIR)) {
    bookDirs = fs.readdirSync(SRC_DIR)
      .filter(function (d) {
        if (!fs.statSync(path.join(SRC_DIR, d)).isDirectory()) return false;
        if (d === '.temp') return false;              // 备份/脚本残留
        return parseBookNo(d) !== null;               // 必须能解析出册号
      })
      .sort(function (a, b) { return parseBookNo(a) - parseBookNo(b); });
  }
  if (bookDirs.length === 0) {
    console.error('未找到唱诗人选辑分册目录: ' + SRC_DIR);
    process.exit(1);
  }

  var songs = [];
  var totalGlobal = 0;

  for (var bi = 0; bi < bookDirs.length; bi++) {
    var bookName = bookDirs[bi];
    var bookNo   = parseBookNo(bookName);
    var bookDir  = path.join(SRC_DIR, bookName);

    // MP3 为扫描驱动源（2026-09 白版主槽迁移后分册目录可能无 PDF）
    var mp3Files = fs.readdirSync(bookDir)
      .filter(function (f) { return /\.mp3$/i.test(f); })
      .sort(function (a, b) { return a.localeCompare(b, 'zh-Hans-CN', { numeric: true }); });

    for (var fi = 0; fi < mp3Files.length; fi++) {
      var file = mp3Files[fi];
      var m = file.match(/^(\d+)\s+(.+)\.mp3$/i);
      if (!m) { console.warn('  [跳过] ' + bookName + '/' + file); continue; }

      var subNo = parseInt(m[1], 10);
      var title = m[2].trim();
      totalGlobal += 1;

      // 路径约定（与资源包 zip 内路径一致）：
      //   ../resource/唱诗人选辑/{分册}/{NN} {歌名}.mp3
      var relMp3 = '../resource/' + CAT_NAME + '/' + bookName + '/' + file;
      var hasMp3 = fs.existsSync(path.join(bookDir, file));
      if (!hasMp3) console.warn('  [缺MP3] ' + bookName + '/' + file);

      // PDF 查找（2026-09 蓝版分槽）：蓝版在 xuanjiblue/、白版在 xuanjiwhite/w/，同名规则
      //   蓝版存在 → 双版歌：蓝版主槽 + whitePdf
      //   仅白版存在 → 纯白版歌：主 path 指向白版
      //   两者均无 → 计缺 PDF，path 保留白版惯例路径
      var whiteFile = bookNo + '_' + String(subNo).padStart(2, '0') + '.pdf';
      var absWhite = path.join(WHITE_DIR, whiteFile);
      var hasWhite = fs.existsSync(absWhite);
      var relWhite = '../resource/' + CAT_NAME + '/' + WHITE_SUB + '/' + whiteFile;
      var absBlue = path.join(BLUE_DIR, whiteFile);
      var hasBlue = fs.existsSync(absBlue);
      var relBlue = '../resource/' + CAT_NAME + '/' + BLUE_SUB + '/' + whiteFile;
      if (!hasWhite && !hasBlue) console.warn('  [缺PDF] ' + bookName + '/' + whiteFile);

      var rawText = DRY_RUN ? '' : await extractText(path.join(hasBlue ? BLUE_DIR : WHITE_DIR, whiteFile));
      var lyrics  = cleanLyrics(rawText);
      // 乱码噪声过滤：PDF 文本层为自定义字体乱码时会残留 1~几个汉字（如「炽」）
      // 极短且无标点的「歌词」必非真歌词，清空后回落旁路注入或无文本
      if (lyrics && lyrics.replace(/[\s\u4e00-\u9fff]/g, '').length === 0 && lyrics.replace(/\s/g, '').length < 10) {
        lyrics = '';
      }

      // 歌词替换（最高优先级）：同名的其它分类版本更完整规整时，直接用它的歌词
      // 注意：因 1-01 的 PDF 已换成正确版本，此时替换同样受益于名字为准原则
      var extraKey = bookNo + '-' + String(subNo).padStart(2, '0');
      var replaceTag = '';
      var rep = LYRICS_REPLACE[extraKey];
      if (rep) {
        var srcSong = getReplaceSong(rep.cat, rep.no);
        var repLyric = srcSong && srcSong.lyrics;
        if (repLyric) {
          lyrics = repLyric;
          replaceTag = ' (替换:' + rep.cat + ' ' + rep.no + ')';
        }
      }

      // 旁路注入：extra 源存在且无同名替换源时，优先使用 extra 完整版
      // （部分分册为扫描版/文本层乱序的 PDF，pdf-parse 提取出的歌词
      //   是乱序碎片；extra 来自 mygoodland 网站抓取，质量更可靠）
      var extraSrc = '';
      if (!replaceTag && LYRICS_EXTRA[extraKey]) {
        extraSrc = LYRICS_EXTRA[extraKey];
        lyrics = extraSrc;
      }
      // 两路（PDF 文本层 / 旁路 extra）汇合后的统一规范化：
      // opencc-js 词典未覆盖的异体字与台湾用法词，此处兜底（见 T2S_FINAL）
      lyrics = normalizeSimplified(lyrics);

      var song = {
        no:      totalGlobal,   // 全局连续编号（排序/section）
        noStr:    String(totalGlobal),
        bookNo:   bookNo,        // 册号
        subNo:    subNo,         // 册内号
        title:    title,
        // 双版歌：蓝版主槽；纯白版歌（分册无蓝版）：主 path 回退 w/
        path:     hasBlue ? relBlue : relWhite,
        hasText:  !!lyrics,
      };
      if (hasMp3) song.mp3Path = relMp3;
      if (lyrics) song.lyrics = lyrics;

      // 双版歌：蓝版主槽 + 白版切换；纯白版歌主 path 已指向 w/，不再写 whitePdf
      if (hasWhite && hasBlue) {
        song.whitePdf = relWhite;
      }
      // 纯白版歌（蓝版槽无对应 PDF）：主 path 即白版，标记 whiteOnly 供前端识别为「白版」，
      // 避免被当成蓝版展示（蓝版选项置灰，版本标签显示白版）
      if (!hasBlue && hasWhite) {
        song.whiteOnly = true;
      }

      // firstVerse：跳过页眉歌名/调号行，从首个实质歌词行起取第一节前一句
      var lyricLines = lyrics.split('\n').filter(function (l) {
        if (l.trim() === title) return false;            // 页眉重复的歌名
        if (/^降?\s*[A-Ga-gＡ-Ｇａ-ｇ]?[#b♭♯ｂ]?\s*(?:大调|小调)\s*$/.test(l.trim())) return false;
        return true;
      });
      var flat = lyricLines.join('，').replace(/^[一二三四五六七八九十]+[、．.，]\s*/, '');
      var puncRe = /[，,。！？；]/g;
      var pm, chosen = '';
      puncRe.lastIndex = 0;
      while ((pm = puncRe.exec(flat)) !== null) {
        var cand = flat.slice(0, pm.index + 1);
        if (cand.length >= 20) { chosen = cand; break; }
      }
      song.firstVerse = chosen.length >= 20 ? chosen.slice(0, 60) : flat.slice(0, 40).trim();

      songs.push(song);
      console.log('  [' + bookNo + '-' + String(subNo).padStart(2, '0') + '] ' + title +
        replaceTag +
        (extraSrc && !replaceTag ? ' (旁路注入)' : '') +
        (song.hasText ? '' : ' (无文本)') +
        (hasBlue && hasWhite ? ' (双版)' : (hasWhite ? ' (白版)' : (hasBlue ? ' (蓝版)' : ' (无PDF)'))) +
        (hasMp3 ? '' : ' (无MP3)'));
    }
  }

  songs.sort(function (a, b) {
    return a.bookNo !== b.bookNo ? a.bookNo - b.bookNo : a.subNo - b.subNo;
  });
  // 重新赋全局 no（排序后再赋，保证 no 连续）
  songs.forEach(function (s, i) { s.no = i + 1; s.noStr = String(i + 1); });

  var catData = {
    id: CAT_NAME, name: CAT_NAME, total: songs.length, songs: songs,
  };

  if (!DRY_RUN) {
    if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    fs.writeFileSync(path.join(OUTPUT_DIR, CAT_NAME + '.json'), JSON.stringify(catData), 'utf8');
  }

  console.log('');
  console.log('共 ' + songs.length + ' 首，已写入 output/songs/' + CAT_NAME + '.json');
  if (DRY_RUN) console.log('（--dry-run 未写盘）');

  // ── 更新 index.json：合并「唱诗人选辑」分类 ─────────────────────────────
  var indexPath = path.join(OUTPUT_DIR, 'index.json');
  var index = { version: '0.0.8', generated: new Date().toISOString().slice(0, 10), total: 0, categories: [] };
  if (fs.existsSync(indexPath)) {
    try { index = JSON.parse(fs.readFileSync(indexPath, 'utf8')); } catch (e) {}
  }
  // 移除旧的同名分类条目（幂等），追加到末尾
  index.categories = (index.categories || []).filter(function (c) { return c.name !== CAT_NAME; });
  index.categories.push({ id: CAT_NAME, name: CAT_NAME, total: songs.length });
  index.total = index.categories.reduce(function (s, c) { return s + (c.total || 0); }, 0);
  index.generated = new Date().toISOString().slice(0, 10);
  if (!DRY_RUN) fs.writeFileSync(indexPath, JSON.stringify(index), 'utf8');
  console.log('index.json 更新：' + index.categories.length + ' 个集，共 ' + index.total + ' 首');
}

main().catch(function (e) { console.error(e); process.exit(1); });