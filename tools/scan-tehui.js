#!/usr/bin/env node
/**
 * scan-tehui.js — 扫描《特会标语诗歌》《毕业诗歌》资源并生成分类 JSON
 *
 * 资源结构（2026-09 白版主槽迁移后）：
 *   resource/特会标语诗歌/
 *     tehuibiaoyushige/{0-1}/{纯数字}.pdf   # 蓝版 PDF（仅蓝版歌曲）
 *     tehuiwhite/w/{纯数字}.pdf             # 白版 PDF（双版歌作 whitePdf；纯白版歌回退作主 path）
 *     t/{0-1}/{纯数字}.mp3                  # 音频 MP3（如 011.mp3）
 *     res/a106.txt                           # 歌词源文件（序号/标题/歌词）
 *     res/load-t.txt                         # 包元数据（pinyin/chinese/shortname）
 *   resource/毕业诗歌/（2026-09 拆分自特会标语诗歌）
 *     grad_pdf/{0-1}/{纯数字}.pdf            # 蓝版 PDF（仅蓝版歌曲）
 *     gradwhite/w/{纯数字}.pdf               # 白版 PDF（双版歌作 whitePdf；纯白版歌回退作主 path）
 *     grad_mp3/{0-1}/{纯数字}.mp3
 *     res/b100.txt                           # 歌词源（序号 B001-B052）
 *
 * 编号规则：
 *   特会：T001-T106（连续，无年份重编）；毕业：B001-B052（按年份序）
 *   song.no = parseInt(纯数字部分)
 *   song.noStr = 纯数字部分
 *   子目录 = 首位数字（0/1）
 *
 * 输出：
 *   output/songs/特会标语诗歌.json、毕业诗歌.json（index.json 分类元信息一并维护）
 *
 * 用法：
 *   node tools/scan-tehui.js [--dry-run]
 */

'use strict';

var fs   = require('fs');
var path = require('path');

var ROOT       = path.resolve(__dirname, '..');
var OUTPUT_DIR = path.join(ROOT, 'output', 'songs');
var DRY_RUN    = process.argv.includes('--dry-run');

// ── 分类定义（2026-09 拆分：毕业诗歌独立分类）─────────────────────────
var CATEGORIES = [
  {
    name:   '特会标语诗歌',
    srcDir: path.join(ROOT, 'resource', '特会标语诗歌'),
    pdfSub: 'tehuibiaoyushige',
    mp3Sub: 't',
    txtFile: 'a106.txt',
    prefix: 'T',
    // 蓝白双版（2026-09）：蓝版在主槽 pdfSub/{0-1}/；白版在 whiteSub/w/
    //   双版歌：主槽蓝版 + whitePdf → w/；纯白版歌：仅 w/ 文件作主 path（无 whitePdf 字段）
    whiteSub: 'tehuiwhite/w',
  },
  {
    name:   '毕业诗歌',
    srcDir: path.join(ROOT, 'resource', '毕业诗歌'),
    pdfSub: 'grad_pdf',
    mp3Sub: 'grad_mp3',
    txtFile: 'b100.txt',
    prefix: 'B',
    // 蓝白双版（2026-09）：蓝版在主槽 pdfSub/{0-1}/；白版在 whiteSub/w/
    //   双版歌：主槽蓝版 + whitePdf → w/；纯白版歌：仅 w/ 文件作主 path（无 whitePdf 字段）
    whiteSub: 'gradwhite/w',
  },
];

// ── 解析 a106.txt ──────────────────────────────────────────────────────────

/**
 * 解析歌词 txt，返回歌曲数组。
 * 文件格式：
 *   序号：T011（或 B001）
 *   标题：1991夏训-撒加利亚书(一)
 *   歌词：基督在低微的形状里为王...
 */
function parseLyricTxt(text) {
  text = text.replace(/\r/g, '');
  // 清洗零宽字符（U+200B/U+200C/U+200D/U+FEFF）：文件开头被注入水印字符会使
  // T001 的「序号：」不在行首，^ 行首正则匹配不到导致整首被丢弃（2026-09-19 修复）
  text = text.replace(/[\u200B-\u200D\uFEFF]/g, '');
  var songs = [];
  // 按"序号："切割每首
  var blocks = text.split(/(?=^序号[：:])/m);
  blocks.forEach(function (block) {
    block = block.trim();
    if (!block) return;
    var noMatch    = block.match(/^序号[：:]\s*([A-Za-z]?\d+)/);
    var titleMatch = block.match(/^标题[：:]\s*(.+)/m);
    var lyricMatch = block.match(/^歌词[：:]([\s\S]*)/m);
    if (!noMatch) return;
    var rawNo  = noMatch[1];                   // e.g. T011 / B001
    var digits = rawNo.replace(/[^0-9]/g, ''); // "011"
    if (!digits) return;
    var no     = parseInt(digits, 10);
    var noStr  = digits;
    var subdir = digits.charAt(0);             // 首位数字 = 子目录
    var title  = titleMatch ? titleMatch[1].trim() : rawNo;
    var lyrics = lyricMatch ? lyricMatch[1].trim() : '';

    // firstVerse：逐行扫描，跳过 "一、" 前缀与独立成行的段落标记（一/二/副 等），取第一句
    var firstVerse = '';
    var lines = lyrics.split('\n');
    for (var li = 0; li < lines.length; li++) {
      var ln = lines[li].trim()
        .replace(/^[一二三四五六七八九十]+[、，,.。]\s*/, '')
        .trim();
      if (!ln) continue;
      if (/^[一二三四五六七八九十百]+$/.test(ln)) continue;   // 独立段落标记行
      if (/^[副甲乙丙丁]$/.test(ln)) continue;
      var sentence = ln.split(/[。\n]/)[0];
      if (sentence) { firstVerse = sentence.slice(0, 40); break; }
    }

    songs.push({
      no:         no,
      noStr:      noStr,
      title:      title,
      lyrics:     lyrics,
      firstVerse: firstVerse,
      _subdir:    subdir,
    });
  });
  return songs;
}

