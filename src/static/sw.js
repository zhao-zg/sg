/* Service Worker — 诗歌 App */
var CACHE = 'shige-v2';
var CORE = [
    './',
    './manifest.json',
    './css/style.css',
    './songs/index.json',
    './songs/authors.json',
    './songs/verses.json',
    './js/song-app.js',
    './js/dev-console.js',
    './js/theme-toggle.js',
    './js/speech.js',
    './js/image-utils.js',
    './js/nav-stack.js',
    './js/resource-pack.js',
    './vendor/localforage.min.js',
    './vendor/jszip.min.js',
    './vendor/audio-pitch-shifter.min.js',
    './icons/icon-192.png',
    './icons/icon-512.png'
];

self.addEventListener('install', function(e) {
    e.waitUntil(
        caches.open(CACHE).then(function(c) { return c.addAll(CORE); })
    );
    self.skipWaiting();
});

self.addEventListener('activate', function(e) {
    e.waitUntil(
        caches.keys().then(function(keys) {
            return Promise.all(keys.filter(function(k) { return k !== CACHE; }).map(function(k) { return caches.delete(k); }));
        })
    );
    self.clients.claim();
});

self.addEventListener('fetch', function(e) {
    var url = e.request.url;
    /* 跨域请求（CDN / 第三方）直接放行，不拦截 */
    if (url.indexOf(self.location.origin) !== 0) return;
    /* PDF 文件直接走网络 */
    if (url.indexOf('.pdf') !== -1) return;
    /* 分类 JSON (已访问过的)：缓存优先，同时后台刷新 */
    /* 带 X-Cache-Only: 1 header 时，只返回缓存不刷新（关闭自动检查更新时使用） */
    if (url.indexOf('/songs/') !== -1 && url.indexOf('.json') !== -1) {
        var cacheOnly = e.request.headers.get('X-Cache-Only') === '1';
        e.respondWith(
            caches.open(CACHE).then(function(cache) {
                return cache.match(e.request).then(function(cached) {
                    if (cacheOnly) return cached || fetch(e.request);
                    var networkFetch = fetch(e.request).then(function(resp) {
                        if (resp && resp.status === 200) cache.put(e.request, resp.clone());
                        return resp;
                    });
                    return cached || networkFetch;
                });
            })
        );
        return;
    }
    /* 其余同域资源：缓存优先后网络 */
    e.respondWith(
        caches.match(e.request).then(function(cached) {
            return cached || fetch(e.request).then(function(resp) {
                if (resp && resp.status === 200 && resp.type === 'basic') {
                    var clone = resp.clone();
                    caches.open(CACHE).then(function(c) { c.put(e.request, clone); });
                }
                return resp;
            });
        })
    );
});
