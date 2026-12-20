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
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, id + '.json'), 'utf8'));
}

test('蓝版 marks 的 i 是三连音中间音符：括号应覆盖 i-1..i+1（b/014）', () => {
  const data = loadSong('b/014');
  const spans = tripGroups(data.systems[2]);
  assert.deepEqual(spans, [[5, 7], [10, 12]]);
});

test('蓝版 marks 与白版 trip:1 同时存在时不重复、不错位（b/463）', () => {
  const data = loadSong('b/463');
  const spans = tripGroups(data.systems[0]);
  assert.deepEqual(spans, [[0, 2], [4, 6], [10, 12], [13, 15], [16, 18]]);
  // 连续 9 个 trip 音符 → 3 组，不应与 marks 叠加成更多括号
  assert.equal(spans.length, 5);
});

test('marks 与原谱括号一致时优先于白版 trip 检测偏移（b/865）', () => {
  const data = loadSong('b/865');
  const spans = tripGroups(data.systems[6]);
  // 白版 trip:1 标记为 4-6 与 12-14；原谱 marks 中心为 5、14 → 13-15
  assert.deepEqual(spans, [[4, 6], [13, 15]]);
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

test('中心索引越界的 marks 直接忽略（q/234）', () => {
  const data = loadSong('q/234');
  assert.deepEqual(tripGroups(data.systems[6]), []);
  assert.deepEqual(tripGroups(data.systems[9]), []);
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
