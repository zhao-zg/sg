'use strict';
/* 简谱整页居中与简版预加载回归测试
 *  - 内容不足一屏时渲染器给 .jp-score 加 jp-page-center 并用 padding-top 做垂直居中，
 *    谱面行水平居中；内容溢出时自动取消（窗口/容器尺寸变化时重新判定）。
 *  - song-app 打开歌曲/简版视图/版本切换面板时预热当前与相邻曲简谱数据，
 *    预取与正式渲染共享在飞 Promise（同曲不重复请求）。
 * 运行：node --test tests/jianpu-center-prefetch.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'static', 'js', 'jianpu-renderer.js');
const APP_SRC = path.join(ROOT, 'src', 'static', 'js', 'song-app.js');
const CSS_SRC = path.join(ROOT, 'src', 'static', 'css', 'style.css');
const DATA_DIR = path.join(ROOT, 'src', 'static', 'jianpu');
const BUNDLE_CACHE = {};
function loadSong(id) {
  const [letter, stem] = id.split('/');
  if (!BUNDLE_CACHE[letter]) BUNDLE_CACHE[letter] = JSON.parse(fs.readFileSync(path.join(DATA_DIR, letter + '.json'), 'utf8'));
  return BUNDLE_CACHE[letter].songs[stem];
}

test('短曲（内容不足一屏）：整页垂直居中 + 谱面行水平居中；内容变长后自动取消', () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>',
    { runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window;
  win.ResizeObserver = undefined; // 走 window resize 分支，便于测试触发布局重算
  const host = win.document.getElementById('host');
  let contentH = 260; // 模拟谱面内容高度（未含 padding-top 补偿）

  // jsdom 无布局：按视口 390x800 模拟容器与 .jp-score 尺寸
  const proto = win.HTMLElement.prototype;
  Object.defineProperty(proto, 'clientWidth', {
    configurable: true,
    get() {
      if (this.id === 'host' || (this.classList && this.classList.contains('jp-score'))) return 390;
      return 0;
    }
  });
  Object.defineProperty(proto, 'clientHeight', {
    configurable: true,
    get() { return this.id === 'host' ? 800 : 0; }
  });
  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get() {
      if (this.classList && this.classList.contains('jp-score')) {
        return contentH + (parseFloat(this.style.paddingTop) || 0) + (parseFloat(this.style.paddingBottom) || 0);
      }
      return 0;
    }
  });

  win.eval(fs.readFileSync(RENDERER, 'utf8'));
  const data = loadSong('e/014');
  const handle = win.CXJianpu.render(host, data, { chordMode: 'full' });
  assert.ok(handle);
  const root = host.querySelector('.jp-score');
  assert.match(root.className, /jp-page-center/);
  assert.equal(root.style.paddingTop, '270px'); // (800 - 260) / 2

  // 内容超过一屏：取消居中补偿与居中排版 class，保持顶部起排可滚动
  contentH = 900;
  win.dispatchEvent(new win.Event('resize'));
  assert.doesNotMatch(root.className, /jp-page-center/);
  assert.equal(root.style.paddingTop, '');
  handle.destroy();
});

test('居中排版样式：页面可垂直居中，但谱面行始终左对齐（小节折行参差）', () => {
  const css = fs.readFileSync(CSS_SRC, 'utf8');
  assert.match(css, /\.jp-score\.jp-page-center \.jp-line\{justify-content:flex-start\}/);
  // 收尾短行：标签槽 + 谱行作为整体居中（仅末系统且 JS 判定很窄时生效）
  assert.match(css, /\.jp-score \.jp-row\.jp-row-center\{justify-content:center\}/);
  assert.match(css, /\.jp-score \.jp-row\.jp-row-center \.jp-line\{flex:0 1 auto;justify-content:center\}/);
  // 谱行按小节折行 + 恒定字号（不再逐行写 font-size）；单小节超宽行横向可滑
  assert.match(css, /\.jp-line\{[^}]*flex-wrap:wrap/);
  assert.match(css, /\.jp-line\.jp-line-scroll\{[^}]*overflow-x:auto/);
});

test('收尾短行居中：仅整首曲末系统单视觉行且内容 ≤ 行宽一半时加 jp-row-center；变窄/长末行不居中', () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>',
    { runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window;
  win.ResizeObserver = undefined; // 走 window resize 分支
  const host = win.document.getElementById('host');
  const proto = win.HTMLElement.prototype;
  let lineW = 400;
  const CHILD_W = 20; // 模拟每个子项宽 20px（内容宽度 = 子项数 × 20）
  const hasCls = (el, c) => !!(el && el.classList && el.classList.contains(c));
  Object.defineProperty(proto, 'clientWidth', {
    configurable: true,
    get() {
      if (hasCls(this, 'jp-line')) return lineW;
      if (this.id === 'host' || hasCls(this, 'jp-score')) return 400;
      return 0;
    }
  });
  // jsdom 无布局：为 .jp-line 的直接子项提供顺序排开的矩形（单视觉行）
  proto.getBoundingClientRect = function () {
    const p = this.parentNode;
    if (!hasCls(p, 'jp-line')) return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
    let x = 0;
    for (let s = p.firstElementChild; s && s !== this; s = s.nextElementSibling) x += CHILD_W;
    return { left: x, right: x + CHILD_W, top: 0, bottom: 10, width: CHILD_W, height: 10 };
  };

  win.eval(fs.readFileSync(RENDERER, 'utf8'));
  const shortData = loadSong('e/1038');
  const h1 = win.CXJianpu.render(host, shortData, { chordMode: 'full' });
  const root = host.querySelector('.jp-score');
  const lines = Array.from(root.querySelectorAll('.jp-line'));
  assert.ok(lines.length >= 2);
  const lastLine = lines[lines.length - 1];
  const lastRow = lastLine.parentNode;
  assert.ok(lastLine.children.length * CHILD_W <= 400 * 0.5, 'e/1038 末系统应为短行');
  assert.ok(lastRow.classList.contains('jp-row-center'), '末系统短行应整体居中');
  for (let i = 0; i < lines.length - 1; i++) {
    assert.ok(!lines[i].parentNode.classList.contains('jp-row-center'), '非末系统谱行保持左对齐');
  }
  assert.ok(lastLine.children.length >= 1);
  // 行宽变窄后内容不再算短：居中自动取消
  lineW = CHILD_W * 1.5;
  win.dispatchEvent(new win.Event('resize'));
  assert.ok(!lastRow.classList.contains('jp-row-center'), '变窄后不再符合短行条件应取消居中');
  h1.destroy();

  // 末系统本身很长：从不居中（d/608 末系统含多个小节）
  lineW = 400;
  const longData = loadSong('d/608');
  const h2 = win.CXJianpu.render(host, longData, { chordMode: 'full' });
  const longLine = Array.from(host.querySelectorAll('.jp-line')).pop();
  assert.ok(longLine.children.length * CHILD_W > 400 * 0.5, 'd/608 末系统应超过行宽一半');
  assert.equal(host.querySelectorAll('.jp-row-center').length, 0, '长末行不应居中');
  h2.destroy();
});

test('简版切换有淡入淡出动画，简谱视图三槽轮播支持横向滑动', () => {
  const src = fs.readFileSync(APP_SRC, 'utf8');
  assert.match(src, /function setupJpSwipe\(el\)/);
  assert.match(src, /function _jpCommit\(delta\)/);
  assert.match(src, /function _jpRotateSlots\(delta, newIdx\)/);
  assert.match(src, /_jpSetTrackX\(/);
  assert.match(src, /sg-jp-hidden/);
  const html = fs.readFileSync(path.join(ROOT, 'src', 'static', 'index.html'), 'utf8');
  assert.match(html, /\.jp-track\{/);
  assert.match(html, /\.jp-slot\{/);
  assert.match(html, /\.jp-score\.jp-anim-in\{animation:jpFadeIn/);
  assert.match(html, /@keyframes jpFadeIn/);
});

test('简版数据预加载：预取与正式渲染共享在飞 Promise，并覆盖当前/相邻曲', () => {
  const src = fs.readFileSync(APP_SRC, 'utf8');
  assert.match(src, /function _fetchJpData\(url\)/);
  assert.match(src, /if \(_jpInFlight\[url\]\) return _jpInFlight\[url\]/);
  assert.match(src, /function _prefetchJpSong\(song\)/);
  assert.match(src, /function _scheduleJpPrefetch\(\)/);
  // PDF 视图重建时预热当前与左右相邻曲
  assert.match(src, /_teardownJianpuDom\(\); \/\/ 回 PDF：销毁简谱句柄\/隐藏容器\/恢复轨道\s*\n\s*_scheduleJpPrefetch\(\);/);
  // 简版挂载后预热相邻曲，下一首切换无需等加载
  assert.match(src, /_scheduleJpPrefetch\(\); \/\/ 预热当前\/相邻曲，下一首切换无需等加载/);
  // 打开版本切换面板即预热本曲（点选「简版」数据已就绪）
  assert.match(src, /_prefetchJpSong\(song\); \/\/ 打开切换面板即预热本曲简谱/);
  // 索引异步就绪后补一次预热（防定时器早于索引加载空跑）
  assert.match(src, /_reapplyVersionAfterJpIndex\(\);[\s\S]{0,200}_scheduleJpPrefetch\(\);/);
});
