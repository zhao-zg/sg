/**
 * Service Worker for 特会信息合集
 * App 版本: {{APP_VERSION}}
 */

// 静态资源缓存：版本化桶 cx-main-{version}（与数据桶 cx-data-{version} 同方案）
// 升级时写新桶、activate 清理旧版 cx-main-* 桶，避免旧版 JS/CSS 因缓存优先残留
// 数据缓存桶由页面 pwaCache 管理（cx-data-{version} 切换桶方案），SW 不参与其生命周期
// SW 字节变化检测由注释中的 App 版本号驱动（升级时 sw.js 内容变化触发更新）
const APP_VERSION = '{{APP_VERSION}}';
const CACHE_NAME = 'cx-main-' + APP_VERSION;
const DATA_CACHE_PREFIX = 'cx-data-';
const HOT_META_CACHE = 'hot-meta';
const HOT_META_KEY = 'https://hot.local/meta';
// 只合并并发读取，不跨请求保留旧值；即使刷新早于消息送达也能读到新桶。
let pendingHotMeta = null;
async function readHotMeta(force) {
  if (!force && pendingHotMeta) return pendingHotMeta;
  const pending = (async () => {
    try {
      const cache = await caches.open(HOT_META_CACHE);
      const res = await cache.match(HOT_META_KEY);
      return res ? await res.json() : null;
    } catch (e) { return null; }
  })();
  pendingHotMeta = pending;
  try { return await pending; }
  finally { if (pendingHotMeta === pending) pendingHotMeta = null; }
}

function activeHotCacheFromMeta(meta) {
  if (!meta || meta.app !== 'sg' || !meta.activeVersion) return '';
  const name = 'hot-' + meta.app + '-' + meta.activeVersion;
  if (meta.activeCache == null) return name;
  return meta.activeCache === name || meta.activeCache === name + '-alt' ? meta.activeCache : '';
}

const CONFIG = {
  TIMEOUT: 5000,
  CACHEABLE_TYPES: ['basic', 'cors']
};

// --------------------------------------------------------------------------
// 1. 生命周期
// --------------------------------------------------------------------------

self.addEventListener('install', event => {
  // 无需预缓存；缓存由安装对话框管理
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  // 清理旧版静态缓存桶 cx-main-*（保留当前版本桶），避免缓存优先命中旧版资源
  // 数据桶 cx-data-* 由页面 pwaCache 管理，此处不触碰
  // 同时清扫历史遗留的资源包副本：早期版本会把 /r2-packs/*.zip（最大 1.5GB）写进
  // cx-main-* 桶，与 IndexedDB 里已解压的文件重复占用一倍磁盘，且删除资源包时不会
  // 被清理（见 fetch handler 中 /r2-packs/ 放行说明）。升级到本版本时一次性删除。
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter(k => (k === 'cx-main' || k.indexOf('cx-main-') === 0) && k !== CACHE_NAME)
          .map(k => caches.delete(k))
      );
      const remain = await caches.keys();
      await Promise.all(
        remain
          .filter(k => k === 'cx-main' || k.indexOf('cx-main-') === 0)
          .map(async k => {
            const cache = await caches.open(k);
            const reqs = await cache.keys();
            await Promise.all(
              reqs.filter(r => r.url.indexOf('/r2-packs/') !== -1).map(r => cache.delete(r))
            );
          })
      );
    } catch (e) { /* 清理失败不影响接管 */ }
    await self.clients.claim();
  })());
});



// --------------------------------------------------------------------------
// 2. URL 规范化 (处理中文路径)
// --------------------------------------------------------------------------

function normalizeUrl(urlStr) {
  try {
    let url = new URL(urlStr);
    let decodedPath = decodeURIComponent(url.pathname);
    
    if (decodedPath.endsWith('/index.html')) {
      decodedPath = decodedPath.slice(0, -10);
    }
    
    // 目录补全斜杠
    if (!decodedPath.split('/').pop().includes('.') && !decodedPath.endsWith('/')) {
      decodedPath += '/';
    }

    return url.origin + decodedPath;
  } catch (e) {
    return urlStr;
  }
}

// --------------------------------------------------------------------------
// 2.5 缓存查找（当前版本桶优先）
// --------------------------------------------------------------------------