async function main() {
  // ── 更新 index.json：先加载已有分类，循环内移除本次维护的两个分类 ────────
  var indexPath = path.join(OUTPUT_DIR, 'index.json');
  var index = { version: '0.0.8', generated: new Date().toISOString().slice(0, 10), total: 0, categories: [] };
  if (fs.existsSync(indexPath)) {
    try { index = JSON.parse(fs.readFileSync(indexPath, 'utf8')); } catch (e) {}
  }
  index.categories = (index.categories || []).filter(function (c) {
    return !CATEGORIES.some(function (cat) { return cat.name === c.name; });
  });

  for (var ci = 0; ci < CATEGORIES.length; ci++) {
    var cat = CATEGORIES[ci];
    var PDF_DIR = path.join(cat.srcDir, cat.pdfSub);
    var MP3_DIR = path.join(cat.srcDir, cat.mp3Sub);
    var TXT_PATH = path.join(cat.srcDir, 'res', cat.txtFile);
    var WHITE_DIR = cat.whiteSub ? path.join(cat.srcDir, cat.whiteSub) : null;

    // 读取歌词 txt
    if (!fs.existsSync(TXT_PATH)) {
      console.error('找不到 ' + cat.txtFile + ': ' + TXT_PATH);
      process.exit(1);
    }
    var text  = fs.readFileSync(TXT_PATH, 'utf8');
    var songs = parseLyricTxt(text);
    console.log('[' + cat.name + '] ' + cat.txtFile + ' 解析到 ' + songs.length + ' 首');

    // 检查 PDF 和 MP3 文件是否存在，构建 song 对象
    // 路径规则（2026-09 白版主槽迁移后）：
    //   主槽蓝版存在 → path 指向主槽；w/ 白版也存在 → 另写 whitePdf（双版切换）
    //   主槽缺失而 w/ 存在 → path 回退指向 w/ 白版（纯白版歌，无 whitePdf 字段）
    //   两者均无 → path 保持主槽惯例路径（计缺 PDF）
    var songsOut = [];
    var missingPdf = 0, missingMp3 = 0;

    songs.forEach(function (s) {
      var relPdf = '../resource/' + cat.name + '/' + cat.pdfSub + '/' + s._subdir + '/' + s.noStr + '.pdf';
      var relMp3 = '../resource/' + cat.name + '/' + cat.mp3Sub + '/' + s._subdir + '/' + s.noStr + '.mp3';
      var absPdf = path.join(PDF_DIR, s._subdir, s.noStr + '.pdf');
      var absMp3 = path.join(MP3_DIR, s._subdir, s.noStr + '.mp3');
      var hasPdf = fs.existsSync(absPdf);
      var hasMp3 = fs.existsSync(absMp3);

      var absWhite = WHITE_DIR ? path.join(WHITE_DIR, s.noStr + '.pdf') : null;
      var hasWhite = absWhite && fs.existsSync(absWhite);
      if (!hasPdf && !hasWhite) missingPdf++;
      if (!hasMp3) missingMp3++;

      var relWhite = hasWhite
        ? '../resource/' + cat.name + '/' + cat.whiteSub + '/' + s.noStr + '.pdf'
        : null;

      var song = {
        no:       s.no,
        noStr:    s.noStr,
        title:    s.title,
        path:     (!hasPdf && hasWhite) ? relWhite : relPdf,
        hasText:  !!s.lyrics,
      };
      // 双版歌：蓝版主槽 + 白版切换；纯白版歌主 path 已指向 w/，不再写 whitePdf
      if (hasPdf && hasWhite) {
        song.whitePdf = relWhite;
      }
      // 纯白版歌（主槽无蓝版）：主 path 即白版，标记 whiteOnly 供前端识别为「白版」，
      // 避免被当成蓝版展示（蓝版选项置灰，版本标签显示白版）
      if (!hasPdf && hasWhite) {
        song.whiteOnly = true;
      }
      if (hasMp3) song.mp3Path = relMp3;
      if (s.lyrics) song.lyrics = s.lyrics;
      if (s.firstVerse) song.firstVerse = s.firstVerse;

      songsOut.push(song);
    });

    // 排序（按 no 升序）
    songsOut.sort(function (a, b) { return a.no - b.no; });

    var catData = {
      id: cat.name, name: cat.name, total: songsOut.length, songs: songsOut,
    };

    if (!DRY_RUN) {
      if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
      fs.writeFileSync(path.join(OUTPUT_DIR, cat.name + '.json'), JSON.stringify(catData), 'utf8');
    }

    console.log('[' + cat.name + '] 共 ' + songsOut.length + ' 首' +
      '（缺PDF ' + missingPdf + '，缺MP3 ' + missingMp3 + '）' +
      '，已写入 output/songs/' + cat.name + '.json');

    // 追加到 index 分类列表
    index.categories.push({ id: cat.name, name: cat.name, total: songsOut.length });
  }

  index.total = index.categories.reduce(function (s, c) { return s + (c.total || 0); }, 0);
  index.generated = new Date().toISOString().slice(0, 10);
  if (!DRY_RUN) fs.writeFileSync(indexPath, JSON.stringify(index), 'utf8');
  console.log('index.json 更新：' + index.categories.length + ' 个集，共 ' + index.total + ' 首' + (DRY_RUN ? '（--dry-run 未写盘）' : ''));
}

main().catch(function (e) { console.error(e); process.exit(1); });
