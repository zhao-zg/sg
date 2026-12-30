'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '..', 'src', 'static');
const source = file => fs.readFileSync(path.join(root, file), 'utf8');
const adapter = source('js/sync-adapter.js');
const ref = { path: '../resource/大本/0/001.pdf', label: 'D001', catName: '大本' };
const mark = addedAt => ({ ...ref, addedAt });
const markKey = time => `footprint:${time}:${ref.path}`;

function device(initial = {}) {
  const data = { ...initial };
  const writes = [];
  const storage = {
    getItem(key) { return data[key] ?? null; },
    setItem(key, value) { writes.push(key); data[key] = value; },
    removeItem(key) { writes.push(key); delete data[key]; }
  };
  let baseline = null;
  const store = {
    async getItem() { return structuredClone(baseline); },
    async setItem(key, value) { baseline = structuredClone(value); }
  };
  const window = { localStorage: storage, localforage: { createInstance: () => store } };
  const ctx = vm.createContext({ window, TextEncoder, TextDecoder });
  vm.runInContext(adapter, ctx);
  window.CX.sync = { onChange() {} };
  vm.runInContext(source('js/shared/sync/records.js'), ctx);
  return { data, storage, writes, store, cfg: window.CX.syncConfig, lan: window.CX.sync.SyncCore };
}

test('白名单读取：足迹和指法逐条分开，排除歌词、音频路径、缓存、搜索、更新和凭据', async () => {
  const { cfg, writes } = device({
    readingTheme: 'dark', sg_version_pref: 'white', sg_jianpu_view: '0',
    sg_chord_mode: 'capo', sg_chord_src: 'print', sg_jp_density: 'compact', sg_jp_font_size: '18',
    sg_play_mode: 'random', sg_play_mode_toggle: 'accompany', sg_pitch_semitones: '-6',
    sg_jp_capo_overrides: JSON.stringify({ 'q/-1': 'G', 'xuanji/1_02': 'C' }),
    sg_footprints: JSON.stringify([mark(100), mark(200)]),
    sg_last_song: JSON.stringify({ ...ref, lyrics: '冗余', whitePdf: '白谱', mp3Path: '歌曲', updatedAt: 42 }),
    sg_nav_history: '不传', sg_search_history: '不传', sg_active_ms: '123', cx_dev_mode: '1',
    stmn_sync_sg_server: '地址', cx_auto_check_update: '0', token: '凭据', sg_resources: '缓存'
  });
  const records = await cfg.read();
  assert.equal(cfg.appId, 'sg');
  assert.equal(Object.getPrototypeOf(records), null);
  assert.deepEqual(JSON.parse(JSON.stringify(records)), {
    readingTheme: 'dark', sg_version_pref: 'white', sg_chord_mode: 'capo', sg_chord_src: 'print',
    sg_jp_density: 'compact', sg_jp_font_size: '18', sg_play_mode: 'random',
    sg_play_mode_toggle: 'accompany', sg_pitch_semitones: '-6',
    'capo:q/-1': 'G', 'capo:xuanji/1_02': 'C',
    [markKey(100)]: mark(100), [markKey(200)]: mark(200), sg_last_song: { ...ref, updatedAt: 42 }
  });
  assert.equal(cfg.timestamp('sg_last_song', records.sg_last_song), 42);
  assert.equal(cfg.timestamp(markKey(200), records[markKey(200)]), 200);
  assert.equal(cfg.timestamp('readingTheme', 'dark'), 0);
  await cfg.write(JSON.parse(JSON.stringify(records)), records);
  assert.deepEqual(writes, []);
});

test('覆盖内置曲库每一种 PDF 路径、简谱曲号及个人包路径', () => {
  const { cfg } = device();
  for (const { name } of JSON.parse(source('songs/index.json')).categories) {
    for (const song of JSON.parse(source('songs/' + name + '.json')).songs) {
      const fp = { path: song.path, catName: name, label: song.title || '', addedAt: 1 };
      assert.ok(cfg.valid('footprint:1:' + song.path, fp), song.path);
    }
  }
  for (const [letter, book] of Object.entries(JSON.parse(source('jianpu/index.json')).books)) {
    for (const id of book.all) assert.ok(cfg.valid(`capo:${letter}/${id}`, 'G'), `${letter}/${id}`);
  }
  assert.ok(cfg.valid('sg_last_song', { ...ref, path: '../resource/yinyue/0/012.pdf', catName: '个人音乐', updatedAt: 0 }));
});

