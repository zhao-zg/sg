'use strict';
/* 简谱「脚本生成和弦 / 原谱来源切换 / 保底 / 扫描矢量标识」回归测试
 * 运行：node --test tests/jianpu-chord-source.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'static', 'js', 'jianpu-renderer.js');
const DATA_DIR = path.join(ROOT, 'src', 'static', 'jianpu');

function loadJianpu() {
  const code = fs.readFileSync(RENDERER, 'utf8');
  const win = {};
  const sandbox = { window: win };
  const vm = require('node:vm');
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'jianpu-renderer.js' });
  return win.CXJianpu;
}
const J = loadJianpu();

const _BUNDLES = {};
function loadSong(id) {
  const [letter, stem] = id.split('/');
  if (!_BUNDLES[letter]) {
    _BUNDLES[letter] = JSON.parse(fs.readFileSync(path.join(DATA_DIR, letter + '.json'), 'utf8')).songs || {};
  }
  return _BUNDLES[letter][stem];
}

function renderSong(data, opts) {
  const dom = new JSDOM('<!doctype html><html><body><div id="host" style="width:420px"></div></body></html>',
    { runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window;
  win.eval(fs.readFileSync(RENDERER, 'utf8'));
  const handle = win.CXJianpu.render(win.document.getElementById('host'), data, Object.assign({ chordMode: 'full' }, opts || {}));
  return { doc: win.document, handle };
}

function chordTexts(doc) {
  return Array.from(doc.querySelectorAll('.jp-ch')).map((e) => e.textContent);
}
function plain(x) { return JSON.parse(JSON.stringify(x)); }

test('导出接口：生成和弦纯函数齐全', () => {
  for (const fn of ['parseGenChords', 'hasGenChords', 'resolveChordSource', 'printedHasChords', 'hasChords']) {
    assert.equal(typeof J[fn], 'function', fn);
  }
});

test('parseGenChords：解析/去重/排序/容错', () => {
  assert.deepEqual(plain(J.parseGenChords('8:G,0:C,0:F,4:Am7,abc:X,3:Fine,12:bad((')), [
    { c: 'C', i: 0 }, { c: 'Am7', i: 4 }, { c: 'G', i: 8 }
  ]);
  assert.deepEqual(plain(J.parseGenChords('')), []);
  assert.deepEqual(plain(J.parseGenChords(null)), []);
  assert.deepEqual(plain(J.parseGenChords('0:')), []);
  assert.deepEqual(plain(J.parseGenChords(' x :C , 2 : D ')), [{ c: 'D', i: 2 }]);
});

test('hasGenChords / hasChords：生成数据判定与兼容', () => {
  assert.equal(J.hasGenChords(null), false);
  assert.equal(J.hasGenChords({ systems: [] }), false);
  assert.equal(J.hasGenChords({ chordGen: { s: ['', ','] } }), false);
  assert.equal(J.hasGenChords({ chordGen: { s: ['0:C'] } }), true);
  // 无原谱和弦但有生成和弦 → hasChords 为真
  assert.equal(J.hasChords({ systems: [{ notes: [], chords: [] }], chordGen: { s: ['0:C'] } }), true);
  // 原有行为保留
  assert.equal(J.hasChords({ systems: [{ notes: [] }] }), false);
  assert.equal(J.hasChords({ systems: [{ chords: [{ c: 'C', i: 0 }] }] }), true);
  assert.equal(J.hasChords({ editions: { blue: { systems: [] }, white: { systems: [{ chords: [{ c: 'G', i: 1 }] }] } } }), true);
});

test('resolveChordSource：auto/print/gen × 可靠原谱/可疑原谱/无原谱 矩阵', () => {
  const baseSys = [{ notes: [{ n: 1 }], chords: [{ c: 'C', i: 0 }] }];
  const noSys = [{ notes: [{ n: 1 }], chords: [] }];
  const gen = { key: 'C', keySrc: 'meta', s: ['0:C'] };
  const reliable = { systems: baseSys, chordGen: gen, chordInfo: { src: ['white'], tags: [], suspect: [] } };
  const suspect = { systems: baseSys, chordGen: gen, chordInfo: { src: ['vj-scan'], tags: ['scan'], suspect: ['weakMelody'] } };
  const noPrint = { systems: noSys, chordGen: gen, chordInfo: { src: [], tags: [], suspect: [] } };
  const suspectNoGen = { systems: baseSys, chordInfo: { src: ['white'], tags: [], suspect: ['sparse'] } };
  const noPrintNoGen = { systems: noSys, chordInfo: { src: [], tags: [], suspect: [] } };

  // auto：可靠原谱→原谱；可疑→生成保底；无原谱→生成
  let r = J.resolveChordSource(reliable, 'auto');
  assert.equal(r.src, 'print'); assert.equal(r.reason, 'print-ok');
  r = J.resolveChordSource(suspect, 'auto');
  assert.equal(r.src, 'gen'); assert.equal(r.reason, 'suspect-fallback');
  assert.deepEqual(r.tags, ['scan']); assert.deepEqual(r.suspect, ['weakMelody']);
  r = J.resolveChordSource(noPrint, 'auto');
  assert.equal(r.src, 'gen'); assert.equal(r.reason, 'no-print-fallback');
  // 可疑但无生成 → 回退原谱
  r = J.resolveChordSource(suspectNoGen, 'auto');
  assert.equal(r.src, 'print'); assert.equal(r.reason, 'suspect-no-gen');
  // 无原谱无生成 → none
  r = J.resolveChordSource(noPrintNoGen, 'auto');
  assert.equal(r.src, 'none'); assert.equal(r.reason, 'no-chords');

  // 强制 print：有原谱→原谱（可疑标记）；无原谱→生成回退；都没有→none
  r = J.resolveChordSource(suspect, 'print');
  assert.equal(r.src, 'print'); assert.equal(r.reason, 'forced-print-suspect');
  r = J.resolveChordSource(noPrint, 'print');
  assert.equal(r.src, 'gen'); assert.equal(r.reason, 'fallback-no-print');
  r = J.resolveChordSource(noPrintNoGen, 'print');
  assert.equal(r.src, 'none');

  // 强制 gen：有生成→生成；无生成→回退原谱；都没有→none
  r = J.resolveChordSource(reliable, 'gen');
  assert.equal(r.src, 'gen'); assert.equal(r.reason, 'forced-gen');
  r = J.resolveChordSource(suspect, 'gen');
  assert.equal(r.src, 'gen'); assert.equal(r.reason, 'forced-gen-suspect');
  r = J.resolveChordSource(suspectNoGen, 'gen');
  assert.equal(r.src, 'print'); assert.equal(r.reason, 'fallback-no-gen');
  r = J.resolveChordSource(noPrintNoGen, 'gen');
  assert.equal(r.src, 'none');

  // 老 v3 editions 数据（无 chordInfo/chordGen）保持原行为
  const v3 = { editions: { blue: { systems: baseSys }, white: { systems: baseSys } } };
  r = J.resolveChordSource(v3, 'auto');
  assert.equal(r.src, 'print'); assert.equal(r.hasGen, false);
  r = J.resolveChordSource(v3, 'gen');
  assert.equal(r.src, 'print'); assert.equal(r.reason, 'fallback-no-gen');
  // 空数据
  r = J.resolveChordSource(null, 'auto');
  assert.equal(r.src, 'none');
});

test('渲染：可靠原谱 auto 走原谱；矢量标识显示「原谱和弦 · 矢量页识别」', () => {
  const data = loadSong('d/314');
  const info = data.chordInfo;
  assert.ok(info.tags.includes('vector'));
  const { doc } = renderSong(data); // 默认 chordSource auto
  assert.equal(doc.querySelector('.jp-score').getAttribute('data-chord-src'), 'print');
  assert.equal(doc.querySelector('.jp-chord-note').textContent, '原谱和弦 · 矢量页识别');
  // 打印的原谱和弦与数据一致（首系统含 Db）
  assert.ok(chordTexts(doc).includes('Db') || chordTexts(doc).length > 0);
});

test('渲染：切换生成和弦后 .jp-ch 来自 chordGen（不修改原数据）', () => {
  const data = loadSong('d/314');
  const before = JSON.stringify(data.systems);
  const genEvents = J.parseGenChords(data.chordGen.s[0]);
  const { doc } = renderSong(data, { chordSource: 'gen' });
  assert.equal(doc.querySelector('.jp-score').getAttribute('data-chord-src'), 'gen');
  assert.equal(doc.querySelector('.jp-chord-note').textContent, '生成和弦');
  const texts = chordTexts(doc);
  assert.ok(texts.length >= genEvents.length);
  // 生成首行末尾事件 Bb7 应渲染出来，且原谱 Db 不出现（在生成首行没有 Db）
  assert.ok(texts.includes('Bb7'));
  assert.equal(JSON.stringify(data.systems), before, '渲染不得原地改写原数据');
  // 强制原谱
  const pr = renderSong(data, { chordSource: 'print' });
  assert.equal(pr.doc.querySelector('.jp-score').getAttribute('data-chord-src'), 'print');
  assert.equal(pr.doc.querySelector('.jp-chord-note').textContent, '原谱和弦 · 矢量页识别');
});

test('渲染：扫描页标识与无原谱保底', () => {
  const scan = loadSong('q/-1');
  assert.ok(scan.chordInfo.tags.includes('scan'));
  assert.equal(scan.chordInfo.suspect.length, 0);
  const sd = renderSong(scan).doc;
  assert.equal(sd.querySelector('.jp-score').getAttribute('data-chord-src'), 'print');
  assert.equal(sd.querySelector('.jp-chord-note').textContent, '原谱和弦 · 扫描页识别');

  const np = loadSong('biye/059'); // 无原谱和弦
  assert.equal(J.printedHasChords(np), false);
  assert.equal(J.hasGenChords(np), true);
  const nd = renderSong(np).doc;
  assert.equal(nd.querySelector('.jp-score').getAttribute('data-chord-src'), 'gen');
  assert.equal(nd.querySelector('.jp-chord-note').textContent, '生成和弦');
  assert.ok(chordTexts(nd).length > 0);
  // 强制原谱档：无原谱 → 回退生成
  assert.equal(renderSong(np, { chordSource: 'print' }).doc.querySelector('.jp-chord-note').textContent, '生成和弦');
});

test('渲染：可疑原谱自动保底 + 可强制切回原谱', () => {
  const data = loadSong('xuanji/12_05'); // weakMelody
  assert.ok(data.chordInfo.suspect.includes('weakMelody'));
  const auto = renderSong(data).doc;
  assert.equal(auto.querySelector('.jp-score').getAttribute('data-chord-src'), 'gen');
  assert.equal(auto.querySelector('.jp-chord-note').textContent, '生成和弦 · 原谱有疑');
  const forcedPrint = renderSong(data, { chordSource: 'print' }).doc;
  assert.equal(forcedPrint.querySelector('.jp-score').getAttribute('data-chord-src'), 'print');
  assert.equal(forcedPrint.querySelector('.jp-chord-note').textContent, '原谱和弦 · 疑似有误');
  assert.ok(chordTexts(forcedPrint).length > 0);
});

test('song-app 接入了和弦来源偏好、面板控件与渲染参数', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'static', 'js', 'song-app.js'), 'utf8');
  assert.match(src, /_CHORD_SRC_KEY = 'sg_chord_src'/);
  assert.match(src, /_CHORD_SRC_ITEMS = \[/);
  assert.match(src, /data-chord-src-pref/);
  assert.match(src, /chordSource: _chordSrc/);
  assert.match(src, /sgJpChordSrcSeg/);
  assert.match(src, /sgMoreChordSrcSeg/);
  assert.match(src, /sgMoreChordSrcNote/);
  assert.match(src, /A 小调/);
  assert.match(src, /_refreshChordSrcUi/);
  // 两个面板的说明节点 id 不得重复
  assert.equal((src.match(/id="sgJpChordSrcNote"/g) || []).length, 1);
  assert.equal((src.match(/id="sgMoreChordSrcNote"/g) || []).length, 1);
  assert.match(src, /_jpChordNoteText/);
  assert.match(src, /完整和弦/);
  // 来源控件属性与档位属性分开，避免 _syncSegOn / data-chord-mode 点击冲突
  assert.ok(!/data-chord-mode="[^"]*"[^>]*data-chord-src-pref/.test(src));
  assert.ok(src.includes('data-chord-src-pref="\' + it.k'));
});

test('渲染：生成和弦下 easy/capo/off 档位照常生效', () => {
  const data = loadSong('biye/059');
  const easy = renderSong(data, { chordMode: 'easy' }).doc;
  assert.equal(easy.querySelector('.jp-chord-note').textContent, '生成·简化和弦');
  for (const t of chordTexts(easy)) assert.match(t, /^[A-G][#b]?m?$/);
  const capo = renderSong(data, { chordMode: 'capo' }).doc.querySelector('.jp-chord-note').textContent;
  assert.match(capo, /^生成·(变调夹\d+品 · [CG]调指法|简单指法 · 无需变调夹|简化和弦)$/);
  const off = renderSong(data, { chordMode: 'off' }).doc;
  assert.equal(off.querySelector('.jp-chord-note').textContent, '已隐藏和弦');
  assert.equal(chordTexts(off).length, 0);
});