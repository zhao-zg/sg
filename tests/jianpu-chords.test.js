'use strict';
/* 简谱和弦档位纯函数单测（原谱 / 简化 / 简单指法 / 隐藏）
 *
 * 渲染器 jianpu-renderer.js 为浏览器 IIFE（零依赖 ES5），
 * 这里用 vm 注入最小 window 沙箱加载后测试导出的纯函数。
 * 简单指法的书写调识别/降号修复用几首真实简谱数据做回归。
 * 运行：npm run test:jianpu
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = path.join(__dirname, '..', 'src', 'static', 'js', 'jianpu-renderer.js');
const DATA_DIR = path.join(__dirname, '..', 'src', 'static', 'jianpu');

function loadJianpu() {
  const code = fs.readFileSync(SRC, 'utf8');
  const win = {};
  const sandbox = { window: win };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'jianpu-renderer.js' });
  return win.CXJianpu;
}

function loadSong(id) {
  const [letter, stem] = id.split('/');
  const bundle = JSON.parse(fs.readFileSync(path.join(DATA_DIR, letter + '.json'), 'utf8'));
  return bundle.songs[stem];
}

const J = loadJianpu();

function capoOf(data) {
  return J.buildCapoCtx(data, data.meta || {});
}

function capoTexts(data, tokens) {
  const ctx = capoOf(data);
  return tokens.map((t) => J.transformChord(t, 'capo', ctx));
}

test('导出接口齐全', () => {
  assert.equal(typeof J.render, 'function');
  assert.equal(typeof J.hasEdition, 'function');
  assert.equal(typeof J.hasChords, 'function');
  assert.equal(typeof J.transformChord, 'function');
  assert.equal(typeof J.buildCapoCtx, 'function');
});

test('原谱档 full 原样返回（含噪声记号也不改动）', () => {
  const ctx = { mode: 'capo', capo: 3, shape: 'C', kcPc: 3, delta: -3 };
  for (const raw of ['D7', 'Am7', 'F/A', 'AmD7', '4/4', '7', 'Fine', '(E)', 'G+']) {
    assert.equal(J.transformChord(raw, 'full', ctx), raw);
    assert.equal(J.transformChord(raw, undefined, ctx), raw);
  }
});

test('隐藏档 off 一律返回空串', () => {
  for (const raw of ['C', 'D7', 'F/A', 'AmD7', '4/4']) {
    assert.equal(J.transformChord(raw, 'off', { mode: 'off' }), '');
  }
});

test('简化档 easy：只保留根音 + 大小三和弦', () => {
  const cases = {
    D7: 'D',
    Cmaj7: 'C',
    G6: 'G',
    Csus4: 'C',
    Dadd9: 'D',
    Am7: 'Am',
    Dm7: 'Dm',
    F6: 'F',
    Cm6: 'Cm',
    'F/A': 'F',
    'G/B': 'G',
    'A/C#': 'A',
    'A(7)': 'A',
    'Fm(Em)': 'Fm',
    'D(C)': 'D',
    'F(D': 'F',
    AmD7: 'Am',
    CG7C: 'C',
    F7B: 'F',
    Dm7Am: 'Dm',
    Gmaj7: 'G',
    Fdim: 'Fm',
    'G+': 'G',
    Gm1: 'Gm',
  };
  for (const [raw, expected] of Object.entries(cases)) {
    assert.equal(J.transformChord(raw, 'easy', { mode: 'easy' }), expected, raw);
  }
  // 简化结果只能是 根音(+#/b) + 可选 m
  for (const raw of Object.keys(cases)) {
    assert.match(J.transformChord(raw, 'easy', { mode: 'easy' }), /^([A-G][#b]?m?)?$/);
  }
});

test('简化/指法档隐藏记谱噪声', () => {
  for (const raw of ['4/4', '3/4', '2/2', '7', 'm', 'm7', 'c', '#', '>', 'Fine', 'rit.', '(E)', 'sus4']) {
    assert.equal(J.transformChord(raw, 'easy', { mode: 'easy' }), '', raw);
    assert.equal(J.transformChord(raw, 'capo', { mode: 'capo', fallback: true }), '', raw);
  }
});

test('简单指法：bE 原调书写 → 转 C 调指法 + 变调夹 3 品（d/140）', () => {
  const data = loadSong('d/140');
  const ctx = capoOf(data);
  assert.equal(ctx.fallback, false);
  assert.equal(ctx.capo, 3);
  assert.equal(ctx.shape, 'C');
  assert.equal(ctx.delta, -3);
  const pairs = {
    Eb: 'C', Ab: 'F', Bb7: 'G', Cm: 'Am', Fm: 'Dm', Bb: 'G', Gm7: 'Em', D7: 'B',
  };
  for (const [raw, expected] of Object.entries(pairs)) {
    assert.equal(J.transformChord(raw, 'capo', ctx), expected, raw);
  }
});

test('简单指法：文本版白谱漏降号修复（b/030，调 Eb）', () => {
  const data = loadSong('b/030');
  const ctx = capoOf(data);
  assert.equal(ctx.fallback, false);
  assert.equal(ctx.capo, 3);
  assert.equal(ctx.shape, 'C');
  // 数据里 E/Cm/B/F/A 等实为 Eb/Cm/Bb/Fm/Ab 的降号丢失
  const pairs = {
    E: 'C', Cm: 'Am', B: 'G', F: 'D', G: 'E', A: 'F', B7: 'G', Fm: 'Dm', 'Eb': 'C',
  };
  for (const [raw, expected] of Object.entries(pairs)) {
    assert.equal(J.transformChord(raw, 'capo', ctx), expected, raw);
  }
});

test('简单指法：白版已预先转成 G 指法时不再二次转调（b/002、b/027）', () => {
  const d1 = loadSong('b/002'); // Ab 调，和弦已是 G 指法 → capo 1
  const c1 = capoOf(d1);
  assert.equal(c1.fallback, false);
  assert.equal(c1.capo, 1);
  assert.equal(c1.shape, 'G');
  assert.equal(c1.delta, 0);
  assert.deepEqual(capoTexts(d1, ['G', 'C', 'A7', 'D', 'Am']), ['G', 'C', 'A', 'D', 'Am']);

  const d2 = loadSong('b/027'); // A 调，和弦已是 G 指法 → capo 2
  const c2 = capoOf(d2);
  assert.equal(c2.capo, 2);
  assert.equal(c2.shape, 'G');
  assert.equal(c2.delta, 0);
  assert.deepEqual(capoTexts(d2, ['G', 'D', 'C', 'A7', 'D7']), ['G', 'D', 'C', 'A', 'D']);
});

test('简单指法：白版已预先转成 C 指法时保留指法 + capo（x/008）', () => {
  const data = loadSong('x/008'); // D 调，和弦已是 C 指法 → capo 2
  const ctx = capoOf(data);
  assert.equal(ctx.fallback, false);
  assert.equal(ctx.capo, 2);
  assert.equal(ctx.shape, 'C');
  assert.equal(ctx.delta, 0);
  assert.deepEqual(capoTexts(data, ['C', 'G', 'Am', 'Em', 'F', 'G7', 'C6', 'E7']),
    ['C', 'G', 'Am', 'Em', 'F', 'G', 'C', 'E']);
});

test('简单指法：无需变调夹的调保持原拼写只做简化（d/005 G 调）', () => {
  const data = loadSong('d/005');
  const ctx = capoOf(data);
  assert.equal(ctx.fallback, false);
  assert.equal(ctx.capo, 0);
  assert.equal(ctx.shape, 'G');
  assert.equal(ctx.delta, 0);
  assert.deepEqual(capoTexts(data, ['G', 'D7', 'C', 'Am', 'D', 'Em']),
    ['G', 'D', 'C', 'Am', 'D', 'Em']);
  assert.equal(J.transformChord('F#m7', 'capo', ctx), 'F#m');
});

test('简单指法：其他原调书写调映射（A/F/E/bB/bA/bD/B/bF 调）', () => {
  const cases = [
    ['d/468', 'bA', 1, 'G', ['Ab', 'Fm', 'Eb', 'Eb7'], ['G', 'Em', 'D', 'D']],
    ['d/475', 'F', 5, 'C', ['F', 'Dm', 'Gm', 'C7', 'Bb', 'B'], ['C', 'Am', 'Dm', 'G', 'F', 'F']],
    ['d/570', 'bE', 3, 'C', ['Eb', 'Db7'], ['C', 'Bb']],
  ];
  for (const [id, key, capo, shape, ins, outs] of cases) {
    const data = loadSong(id);
    assert.equal(data.meta.key, key, id);
    const ctx = capoOf(data);
    assert.equal(ctx.fallback, false, id);
    assert.equal(ctx.capo, capo, id);
    assert.equal(ctx.shape, shape, id);
    assert.deepEqual(capoTexts(data, ins), outs, id);
  }
});

test('简单指法：小调与调号未知时回退仅简化（不转调）', () => {
  const minor = loadSong('b/016'); // key E 小调
  const cMinor = capoOf(minor);
  assert.equal(cMinor.fallback, true);
  assert.deepEqual(capoTexts(minor, ['Em', 'Am', 'B7', 'Em7']), ['Em', 'Am', 'B', 'Em']);

  const unknown = { meta: { key: '?', mode: '大调' }, systems: [{ notes: [{ n: 1 }], chords: [{ c: 'Ab', i: 0 }, { c: 'Dm7', i: 0 }] }] };
  const cUnknown = capoOf(unknown);
  assert.equal(cUnknown.fallback, true);
  assert.deepEqual(capoTexts(unknown, ['Ab', 'Dm7']), ['Ab', 'Dm']);

  const noChords = { meta: { key: 'G', mode: '大调' }, systems: [{ notes: [{ n: 1 }] }] };
  assert.equal(capoOf(noChords).fallback, true);
});

test('和弦档位页头提示文案推导', () => {
  assert.equal(capoOf(loadSong('d/140')).capo, 3);
  assert.equal(capoOf(loadSong('b/002')).capo, 1);
  assert.equal(capoOf(loadSong('d/005')).capo, 0);
});

test('简单指法：按曲手动覆盖 C/G 指法（超 7 品忽略并回退自动）', () => {
  // d/140（bE 调，自动 C 调指法 capo3）：手动 C 结果一致并带 manual 标记
  const d140 = loadSong('d/140');
  const auto = capoOf(d140);
  const mC = J.buildCapoCtx(d140, d140.meta, { shape: 'C' });
  assert.equal(mC.fallback, false);
  assert.equal(mC.manual, true);
  assert.equal(mC.capo, 3);
  assert.equal(mC.shape, 'C');
  assert.equal(mC.delta, -3);
  assert.deepEqual(capoTexts(d140, ['Eb', 'Ab', 'Bb7', 'Cm']), ['C', 'F', 'G', 'Am']);
  // 手动 G（bE 调 → 8 品，超过 7 品）→ 忽略覆盖，回退自动
  const mG = J.buildCapoCtx(d140, d140.meta, { shape: 'G' });
  assert.equal(mG.manual, undefined);
  assert.equal(mG.capo, auto.capo);
  assert.equal(mG.shape, auto.shape);

  // G 调 d/005：自动 G 调指法无需变调夹；手动 C 调指法 → capo 7，和弦转成 C 调指法
  const d005 = loadSong('d/005');
  const c005 = J.buildCapoCtx(d005, d005.meta, { shape: 'C' });
  assert.equal(c005.manual, true);
  assert.equal(c005.capo, 7);
  assert.equal(c005.shape, 'C');
  const c005Texts = ['G', 'D7', 'C', 'Am', 'D', 'Em'].map((t) => J.transformChord(t, 'capo', c005));
  assert.deepEqual(c005Texts, ['C', 'G', 'F', 'Dm', 'G', 'Am']);

  // 白版预转调 b/002（Ab 调、已是 G 指法 capo1）：手动 G 保持不转调（delta 0）；手动 C 超 7 品忽略
  const b002 = loadSong('b/002');
  const g002 = J.buildCapoCtx(b002, b002.meta, { shape: 'G' });
  assert.equal(g002.manual, true);
  assert.equal(g002.capo, 1);
  assert.equal(g002.shape, 'G');
  assert.equal(g002.delta, 0);
  assert.deepEqual(['G', 'C', 'A7', 'D', 'Am'].map((t) => J.transformChord(t, 'capo', g002)), ['G', 'C', 'A', 'D', 'Am']);
  const c002 = J.buildCapoCtx(b002, b002.meta, { shape: 'C' });
  assert.equal(c002.manual, undefined);
  assert.equal(c002.capo, 1);
  assert.equal(c002.shape, 'G');
});

test('简单指法：小调手动按关系大调换算；调号未知/无和弦忽略覆盖', () => {
  const b016 = loadSong('b/016'); // E 小调，自动仅简化
  assert.equal(capoOf(b016).fallback, true);
  const g = J.buildCapoCtx(b016, b016.meta, { shape: 'G' });
  assert.equal(g.fallback, false);
  assert.equal(g.manual, true);
  assert.equal(g.capo, 0);
  assert.equal(g.shape, 'G');
  assert.deepEqual(['Em', 'Am', 'B7', 'Em7'].map((t) => J.transformChord(t, 'capo', g)), ['Em', 'Am', 'B', 'Em']);
  const c = J.buildCapoCtx(b016, b016.meta, { shape: 'C' });
  assert.equal(c.manual, true);
  assert.equal(c.capo, 7);
  assert.equal(c.shape, 'C');
  assert.deepEqual(['Em', 'Am', 'B7'].map((t) => J.transformChord(t, 'capo', c)), ['Am', 'Dm', 'E']);

  // 白版预转 C 指法的小调（b/135 B 小调，和弦已是 C 指法 capo2）：手动 C 不再二次转调
  const b135 = loadSong('b/135');
  const c135 = J.buildCapoCtx(b135, b135.meta, { shape: 'C' });
  assert.equal(c135.fallback, false);
  assert.equal(c135.manual, true);
  assert.equal(c135.capo, 2);
  assert.equal(c135.shape, 'C');
  assert.equal(c135.delta, 0);
  assert.deepEqual(['Am', 'Dm', 'G', 'C', 'Em'].map((t) => J.transformChord(t, 'capo', c135)),
    ['Am', 'Dm', 'G', 'C', 'Em']);
  const g135 = J.buildCapoCtx(b135, b135.meta, { shape: 'G' });
  assert.equal(g135.manual, true);
  assert.equal(g135.capo, 7);
  assert.equal(g135.shape, 'G');
  assert.deepEqual(['Am', 'Dm', 'G', 'C'].map((t) => J.transformChord(t, 'capo', g135)),
    ['Em', 'Am', 'D', 'G']);

  // 白版预转 G 指法的小调（b/129 G 小调，和弦已是 G 指法 capo3）：手动 G 保持不转调
  const b129 = loadSong('b/129');
  const g129 = J.buildCapoCtx(b129, b129.meta, { shape: 'G' });
  assert.equal(g129.manual, true);
  assert.equal(g129.capo, 3);
  assert.equal(g129.shape, 'G');
  assert.equal(g129.delta, 0);
  assert.deepEqual(['G', 'G7', 'C', 'D'].map((t) => J.transformChord(t, 'capo', g129)), ['G', 'G', 'C', 'D']);
  assert.equal(J.buildCapoCtx(b129, b129.meta, { shape: 'C' }).manual, undefined);

  const unknown = { meta: { key: '?', mode: '大调' }, systems: [{ notes: [{ n: 1 }], chords: [{ c: 'Ab', i: 0 }, { c: 'Dm7', i: 0 }] }] };
  const u = J.buildCapoCtx(unknown, unknown.meta, { shape: 'C' });
  assert.equal(u.fallback, true);
  assert.equal(u.manual, undefined);
  assert.deepEqual(capoTexts(unknown, ['Ab', 'Dm7']), ['Ab', 'Dm']);

  const noChords = { meta: { key: 'G', mode: '大调' }, systems: [{ notes: [{ n: 1 }] }] };
  const n = J.buildCapoCtx(noChords, noChords.meta, { shape: 'C' });
  assert.equal(n.fallback, true);
  assert.equal(n.manual, undefined);
});

test('hasChords 判定 v4 与 v3 数据', () => {
  assert.equal(J.hasChords(null), false);
  assert.equal(J.hasChords({ systems: [] }), false);
  assert.equal(J.hasChords({ systems: [{ notes: [] }] }), false);
  assert.equal(J.hasChords({ systems: [{ chords: [] }] }), false);
  assert.equal(J.hasChords({ systems: [{ chords: [{ c: 'C', i: 0 }] }] }), true);
  assert.equal(J.hasChords({ editions: { blue: { systems: [] }, white: { systems: [{ chords: [{ c: 'G', i: 1 }] }] } } }), true);
  assert.equal(J.hasChords({ editions: { blue: { systems: [{ notes: [] }] }, white: { systems: [] } } }), false);
});