test('拒绝非白名单键、越界值、伪造足迹、额外字段和非曲库路径，整批校验早于写入', async () => {
  const { cfg, writes } = device();
  const last = { ...ref, updatedAt: 1 };
  for (const [key, value] of [
    ['__proto__', 'dark'], ['constructor', 'dark'], ['prototype', 'dark'], ['cx_dev_mode', '1'],
    ['sg_footprints', []], ['sg_jp_capo_overrides', {}], ['sg_jianpu_view', '1'], ['sg_chord_mode', 'C'],
    ['capo:../x', 'C'], ['capo:q/001', 'B'], ['readingTheme', ['warm']], ['sg_jp_font_size', 18],
    ['sg_pitch_semitones', '7'], [markKey(2), mark(1)], [markKey(1), { ...mark(1), lyrics: '额外' }],
    ['sg_last_song', { ...last, mp3Path: '额外' }], ['sg_last_song', { ...last, catName: '补充本' }],
    ['sg_last_song', { ...last, label: '<script>' }], ['sg_last_song', { ...last, updatedAt: -1 }],
    ...['https://example.com/a.pdf', '../resource/大本/../1.pdf', ref.path + '?token=1',
      '../resource/constructor/0/1.pdf'].map(p => ['sg_last_song', { ...last, path: p }])
  ]) {
    assert.equal(cfg.valid(key, value), false, key);
    await assert.rejects(cfg.write({ readingTheme: 'warm', [key]: value }, {}), /无效/);
  }
  assert.deepEqual(writes, []);
});

test('只改有变化的存储键，删除最后一条记录并兼容旧的版本偏好', async () => {
  const { cfg, data, writes } = device({
    sg_jianpu_view: '1', sg_footprints: JSON.stringify([mark(1)]),
    sg_last_song: JSON.stringify({ ...ref, lyrics: '本地歌词' }), sg_jp_capo_overrides: '{"q/001":"C"}', token: '留在本机'
  });
  const previous = await cfg.read();
  assert.equal(previous.sg_version_pref, 'jianpu');
  assert.equal(previous.sg_last_song.updatedAt, 0);
  await cfg.write({ ...previous, sg_play_mode: 'loop' }, previous);
  assert.deepEqual(writes, ['sg_play_mode']);
  assert.equal(JSON.parse(data.sg_last_song).lyrics, '本地歌词');
  await cfg.write({ sg_version_pref: 'blue' }, await cfg.read());
  assert.deepEqual(data, { sg_version_pref: 'blue', sg_jianpu_view: '0', token: '留在本机' });
  await cfg.write({}, await cfg.read());
  assert.deepEqual(data, { token: '留在本机' });
});

test('读取失败和损坏数据不得视为空快照，写入失败不得吞错', async () => {
  for (const initial of [{ sg_footprints: '[' }, { sg_jp_capo_overrides: 'null' }, { sg_last_song: '{}' }]) {
    await assert.rejects(device(initial).cfg.read());
  }
  const { cfg, storage } = device();
  storage.getItem = () => { throw new Error('读取失败'); };
  storage.setItem = () => { throw new Error('空间不足'); };
  await assert.rejects(cfg.read(), /读取失败/);
  await assert.rejects(cfg.write({ readingTheme: 'cool' }, {}), /空间不足/);
});

test('双端合并取较新阅读位置，足迹保留最近 200 条且裁剪和删除不会复活', async () => {
  const a = device({ sg_footprints: JSON.stringify(Array.from({ length: 200 }, (_, i) => mark(i + 1))),
    sg_last_song: JSON.stringify({ ...ref, updatedAt: 5 }), sg_jp_capo_overrides: '{"q/001":"G"}' });
  const b = device({ sg_footprints: JSON.stringify([mark(201)]), sg_jp_capo_overrides: '{"q/002":"C"}',
    sg_last_song: JSON.stringify({ ...ref, updatedAt: 8, label: '新位置' }) });
  await b.lan.importFromZip(await a.lan.generateZipBytes());
  await a.lan.importFromZip(await b.lan.generateZipBytes());
  const merged = JSON.parse(a.data.sg_footprints);
  assert.equal(merged.length, 200);
  assert.deepEqual([merged[0], merged[199]], [mark(2), mark(201)]);
  assert.deepEqual(JSON.parse(a.data.sg_jp_capo_overrides), { 'q/001': 'G', 'q/002': 'C' });
  assert.equal(JSON.parse(a.data.sg_last_song).label, '新位置');
  a.data.sg_footprints = JSON.stringify(merged.slice(1));
  await b.lan.importFromZip(await a.lan.generateZipBytes());
  assert.deepEqual(JSON.parse(b.data.sg_footprints), merged.slice(1));
});

test('共享层保存基线失败时，按原始内容回滚旧阅读记录和偏好', async () => {
  const initial = { sg_last_song: JSON.stringify({ ...ref, lyrics: '本机信息', mp3Path: '本机音频' }),
    sg_jianpu_view: '1', sg_footprints: '[]', sg_jp_capo_overrides: '{}', cx_dev_mode: '1' };
  const a = device(initial);
  const b = device({ sg_last_song: JSON.stringify({ ...ref, updatedAt: 3 }), sg_version_pref: 'white',
    sg_footprints: JSON.stringify([mark(1)]), sg_jp_capo_overrides: '{"d/001":"G"}' });
  a.store.setItem = async () => { throw new Error('保存基线失败'); };
  await assert.rejects(a.lan.importFromZip(await b.lan.generateZipBytes()), /保存基线失败/);
  assert.deepEqual(a.data, initial);
});

