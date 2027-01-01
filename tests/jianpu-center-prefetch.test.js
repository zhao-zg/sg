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

test('居中排版样式：谱行只以正文内容居中，序号/副标签留在行首并用对称留白抵消占位', () => {
  const css = fs.readFileSync(CSS_SRC, 'utf8');
  assert.match(css, /\.jp-line\{[^}]*justify-content:flex-start/);
  // 居中：谱行内容 + 谱行整体居中（标签留在行首，右侧补等宽留白，正文轴心不被标签挤偏）
  assert.match(css, /\.jp-row-center\{justify-content:center\}/);
  assert.match(css, /\.jp-row-center \.jp-line\{flex:0 1 auto;justify-content:center\}/);
  assert.match(css, /\.jp-sys\.jp-has-gutter \.jp-line-label\{width:var\(--jp-gutter\)\}/);
  assert.match(css, /\.jp-sys\.jp-has-gutter \.jp-row\{padding-right:var\(--jp-gutter\)\}/);
  // 谱行固定原谱整行，不折行、不横滑。
  assert.match(css, /\.jp-line\{[^}]*flex-wrap:nowrap/);
  assert.doesNotMatch(css, /jp-line-scroll|jp-scroll-hint/);
});

test('固定宽度内容仍可完整居中，屏幕变宽后解除缩放', () => {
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
      if (this.id === 'host' || hasCls(this, 'jp-score')) return lineW;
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
  // 默认原谱整行：每个系统独占一行，未超宽的行（标签槽 + 谱行）全部整体居中
  const h1 = win.CXJianpu.render(host, shortData, { chordMode: 'full' });
  const root = host.querySelector('.jp-score');
  const lines = Array.from(root.querySelectorAll('.jp-line'));
  assert.ok(lines.length >= 2);
  lines.forEach((ln, i) => {
    const contentW = ln.children.length * CHILD_W;
    assert.ok(contentW <= lineW, `e/1038 第 ${i + 1} 行应未超宽`);
    assert.ok(ln.parentNode.classList.contains('jp-row-center'), `原谱整行第 ${i + 1} 行应整体居中`);
  });
  // 固定像素内容不随字号缩小，验证最后的横向适配。
  lineW = CHILD_W * 1.5;
  win.dispatchEvent(new win.Event('resize'));
  lines.forEach((ln, i) => {
    const natural = ln.children.length * CHILD_W;
    assert.ok(ln.parentNode.classList.contains('jp-row-center'));
    const scale = ln.style.transform.match(/scaleX\(([\d.]+)\)/);
    assert.ok(natural * (scale ? Number(scale[1]) : 1) <= lineW + 0.5, `第 ${i + 1} 行应完整显示`);
  });
  assert.ok(lines.some(ln => ln.style.transform.includes('scaleX')));
  h1.refresh();
  assert.equal(root.querySelector('.jp-scroll-hint, .jp-line-scroll, .jp-line[tabindex]'), null);
  lineW = 400;
  win.dispatchEvent(new win.Event('resize'));
  assert.ok(lines.every(ln => !ln.style.transform && !ln.parentNode.style.getPropertyValue('--jp-row-unit')));
  assert.equal(root.querySelector('.jp-scroll-hint, .jp-line-scroll, .jp-line[tabindex]'), null);
  h1.destroy();
});

