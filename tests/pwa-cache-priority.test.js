'use strict';
/* PWA 缓存查找优先级回归测试（vm + caches mock）
 *
 * 背景：SW 原先用全局 caches.match()，按缓存桶创建顺序逐个搜索；升级中断 / 本地存储
 * 被清空后残留的旧 cx-data-* 孤儿桶创建时间更早，会一直优先命中并把新版本资源遮蔽，
 * 表现为「检查更新显示已是最新，界面还是老样子」。
 * 修复语义：matchCached 固定先查当前 APP_VERSION 的 cx-data-{v}、cx-main-{v}，
 * 命中不到才降级到其它 cx-* 桶。
 *
 * 运行：node --test tests/pwa-cache-priority.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SW_SRC = path.join(__dirname, '..', 'src', 'templates', 'main_sw.js');
const ORIGIN = 'https://sg.example.test';

class MockResponse {
  constructor(body, init) {
    this._body = body;
    this.status = (init && init.status) || 200;
    this.type = (init && init.type) || 'basic';
  }
  clone() { return new MockResponse(this._body, { status: this.status, type: this.type }); }
  text() { return Promise.resolve(this._body); }
  async json() { return JSON.parse(this._body); }
}

class MockRequest {
  constructor(url, init) {
    this.url = new URL(url, ORIGIN).href;
    this.method = (init && init.method) || 'GET';
    this.mode = (init && init.mode) || 'cors';
    this.cache = (init && init.cache) || 'default';
  }
}

// 按插入顺序保存桶（复刻 Chrome caches.keys() 的创建顺序）
function createCaches(initial) {
  const store = {};
  for (const name of Object.keys(initial)) {
    store[name] = Object.assign({}, initial[name]);
  }
  const caches = {
    _store: store,
    async keys() { return Object.keys(store); },
    async open(name) {
      if (!store[name]) store[name] = {};
      return {
        async match(req) { return store[name][normalize(req)]; },
        async put(req, resp) { store[name][normalize(req)] = resp; },
      };
    },
    async delete(name) { delete store[name]; return true; },
    // 旧行为：按桶创建顺序全局匹配（用于对照）
    async match(req) {
      for (const name of Object.keys(store)) {
        if (store[name][normalize(req)]) return store[name][normalize(req)];
      }
      return undefined;
    },
  };
  function normalize(req) { return typeof req === 'string' ? new URL(req, ORIGIN).href : req.url; }
  return caches;
}

function bootSW(version, bucketMap) {
  let code = fs.readFileSync(SW_SRC, 'utf8').replace(/\{\{APP_VERSION\}\}/g, version);
  const caches = createCaches(bucketMap);
  const listeners = {};
  const networkCalls = [];
  const sandbox = {
    URL,
    Request: MockRequest,
    Response: MockResponse,
    AbortController,
    setTimeout,
    clearTimeout,
    console,
    fetch: async (req) => {
      networkCalls.push(typeof req === 'string' ? req : req.url);
      return new MockResponse('NETWORK');
    },
    caches,
    clients: { claim: async () => {} },
    self: {
      addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
      skipWaiting: async () => {},
    },
  };
  sandbox.self.caches = caches;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);

  async function dispatchFetch(url, init) {
    const req = new MockRequest(url, init);
    let responded = null;
    const event = {
      request: req,
      respondWith: (p) => { responded = p; },
      waitUntil: () => {},
    };
    for (const fn of listeners.fetch || []) fn(event);
    return responded ? await responded : null;
  }
  return { dispatchFetch, caches, networkCalls };
}

const p = (body) => new MockResponse(body);

test('旧孤儿桶创建更早时，当前版本桶仍优先命中（不被旧桶遮蔽）', async () => {
  const sw = bootSW('0.6.5', {
    'cx-data-0.6.2': { [ORIGIN + '/js/song-app.js']: p('OLD-0.6.2') },
    'cx-data-0.6.5': { [ORIGIN + '/js/song-app.js']: p('NEW-0.6.5') },
    'cx-main-0.6.5': {},
  });
  // 对照：旧全局 caches.match 会命中更早创建的孤儿桶
  assert.equal(await (await sw.caches.match(new MockRequest('/js/song-app.js'))).text(), 'OLD-0.6.2');
  const resp = await sw.dispatchFetch(ORIGIN + '/js/song-app.js');
  assert.equal(await resp.text(), 'NEW-0.6.5');
  assert.equal(sw.networkCalls.length, 0);
});

test('当前版本数据桶缺失时，降级到其它已有桶（过渡状态仍可离线使用）', async () => {
  const sw = bootSW('0.6.5', {
    'cx-data-0.6.4': { [ORIGIN + '/js/song-app.js']: p('V064') },
    'cx-main-0.6.5': {},
  });
  const resp = await sw.dispatchFetch(ORIGIN + '/js/song-app.js');
  assert.equal(await resp.text(), 'V064');
  assert.equal(sw.networkCalls.length, 0);
});

test('全部缓存未命中时才回源网络', async () => {
  const sw = bootSW('0.6.5', {
    'cx-data-0.6.4': {},
    'cx-main-0.6.5': {},
  });
  const resp = await sw.dispatchFetch(ORIGIN + '/js/song-app.js');
  assert.equal(await resp.text(), 'NETWORK');
  assert.equal(sw.networkCalls.length, 1);
});

test('版本显示（注释占位符）已正确注入 APP_VERSION', () => {
  const src = fs.readFileSync(SW_SRC, 'utf8');
  assert.match(src, /const APP_VERSION = '\{\{APP_VERSION\}\}';/);
});

test('离线简谱应优先读到热更后的逐联曲库，其次是当前数据桶，再到当前静态桶', async () => {
  const book = ORIGIN + '/jianpu/c.json';
  const index = ORIGIN + '/jianpu/index.json';
  const sw = bootSW('0.7.0', {
    'cx-data-0.6.5': { [book]: p('旧版单联'), [index]: p('旧索引') },
    'cx-main-0.7.0': { [book]: p('当前静态谱'), [index]: p('当前索引') },
    'cx-data-0.7.0': { [book]: p('当前数据谱') },
    'hot-meta': { 'https://hot.local/meta': p(JSON.stringify({ app: 'sg', activeVersion: '0.7.1' })) },
    'hot-sg-0.7.1': { [book]: p('六联完整谱') },
  });
  assert.equal(await (await sw.dispatchFetch(book)).text(), '六联完整谱');
  assert.equal(await (await sw.dispatchFetch(index)).text(), '当前索引');
  await sw.caches.delete('hot-sg-0.7.1');
  assert.equal(await (await sw.dispatchFetch(book)).text(), '当前数据谱');
  await sw.caches.delete('cx-data-0.7.0');
  assert.equal(await (await sw.dispatchFetch(book)).text(), '当前静态谱');
  assert.equal(sw.networkCalls.length, 0);
});