test('仅在主应用按序加载两个入口，离线清单包含全部懒加载依赖', () => {
  const html = source('index.html');
  const script = html.split('\n').find(line => line.includes("'js/sync-adapter.js'"));
  assert.match(script, /cx-disguise.*localforage\.min\.js.*'js\/theme-toggle\.js','js\/sync-adapter\.js','js\/shared\/sync\/index\.js'.*s\.async=false/);
  assert.equal(script.match(/js\/shared\/sync\//g).length, 1);
  const core = html.match(/window\.__cxCoreUrls\s*=\s*\[([\s\S]*?)\];/)[1];
  assert.ok(core.includes("'./js/sync-adapter.js'"));
  for (const file of fs.readdirSync(path.join(root, 'js/shared/sync'))) {
    if (/\.(?:js|css)$/.test(file)) assert.ok(core.includes(`'./js/shared/sync/${file}'`), file);
  }
});

async function settings(t) {
  const { window: win } = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', url: 'https://sg.test/' });
  t.after(() => win.close());
  win.matchMedia = () => ({ matches: false });
  win.eval(source('js/theme-toggle.js'));
  win.eval(adapter);
  win.eval(source('js/shared/sync/index.js'));
  await new Promise(resolve => win.document.addEventListener('DOMContentLoaded', resolve, { once: true }));
  return win;
}

test('设置面板打开同步中心，点击和 ESC 不误关下层面板，返回栈成对出入', async t => {
  const win = await settings(t);
  const el = selector => win.document.querySelector(selector);
  el('.theme-toggle-btn').click();
  el('#dataSyncBtn').click();
  el('link[href$="/sync.css"]').dispatchEvent(new win.Event('load'));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(el('#stmn-sync-dialog [data-sync=description]').textContent, /诗歌.*足迹/);
  assert.equal(win.CX.backStack.size(), 2);
  const lan = win.document.createElement('div');
  lan.className = 'lan-sync-overlay';
  win.document.body.appendChild(lan);
  lan.click();
  win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' }));
  lan.remove();
  assert.equal(win.CX.backStack.size(), 2);
  el('#stmn-sync-dialog [data-sync=close]').click();
  assert.equal(win.CX.backStack.size(), 1);
  assert.ok(el('#themePanel.show'));
});

test('只在重置安装记忆时清除同步基线；失败时不继续清除，删除资源包不受影响', async t => {
  const win = await settings(t);
  const calls = [];
  let fail = false;
  win.localforage = { createInstance: opts => ({ clear: async () => {
    calls.push(`${opts.name}/${opts.storeName}`);
    if (fail) throw new Error('存储不可用');
  } }) };
  async function clear(option) {
    win.CX.showClearDialog(value => calls.push(value));
    win.document.querySelector(`[data-value=${option}]`).click();
    win.document.querySelector('#cxClearDialogMask [data-action=confirm]').click();
    await new Promise(resolve => setImmediate(resolve));
  }
  await clear('remote');
  assert.deepEqual(calls, ['remote']);
  await clear('memory');
  assert.deepEqual(calls, ['remote', 'stmn_sync_sg/records', 'memory']);
  fail = true;
  await clear('memory');
  assert.equal(calls.at(-1), 'stmn_sync_sg/records');
  assert.match(win.document.querySelector('#actionStatus').textContent, /已停止重置/);
  delete win.localforage;
  await clear('memory');
  assert.equal(calls.at(-1), 'memory');
});

test('冷启动用本机曲库补齐同步位置，不把恢复当作新阅读，手动换歌后再更新', async t => {
  const { window: win } = new JSDOM('<!doctype html><body></body>', {
    runScripts: 'outside-only', url: 'https://sg.test/', pretendToBeVisual: true
  });
  t.after(() => win.close());
  const cat = JSON.parse(source('songs/大本.json'));
  const song = cat.songs.find(s => s.path === ref.path);
  win.localStorage.setItem('cx_auto_check_update', '0');
  win.fetch = async url => ({ ok: true, json: async () => url === 'songs/index.json' ? { categories: [{ name: cat.name }] } : {} });
  win.SongResources = { resolveSongData: async () => cat, resolvePdf: async () => 'blob:test' };
  let current;
  win.SongPlayer = { load(value) { current = value; } };
  win.eval(adapter);
  const last = { ...ref, updatedAt: 123 };
  await win.CX.syncConfig.write({ sg_last_song: last }, {});
  win.eval(source('js/song-app.js'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(current.lyrics, song.lyrics);
  assert.equal(current.whitePdf, song.whitePdf);
  assert.deepEqual(JSON.parse(win.localStorage.getItem('sg_last_song')), last);
  const next = cat.songs.find(s => s.no === 2);
  win.SongApp.openPdf({ ...next, catName: cat.name }, 'D002');
  await new Promise(resolve => setImmediate(resolve));
  const saved = (await win.CX.syncConfig.read()).sg_last_song;
  assert.equal(saved.path, next.path);
  assert.ok(saved.updatedAt > 123);
});
