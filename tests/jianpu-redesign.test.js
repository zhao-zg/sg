'use strict';
/* 简谱视图改版回归（谱纸·校样）：页头结构 / 和弦档位胶囊 / 段落标记 / 歌词卡 / 整行布局
 * 运行：node --test tests/jianpu-redesign.test.js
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
const HTML_SRC = path.join(ROOT, 'src', 'static', 'index.html');
const DATA_DIR = path.join(ROOT, 'src', 'static', 'jianpu');

function renderSong(data, opts) {
  const dom = new JSDOM('<!doctype html><html><body><div id="host" style="width:420px"></div></body></html>',
    { runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window;
  win.eval(fs.readFileSync(RENDERER, 'utf8'));
  const handle = win.CXJianpu.render(win.document.getElementById('host'), data, Object.assign({ chordMode: 'full' }, opts || {}));
  return { doc: win.document, handle };
}

function loadSong(id) {
  const [letter, stem] = id.split('/');
  const bundle = JSON.parse(fs.readFileSync(path.join(DATA_DIR, letter + '.json'), 'utf8'));
  return bundle.songs[stem];
}

test('页头：调名/拍号拆成独立分段 + 圆点分隔；和弦档位胶囊始终显示且为按钮', () => {
  const data = loadSong('q/040');
  const { doc } = renderSong(data);
  const parts = Array.from(doc.querySelectorAll('.jp-head .jp-head-part')).map((e) => e.textContent);
  assert.deepEqual(parts, ['D大调', '2/4']);
  assert.equal(doc.querySelectorAll('.jp-head .jp-meter .jp-head-sep').length, 1);
  assert.equal(doc.querySelector('.jp-head .jp-meter').textContent, 'D大调2/4');
  const chip = doc.querySelector('.jp-chord-note');
  assert.ok(chip, '有和弦的曲目应始终显示和弦档位胶囊');
  assert.equal(chip.tagName, 'BUTTON');
  assert.equal(chip.textContent, '原谱和弦');
  assert.equal(chip.getAttribute('data-jp-chord-chip'), '1');
});

test('和弦档位胶囊文案随档位变化；无原谱曲目自动显示生成和弦胶囊', () => {
  const data = loadSong('q/040');
  assert.equal(renderSong(data, { chordMode: 'easy' }).doc.querySelector('.jp-chord-note').textContent, '简化和弦');
  assert.equal(renderSong(data, { chordMode: 'off' }).doc.querySelector('.jp-chord-note').textContent, '已隐藏和弦');
  const capo = renderSong(data, { chordMode: 'capo' }).doc.querySelector('.jp-chord-note');
  assert.match(capo.textContent, /^变调夹\d+品 · [CG]调指法$/);
  // biye/059 原谱无和弦（未匹配到带和弦同曲）→ auto 走脚本生成和弦保底，胶囊显示「生成和弦」
  const gen = renderSong(loadSong('biye/059'));
  const genChip = gen.doc.querySelector('.jp-chord-note');
  assert.ok(genChip, '无原谱和弦曲目应显示生成和弦胶囊');
  assert.equal(genChip.textContent, '生成和弦');
  assert.equal(gen.doc.querySelector('.jp-score').getAttribute('data-chord-src'), 'gen');
  assert.equal(renderSong(loadSong('biye/059'), { chordMode: 'off' }).doc.querySelector('.jp-chord-note').textContent, '已隐藏和弦');
  assert.ok(gen.doc.querySelectorAll('.jp-head-part').length >= 1);
});

test('简单指法手动覆盖渲染：capoShape 生效并带「手动」标识；默认仍自动', () => {
  const d005 = loadSong('d/005'); // G 调
  assert.equal(renderSong(d005, { chordMode: 'capo' }).doc.querySelector('.jp-chord-note').textContent, '简单指法 · 无需变调夹');
  const man = renderSong(d005, { chordMode: 'capo', capoShape: 'C' });
  assert.equal(man.doc.querySelector('.jp-chord-note').textContent, '手动 · 变调夹7品 · C调指法');
  const chords = Array.from(man.doc.querySelectorAll('.jp-ch')).map((e) => e.textContent);
  assert.ok(chords.includes('C') && chords.includes('F') && chords.includes('Dm'), '应按 C 调指法转换: ' + chords.slice(0, 10).join(','));
  assert.ok(!chords.includes('D7') && !chords.includes('Em'), '不应保留 G 调指法原和弦: ' + chords.slice(0, 10).join(','));
  // 超 7 品的手动指法（bE 调用 G 指法需 8 品）被渲染器忽略，回退自动
  const ignored = renderSong(loadSong('d/140'), { chordMode: 'capo', capoShape: 'G' });
  assert.equal(ignored.doc.querySelector('.jp-chord-note').textContent, '变调夹3品 · C调指法');
  // 生成和弦来源同样支持手动覆盖
  const genMan = renderSong(loadSong('d/314'), { chordMode: 'capo', chordSource: 'gen', capoShape: 'C' });
  assert.equal(genMan.doc.querySelector('.jp-chord-note').textContent, '生成·手动 · 变调夹3品 · C调指法');
  // 小调（b/135 B 小调，白版已是 C 指法 capo2）：手动 C 保持原和弦，不二次转调；自动仍回退简化和弦
  const b135 = renderSong(loadSong('b/135'), { chordMode: 'capo', capoShape: 'C' });
  assert.equal(b135.doc.querySelector('.jp-chord-note').textContent, '手动 · 变调夹2品 · C调指法');
  const b135Chords = Array.from(b135.doc.querySelectorAll('.jp-ch')).map((e) => e.textContent);
  assert.ok(b135Chords.includes('Am') && b135Chords.includes('Dm'), '预转 C 指法小调不应二次转调: ' + b135Chords.slice(0, 10).join(','));
  assert.ok(!b135Chords.includes('Gm'), '不应被二次转调成 Gm: ' + b135Chords.slice(0, 10).join(','));
  assert.equal(renderSong(loadSong('b/135'), { chordMode: 'capo' }).doc.querySelector('.jp-chord-note').textContent, '简化和弦');
});

test('简单指法按曲覆盖：song-app 接入存储、面板指法设置与渲染传参', () => {
  const app = fs.readFileSync(APP_SRC, 'utf8');
  assert.match(app, /_CAPO_OVR_KEY = 'sg_jp_capo_overrides'/);
  assert.match(app, /function _jpCapoOverrideOfUrl\(/);
  assert.match(app, /function _saveCapoOverrideOfUrl\(/);
  assert.match(app, /function _jpCapoOptionsNow\(/);
  assert.match(app, /function _jpCapoNoteText\(/);
  assert.match(app, /function _jpCapoBoxHtml\(/);
  assert.match(app, /function _syncCapoBox\(/);
  assert.match(app, /function _chooseCapoShape\(/);
  assert.match(app, /data-jp-capo="' \+ sh \+ '"/);
  assert.match(app, /id="sgJpCapoBox"/);
  assert.match(app, /id="sgJpCapoSeg"/);
  assert.match(app, /id="sgJpCapoNote"/);
  assert.match(app, /capoShape: _jpCapoOverrideOfUrl\(url\)/);
  assert.match(app, /if \(data !== undefined\) return mount\(data\)/, '缓存命中使用统一的按曲设置');
  assert.match(app, /_fetchJpData\(url\)\.then\(mount,/, '异步加载使用相同的挂载逻辑');
  assert.match(app, /_syncCapoBox\(dlg\.mask\)/);
  // 全局默认仍自动：默认偏好 sg_chord_mode 仍为 full，按曲覆盖表默认为空
  assert.match(app, /var _chordMode = 'full'/);
  assert.match(app, /var _capoOverrides = \{\}/);
});

test('段落：联/副起首段落标 jp-stanza；含和弦段落标 jp-has-chord 并留和弦带', () => {
  const { doc } = renderSong(loadSong('d/024'));
  const stanzas = Array.from(doc.querySelectorAll('.jp-sys.jp-stanza'));
  assert.ok(stanzas.length >= 3, '多联曲应有多个段落首行');
  for (const st of stanzas) {
    const lab = st.querySelector('.jp-line-label');
    assert.ok(lab && lab.textContent.trim().length > 0, 'jp-stanza 必须对应带可见标签的段落首行');
  }
  for (const sys of doc.querySelectorAll('.jp-sys')) {
    const hasChordEl = !!sys.querySelector('.jp-ch');
    const hasCls = sys.classList.contains('jp-has-chord');
    assert.equal(hasCls, hasChordEl, 'jp-has-chord 应与实际渲染的和弦一致');
  }
  // 副字标签独立成药丸 span（文本仍是「副」）
  const fu = doc.querySelector('.jp-line-label .jp-label-fu');
  assert.ok(fu);
  assert.equal(fu.textContent, '副');
});

test('多节歌词卡：折叠头 + 正文；内嵌歌词默认折叠，可点击展开；无内嵌歌词默认展开', () => {
  const b018 = renderSong(loadSong('b/018')).doc;
  const vts = b018.querySelector('.jp-vts');
  assert.ok(vts);
  assert.equal(vts.classList.contains('open'), false, '有内嵌歌词的曲目默认折叠');
  assert.ok(b018.querySelector('.jp-vts-hd'));
  assert.ok(b018.querySelector('.jp-vts-body .jp-vt'));
  const hd = b018.querySelector('.jp-vts-hd');
  assert.equal(hd.getAttribute('aria-expanded'), 'false');
  hd.click();
  assert.equal(vts.classList.contains('open'), true);
  assert.equal(hd.getAttribute('aria-expanded'), 'true');
  hd.click();
  assert.equal(vts.classList.contains('open'), false);

  // 模拟升级时仍从离线缓存读到的旧包，真实新包下文另验。
  const legacy = loadSong('xuanji/7_06');
  legacy.systems = legacy.systems.slice(0, 3).map(row => ({ ...row, syls: [] }));
  const x706 = renderSong(legacy).doc;
  const vts2 = x706.querySelector('.jp-vts');
  assert.ok(vts2 && vts2.classList.contains('open'));
  assert.equal(vts2.querySelector('.jp-vts-hd').getAttribute('aria-expanded'), 'true');
  assert.equal(vts2.querySelector('.jp-vts-cnt').textContent, '7 节');
});

test('旧式白版：七联均逐字落谱，可跳联，不再只有页尾歌词卡', () => {
  const song = loadSong('xuanji/7_06');
  const { doc } = renderSong(song);
  const lines = [...doc.querySelectorAll('.jp-row')];
  assert.equal(lines.length, 21);
  assert.equal(doc.querySelectorAll('.jp-verse-select option').length, 8);
  assert.equal(doc.querySelector('.jp-vts-hd').getAttribute('aria-expanded'), 'false');
  doc.querySelector('.jp-lyrics-jump').click();
  assert.equal(doc.querySelector('.jp-vts-hd').getAttribute('aria-expanded'), 'true');
  song.verseTexts.forEach((card, i) => {
    const text = lines.slice(i * 3, i * 3 + 3).map(line =>
      Array.from(line.querySelectorAll('.jp-syl'), s => s.textContent).join('')).join('');
    assert.equal(text, card.text);
  });
});

test('长谱即使只有两联也能直达第二联，短谱不额外占用页头', () => {
  const song = loadSong('b/864');
  assert.equal(renderSong(song).doc.querySelectorAll('.jp-verse-select option').length, 3);
  song.systems = [song.systems[0], song.systems.at(-1)];
  delete song.verseTexts;
  const { doc } = renderSong(song);
  assert.equal(doc.querySelector('.jp-verse-select'), null);
  assert.equal(doc.querySelector('.jp-lyrics-jump'), null);
});

test('按唱序回到前一联时标「回」，不增加联数或重复跳转项', () => {
  for (const [key, count, index] of [['b/833', 2, 9], ['c/120', 4, 10], ['tehui/053', 4, 10]]) {
    const { doc } = renderSong(loadSong(key));
    const values = Array.from({ length: count }, (_, i) => String(i + 1));
    assert.deepEqual(Array.from(doc.querySelectorAll('[data-verse]'), el => el.dataset.verse), values, key);
    assert.deepEqual(Array.from(doc.querySelectorAll('.jp-verse-select option'), el => el.value).slice(1), values, key);
    assert.equal(doc.querySelectorAll('.jp-line-label')[index].textContent, '回', key);
  }
});

test('双声部反复房保留各自应答词，切换和弦不重复给下声部配和弦', () => {
  for (const chordSource of ['print', 'gen']) {
    const { doc } = renderSong(loadSong('e/012'), { chordSource });
    const lines = [...doc.querySelectorAll('.jp-line')];
    assert.equal(doc.querySelectorAll('.jp-line.jp-paired').length, 8);
    assert.equal(doc.querySelectorAll('.jp-low-voice .jp-ch').length, 0);
    assert.deepEqual([4, 5, 8, 9].map(i => [...lines[i].querySelectorAll('.jp-syl')].map(s => s.textContent).join('')),
      ['手创造这宇宙', '大能主的手创造这宇宙', '手照顾这世界', '大能主的手照顾这世界']);
    const echo = renderSong(loadSong('e/008'), { chordSource }).doc;
    assert.equal([...echo.querySelectorAll('.jp-part .jp-syl')].map(el => el.textContent).join(''), '啊又');
  }
});

test('儿童 008：行尾两个主音下的六音应答不能把末字「又」推出谱纸', () => {
  const song = loadSong('e/008');
  const { doc, handle } = renderSong({ systems: song.systems.slice(1, 3) });
  const [main, echo] = doc.querySelectorAll('.jp-line');
  const box = (left, width) => () => ({ left, width, right: left + width });
  handle.el.getBoundingClientRect = box(0, 320);
  for (const [line, contentWidth] of [[main, 308], [echo, 90]]) {
    line.getBoundingClientRect = box(6, 308);
    line.firstElementChild.getBoundingClientRect = box(6, 2);
    line.lastElementChild.getBoundingClientRect = box(6 + contentWidth - 2, 2);
  }
  const notes = main.querySelectorAll('.jp-n');
  notes[15].getBoundingClientRect = box(264, 30);
  notes[16].getBoundingClientRect = box(294, 17);
  handle.refresh();
  assert.equal(echo.style.width, '90px');
  assert.equal(echo.style.transform, 'translateX(109px)');
  assert.equal(echo.querySelector('.jp-n:last-child .jp-syl').textContent, '又');
  handle.destroy();
});

test('原页行首漏印音符：独立占位，保留完整经节，不把整行词错推一位', () => {
  const song = loadSong('xuanji/2_12');
  const { doc } = renderSong(song);
  assert.match(doc.querySelector('.jp-meter').textContent, /问号表示原谱缺音/);
  assert.equal(doc.querySelectorAll('.jp-num[aria-label="原谱缺音"]').length, 4);
  assert.equal(Array.from(doc.querySelectorAll('.jp-syl'), x => x.textContent).join(''), song.verseTexts[0].text);
  const first = [...doc.querySelectorAll('.jp-row')[0].querySelectorAll('.jp-n')];
  assert.equal(first[0].querySelector('.jp-syl').textContent, '大');
  assert.equal(first[1].querySelector('.jp-num').textContent, '4');
  assert.equal(first[1].querySelector('.jp-syl'), null);
  assert.equal(first[2].querySelector('.jp-syl').textContent, '哉');
});

test('唱诗人 017：印刷节词漏了第二联，须排出六联完整谱面，歌词卡副歌只展示一次', () => {
  const { doc } = renderSong(loadSong('c/017'), { getTopInset: () => 53 });
  assert.deepEqual(Array.from(doc.querySelectorAll('.jp-sys[data-verse]'), n => n.dataset.verse), ['1', '2', '3', '4', '5', '6']);
  assert.equal(doc.querySelectorAll('.jp-row').length, 30);
  assert.equal(doc.querySelectorAll('.jp-label-fu').length, 6);
  assert.equal(doc.querySelector('.jp-vts-hd').getAttribute('aria-expanded'), 'false');
  const select = doc.querySelector('.jp-verse-select');
  assert.equal(select.options.length, 7);
  assert.match(select.options[2].textContent, /凡事学习/);
  assert.match(select.options[6].textContent, /叹息声音/);
  const host = doc.getElementById('host');
  host.getBoundingClientRect = () => ({ top: 50 });
  doc.querySelector('[data-verse="6"]').getBoundingClientRect = () => ({ top: 1500 });
  select.value = '6';
  select.dispatchEvent(new doc.defaultView.Event('change'));
  assert.equal(host.scrollTop, 1373, '预留悬浮标题栏，不能盖住跳转后第一行的和弦');
  assert.equal(select.selectedIndex, 0, '跳联后可再次选择相同联');
  const texts = Array.from(doc.querySelectorAll('.jp-vts .jp-vt-text')).map((e) => e.textContent.trim());
  assert.equal(texts.length, 7);
  for (const t of texts) {
    assert.notEqual(t, '大调');
    assert.ok(!/^[（(）)]+$/.test(t), '括号噪声不应渲染: ' + t);
  }
  const stanzas = doc.querySelectorAll('.jp-vts .jp-vt:not(.jp-vt-fu-label):not(.jp-vt-fu-text)');
  assert.equal(stanzas.length, 6);
  assert.equal(doc.querySelectorAll('.jp-vt-fu-label').length, 1, '同一段副歌只展示一次');
  assert.ok(doc.querySelector('.jp-vt-fu-text'));
});

test('旧包只有一联内嵌时其余歌词不能藏起来，点击页头可重新展开并直达歌词', () => {
  const song = loadSong('b/129');
  song.systems = song.systems.filter(row => row.verse === 1);
  const { doc } = renderSong(song);
  assert.ok(!doc.querySelector('.jp-verse-select'));
  const hd = doc.querySelector('.jp-vts-hd');
  assert.equal(hd.getAttribute('aria-expanded'), 'true');
  assert.ok(doc.querySelector('.jp-vts.open').textContent.includes(song.verseTexts[1].text));
  hd.click();
  assert.equal(hd.getAttribute('aria-expanded'), 'false');
  doc.querySelector('.jp-vts').getBoundingClientRect = () => ({ top: 424 });
  doc.querySelector('.jp-lyrics-jump').click();
  assert.equal(hd.getAttribute('aria-expanded'), 'true');
  assert.equal(doc.getElementById('host').scrollTop, 400);
});

test('末联只有部分歌词或缺少变词副歌时，也应自动展开全文', () => {
  const song = loadSong('b/129');
  song.systems.at(-1).syls.pop();
  assert.ok(renderSong(song).doc.querySelector('.jp-vts.open'));
  const c = loadSong('c/017');
  c.choruses.push('末联另唱');
  c.verseTexts.at(-1).chorus = 1;
  const { doc } = renderSong(c);
  assert.equal(doc.querySelectorAll('.jp-vts.open .jp-vt-fu-text').length, 2);
  assert.ok(doc.querySelector('.jp-vts-body').textContent.includes('末联另唱'));
});

test('歌词噪声防御：渲染器跳过旧数据里的调号/括号/空行条目', () => {
  const data = loadSong('b/018');
  data.verseTexts = [
    { verse: 1, text: '大调' },
    { verse: 1, text: '（' },
    { verse: 1, text: '' },
    { verse: 1, text: '第一行歌词' },
    { verse: 1, text: '）' }
  ];
  data.choruses = [];
  const { doc } = renderSong(data);
  const texts = Array.from(doc.querySelectorAll('.jp-vts .jp-vt-text')).map((e) => e.textContent.trim());
  assert.deepEqual(texts, ['第一行歌词']);
});

test('原谱整行布局契约：超长行自适应，不横滑', () => {
  const src = fs.readFileSync(RENDERER, 'utf8');
  assert.doesNotMatch(src, /\.style\.fontSize\s*=\s*[0-9a-zA-Z_]+/, '不得再逐行写 font-size 数值');
  assert.doesNotMatch(src, /lineRowsInfo|寡行兜底|jp-layout-wrap/, '自动折行相关代码应已移除');
  assert.doesNotMatch(src, /jp-line-scroll|jp-scroll-hint/);
  assert.match(src, /var MIN_LINE_FS = 9\.5/, '原谱整行应有最小字号下限，避免把密集谱压到不可读');
  const css = fs.readFileSync(CSS_SRC, 'utf8');
  assert.match(css, /\.jp-sys\{[^}]*font-size:var\(--jp-unit,1em\)/, '每一段都从根继承全曲字号');
  assert.match(css, /\.jp-line-label:not\(:empty\)\{[^}]*--jp-top[^}]*--jp-body[^}]*--jp-word-gap/, '标签和歌词共用批注带、谱身和间距');
  assert.match(css, /--jp-gutter:\d+px/, '调大字号不能同时扩大两侧留白');
  assert.match(css, /--jp-chord:#4a55bb/);
  assert.match(css, /--jp-chord:#8a5a1f/);
  assert.match(css, /--jp-chord:#e2b46f/);
  assert.match(css, /--jp-lyric:#4b5563/);
  assert.match(css, /--jp-lyric:#62574d/);
  assert.match(css, /--jp-lyric:#b8bfcc/);
  assert.match(css, /\[data-jp-density="compact"\] \.jp-score\{[^}]*--jp-gap:[^}]*--jp-word-gap:/);
  assert.match(css, /\.jp-line\{[^}]*flex-wrap:nowrap/);
  assert.match(css, /\.jp-ch\{font-size:\.72em;font-weight:650;color:var\(--jp-chord\)/);
  assert.match(css, /\.jp-syl\{[^}]*margin-top:var\(--jp-word-gap\)/);
  assert.match(css, /\.jp-vts\.open \.jp-vts-body\{display:block\}/);
});

test('谱行排列固定为原谱整行，不再提供自动折行设置', () => {
  const def = renderSong(loadSong('q/040'));
  assert.ok(def.handle.el.classList.contains('jp-layout-original'), '应始终为原谱整行');
  assert.ok(!def.handle.el.classList.contains('jp-layout-wrap'));
  const forced = renderSong(loadSong('q/040'), { layout: 'wrap' });
  assert.ok(forced.handle.el.classList.contains('jp-layout-original'), 'renderer 不再接受自动折行');
  const app = fs.readFileSync(APP_SRC, 'utf8');
  assert.doesNotMatch(app, /_jpLayout|_JP_LAYOUT|_setJpLayout|data-jp-layout|sg_jp_layout|sgJpLayoutSeg|自动折行/);
});

test('简谱页面交互：页头胶囊打开显示面板（和弦/字号/行距）、纸面、进度轨、回顶、骨架', () => {
  const app = fs.readFileSync(APP_SRC, 'utf8');
  const html = fs.readFileSync(HTML_SRC, 'utf8');
  for (const fn of ['_openJianpuSettingsSheet', '_setJpReadingPref', '_applyJpReadingPrefs',
    '_jpChordSegHtml', '_jpSyncReadingAids', '_bindJpScoreExtras',
    '_jpWrapInnerHtml', '_jpSkeletonHtml', '_rerenderJianpuKeepScroll']) {
    assert.match(app, new RegExp('function ' + fn + '\\('), 'song-app 应包含 ' + fn);
  }
  assert.match(app, /chip\.addEventListener\('click'/);
  assert.match(app, /data-jp-font/);
  assert.match(app, /data-jp-density/);
  assert.match(app, /sg_jp_font_size/);
  assert.match(app, /sg_jp_density/);
  assert.match(app, /id="sgJpChordSeg"/);
  assert.match(app, /id="sgJpFontSeg"/);
  assert.match(app, /id="sgJpDensitySeg"/);
  assert.doesNotMatch(app, /data-jp-layout|sg_jp_layout|sgJpLayoutSeg|_setJpLayout/);
  // 不引入字体自定义 / 旧三项移除
  assert.doesNotMatch(app, /data-jp-font-family|sg_jp_font_family|_setJpFontFamily/);
  assert.match(app, /id="sgJpProgressBar"/);
  assert.match(app, /id="sgJpTopBtn"/);
  assert.doesNotMatch(app, /sgJpFlash/);
  assert.match(app, /sgMoreJpDisplay/);
  assert.doesNotMatch(app, /_jpFlashTitle\(\);/);
  assert.match(html, /\.sg-jianpu-wrap\{[^}]*background:var\(--jp-sheet/);
  assert.match(html, /\.jp-progress\{/);
  assert.match(html, /\.jp-top-btn\{/);
  assert.doesNotMatch(html, /\.jp-song-flash\{/);
  assert.match(html, /\.sg-more-sheet\{[^}]*max-height:calc\(100vh - 16px\)[^}]*overflow-y:auto/, '面板在小屏应限制高度并可滚动');
  assert.match(html, /\.sg-more-sheet\{[^}]*touch-action:pan-y/);
  assert.match(html, /\.jp-skel\{/);
  assert.match(app, /_jpSkeletonHtml\(\)/);
  assert.match(app, /_jpBindSlotScroll\(slot\)/);
});

test('真正的一音多字保留和弦并加宽；反复段的叠印字不应合成一格', () => {
  const song = loadSong('c/036');
  // 用真实的多字音位补一个印刷和弦，检验两者同时存在时的布局。
  const row = song.systems[5];
  assert.deepEqual(row.syls.filter(y => y.c.length > 1), [{ i: 15, c: '自己' }, { i: 17, c: '爱人' }]);
  row.chords.push({ i: 15, c: 'C' });
  const { doc } = renderSong(song, { chordSource: 'print' });
  const wide = Array.from(doc.querySelectorAll('.jp-n.jp-n-wide'));
  const multi = wide.find(n => n.querySelector('.jp-syl').textContent === '自己');
  assert.ok(multi, '多字歌词须合并为一个不换行歌词居中显示，而不是重叠');
  assert.equal(multi.style.getPropertyValue('--jp-sn'), '2');
  assert.equal(multi.querySelector('.jp-ch').textContent, 'C');
  const old = renderSong({ systems: [{ notes: [{ n: 5 }], syls: [{ i: 0, c: '有' }, { i: 0, c: '祂' }] }] });
  assert.equal(old.doc.querySelector('.jp-n-wide .jp-syl').textContent, '有祂', '旧包同音多个字位也能连写');
  // b/122 的「是」「祂」各属不同反复段，不是一音两字。
  const b122 = renderSong(loadSong('b/122'), { chordSource: 'print' }).doc;
  assert.equal(b122.querySelectorAll('.jp-n.jp-n-wide').length, 0);
  assert.equal(b122.querySelectorAll('.jp-row').length, 16);
  const css = fs.readFileSync(CSS_SRC, 'utf8');
  assert.match(css, /\.jp-n\{[^}]*min-width:max\(calc\(var\(--jp-w,1\.45\) \* 1em \* var\(--jp-k,1\)\),calc\(var\(--jp-sn,0\) \* var\(--jp-sf,1\.05\) \* 1\.08em\)\)/, '音符格按拍宽定宽，歌词按字数/字号兑底');
  assert.match(css, /\.jp-n-wide \.jp-und\{width:calc\(var\(--jp-w,1\.45\) \* 1em \* var\(--jp-k,1\)\)\}/, '多字格减时线仍只覆盖音符');
  assert.match(css, /\.jp-abv\{position:relative;[^}]*margin:-1\.2em \.12em 0/, '和弦按真实宽度留白，不能挤在一起');
  assert.match(css, /\.jp-n-hold \.jp-abv\{margin-right:[^}]*var\(--jp-tail\)/, '长音和弦右侧留出增时线的宽度');
  assert.match(css, /\.jp-syl\{[^}]*width:auto[^}]*white-space:nowrap/, '歌词不再固定窄宽裁切/重叠');
  assert.match(css, /\.jp-line\{[^}]*padding-top:var\(--jp-top\)/, '缩小后仍保留实际批注带，避免和弦被裁掉');
  assert.match(css, /\.jp-dot\{[^}]*margin:0 \.12em 0 \.16em/, '附点与前后音符都留出间距');
  assert.match(css, /\.jp-n-hold\{--jp-beat:max\(\.82em,/, '密集行的连续增时线保留最小拍格');
  assert.match(css, /\.jp-hold-u\{[^}]*width:var\(--jp-beat\)/, '短横和起音按同一拍格定位');
});

test('八度点只锚定数字；低音点避开减时线，复拍增时线按实际横数而非时值分格', () => {
  const { doc } = renderSong({ systems: [{ notes: [
    { n: 6, o: 1, d: 4, hold: 1, acc: '#', dot: 1 },
    { n: 5, o: -2, u: 2, d: 0.25 }, { n: 0, o: 1, d: 1 }
  ] }] });
  const [a, b, rest] = doc.querySelectorAll('.jp-n');
  assert.equal(a.querySelector('.jp-num > .jp-oct-hi').parentNode.textContent, '6');
  assert.equal(a.style.getPropertyValue('--jp-seg'), '1.3');
  assert.equal(a.style.getPropertyValue('--jp-holds'), '1');
  assert.equal(b.querySelectorAll('.jp-num > .jp-oct-lo > i').length, 2);
  assert.equal(b.querySelector('.jp-num').style.getPropertyValue('--jp-u'), '2');
  assert.equal(rest.querySelector('.jp-oct-hi'), null);
});

test('连音弧按数字中心定位、去重并分层，下弧避开中间音符的低音点', () => {
  const { doc, handle } = renderSong({ systems: [{
    notes: [{ n: 3, hold: 1 }, { n: 5, o: -1, u: 1 }, { n: 1, o: 1 }],
    slurs: [{ f: 0, t: 2 }, { f: 0, t: 1 }, { f: 0, t: 1 }, { f: 0, t: 2, dir: 'down' }],
    marks: [{ g: 'three', i: 1 }]
  }] });
  const para = doc.querySelector('.jp-sys');
  para.getBoundingClientRect = () => ({ left: 50, top: 100, width: 170, height: 120 });
  para.querySelectorAll('.jp-num').forEach((num, i) => {
    num.getBoundingClientRect = () => ({ left: 60 + i * 40, right: 70 + i * 40, width: 10, top: 160, bottom: 176 });
  });
  para.querySelector('.jp-oct-lo').getBoundingClientRect = () => ({ bottom: 187 });
  handle.refresh();
  const arcs = Array.from(para.querySelectorAll('path'), p => p.getAttribute('d')).filter(d => d.includes('Q'));
  assert.equal(arcs.length, 3);
  const [inner, outer, lower] = arcs.map(d => d.match(/-?[\d.]+/g).map(Number));
  assert.deepEqual([inner[0], inner[4], outer[0], outer[4]], [15, 55, 15, 95]);
  assert.ok(outer[1] < inner[1] && inner[1] < 60, '外弧高于内弧，均在音符上方');
  assert.ok(lower[1] > 87, '下弧在低音点下方');
  assert.ok(Number(para.querySelector('.jp-ov text').getAttribute('y')) < outer[1], '三连音位于外弧上方');
  handle.destroy();
});

test('双声部仅配对同一联、同小节拍数的伴随谱行，切换和弦来源不改变判定', () => {
  const data = loadSong('b/018');
  for (const chordSource of ['print', 'gen']) {
    const { doc } = renderSong(data, { chordSource });
    assert.equal(doc.querySelectorAll('.jp-low-voice').length, 20);
    assert.equal(doc.querySelectorAll('.jp-line.jp-paired').length, 40);
  }
  data.systems[1].notes[0].d += 1;
  data.systems[3].verse = 2;
  data.systems[5].bars[0].t = 'rend';
  const { doc } = renderSong(data);
  assert.equal(doc.querySelectorAll('.jp-low-voice').length, 17);
  assert.equal(doc.querySelectorAll('.jp-line.jp-paired').length, 34);
});

test('三声部共用歌词且只挂一排和弦，独立应答和短伴奏紧随主旋律', () => {
  for (const chordSource of ['print', 'gen']) {
    const { doc } = renderSong(loadSong('q/127'), { chordSource });
    assert.equal(doc.querySelector('.jp-meter').textContent, 'D大调4/4');
    assert.equal(doc.querySelectorAll('.jp-line.jp-paired').length, 12);
    assert.equal(doc.querySelectorAll('.jp-low-voice').length, 8);
    assert.equal(doc.querySelectorAll('.jp-low-voice .jp-ch,.jp-low-voice .jp-syl').length, 0);
    assert.equal(doc.querySelectorAll('.jp-line.jp-paired .jp-syl')[0].textContent, '锡');
  }
  const echo = renderSong(loadSong('b/237'), { chordSource: 'gen' }).doc;
  assert.equal(Array.from(echo.querySelectorAll('.jp-part .jp-syl'), s => s.textContent).join(''), '赞美主');
  assert.equal(echo.querySelectorAll('.jp-part .jp-ch').length, 0);
  const fill = renderSong(loadSong('b/325')).doc;
  assert.equal(fill.querySelectorAll('.jp-fill').length, 2);
  const answer = renderSong(loadSong('q/248')).doc;
  assert.equal(answer.querySelectorAll('.jp-response').length, 2);
  assert.equal(answer.querySelector('.jp-response').textContent, '全家得救！全家奉献！全家事奉！全家蒙福！');
  assert.equal(answer.querySelectorAll('.jp-part').length, 2);
  assert.equal(answer.querySelector('.jp-vts-hd').getAttribute('aria-expanded'), 'false');
});

test('按拍子定宽：不足一拍格宽变窄（歌词字号统一不缩），长音封顶', () => {
  const { doc } = renderSong(loadSong('q/007'));
  const notes = Array.from(doc.querySelectorAll('.jp-n'));
  const wOf = (n) => n.style.getPropertyValue('--jp-w');
  const half = notes.find((n) => wOf(n) === '0.725');
  assert.ok(half, '0.5 拍音符格宽应为 0.725em（1 拍 1.45em 的一半）');
  assert.ok(notes.some((n) => wOf(n) === '1.45'), '1 拍音符格宽应保持 1.45em');
  assert.equal(half.style.getPropertyValue('--jp-sf'), '', '不足一拍音符也不再单独缩歌词字号');
  assert.ok(notes.every((n) => !n.style.getPropertyValue('--jp-sf')), '全曲歌词字号统一走 CSS 1.05em');
  const css = fs.readFileSync(CSS_SRC, 'utf8');
  assert.match(css, /\.jp-syl\{font-size:calc\(var\(--jp-sf,1\.05\) \* 1em\)/, '歌词统一 1.05em（不小于歌谱），不随拍宽缩小');
  const held = notes.find((n) => n.classList.contains('jp-n-hold') && wOf(n) === '2.4');
  assert.ok(held, '3 拍增时线音符格宽应为 2.4em');
  assert.equal(held.style.getPropertyValue('--jp-seg'), '0.8', '3 拍音符每拍份宽应为总宽/拍数');
  const cap4 = notes.find((n) => n.classList.contains('jp-n-hold') && wOf(n) === '2.6');
  assert.ok(cap4, '4 拍及以上的长音封顶在 2.6em');
  assert.ok(!notes.some(n => n.classList.contains('jp-n-wide')), '青年 007 的「主」「已」已按原谱分音，不能再挤在一格');
});
