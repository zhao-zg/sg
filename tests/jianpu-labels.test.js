'use strict';
/* 简谱渲染：左侧联号 / 副字标签与缩进（DOM 回归）
 * 运行：node --test tests/jianpu-labels.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'static', 'js', 'jianpu-renderer.js');
const DATA_DIR = path.join(ROOT, 'src', 'static', 'jianpu');

function renderSong(data, setup) {
  const dom = new JSDOM('<!doctype html><html><body><div id="host" style="width:420px"></div></body></html>',
    { runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window;
  if (setup) setup(win);
  win.eval(fs.readFileSync(RENDERER, 'utf8'));
  win.CXJianpu.render(win.document.getElementById('host'), data, { chordMode: 'full' });
  return win.document;
}

function loadSong(id) {
  const [letter, stem] = id.split('/');
  const bundle = JSON.parse(fs.readFileSync(path.join(DATA_DIR, letter + '.json'), 'utf8'));
  return bundle.songs[stem];
}

test('多联曲：联号不带点、副字移到左侧标签列（d024）', () => {
  const data = loadSong('d/024');
  const doc = renderSong(data);
  const labels = Array.from(doc.querySelectorAll('.jp-line-label')).map((e) => e.textContent);
  assert.deepEqual(labels, ['1', '', '', '', '副', '', '2', '', '', '', '副', '', '3', '', '', '', '副', '']);
  assert.ok(labels.every((t) => t.indexOf('.') < 0));
  assert.equal(doc.querySelectorAll('.jp-row').length, data.systems.length);
  assert.equal(doc.querySelectorAll('.jp-sys.jp-has-gutter').length, 3);
  // 歌词里不再出现「副」字
  const sylTexts = Array.from(doc.querySelectorAll('.jp-syl')).map((e) => e.textContent).join('');
  assert.equal(sylTexts.indexOf('副'), -1);
});

test('多联曲同一联的后续行也预留标签槽（d001 每联两行，第二行与首行谱面/歌词对齐）', () => {
  const data = loadSong('d/001');
  const doc = renderSong(data);
  const labels = Array.from(doc.querySelectorAll('.jp-line-label')).map((e) => e.textContent);
  assert.deepEqual(labels, ['1', '', '2', '', '3', '', '4', '', '5', '', '6', '']);
  // 同联首行显示联号，第二行无联号但同样预留缩进槽
  assert.equal(doc.querySelectorAll('.jp-sys.jp-has-gutter').length, data.systems.length);
});

test('旧数据 syls 内嵌「副」也剥离并显示为左侧标签', () => {
  const data = loadSong('d/024');
  const sys = data.systems[4];
  delete sys.chorus;
  sys.syls.unshift({ c: '副', i: 0 });
  const doc = renderSong(data);
  const labels = Array.from(doc.querySelectorAll('.jp-line-label')).map((e) => e.textContent);
  assert.equal(labels[4], '副');
  const sylTexts = Array.from(doc.querySelectorAll('.jp-syl')).map((e) => e.textContent).join('');
  assert.equal(sylTexts.indexOf('副'), -1);
});

test('正文全副军装不能切断主歌，也不能在歌词卡中变成副歌', () => {
  const song = loadSong('e/1115');
  const text = song.systems.flatMap(row => row.syls || []).map(y => y.c).join('');
  assert.match(text, /全副军装/);
  song.verseTexts = [{ verse: 1, text }];
  const doc = renderSong(song);
  assert.equal(Array.from(doc.querySelectorAll('.jp-syl'), el => el.textContent).join(''), text);
  assert.equal(doc.querySelectorAll('.jp-label-fu,.jp-vt-fu-label').length, 0);
  assert.equal(doc.querySelector('.jp-vt-text').textContent, text);
  assert.equal(doc.querySelector('.jp-vts-hd').getAttribute('aria-expanded'), 'false');
});

test('每联先唱副歌时保留两种标签，跳联菜单按各联主歌区分', () => {
  const song = loadSong('b/614');
  const doc = renderSong(song);
  assert.deepEqual(Array.from(doc.querySelectorAll('.jp-line-label > span'), el => el.textContent),
    ['副', '1', '副', '2', '副', '3']);
  const choices = doc.querySelector('.jp-verse-select').options;
  assert.equal(doc.querySelector('.jp-jump').firstChild.textContent, '3 联');
  assert.equal(doc.querySelector('.jp-verse-select').getAttribute('aria-label'), '共 3 联，跳转到指定联');
  song.verseTexts.forEach((v, i) => assert.ok(choices[i + 1].textContent.includes(v.text.slice(0, 6))));
});

test('应用选联面板展示主歌开头，键盘可定位、退出及再次选择', () => {
  const song = loadSong('b/614');
  const doc = renderSong(song, win => {
    win.CX = { openDialog(opts) {
      const mask = win.document.createElement('div');
      mask.innerHTML = opts.html;
      win.document.body.appendChild(mask);
      return { mask, close() { mask.remove(); opts.onClose(); } };
    } };
  });
  const jump = doc.querySelector('button.jp-jump');
  const key = value => doc.activeElement.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: value, bubbles: true }));
  jump.click();
  assert.equal(jump.getAttribute('aria-expanded'), 'true');
  const rows = doc.querySelectorAll('.jp-verse-option');
  assert.equal(rows.length, 3);
  song.verseTexts.forEach((v, i) => assert.ok(rows[i].textContent.includes(v.text.slice(0, 6))));
  key('End');
  assert.equal(doc.activeElement, rows[2]);
  key('Escape');
  assert.equal(doc.activeElement, jump);
  jump.click();
  doc.querySelector('.jp-verse-option').click();
  assert.equal(doc.querySelector('.jp-verse-sheet'), null);
  assert.equal(jump.getAttribute('aria-expanded'), 'false');
});

test('先有独立副歌的诗歌，跳到第一联不应跳到开场副歌', () => {
  const doc = renderSong(loadSong('b/317'));
  assert.equal(doc.querySelectorAll('.jp-label-fu').length, 4);
  assert.equal(doc.querySelectorAll('.jp-vt-fu-text').length, 3);
  assert.equal(doc.querySelectorAll('.jp-vt-fu-text > .jp-vt-fu-label + .jp-vt-text').length, 3, '副标与歌词同行');
  assert.match(doc.querySelector('.jp-verse-select').options[1].textContent, /恶人和狂傲人/);
  assert.equal(doc.querySelector('.jp-vts-hd').getAttribute('aria-expanded'), 'false');
});

test('多节歌词文本：联号无点，正文包在独立文本列（b018）', () => {
  const doc = renderSong(loadSong('b/018'));
  const nums = Array.from(doc.querySelectorAll('.jp-vts .jp-vt > b')).map((e) => e.textContent);
  assert.ok(nums.length > 0);
  assert.ok(nums.includes('1'));
  assert.ok(nums.includes('副'));
  assert.ok(nums.every((t) => t.slice(-1) !== '.'));
  assert.ok(doc.querySelectorAll('.jp-vt-text').length > 0);
});
