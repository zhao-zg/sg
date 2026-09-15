#!/usr/bin/env node
/**
 * merge-xuanji-lyrics.js — 合并《唱诗人选辑》旁路歌词源
 *
 * 输入（均为 .temp/ 下本地产物，不进 git）：
 *   bookN-simplified.json (N=8..12)  — mygoodland 抓取并已繁转简的歌词
 *                                       [{name, lines: [...]}]
 *   ocr-lyrics.json                   — 扫描版 PDF 用视觉 OCR 得到的 15 首歌词
 *                                       { "bookNo-subNo": [行...] }
 *   ../output/songs/唱诗人选辑.json     — 用于按归一化歌名匹配 subNo
 *
 * 输出（进 git，作为 scan-xuanji.js 的旁路注入源）：
 *   ../tools/xuanji-lyrics-extra.json  { "bookNo-subNo": "多行歌词文本" }
 *
 * 匹配规则：
 *   - 抓取条目按 归一化歌名(繁→简、去空白/标点) 与本地 subNo 匹配
 *   - 噪音条目剔除：※ 开头 / 「歌词」/ 注： 开头 / lines 为空
 *   - OCR 15 首已带 bookNo-subNo key，直接写入
 *
 * 用法：node tools/merge-xuanji-lyrics.js
 */

'use strict';

const fs   = require('fs');
const path = require('path');

const ROOT    = path.resolve(__dirname, '..');
const TEMP    = path.join(ROOT, '.temp');
const OUTPUT  = path.join(ROOT, 'tools', 'xuanji-lyrics-extra.json');

let OpenCC;
try { OpenCC = require('opencc-js'); } catch (e) { OpenCC = null; }
// opencc-js 不可用时退化为恒等转换（抓取源已预转简体，仅个别全半角差异会被 norm 吸收）
const t2s = OpenCC ? OpenCC.Converter({ from: 'tw', to: 'cn' }) : (s) => s;

/** 归一化：繁→简、引号统一、去空白、去标点 */
function norm(s) {
  return t2s(s)
    .replace(/[“”『』「」]/g, '"').replace(/[‘’]/g, "'")
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，、；：？！…—─·．]/g, '')
    .replace(/[,.!?;:]/g, '');
}

/** 噪音条目剔除（见会话记录：公告、页眉、注释） */
function isNoise(entry) {
  const name = (entry.name || '').trim();
  if (!name) return true;
  if (/^※/.test(name)) return true;
  if (norm(name) === '歌词') return true;
  if (/^注[:：]/.test(name)) return true;
  if (!entry.lines || entry.lines.length === 0) return true;
  return false;
}

function main() {
  const local = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'output', 'songs', '唱诗人选辑.json'), 'utf8'));

  const extra = {};
  const report = [];

  // ── Part 1：8-12 册抓取歌词（60 首）────────────────────────────────
  for (const bookNo of [8, 9, 10, 11, 12]) {
    const rawPath = path.join(TEMP, `book${bookNo}-simplified.json`);
    if (!fs.existsSync(rawPath)) {
      console.warn(`[WARN] 缺少 ${rawPath}，跳过第 ${bookNo} 册`);
      continue;
    }
    const raw = JSON.parse(fs.readFileSync(rawPath, 'utf8'));

    const localSongs = local.songs.filter(s => s.bookNo === bookNo);
    const used = new Set();

    for (const song of localSongs) {
      const key = norm(song.title);
      let hit = null;
      for (const r of raw) {
        if (used.has(r)) continue;
        const rKey = norm(r.name.split('\n')[0]);
        // 归一化后相等 / 互含（副标题换行不影响 split('\n')[0]）
        if (rKey === key || rKey.includes(key) || key.includes(rKey)) { hit = r; break; }
      }
      if (hit) {
        used.add(hit);
        const id = `${bookNo}-${String(song.subNo).padStart(2, '0')}`;
        const text = hit.lines.join('\n');
        extra[id] = text;
        report.push(`  [OK] ${id} ${song.title} ← ${hit.name.split('\n')[0]} (${hit.lines.length}行)`);
      } else {
        report.push(`  [MISS] ${bookNo}-${String(song.subNo).padStart(2, '0')} ${song.title}`);
      }
    }

    // 噪音条目与未使用条目报告
    raw.forEach((r, i) => {
      if (used.has(r)) return;
      const tag = isNoise(r) ? 'NOISE' : 'EXTRA';
      report.push(`  [${tag}] b${bookNo}[${i}] ${String(r.name).split('\n')[0]} (${(r.lines || []).length}行)`);
    });
  }

  // ── Part 2：OCR 15 首（1-7 册扫描版 PDF）───────────────────────────
  const ocrPath = path.join(TEMP, 'ocr-lyrics.json');
  if (!fs.existsSync(ocrPath)) {
    console.warn(`[WARN] 缺少 ${ocrPath}，OCR 15 首未合并`);
  } else {
    const ocr = JSON.parse(fs.readFileSync(ocrPath, 'utf8'));
    Object.keys(ocr).sort().forEach(id => {
      if (extra[id]) {
        report.push(`  [DUP?] ${id} 抓取与 OCR 重叠，保留 OCR`);
      }
      const lines = ocr[id];
      if (!Array.isArray(lines) || lines.length === 0) {
        report.push(`  [WARN] ${id} OCR 行为空`);
        return;
      }
      extra[id] = lines.join('\n');
      report.push(`  [OCR] ${id} (${lines.length}行)`);
    });
  }

  // ── 写盘 ───────────────────────────────────────────────────────────
  const keys = Object.keys(extra).sort();
  const out = {};
  keys.forEach(k => { out[k] = extra[k]; });
  fs.writeFileSync(OUTPUT, JSON.stringify(out, null, 2), 'utf8');

  console.log(report.join('\n'));
  console.log('');
  console.log(`共 ${keys.length} 首旁路歌词 → ${path.relative(ROOT, OUTPUT)}`);
}

main();