test('亚像素测宽：大字档仅超长行继续缩小，短尾句保留全曲字号', () => {
  const dom = new JSDOM('<div id="host"></div>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, host = win.document.getElementById('host');
  win.eval(fs.readFileSync(RENDERER, 'utf8'));
  // 每行恰有一个小节，模拟收紧后每个音符占 1em，正常间距为 1.2em。
  let available = 300.25;
  win.HTMLElement.prototype.getBoundingClientRect = function () {
    let width = available;
    if (this.classList.contains('jp-m')) {
      const root = this.closest('.jp-score');
      const fs = parseFloat(this.closest('.jp-row').style.getPropertyValue('--jp-row-unit') || root.style.getPropertyValue('--jp-unit') || root.style.fontSize) || 18;
      width = this.children.length * fs * (this.parentNode.style.getPropertyValue('--jp-k') ? 1 : 1.2);
    }
    return { left: 0, top: 0, right: width, bottom: 0, width, height: 0 };
  };
  // scrollWidth 即使向上取整，也不应把装得下的行变成横滑行。
  Object.defineProperty(win.HTMLElement.prototype, 'scrollWidth', { get: () => Math.ceil(available) });
  const systems = [20, 19, 3].map(n => ({ notes: Array.from({ length: n }, () => ({ n: 1, d: 1 })) }));
  const h = win.CXJianpu.render(host, { systems });
  const rows = Array.from(h.el.querySelectorAll('.jp-line'));
  assert.equal(parseFloat(h.el.style.getPropertyValue('--jp-unit')), available / 20);
  assert.ok(rows.every(r => r.parentNode.classList.contains('jp-row-center')));
  assert.ok(parseFloat(rows[2].style.width) < available / 2, '尾句不拉满');
  h.el.style.fontSize = '20px';
  h.refresh();
  assert.equal(h.el.style.getPropertyValue('--jp-unit'), '16px');
  assert.deepEqual(rows.map(r => r.parentNode.style.getPropertyValue('--jp-row-unit')), [available / 20 + 'px', available / 19 + 'px', '']);
  assert.ok(rows.every(r => !r.style.transform));
  available = 540;
  h.refresh();
  assert.equal(h.el.style.getPropertyValue('--jp-unit'), '');
  assert.equal(h.el.querySelector('.jp-line-scroll, .jp-scroll-hint'), null);
  assert.ok(rows.every(r => !r.style.getPropertyValue('--jp-k')));
  h.destroy();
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

async function openSongApp(t, failFirst) {
  const { window: win } = new JSDOM('<!doctype html><main id="app"></main><div id="sgPlayerBar"></div>', {
    runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://sg.test/'
  });
  t.after(() => win.close());
  const stems = ['016', '017', '018'];
  const songs = stems.map(stem => ({ no: Number(stem), title: stem, path: `../resource/唱诗人/${stem}.pdf` }));
  const cat = { name: '唱诗人', songs };
  win.localStorage.setItem('sg_version_pref', 'jianpu');
  win.localStorage.setItem('sg_last_song', JSON.stringify({ ...songs[1], catName: cat.name }));
  win.localStorage.setItem('cx_auto_check_update', '0');
  let pdfChecks = 0, bookFetches = 0;
  win.SongResources = {
    resolveSongData: async () => cat,
    resolvePdf: async () => { pdfChecks++; return null; }
  };
  const ok = data => ({ ok: true, json: async () => data });
  win.fetch = async url => {
    if (url === 'songs/index.json') return ok({ categories: [{ name: cat.name }] });
    if (url === './jianpu/index.json') return ok({ books: { c: { all: stems } } });
    if (url === './jianpu/c.json') {
      if (++bookFetches === 1 && failFirst) return { ok: false, status: 503 };
      return ok({ songs: Object.fromEntries(stems.map(stem => [stem, loadSong('c/' + stem)])) });
    }
    throw Error('不应请求：' + url);
  };
  win.eval(fs.readFileSync(RENDERER, 'utf8'));
  win.eval(fs.readFileSync(APP_SRC, 'utf8'));
  await new Promise(resolve => setImmediate(resolve));
  const doc = win.document;
  const center = doc.querySelector('.jp-slot[data-slot="center"]');
  return { win, doc, center, get pdfChecks() { return pdfChecks; }, get bookFetches() { return bookFetches; } };
}

test('无 PDF 冷启动恢复简谱，整书下载失败后一次重试恢复本曲和相邻曲', async t => {
  const app = await openSongApp(t, true);
  const { win, doc, center } = app;
  assert.equal(app.pdfChecks, 0);
  assert.equal(app.bookFetches, 1);
  assert.equal(doc.querySelectorAll('.jp-load-error').length, 3);
  center.querySelector('.jp-retry').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.bookFetches, 2);
  assert.equal(doc.querySelectorAll('.jp-slot .jp-score').length, 3);
  assert.equal(doc.querySelectorAll('.jp-slot[inert]').length, 2);
  assert.equal(center.querySelectorAll('[data-verse]').length, 6);
  assert.equal(doc.querySelector('.jp-load-error, .jp-skel'), null);
  center.scrollTop = 500;
  center.dispatchEvent(new win.Event('scroll'));
  assert.ok(doc.querySelector('#sgViewerBar #sgJpTopBtn.show'), '回顶在工具栏，不遮住谱行');
  win.dispatchEvent(new win.Event('pageshow'));
  assert.equal(center.scrollTop, 500);
});

test('简谱显示：连续换字号、行距和和弦后保留展开的歌词和正在读的谱行', async t => {
  const { win, doc, center } = await openSongApp(t, false);
  win.CX = { openDialog({ html }) {
    const mask = doc.createElement('div');
    mask.innerHTML = html;
    doc.body.appendChild(mask);
    return { mask, close: () => mask.remove() };
  } };
  // 用不同的谱行高度模拟重排，不能直接恢复原像素位置。
  const rect = win.HTMLElement.prototype.getBoundingClientRect;
  win.HTMLElement.prototype.getBoundingClientRect = function () {
    if (!this.classList.contains('jp-row')) return rect.call(this);
    const i = Array.from(center.querySelectorAll('.jp-row')).indexOf(this);
    const h = (doc.documentElement.dataset.jpDensity === 'compact' ? 80 : 100) +
      (doc.documentElement.style.getPropertyValue('--jp-base-fs') === '20px' ? 10 : 0) -
      (center.querySelector('.jp-ch') ? 0 : 20);
    const top = i * h - center.scrollTop;
    return { top, bottom: top + h };
  };
  const oldScore = center.querySelector('.jp-score');
  center.querySelector('.jp-vts-hd').click();
  center.querySelector('.jp-chord-note').click();
  center.scrollTop = 512;
  for (const sel of ['[data-jp-density="compact"]', '[data-jp-font="20"]', '[data-chord-mode="off"]', '[data-chord-src-pref="gen"]']) {
    const button = doc.querySelector('.jp-settings-sheet ' + sel);
    button.click();
    assert.equal(button.getAttribute('aria-pressed'), 'true', sel);
    assert.equal(doc.querySelector('.sg-fp-toast'), null, '设置反馈不遮住按钮');
    assert.equal(center.querySelector('.jp-vts.open .jp-vts-hd').getAttribute('aria-expanded'), 'true');
    assert.equal(center.querySelectorAll('.jp-row')[5].getBoundingClientRect().top, -12, sel);
    if (sel.startsWith('[data-jp-')) assert.equal(center.querySelector('.jp-score'), oldScore, '改版式不重建谱面');
  }
  assert.equal(center.querySelector('.jp-ch'), null);
  assert.equal(center.querySelector('.jp-score').dataset.chordSrc, 'gen');
});
