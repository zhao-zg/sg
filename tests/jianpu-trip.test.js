'use strict';
/* 简谱三连音分组与覆盖层（DOM + 纯函数回归）
 * 运行：node --test tests/jianpu-trip.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'static', 'js', 'jianpu-renderer.js');
const DATA_DIR = path.join(ROOT, 'src', 'static', 'jianpu');

function loadRenderer() {
  const dom = new JSDOM('<!doctype html><html><body><div id="host" style="width:420px"></div></body></html>',
    { runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window;
  win.eval(fs.readFileSync(RENDERER, 'utf8'));
  return win;
}

const win = loadRenderer();
const rawTripGroups = win.CXJianpu.tripGroups;
// jsdom window 内数组跨 realm，转为当前 realm 纯数据便于 deepEqual
function tripGroups(sys) {
  return JSON.parse(JSON.stringify(rawTripGroups(sys)));
}

function loadSong(id) {
  const [letter, stem] = id.split('/');
  const bundle = JSON.parse(fs.readFileSync(path.join(DATA_DIR, letter + '.json'), 'utf8'));
  return bundle.songs[stem];
}

test('蓝版 marks 的 i 是三连音中间音符：括号应覆盖 i-1..i+1（b/014）', () => {
  const data = loadSong('b/014');
  const spans = tripGroups(data.systems[2]);
  assert.deepEqual(spans, [[5, 7], [10, 12]]);
});

test('白版为主后 b/463 按白版 trip:1 分组，不重复不叠加（b/463）', () => {
  const data = loadSong('b/463');
  const spans = tripGroups(data.systems[0]);
  // 白版第 1 系统连续 trip:1：0-2、4-6、10-12、13-15（16 个音符内两组 3 连音）
  assert.deepEqual(spans, [[0, 2], [4, 6], [10, 12], [13, 15]]);
  assert.equal(spans.length, 4);
});

test('白版 trip:1 连续 3 音符成组并按联重复（b/865）', () => {
  const data = loadSong('b/865');
  assert.deepEqual(tripGroups(data.systems[5]), [[12, 14]]);
  assert.deepEqual(tripGroups(data.systems[7]), [[2, 4], [11, 13]]);
});

test('无 marks 时按白版连续 trip:1 每 3 个音符一组（biye/060）', () => {
  const data = loadSong('biye/060');
  const spans = tripGroups(data.systems[5]);
  assert.deepEqual(spans, [[4, 6], [8, 10], [11, 13], [14, 16]]);
});

test('孤立/不完整 trip 标记不生成括号（b/928）', () => {
  const data = loadSong('b/928');
  const spans = tripGroups(data.systems[0]);
  assert.deepEqual(spans, [[4, 6]]);
});

test('中心索引越界的 marks 直接忽略', () => {
  assert.deepEqual(tripGroups({ notes: [{ n: 1 }, { n: 2 }, { n: 3 }],
    marks: [{ g: 'three', i: 0 }, { g: 'three', i: 2 }] }), []);
});

test('原谱补回行首漏音后，三连音括号覆盖前三个音（q/234）', () => {
  const data = loadSong('q/234');
  assert.deepEqual(tripGroups(data.systems[6]), [[0, 2]]);
  assert.deepEqual(tripGroups(data.systems[9]), [[0, 2]]);
});

test('全库一致性：蓝版 marks 中心与白版 trip 三连音分组一致（白版矢量转换已修正）', () => {
  const dirs = fs.readdirSync(DATA_DIR).filter((f) => f.endsWith('.json') && f !== 'index.json');
  const bad = [];
  for (const file of dirs) {
    const bundle = JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8'));
    const letter = file.slice(0, -5);
    for (const stem of Object.keys(bundle.songs || {})) {
      const data = bundle.songs[stem];
      (data.systems || []).forEach((sys, si) => {
        const notes = sys.notes || [];
        const marks = (sys.marks || []).filter((m) => m.g === 'three').map((m) => m.i);
        if (!marks.length || !notes.some((n) => n.trip)) return;
        const centers = [];
        let run = -1;
        for (let i = 0; i <= notes.length; i++) {
          const t = i < notes.length && notes[i].trip;
          if (t && run < 0) run = i;
          if (!t && run >= 0) {
            for (let k = run; k + 2 < i; k += 3) centers.push(k + 1);
            run = -1;
          }
        }
        centers.sort((a, b) => a - b);
        const ms = marks.slice().sort((a, b) => a - b);
        if (JSON.stringify(centers) !== JSON.stringify(ms)) {
          bad.push({ id: letter + '/' + stem, si, marks: ms, trips: centers });
        }
      });
    }
  }
  assert.deepEqual(bad, []);
});

test('白版源数据三连音均为完整连续 3 音符组（矢量转换分组正确）', () => {
  const root = path.join(ROOT, 'resource', 'jianpu-json', '白版');
  const bad = [];
  for (const book of fs.readdirSync(root)) {
    const dir = path.join(root, book);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      const data = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      (data.systems || []).forEach((sys, si) => {
        const notes = sys.notes || [];
        let run = -1;
        for (let i = 0; i <= notes.length; i++) {
          const t = i < notes.length && notes[i].trip;
          if (t && run < 0) run = i;
          if (!t && run >= 0) {
            if ((i - run) % 3 !== 0) bad.push({ id: book + '/' + file, si, start: run, len: i - run });
            run = -1;
          }
        }
      });
    }
  }
  assert.deepEqual(bad, []);
});

test('含三连音且带和弦的系统标记 jp-has-trip-abv，用于抬升上方标注避免「3」重叠', () => {
  const data = loadSong('b/463');
  const dom = new JSDOM('<!doctype html><html><body><div id="host" style="width:420px"></div></body></html>',
    { runScripts: 'outside-only', pretendToBeVisual: true });
  dom.window.eval(fs.readFileSync(RENDERER, 'utf8'));
  dom.window.CXJianpu.render(dom.window.document.getElementById('host'), data, { chordMode: 'full' });
  const doc = dom.window.document;
  const tripSys = doc.querySelectorAll('.jp-sys.jp-has-trip');
  assert.ok(tripSys.length > 0);
  for (let i = 0; i < tripSys.length; i++) {
    assert.ok(tripSys[i].className.indexOf('jp-has-trip-abv') >= 0);
  }
});
