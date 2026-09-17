#!/usr/bin/env node
/**
 * scan-tehui.js — 扫描《特会标语诗歌》资源并生成分类 JSON
 *
 * 资源结构（resource/特会标语诗歌/）：
 *   tehuibiaoyushige/{0-3}/{纯数字}.pdf   # 歌谱 PDF（如 011.pdf）
 *   t/{0-3}/{纯数字}.mp3                  # 音频 MP3（如 011.mp3）
 *   res/a106.txt                           # 歌词源文件（序号/标题/歌词）
 *   res/load-t.txt                         # 包元数据（pinyin/chinese/shortname）
 *
 * 编号规则：
 *   T{年份两位}{年内序号} → 纯数字部分如 011、2310
 *   song.no = parseInt(纯数字部分)
 *   song.noStr = 纯数字部分
 *   子目录 = 首位数字（0/1/2/3）
 *
 * 与唱诗人选辑的差异：
 *   - PDF 与 MP3 分开存放（不同根目录），不是同目录同名
 *   - 歌词来自 a106.txt 而非 PDF 文本层提取
 *   - 编号是 T+数字而非「册-首」
 *
 * 输出：
 *   output/songs/特会标语诗歌.json（含 index.json 分类元信息由本脚本一并维护）
 *
 * 用法：
 *   node tools/scan-tehui.js [--dry-run]
 */

'use strict';

var fs   = require('fs');
var path = require('path');

var ROOT       = path.resolve(__dirname, '..');
var CAT_NAME   = '特会标语诗歌';
var SRC_DIR    = path.join(ROOT, 'resource', CAT_NAME);
var PDF_DIR    = path.join(SRC_DIR, 'tehuibiaoyushige');
var MP3_DIR    = path.join(SRC_DIR, 't');
var RES_DIR    = path.join(SRC_DIR, 'res');
var A106_PATH  = path.join(RES_DIR, 'a106.txt');
var OUTPUT_DIR = path.join(ROOT, 'output', 'songs');
var DRY_RUN    = process.argv.includes('--dry-run');

// ── 解析 a106.txt ──────────────────────────────────────────────────────────

/**
 * 解析 a106.txt，返回歌曲数组。
 * 文件格式：
 *   序号：T011
 *   标题：1991夏训-撒加利亚书(一)
 *   歌词：基督在低微的形状里为王...
 */
function parseA106(text) {
  text = text.replace(/\r/g, '');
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
    var rawNo  = noMatch[1];                   // e.g. T011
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
  // 读取 a106.txt
  if (!fs.existsSync(A106_PATH)) {
    console.error('找不到 a106.txt: ' + A106_PATH);
    process.exit(1);
  }
  var text  = fs.readFileSync(A106_PATH, 'utf8');
  var songs = parseA106(text);
  console.log('a106.txt 解析到 ' + songs.length + ' 首');

  // 检查 PDF 和 MP3 文件是否存在，构建 song 对象
  var songsOut = [];
  var missingPdf = 0, missingMp3 = 0;

  songs.forEach(function (s) {
    var relPdf = '../resource/' + CAT_NAME + '/tehuibiaoyushige/' + s._subdir + '/' + s.noStr + '.pdf';
    var relMp3 = '../resource/' + CAT_NAME + '/t/' + s._subdir + '/' + s.noStr + '.mp3';
    var absPdf = path.join(PDF_DIR, s._subdir, s.noStr + '.pdf');
    var absMp3 = path.join(MP3_DIR, s._subdir, s.noStr + '.mp3');
    var hasPdf = fs.existsSync(absPdf);
    var hasMp3 = fs.existsSync(absMp3);
    if (!hasPdf) missingPdf++;
    if (!hasMp3) missingMp3++;

    var song = {
      no:       s.no,
      noStr:    s.noStr,
      title:    s.title,
      path:     relPdf,
      hasText:  !!s.lyrics,
    };
    if (hasMp3) song.mp3Path = relMp3;
    if (s.lyrics) song.lyrics = s.lyrics;
    if (s.firstVerse) song.firstVerse = s.firstVerse;

    songsOut.push(song);
  });

  // 排序（按 no 升序）
  songsOut.sort(function (a, b) { return a.no - b.no; });

  var catData = {
    id: CAT_NAME, name: CAT_NAME, total: songsOut.length, songs: songsOut,
  };

  if (!DRY_RUN) {
    if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    fs.writeFileSync(path.join(OUTPUT_DIR, CAT_NAME + '.json'), JSON.stringify(catData), 'utf8');
  }

  console.log('');
  console.log('共 ' + songsOut.length + ' 首' +
    '（缺PDF ' + missingPdf + '，缺MP3 ' + missingMp3 + '）' +
    '，已写入 output/songs/' + CAT_NAME + '.json');
  if (DRY_RUN) console.log('（--dry-run 未写盘）');

  // ── 更新 index.json：合并「特会标语诗歌」分类 ─────────────────────────────
  var indexPath = path.join(OUTPUT_DIR, 'index.json');
  var index = { version: '0.0.8', generated: new Date().toISOString().slice(0, 10), total: 0, categories: [] };
  if (fs.existsSync(indexPath)) {
    try { index = JSON.parse(fs.readFileSync(indexPath, 'utf8')); } catch (e) {}
  }
  // 移除旧的同名分类条目（幂等），追加到末尾
  index.categories = (index.categories || []).filter(function (c) { return c.name !== CAT_NAME; });
  index.categories.push({ id: CAT_NAME, name: CAT_NAME, total: songsOut.length });
  index.total = index.categories.reduce(function (s, c) { return s + (c.total || 0); }, 0);
  index.generated = new Date().toISOString().slice(0, 10);
  if (!DRY_RUN) fs.writeFileSync(indexPath, JSON.stringify(index), 'utf8');
  console.log('index.json 更新：' + index.categories.length + ' 个集，共 ' + index.total + ' 首');
}

main().catch(function (e) { console.error(e); process.exit(1); });