// 固定按「当前版本优先」的顺序在 Cache Storage 中查找缓存响应，取代全局 caches.match()。
// caches.match() 按缓存桶创建顺序逐个搜索：升级中断、本地存储被清空等异常会留下
// 历史版本的数据桶（cx-data-*），其创建时间更早，一旦排在当前桶之前就会优先命中，
// 把新版本的 index.html / JS / CSS 一直遮蔽掉——表现为「检查更新显示已是最新版，
// 界面却还是老样子」。这里先查当前 APP_VERSION 的数据桶与静态桶，命中不到才降级
// 到其它 cx-* 桶（兼容刚更新数据桶但页面仍是旧版本的过渡状态）。
async function matchCached(request, normalizedUrl, hotCache) {
  let keys = [];
  try { keys = await caches.keys(); } catch (e) { return undefined; }
  const prefer = [];
  if (hotCache) prefer.push(hotCache);
  prefer.push('cx-data-' + APP_VERSION, CACHE_NAME);
  const isAppCache = (k) => k === 'cx-data' || k.indexOf('cx-data-') === 0 || k === 'cx-main' || k.indexOf('cx-main-') === 0;
  const ordered = prefer.filter(k => keys.indexOf(k) !== -1)
    .concat(keys.filter(k => prefer.indexOf(k) === -1 && isAppCache(k)));
  const candidates = [request];
  if (normalizedUrl) candidates.push(normalizedUrl);
  try {
    const u = new URL(normalizedUrl || request.url);
    if (u.pathname.endsWith('/')) candidates.push(u.origin + u.pathname + 'index.html');
    else if (u.pathname.endsWith('/index.html')) candidates.push(u.origin + u.pathname.slice(0, -10));
  } catch (e) {}
  for (const key of ordered) {
    try {
      const cache = await caches.open(key);
      for (const cand of candidates) {
        try {
          const hit = await cache.match(cand);
          if (hit) return hit;
        } catch (e) {}
      }
    } catch (e) { /* 单个桶读取失败继续查下一个 */ }
  }
  return undefined;
}

// --------------------------------------------------------------------------
// 3. 请求拦截
// --------------------------------------------------------------------------

// 始终走网络、不缓存的文件（版本检测、目录更新用）
// songs/index.json 是首页目录，每次加载须取最新，离线时降级到缓存版本
// （只精确匹配 songs/index.json，不能泛匹配 index.json，否则会误伤 jianpu/index.json）
// zanzhu-* 是赞助二维码，每次须远程获取最新版，不主动缓存
const NETWORK_ONLY = ['version.json', 'zanzhu-'];
const NETWORK_ONLY_PATHS = ['/songs/index.json'];

