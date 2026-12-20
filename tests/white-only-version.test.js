'use strict';
/* 版本归属回归测试（蓝版 / 白版 / 简版）
 *
 * 背景：唱诗人选辑 / 特会标语诗歌 / 毕业诗歌 三分类存在大量「纯白版」诗歌
 *（蓝版槽没有 PDF，只有白版 PDF）。历史上把它们的主 path 直接指向白版槽却没有
 * 版本标记，前端一律按主 path=蓝版展示，表现为「白版诗歌被放进蓝版」。
 * 修复约定：
 *   - 纯白版曲 songs JSON 带 whiteOnly:true，path 指向白版槽，不写 whitePdf；
 *     前端 _isWhiteOnlySong 识别后只显示「白版」，蓝版选项不可用。
 *   - 双版曲：path=蓝版槽，whitePdf=白版槽，无 whiteOnly。
 *   - 大本 388/485/717 的白版 PDF 实际存在，但曾被同曲副版本块（-2）覆盖元数据
 *     漏挂 whitePdf；现应补齐。
 * 运行：node --test tests/white-only-version.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SONGS_DIR = path.join(__dirname, '..', 'src', 'static', 'songs');
const APP_SRC = path.join(__dirname, '..', 'src', 'static', 'js', 'song-app.js');
const CATS = [
  '大本', '补充本', '新歌颂咏', '青年诗歌', '儿童诗歌',
  '唱诗人', '唱诗人选辑', '特会标语诗歌', '毕业诗歌'
];

function loadCat(cat) {
  return JSON.parse(fs.readFileSync(path.join(SONGS_DIR, cat + '.json'), 'utf8'));
}
function isWhitePath(p) {
  return /white/i.test(p || '');
}

test('纯白版曲统一带 whiteOnly 且 path 指向白版槽', () => {
  let total = 0;
  for (const cat of CATS) {
    const songs = loadCat(cat).songs;
    for (const s of songs) {
      const whiteOnly = s.whiteOnly === true;
      const whitePath = isWhitePath(s.path);
      if (whiteOnly) {
        total++;
        assert.ok(whitePath, `${cat} ${s.noStr} whiteOnly 但 path 非白版槽: ${s.path}`);
        assert.ok(!s.whitePdf, `${cat} ${s.noStr} 纯白版曲不应写 whitePdf`);
      } else if (whitePath && !s.whitePdf) {
        assert.fail(`${cat} ${s.noStr} 主 path 指向白版槽却缺 whiteOnly 标记`);
      }
      if (s.whitePdf) {
        assert.ok(!whiteOnly, `${cat} ${s.noStr} 双版曲不应带 whiteOnly`);
        assert.ok(isWhitePath(s.whitePdf), `${cat} ${s.noStr} whitePdf 非白版槽: ${s.whitePdf}`);
      }
    }
  }
  // 三分类纯白版曲数量（与歌曲数据审计一致）
  const count = (cat) => loadCat(cat).songs.filter((s) => s.whiteOnly === true).length;
  assert.equal(count('唱诗人选辑'), 100);
  assert.equal(count('特会标语诗歌'), 50);
  assert.equal(count('毕业诗歌'), 48);
  assert.equal(total, 198);
});

test('三分类之外无纯白版曲（其余分类均蓝版为主槽）', () => {
  for (const cat of ['大本', '补充本', '新歌颂咏', '青年诗歌', '儿童诗歌', '唱诗人']) {
    const bad = loadCat(cat).songs.filter((s) => s.whiteOnly === true || isWhitePath(s.path));
    assert.equal(bad.length, 0, `${cat} 出现异常白版主槽: ${bad.map((s) => s.noStr).join(',')}`);
  }
});

test('大本 388/485/717 补齐白版 PDF 且副版本不挂主版白版', () => {
  const songs = loadCat('大本').songs;
  for (const no of ['388', '485', '717']) {
    const base = songs.find((s) => s.noStr === no && !s.variant);
    assert.ok(base, `缺少大本 ${no}`);
    assert.equal(base.whitePdf, `../resource/white/split/d/${no}.pdf`);
    const variants = songs.filter((s) => s.noStr === no && s.variant);
    for (const v of variants) assert.equal(v.whitePdf, undefined, `副版本 ${no}-${v.variant} 不应挂 whitePdf`);
  }
});

test('song-app 版本逻辑包含纯白版识别并按白版显示', () => {
  const src = fs.readFileSync(APP_SRC, 'utf8');
  assert.match(src, /function _isWhiteOnlySong\(song\)/);
  // 纯白版曲：蓝版不可用
  assert.match(src, /if \(v === 'blue'\) return !whiteOnly && !!song\.path;/);
  // 纯白版曲：强制白版显示
  assert.match(src, /if \(_isWhiteOnlySong\(song\)\) \{\s*isJianpuMode = false; isWhiteMode = true; return 'white';\s*\}/);
  // 无单独 whitePdf 的纯白版曲也显示版本按钮以标明「白版」
  assert.match(src, /_setVisibility\(_isWhiteOnlySong\(song\) \|\| _jpAvailNow\(\)\)/);
});
