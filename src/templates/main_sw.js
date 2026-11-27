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
// 3. 请求拦截
// --------------------------------------------------------------------------

// 始终走网络、不缓存的文件（版本检测、目录更新用）
// index.json 是首页目录，每次加载须取最新，离线时降级到缓存版本
// zanzhu-* 是赞助二维码，每次须远程获取最新版，不主动缓存
const NETWORK_ONLY = ['version.json', 'index.json', 'zanzhu-'];

function isNetworkOnly(url) {
  try {
    const path = new URL(url).pathname;
    return NETWORK_ONLY.some(f => path.endsWith('/' + f) || path === '/' + f || path.includes(f));
  } catch (e) { return false; }
}

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;

  const request = event.request;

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

  const normalizedUrl = normalizeUrl(request.url);

  // 版本/目录文件：网络优先，离线时才降级缓存
  // index.json 额外加 3s 竞速：弱网/半断网时网络可能长时间不返回，旧实现把页面请求
  // 一起挂住，首屏只能干等；3s 内没拿到就先用缓存，网络结果到达后仍会写回缓存。
  if (isNetworkOnly(request.url)) {
    event.respondWith((async () => {
      const isIndexJson = new URL(request.url).pathname.endsWith('/index.json');
      const cachedP = caches.match(request).then(r => r || caches.match(normalizedUrl)).catch(() => null);
      try {
        if (!isIndexJson) return await fetch(request, { cache: 'no-store' });
        const fetchP = fetch(request, { cache: 'no-store' });
        const fresh = await Promise.race([
          fetchP.then(r => ({ r })).catch(() => null),
          new Promise(resolve => setTimeout(() => resolve(null), 3000)),
        ]);
        if (fresh && fresh.r && fresh.r.ok) return fresh.r;
        const cached = await cachedP;
        if (cached) return cached;          // 弱网：先用缓存，不等网络
        return await fetchP;                // 无缓存：只能等真实响应
      } catch (e) {
        const cached = await cachedP;
        if (cached) return cached;
        throw e;
      }
    })());
    return;
  }

  // 安装/更新时 cacheAllTrainings 使用 cache:'no-cache' 发起请求，
  // 由页面侧显式调用 cache.put 管理，SW 不再介入，避免双重写缓存竞争。
  if (request.cache === 'no-cache') return;

  const responsePromise = (async () => {
    // 1. 缓存优先 (尝试原始 URL 和规范化 URL)
    const cached = await caches.match(request) || await caches.match(normalizedUrl);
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
      return caches.match('./')
        || caches.match(normalizedUrl)
        || caches.match(request.url)
        || new Response(getOfflineHTML(), {
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });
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