function isNetworkOnly(url) {
  try {
    const path = new URL(url).pathname;
    if (NETWORK_ONLY_PATHS.some(p => path === p || path.endsWith(p))) return true;
    return NETWORK_ONLY.some(f => path.endsWith('/' + f) || path === '/' + f || path.includes(f));
  } catch (e) { return false; }
}

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;

  const request = event.request;
  // 热更发布文件（release/manifest）始终走网络，不缓存
  try {
    const url = new URL(request.url);
    if (url.pathname.indexOf('/hot/') !== -1) return;
    // 禁用 HTTP 缓存可能将 no-cache 改写为 reload，热更下载仍必须直连网络。
    if (request.mode !== 'navigate' && url.searchParams.get('__hot') === '1') return;
  } catch (e) {}
  // PWA 引导壳部署在 /app/（引导 SW scope），业务 SW 不得拦截
  try {
    if (/(^|\/)app(\/|$)/.test(new URL(request.url).pathname)) return;
  } catch (e) {}

  // Capacitor 本地文件服务请求（App 内备份恢复经 https://localhost/_capacitor_file_/
  // 直接读取 /storage/... 下的备份 ZIP，可达数 GB）不拦截、不缓存：
  // SW 接管后缓存未命中会走网络分支并把整个响应 cache.put 进 Cache Storage——
  // 多 GB 文件双倍占用磁盘、有配额中断风险，且 5s 超时控制对本地流毫无意义；
  // 不调用 respondWith 即放行，由 WebView 本地服务器直接流式响应给页面。
  if (request.url.indexOf('/_capacitor_file_/') !== -1 || request.url.indexOf('/_capacitor_content_/') !== -1) return;

  // 资源包（/r2-packs/*.zip）不拦截、不缓存，由网络（或浏览器 Range 缓存）直接响应：
  // ① zip 最大 1.5GB，缓存一份等于磁盘占用翻倍，而解压后的文件已存进 IndexedDB；
  // ② 下载 URL 不含版本参数，一旦缓存命中，点「更新」时 caches.match 会命中旧 zip 并
  //    返回 200 全量响应，客户端按 v0.5.28 逻辑降级流式下载后「成功」写入旧内容，却把
  //    version 记成清单新版本——界面显示已下载、内容仍是旧的；
  // ③ 断点续传的 Range 请求被缓存命中时同样返回 200 全量，破坏「响应体从偏移开始」的
  //    解析假设（v0.5.28 已加降级，但仍白跑一遍整包传输）。
  // 删除资源包时 IDB 与 Cache Storage 都无需再处理，SW 不再产生副本。
  if (request.url.indexOf('/r2-packs/') !== -1) return;

  // 页面主动下载、探测时直接放行；浏览器刷新导航仍需使用离线缓存。
  if (request.mode !== 'navigate' && (request.cache === 'no-cache' || request.cache === 'no-store')) return;

  const normalizedUrl = normalizeUrl(request.url);
  let _hotCacheForFallback = '';

  const responsePromise = (async () => {
    const hotMeta = await readHotMeta(request.mode === 'navigate');
    const hotCache = activeHotCacheFromMeta(hotMeta);
    _hotCacheForFallback = hotCache;
    let isDirIndex = false;
    try { isDirIndex = new URL(request.url).pathname.endsWith('/songs/index.json'); } catch (e) {}

    // 版本/目录文件：网络优先，离线时才降级缓存
    // 热更激活后 songs/index.json 属于热更清单，直接由热更桶缓存提供，避免新旧混合
    if (isNetworkOnly(request.url) && !(hotCache && isDirIndex)) {
      const cachedP = matchCached(request, normalizedUrl, hotCache).catch(() => null);
      try {
        return await fetch(request, { cache: 'no-store' });
      } catch (e) {
        const cached = await cachedP;
        if (cached) return cached;
        throw e;
      }
    }

    // 1. 缓存优先（当前版本桶优先，避免被遗留旧桶遮蔽）
    const cached = await matchCached(request, normalizedUrl, hotCache);
    if (cached) return cached;

    // 2. 缓存未命中 → 从网络取并写缓存
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), CONFIG.TIMEOUT);
    const response = await fetch(request, { signal: controller.signal });
    clearTimeout(timeoutId);

    if (response && response.status === 200 && CONFIG.CACHEABLE_TYPES.includes(response.type)) {
      const responseClone = response.clone();
      const cache = await caches.open(CACHE_NAME);
      // 用 event.waitUntil 延长 SW 生命周期，确保大文件写完再休眠
      const writePromise = cache.put(request, responseClone)
        .then(() => {
          if (request.url !== normalizedUrl) {
            return cache.put(normalizedUrl, response.clone());
          }
        })
        .catch(() => {/* 写缓存失败不影响正常响应 */});
      event.waitUntil(writePromise);
    }
    return response;
  })();

  event.respondWith(responsePromise.catch(err => {
    if (request.mode === 'navigate') {
      // 先尝试缓存的 index.html（SPA fallback），避免直接返回离线空壳
      return (async () => {
        return (await matchCached(request, normalizedUrl, _hotCacheForFallback))
          || (await matchCached(new Request(new URL('./', self.location.href).href), null, _hotCacheForFallback))
          || (await matchCached(new Request(request.url), null, _hotCacheForFallback))
          || new Response(getOfflineHTML(), {
            headers: { 'Content-Type': 'text/html; charset=utf-8' }
          });
      })();
    }
    throw err;
  }));
});

// --------------------------------------------------------------------------
// 4. 工具
// --------------------------------------------------------------------------

function getOfflineHTML() {
  return `<!DOCTYPE html><html lang="zh-CN"><body><div style="text-align:center;margin-top:50px;"><h1>📱 离线状态</h1><p>当前页面尚未缓存</p><button onclick="location.reload()">刷新重试</button></div></body></html>`;
}

self.addEventListener('message', event => {
  if (!event.data) return;

  if (event.data.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data === 'HOT_META_CHANGED' || event.data.type === 'HOT_META_CHANGED') {
    pendingHotMeta = null;
  }

  if (event.data.type === 'CLEAR_ALL_CACHES') {
    event.waitUntil(
      caches.keys().then(keys => Promise.all(keys.map(k => caches.delete(k))))
    );
  }

  // 查询当前缓存状态（通过 MessageChannel port 回复）
  if (event.data.type === 'CACHE_INFO') {
    const port = event.ports && event.ports[0];
    if (!port) return;
    event.waitUntil(
      caches.keys().catch(() => []).then(allKeys => {
        port.postMessage({
          ok: allKeys.includes(CACHE_NAME),
          dataOk: allKeys.some(k => k.indexOf(DATA_CACHE_PREFIX) === 0)
        });
      }).catch(err => {
        port.postMessage({ ok: false });
      })
    );
  }

  // 仅清除 cx-* 离线缓存，保留用户 localStorage 数据
  if (event.data.type === 'CLEAR_CACHE') {
    const port = event.ports && event.ports[0];
    event.waitUntil(
      caches.keys()
        .then(keys => Promise.all(keys.filter(k => k.startsWith('cx-')).map(k => caches.delete(k))))
        .then(() => { if (port) port.postMessage({ ok: true }); })
        .catch(err => { if (port) port.postMessage({ ok: false, error: err.message }); })
    );
  }
});
