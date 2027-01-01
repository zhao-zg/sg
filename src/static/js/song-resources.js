/*!
 * song-resources.js — MP3 / PDF 离线资源管理
 *
 * 暴露：window.SongResources
 *   .getManifest()                      → Promise<manifest>
 *   .getBookStatus(bookLetter)          → Promise<{installed,total,parts,missingParts}>
 *   .isPackInstalled(packId)            → Promise<bool>
 *   .downloadPack(pack, onProgress)     → Promise<void>
 *   .deletePack(packId)                 → Promise<void>
 *   .resolveAudio(relPath)              → Promise<string|null>  (ObjectURL 或 null)
 *   .resolvePdf(relPath)                → Promise<string|null>
 *   .revokeUrl(url)                     → void
 *   .showDialog()                       → void
 *   .promptDownload(bookLetter)         → void
 */
(function (win) {
  'use strict';

  // ── 持久化存储（iOS PWA 关键）──────────────────────────────────────────────
  // 请求 "persistent" 模式，大幅降低 iOS 静默清除 IndexedDB 的概率
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist().then(function (granted) {
      console.log('[SongResources] 持久化存储: ' + (granted ? '已授权' : '被拒绝'));
    }).catch(function () {});
  }

  // ── 配置 ──────────────────────────────────────────────────────────────────

  // R2 地址：支持单个字符串或数组，自动测速选最快
  // 示例：CX_SERVERS.r2 = ['https://pub-xxx.r2.dev', 'https://mirror.example.com']
  var R2_ORIGINS = (function() {
    var r2 = win.CX_SERVERS && win.CX_SERVERS.r2;
    if (!r2) return [];
    return Array.isArray(r2) ? r2 : [r2];
  })();
  // 恢复完成后补一次 persist()：此刻用户刚完成恢复交互，grant 率最高；
  // 未 grant 也不影响流程（启动时的初始请求仍可能已生效）。
  // 函数声明在 IIFE 内整体提升，两处 finishWithPacks 成功路径可直接调用
  function _requestPersistAfterRestore() {
    try {
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().then(function (granted) {
          if (granted) console.log('[SongResources] 恢复后持久化存储已授权');
        }).catch(function () {});
      }
    } catch (e) {}
  }

  var PACKS_JSON_PATH = '/resource-packs.json';
  var DB_NAME    = 'sg-resources';
  var DB_VERSION = 2;
  var STORE_FILES = 'files';   // key: relPath (string), value: ArrayBuffer
  var STORE_PACKS = 'packs';   // key: packId,  value: { packId, installedAt, version }
  var STORE_TEMP  = 'download-temp'; // key: packId, value: { received, buf } — 断点续传临时数据

  var BOOK_NAMES = {
    d: '大本', b: '补充本', x: '新歌颂咏',
    q: '青年诗歌', e: '儿童诗歌', c: '唱诗人',
    white: '白版合集', all: '蓝版PDF合集',
    xuanji: '唱诗人选辑',
    tehui: '特会标语诗歌',
    biye: '毕业诗歌',
  };

  // ── 全局网络可达性（延迟探测：启动时不再无条件发起，改为首次使用时才检测）────────
  // 探测目标：resourcePages（在线资源访问 CDN），未配置则视为不可达
  var _networkAvail = null; // null=未检测, true=可达, false=不可达
  var _networkCheckStarted = false;
  var _networkCheckP = null;
  function _startNetworkCheck() {
    if (_networkCheckStarted) return _networkCheckP || Promise.resolve(false);
    _networkCheckStarted = true;
    var pages = win.CX_SERVERS && win.CX_SERVERS.resourcePages;
    if (!pages || pages.length === 0) {
      // 未配置 resourcePages，兜底无意义，直接标记不可达
      _networkAvail = false;
      _networkCheckP = Promise.resolve(false);
      return _networkCheckP;
    }
    var probe = pages[0].replace(/\/$/, '') + '/version.json?_net=' + Date.now();
    _networkCheckP = fetch(probe, { method: 'HEAD', cache: 'no-store' })
      .then(function (r) { _networkAvail = (r.ok || r.status === 304); return _networkAvail; })
      .catch(function () { _networkAvail = false; return false; });
    return _networkCheckP;
  }

  // ── IndexedDB ─────────────────────────────────────────────────────────────

  var _dbPromise = null;

  function openDb() {
    if (_dbPromise) return _dbPromise;
    _dbPromise = new Promise(function (resolve, reject) {
      if (!win.indexedDB) { reject(new Error('不支持 IndexedDB')); return; }
      // iOS PWA 上 IndexedDB 可能被其它连接阻塞或挂起：加超时与 onblocked 兜底，
      // 失败后清空 _dbPromise 允许下次重试，避免调用方（如搜索）永久等待。
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        _dbPromise = null;
        reject(new Error('IndexedDB 打开超时'));
      }, 3000);
      function finish(fn, arg) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(arg);
      }
      var req = win.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function (e) {
        var db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_FILES)) {
          db.createObjectStore(STORE_FILES);
        }
        if (!db.objectStoreNames.contains(STORE_PACKS)) {
          db.createObjectStore(STORE_PACKS);
        }
        if (!db.objectStoreNames.contains(STORE_TEMP)) {
          db.createObjectStore(STORE_TEMP);
        }
      };
      req.onsuccess  = function (e) {
        var db = e.target.result;
        if (settled) { try { db.close(); } catch (err) {} return; }
        // 其它页面/标签页升级数据库时主动让出连接，避免阻塞新版本打开
        db.onversionchange = function () {
          try { db.close(); } catch (err) {}
          _dbPromise = null;
        };
        finish(resolve, db);
      };
      req.onerror    = function (e) { _dbPromise = null; finish(reject, e.target.error); }; // 允许重试
      req.onblocked  = function () { _dbPromise = null; finish(reject, new Error('IndexedDB 被其它连接占用')); };
    });
    return _dbPromise;
  }

  function idbGet(store, key) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var done = false;
        var timer = setTimeout(function () {
          if (done) return;
          done = true;
          reject(new Error('IndexedDB 读取超时'));
        }, 3000);
        function finish(fn, arg) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          fn(arg);
        }
        try {
          var tx  = db.transaction(store, 'readonly');
          var req = tx.objectStore(store).get(key);
          req.onsuccess = function () { finish(resolve, req.result); };
          req.onerror   = function () { finish(reject, req.error); };
        } catch (err) {
          finish(reject, err);
        }
      });
    });
  }

  function idbPut(store, key, value) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx  = db.transaction(store, 'readwrite');
        var req = tx.objectStore(store).put(value, key);
        req.onsuccess = function () { resolve(); };
        req.onerror   = function () { reject(req.error); };
      });
    });
  }

  /** 保存断点续传 checkpoint（v2: {v,extractedFiles} | v3: {v,cdEntries,extractedFiles}） */
  function idbSaveFileCheckpoint(packId, data) {
    // 兼容旧调用：传数组时包装成 v2 格式
    var record = Array.isArray(data) ? { v: 2, extractedFiles: data } : data;
    return idbPut(STORE_TEMP, packId, record);
  }
  function idbLoadPartial(packId) {
    return idbGet(STORE_TEMP, packId);
  }
  function idbDelPartial(packId) {
    return openDb().then(function (db) {
      return new Promise(function (resolve) {
        var tx = db.transaction(STORE_TEMP, 'readwrite');
        tx.oncomplete = resolve;
        tx.onerror    = resolve; // 不影响主流程
        tx.objectStore(STORE_TEMP).delete(packId);
      });
    });
  }

  /** 批量写入文件（同一事务，提升速度） */
  function idbPutFiles(entries) {
    // entries: [{key, buf}]
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE_FILES, 'readwrite');
        tx.oncomplete = resolve;
        tx.onerror    = function () { reject(tx.error); };
        var store = tx.objectStore(STORE_FILES);
        entries.forEach(function (e) { store.put(e.buf, e.key); });
      });
    });
  }

  /** 删除 store 中所有匹配前缀的 key */
  function idbDeleteByPrefix(store, prefix) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx  = db.transaction(store, 'readwrite');
        var os  = tx.objectStore(store);
        var req = os.getAllKeys();
        tx.oncomplete = resolve;
        tx.onerror    = function () { reject(tx.error); };
        req.onsuccess = function () {
          (req.result || []).forEach(function (k) {
            if (String(k).startsWith(prefix)) os.delete(k);
          });
        };
      });
    });
  }

  /** 统计 store 中匹配前缀的 key 数量 */
  function idbCountByPrefix(store, prefix) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx  = db.transaction(store, 'readonly');
        var req = tx.objectStore(store).getAllKeys();
        tx.oncomplete = function () {};
        tx.onerror    = function () { reject(tx.error); };
        req.onsuccess = function () {
          var n = 0;
          (req.result || []).forEach(function (k) {
            if (String(k).startsWith(prefix)) n++;
          });
          resolve(n);
        };
      });
    });
  }

  // ── 清单获取 ──────────────────────────────────────────────────────────────

  var _manifestCache = null;
  var _manifestPromise = null; // 在途网络请求：并发调用共享同一个 Promise，避免重复测速/拉取
  var MANIFEST_IDB_KEY = '__manifest__'; // IDB 持久化 key

  /** 读取已缓存清单（内存 → IDB），绝不发起网络请求。 */
  function getCachedManifest() {
    if (_manifestCache) return Promise.resolve(_manifestCache);
    return idbGet(STORE_FILES, MANIFEST_IDB_KEY).then(function (cached) {
      if (cached) {
        _manifestCache = cached;
        return cached;
      }
      return null;
    }).catch(function () { return null; });
  }

  /** 联网拉取清单（在途去重）；失败时回退 IDB 缓存。 */
  function _fetchManifestNetwork() {
    if (_manifestPromise) return _manifestPromise;
    _manifestPromise = pickFastestR2(null).then(function (r2Base) {
      return fetch(r2Base + PACKS_JSON_PATH + '?t=' + Date.now(), { cache: 'no-cache' })
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        })
        .then(function (data) {
          _manifestCache = data;
          // 持久化到 IDB，供离线降级与后续冷启动直接读取
          idbPut(STORE_FILES, MANIFEST_IDB_KEY, data).catch(function () {});
          return data;
        });
    }).catch(function (err) {
      return getCachedManifest().then(function (cached) {
        if (cached) {
          console.warn('[SongResources] 清单网络获取失败，使用 IDB 缓存降级:', err.message);
          return cached;
        }
        _invalidateRaceCache();
        throw err;
      });
    }).then(function (data) {
      _manifestPromise = null;
      return data;
    }, function (err) {
      _manifestPromise = null;
      throw err;
    });
    return _manifestPromise;
  }

  /**
   * 获取资源包清单。
   * - 默认：内存/IDB 缓存优先，无缓存才联网 —— 冷启动校验/动态分类/播放器等不再探测 R2。
   * - { refresh: true }：强制联网刷新（资源管理弹框打开时用），失败回退缓存。
   */
  function getManifest(opts) {
    var refresh = !!(opts && opts.refresh);
    if (_manifestPromise) return _manifestPromise;
    if (!refresh) {
      if (_manifestCache) return Promise.resolve(_manifestCache);
      return getCachedManifest().then(function (cached) {
        return cached || _fetchManifestNetwork();
      });
    }
    return _fetchManifestNetwork();
  }

  // ── 竞速缓存清理 ──────────────────────────────────────────────────────────
  // 任何网络请求失败一次即清空竞速缓存，下次请求时自动重新竞速
  // 注意：不再清空 _manifestCache，因为它是独立于竞速的缓存
  function _invalidateRaceCache() {
    _r2BestCache = null;
    _r2BestCacheTime = 0;
    _r2BestCacheNet = '';
    _r2ListCache = null;
    _r2ListCacheTime = 0;
    _r2ListCacheNet = '';
    _networkAvail = null;
    _networkCheckStarted = false;
    _networkCheckP = null;
    console.log('[SongResources] 竞速缓存已清理，下次请求将重新竞速');
  }

  // ── R2 最快地址选择 ───────────────────────────────────────────────────────

  var _r2BestCache = null;
  var _r2BestCacheTime = 0;   // 缓存时间戳
  var _r2BestCacheNet = '';   // 缓存时的网络类型（用于网络变化检测）
  var R2_CACHE_TTL = 5 * 60 * 1000;  // 缓存有效期 5 分钟
  var _r2SelectedLabel = ''; // 测速后记录选中服务器名称（用于 UI 提示）

  // 按响应时间升序的可用 R2 源列表缓存（供下载停滞切源使用，对齐 APK 下载多候选策略）
  var _r2ListCache = null;
  var _r2ListCacheTime = 0;
  var _r2ListCacheNet = '';

  // ── 下载停滞防护（对齐 APK 下载的运行中体检）──
  var STALL_FIRST_BYTE_MS = 15000; // 数据请求首字节最长等待（含响应头）
  var STALL_STALL_MS      = 30000; // 运行中相邻数据块最长间隔
  var FETCH_TIMEOUT_MS    = 12000; // HEAD / ZIP 目录等小请求超时
  // 看门狗判定某源停滞后的冷却时间（冷却期内不再选择该源）
  var R2_COOLDOWN_MS      = 5 * 60 * 1000;
  var _r2Cooldown = {}; // url → 冷却截止时间戳

  // 后台下载状态：rowKey → { progress, speedKBs, packIdx, packCount, stage, paused, abortController, onUpdate }
  var _activeDownloads = {};
  var _needsReload = false;  // 下载或恢复资源后，关闭对话框时需要刷新页面
  // 当前打开的资源管理弹框引用（下载完成后刷新行）
  var _resourcesDlg = null;
  // 恢复保护窗口截止时间戳：恢复进行中及完成后短时间内，禁用 verifyIntegrity/_detectEviction，
  // 防止把「先写文件、后写记录」的半途状态误判为系统驱逐而清除 pack 记录（0 = 未启用）
  var _restoreGuardUntil = 0;

  /**
   * 获取当前网络类型标识（用于缓存失效检测）
   * 网络从 WiFi 切到 4G 时应重新测速
   */
  function _getNetworkType() {
    var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    return conn ? (conn.type || conn.effectiveType || 'unknown') : 'unknown';
  }

  /**
   * 合并外部 signal 与内部 AbortController 的 signal。
   * 返回 { signal, dispose }；dispose 时若外部已 abort 则内部 controller 保持中止，
   * 否则恢复内部 controller 以便后续复用（看门狗切源场景）。
   */
  function _mergeSignal(extSignal) {
    if (!extSignal || typeof AbortController === 'undefined') {
      return { signal: extSignal || null, dispose: function () {} };
    }
    var ac = new AbortController();
    var onAbort = function () { try { ac.abort(); } catch (e) {} };
    if (extSignal.aborted) onAbort();
    else extSignal.addEventListener('abort', onAbort);
    return {
      signal: ac.signal,
      dispose: function () {
        extSignal.removeEventListener('abort', onAbort);
        if (!extSignal.aborted) { try { ac.abort(); } catch (e) {} }
      },
    };
  }

  /** 从 pickFastestR2 的测速结果中填充可用源列表缓存（按响应时间升序），并记录选中源 */
  function _cacheR2List(results, best) {
    var ok = results.filter(function (r) { return r.success; }).sort(function (a, b) { return a.time - b.time; });
    if (ok.length === 0) return;
    _r2ListCache     = ok.map(function (r) { return r.base; });
    _r2ListCacheTime = Date.now();
    _r2ListCacheNet  = _getNetworkType();
    // 记录选中源（竞速最快的），若缓存列表存在则确保其排首位，切源时优先
    if (best) {
      var bi = _r2ListCache.indexOf(best);
      if (bi > 0) { _r2ListCache.splice(bi, 1); _r2ListCache.unshift(best); }
    }
    console.log('[SongResources] R2 候选源列表(' + _r2ListCache.length + '):', _r2ListCache.join(' | '));
  }

  /** 取当前可用的候选源列表（不含冷却中的源），为空则返回 null */
  function _getR2Candidates() {
    var now = Date.now();
    if (_r2ListCache && (now - _r2ListCacheTime < R2_CACHE_TTL) && _r2ListCacheNet === _getNetworkType()) {
      var list = _r2ListCache.filter(function (u) {
        return !(_r2Cooldown[u] && _r2Cooldown[u] > now);
      });
      return list.length ? list : null;
    }
    return null;
  }

  /** 标记某源进入冷却（看门狗判定停滞时调用） */
  function _cooldownR2(url) {
    if (!url) return;
    _r2Cooldown[url] = Date.now() + R2_COOLDOWN_MS;
    console.warn('[SongResources] R2 源进入冷却: ' + url);
  }

  /** 是否因外部 signal（用户暂停）中止。
   *  唯一可靠判据是 extSignal.aborted——看门狗的内部 abort 也会产生
   *  name === 'AbortError' 的 DOMException，不能作为用户暂停依据。 */
  function _isUserAbort(err, extSignal) {
    return !!(extSignal && extSignal.aborted);
  }

  /** 网络类可重试错误判定（看门狗切源 / 源失败后换源重试时使用） */
  function _isRetryableNetErr(err) {
    if (!err) return false;
    if (err.name === 'AbortError' || err.aborted) return true; // 看门狗或用户中止均视为可重试（用户中止由上层过滤）
    var m = err.message || String(err);
    // HTTP 5xx、网络层错误
    return /HTTP (5\d\d|408|429)/.test(m)
      || /(Failed to fetch|NetworkError|网络|timeout|超时|interrupted|ERR_)/i.test(m);
  }

  /** 带超时的 fetch（HEAD / ZIP 中央目录等小请求，防止无限挂起） */
  function _fetchWithTimeout(url, opts, timeoutMs) {
    opts = opts || {};
    if (typeof AbortController === 'undefined') return fetch(url, opts);
    var ac    = new AbortController();
    var timer = setTimeout(function () { ac.abort(); }, timeoutMs || FETCH_TIMEOUT_MS);
    var fo    = {};
    for (var k in opts) fo[k] = opts[k];
    fo.signal = ac.signal;
    return fetch(url, fo).then(
      function (r) { clearTimeout(timer); return r; },
      function (e) { clearTimeout(timer); throw e; }
    );
  }

  /**
   * 数据流看门狗：监测下载流停滞并 abort。
   * - 首字节超时：firstByteMs 内未收到任何数据（含响应头未返回）→ abort
   * - 运行中停滞：stallMs 内无新数据块 → abort
   * abort 后 fetch/read 以 AbortError reject；调用方结合外部 signal 区分
   * 「用户暂停」（外部 signal.aborted）与「看门狗切源」（内部触发）。
   * 返回 { feed, stop }；每收到一个数据块调用 feed()，下载结束/异常调用 stop()。
   */
  function _startStreamWatchdog(ac, firstByteMs, stallMs) {
    if (!ac) return null;
    var lastTime = Date.now();
    var gotFirst = false;
    var stopped  = false;
    var timer = setInterval(function () {
      if (stopped) return;
      var idle = Date.now() - lastTime;
      if (idle >= (gotFirst ? stallMs : firstByteMs)) {
        stopped = true;
        clearInterval(timer);
        console.warn('[SongResources] 下载停滞 ' + Math.round(idle / 1000) +
          's（' + (gotFirst ? '数据中断' : '无首字节') + '），中断当前线路');
        try { ac.abort(); } catch (e) {}
      }
    }, 1000);
    return {
      feed: function () { lastTime = Date.now(); gotFirst = true; },
      stop: function () { stopped = true; clearInterval(timer); },
    };
  }

  /** 单源 probe：Range GET 前 100KB 测速，resolve {base,time,success}（永不 reject） */
  function _r2Probe(baseUrl) {
    return new Promise(function (resolve) {
      var probeUrl = baseUrl + PACKS_JSON_PATH + '?_probe=' + Date.now();
      var t0 = Date.now();
      var timeout = setTimeout(function () {
        resolve({ base: baseUrl, time: Infinity, success: false });
      }, 5000);

      fetch(probeUrl, {
        method: 'GET',
        cache: 'no-store',
        headers: { 'Range': 'bytes=0-102399' }  // 下载前 100KB 测速
      }).then(function (r) {
        clearTimeout(timeout);
        var elapsed = Date.now() - t0;
        // 200=完整响应(小文件不支持Range) 206=Partial Content
        if (r.ok || r.status === 206) {
          // 消费 body 避免泄漏
          r.arrayBuffer().catch(function () {});
          resolve({ base: baseUrl, time: elapsed, success: true });
        } else {
          resolve({ base: baseUrl, time: Infinity, success: false });
        }
      }).catch(function () {
        clearTimeout(timeout);
        resolve({ base: baseUrl, time: Infinity, success: false });
      });
    });
  }

  /**
   * 并发实测下载选最快 R2 地址，返回 Promise<string> 最快的根 URL。
   * 策略：对每个候选发 Range GET 请求下载前 100KB，按响应时间选最快。
   * 两阶段选择：2 秒内最快成功的直接选中，超时则等全部完成后选最短响应时间。
   * 缓存 TTL 5 分钟 + 网络变化时失效。
   */
  function pickFastestR2(manifest) {
    // 检查缓存是否有效
    var now = Date.now();
    var currentNet = _getNetworkType();
    if (_r2BestCache && (now - _r2BestCacheTime < R2_CACHE_TTL) && _r2BestCacheNet === currentNet) {
      return Promise.resolve(_r2BestCache);
    }
    // 网络变化或缓存过期，清空重测
    _r2BestCache = null;

    // 收集候选：CX_SERVERS.r2 + manifest.r2BaseUrl（若不在列表中则追加）
    var candidates = R2_ORIGINS.map(function (u) { return u.replace(/\/$/, ''); });
    if (manifest && manifest.r2BaseUrl) {
      var base = manifest.r2BaseUrl.replace(/\/$/, '');
      if (base && candidates.indexOf(base) === -1) candidates.push(base);
    }
    if (candidates.length === 0) return Promise.reject(new Error('未配置 R2 访问地址（CX_SERVERS.r2）'));
    if (candidates.length === 1) {
      _r2BestCache = candidates[0];
      _r2BestCacheTime = Date.now();
      _r2BestCacheNet = currentNet;
      return Promise.resolve(_r2BestCache);
    }

    // 并发实测下载前 100KB（对齐 APK 下载测速逻辑）
    var testPromises = candidates.map(_r2Probe);

    // 两阶段选择（对齐 APK 下载策略）
    var racePromise = Promise.race(testPromises.map(function (p) {
      return p.then(function (r) { return r.success ? r : new Promise(function () {}); });
    }));

    return Promise.race([
      racePromise,
      new Promise(function (resolve) { setTimeout(function () { resolve(null); }, 2000); })
    ]).then(function (quickResult) {
      if (quickResult && quickResult.success) {
        // 第一阶段：2 秒内最快成功的直接选中
        _r2BestCache = quickResult.base;
        _r2BestCacheTime = Date.now();
        _r2BestCacheNet = _getNetworkType();
        _r2SelectedLabel = quickResult.base + ' (' + quickResult.time + 'ms)';
        console.log('[SongResources] R2 最快地址(竞速): ' + _r2SelectedLabel);
        // 同步填充候选源列表（用已完成探测的结果；未完成的部分在下面补全）
        Promise.all(testPromises).then(function (results) { _cacheR2List(results, _r2BestCache); });
        return _r2BestCache;
      }
      // 第二阶段：等全部完成，选响应时间最短的
      return Promise.all(testPromises).then(function (results) {
        var best = null, bestTime = Infinity;
        results.forEach(function (r) {
          if (r.success && r.time < bestTime) {
            bestTime = r.time;
            best = r.base;
          }
        });
        if (!best) return Promise.reject(new Error('所有 R2 地址均不可达'));
        _r2BestCache = best;
        _r2BestCacheTime = Date.now();
        _r2BestCacheNet = _getNetworkType();
        _r2SelectedLabel = best + ' (' + bestTime + 'ms)';
        console.log('[SongResources] R2 最快地址(全量): ' + _r2SelectedLabel);
        _cacheR2List(results, _r2BestCache);
        return _r2BestCache;
      });
    });
  }

  // ── 状态查询 ──────────────────────────────────────────────────────────────

  function isPackInstalled(packId) {
    return idbGet(STORE_PACKS, packId).then(function (v) { return !!v; }).catch(function () { return false; });
  }

  function getBookStatus(bookLetter) {
    return getManifest().then(function (manifest) {
      var packs = manifest.packs || [];
      var mp3Packs = packs.filter(function (p) { return p.type === 'mp3' && p.bookLetter === bookLetter; });
      var pdfPacks = packs.filter(function (p) { return p.type === 'pdf' && p.bookLetter === bookLetter; });
      function countInstalled(list) {
        if (list.length === 0) return Promise.resolve({ installed: 0, totalParts: 0 });
        return Promise.all(list.map(function (p) { return isPackInstalled(p.id); }))
          .then(function (flags) {
            var installed = flags.filter(Boolean).length;
            return { installed: installed, totalParts: list.length };
          });
      }
      return Promise.all([countInstalled(mp3Packs), countInstalled(pdfPacks)])
        .then(function (res) { return { mp3: res[0], pdf: res[1] }; });
    });
  }

  // ── 下载解压 ──────────────────────────────────────────────────────────────

  function ensureUnzipper() {
    if (win.fflate) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = (win.CX_ROOT || './') + 'vendor/fflate.min.js';
      s.onload  = function () { win.fflate ? resolve() : reject(new Error('fflate 加载后 window.fflate 未定义')); };
      s.onerror = function () { reject(new Error('fflate 加载失败')); };
      document.head.appendChild(s);
    });
  }

  /**
   * 流式下载并解压一个资源包到 IDB（fflate.Unzip 流式解压，边下边写）。
   * 内存峰值：约 1× 当前提取文件大小，不再合并全量 ZIP 缓冲。
   *
   * opts.signal         — AbortSignal（可选，用于暂停/取消）
   * opts.extractedFiles — 已提取文件列表（跳过已入库的文件）
   *
   * 暂停/中断时保存文件级 checkpoint 到 IDB，reject err.aborted=true。
   */
  function downloadPack(pack, onProgress, opts) {
    opts = opts || {};
    var signal         = opts.signal         || null;
    var extractedFiles = opts.extractedFiles || null;
    var candidates     = opts.candidates     || null;  // 候选源列表（供切源重试，仅用 candidates[0]）
    if (onProgress) onProgress(0);

    // ── 构建已提取文件 Set ──
    var extractedSet = {};
    if (extractedFiles) {
      extractedFiles.forEach(function (f) { extractedSet[f] = true; });
    }

    // 单源：candidates[0] 优先（编排器已按优先级/冷却过滤），否则回退测速
    var getBase = (candidates && candidates.length)
      ? Promise.resolve(candidates[0])
      : ensureUnzipper().then(function () {
          return getManifest().then(function (manifest) { return pickFastestR2(manifest); });
        });

    return getBase.then(function (r2Base) {
      var url = r2Base + '/r2-packs/' + pack.file;

      return new Promise(function (resolve, reject) {
        var newlyExtracted   = []; // 本次写入 IDB 的文件
        var pendingWrites    = 0;  // 进行中的 IDB 写操作
        var pumpDone         = false;
        var fatalErr         = null;
        var writeErr         = null;
        var _checkpointedCount = 0;
        var CHECKPOINT_EVERY   = 10; // 每 N 个文件存一次文件级 checkpoint

        function _saveCheckpoint() {
          var all = Object.keys(extractedSet).concat(newlyExtracted);
          idbSaveFileCheckpoint(pack.id, all).catch(function () {});
          _checkpointedCount = newlyExtracted.length;
        }

        function tryResolve() {
          if (!pumpDone || pendingWrites > 0) return;
          var err = fatalErr || writeErr;
          if (err) {
            _saveCheckpoint();
            reject(err);
            return;
          }
          if (onProgress) onProgress(0.97, 0, 'write');
          // 落记录前最终数量核对：截断若恰好落在条目边界，fflate 不会抛错，
          // 已写文件保留但数量不足——不达标就不写「已下载」，保留 checkpoint 供续传
          _assertPackComplete(pack)
            .then(function () {
              return idbPut(STORE_PACKS, pack.id, { packId: pack.id, installedAt: Date.now(), version: pack.version || null });
            })
            .then(function () { return idbDelPartial(pack.id); })
            .then(function () { if (onProgress) onProgress(1, 0, 'done'); resolve(); })
            .catch(function (e) { _saveCheckpoint(); reject(e); });
        }

        // ── fflate.Unzip 流式解压 ──
        var unzip = new win.fflate.Unzip();
        unzip.register(win.fflate.UnzipInflate);
        // 截断检测：跟踪数据流末尾 22 字节，流结束时校验 EOCD 结束标记（PK\x05\x06）。
        // 与备份导入同款：截断落在条目边界/文件头中间时 fflate 不抛错，会静默半成功
        var _tail = _makeZipTailTracker();

        unzip.onfile = function (file) {
          var name = file.name.replace(/^\/+/, '');

          // 已提取过（断点续传 skip）：仍需 start() 消耗数据，但丢弃输出
          if (extractedSet[name]) {
            file.ondata = function () {};
            file.start();
            return;
          }

          var fileChunks = [];
          var fileHasErr = false;
          file.ondata = function (err, data, final) {
            if (err) { fileHasErr = true; if (!writeErr) writeErr = new Error('解压 ' + name + ' 失败'); return; }
            if (fileHasErr || fatalErr) return;
            fileChunks.push(new Uint8Array(data.buffer, data.byteOffset, data.length));
            if (final) {
              var total = fileChunks.reduce(function (s, c) { return s + c.length; }, 0);
              var merged = new Uint8Array(total);
              var off = 0;
              fileChunks.forEach(function (c) { merged.set(c, off); off += c.length; });
              fileChunks = null;
              pendingWrites++;
              idbPut(STORE_FILES, name, merged.buffer).then(function () {
                merged = null;
                newlyExtracted.push(name);
                pendingWrites--;
                if (newlyExtracted.length - _checkpointedCount >= CHECKPOINT_EVERY) _saveCheckpoint();
                tryResolve();
              }).catch(function (e) {
                merged = null;
                pendingWrites--;
                if (!writeErr) writeErr = e;
                tryResolve();
              });
            }
          };
          file.start();
        };

// ── Fetch + pump ──
        var fetchOpts = {};
        // 组合外部信号（用户暂停）与内部看门狗 controller（停滞切源）
        var merged = _mergeSignal(signal);
        var fetchAc = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        var fetchSig = fetchAc ? fetchAc.signal : merged.signal;
        if (fetchAc && merged.signal) {
          var onUserAbort = function () { try { fetchAc.abort(); } catch (e) {} };
          if (merged.signal.aborted) onUserAbort();
          else merged.signal.addEventListener('abort', onUserAbort);
        }
        if (fetchSig) fetchOpts.signal = fetchSig;
        var watchdog = fetchAc ? _startStreamWatchdog(fetchAc, STALL_FIRST_BYTE_MS, STALL_STALL_MS) : null;

        fetch(url, fetchOpts).then(function (r) {
          if (watchdog) watchdog.feed(); // 响应头已返回
          if (!r.ok) throw new Error('下载失败 HTTP ' + r.status + ': ' + url);
          var contentLength = parseInt(r.headers.get('content-length') || '0', 10);
          var received = 0;
          var _spT0 = Date.now(), _spBytes = 0, _spKBs = 0;

          if (!r.body) {
            if (onProgress) onProgress(0.2);
            return r.arrayBuffer().then(function (buf) {
              var _u8 = new Uint8Array(buf);
              _tail.track(_u8);
              // 完整性收口：完整 ZIP 必以 EOCD 结束。缺失即被截断（网络中断/边缘缓存
              // 截断等），抛错走 checkpoint 续传，绝不能静默半成功并写「已下载」
              if (!_tail.hasEocd()) {
                throw new Error('下载数据不完整（缺少 ZIP 结束标记），已保留断点，可重试续传');
              }
              try { unzip.push(_u8, true); _u8 = null; buf = null; }
              catch (e) { fatalErr = e; }
              if (watchdog) watchdog.stop();
              merged.dispose();
              pumpDone = true; tryResolve();
            });
          }

          var reader = r.body.getReader();
          function pump() {
            return reader.read().then(function (result) {
              if (result.done) {
                if (watchdog) watchdog.stop();
                // 完整性收口（同备份导入）：完整 ZIP 必以 EOCD 结束；缺失即被截断，
                // 抛出后由 pump().catch 统一处理：冷却切源 + 保存 checkpoint + 拒绝
                if (!_tail.hasEocd()) {
                  throw new Error('下载数据不完整（缺少 ZIP 结束标记），已保留断点，可重试续传');
                }
                try { unzip.push(new Uint8Array(0), true); }
                catch (e) { if (!fatalErr) fatalErr = e; }
                pumpDone = true; tryResolve();
                return;
              }
              var chunk = result.value;
              if (watchdog) watchdog.feed(); // 有新数据，重置停滞计时
              received += chunk.length;
              _spBytes += chunk.length;
              var now = Date.now(), dt = now - _spT0;
              if (dt >= 700) { _spKBs = Math.round(_spBytes / dt * 1000 / 1024); _spBytes = 0; _spT0 = now; }
              if (onProgress && contentLength) onProgress(received / contentLength * 0.95, _spKBs, 'download');
              _tail.track(chunk);
              try { unzip.push(chunk); }
              catch (e) { fatalErr = e; pumpDone = true; _saveCheckpoint(); tryResolve(); return; }
              return pump();
            }).catch(function (err) {
              if (watchdog) watchdog.stop();
              merged.dispose();
              fatalErr = err instanceof Error ? err : new Error(String(err));
              var isUserAbort = _isUserAbort(fatalErr, signal);
              if (!isUserAbort) {
                if (fatalErr.name === 'AbortError' || fatalErr.aborted) fatalErr._watchdogSwitch = true;
                _cooldownR2(r2Base);
              }
              if (isUserAbort) fatalErr.aborted = true;
              pumpDone = true; _saveCheckpoint(); tryResolve();
            });
          }
          return pump();
        }).catch(function (err) {
          if (watchdog) watchdog.stop();
          merged.dispose();
          fatalErr = err instanceof Error ? err : new Error(String(err));
          var isUserAbort = _isUserAbort(fatalErr, signal);
          if (!isUserAbort) {
            if (fatalErr.name === 'AbortError' || fatalErr.aborted) fatalErr._watchdogSwitch = true;
            _cooldownR2(r2Base);
          }
          if (isUserAbort) fatalErr.aborted = true;
          pumpDone = true; tryResolve();
        });
      });
    });
  }

  // ── ZIP Range 断点续传 ────────────────────────────────────────────────────

  /**
   * 读取 ZIP 中央目录（Central Directory），返回每个条目的字节偏移信息。
   * 最多 3 次小 HTTP 请求（HEAD + 1~2 条 Range），总流量 << 1 MB。
   * 若服务端不支持 Range 或请求失败，返回 null（触发降级到流式下载）。
   *
   * 返回：{ fileSize, entries: [{name, localHeaderOffset, compressedSize, method}] }
   */
  function _fetchZipCentralDir(url) {
    var fileSize;
    var tailBuf;     // 从文件末尾读取的字节
    var tailOffset;  // tailBuf 在整个文件中的起始偏移

    // ── Step 1: HEAD 取文件大小，确认 Range 支持 ──
    return _fetchWithTimeout(url, { method: 'HEAD', cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HEAD 失败 ' + r.status);
      var ar = r.headers.get('Accept-Ranges');
      if (ar && ar.toLowerCase() === 'none') return null; // 明确禁止
      var cl = parseInt(r.headers.get('Content-Length') || '0', 10);
      if (!cl || cl < 22) return null; // 文件太小或无 Content-Length
      fileSize = cl;

      // ── Step 2: 读尾部 65536 字节，定位 EOCD ──
      var tailLen = Math.min(65536, fileSize);
      tailOffset  = fileSize - tailLen;
      return _fetchWithTimeout(url, {
        cache: 'no-store',
        headers: { 'Range': 'bytes=' + tailOffset + '-' + (fileSize - 1) },
      }).then(function (r2) {
        // 仅接受 206：若服务端/CDN 忽略 Range 返回 200，arrayBuffer() 会把整个文件
        // （最大 1.5GB）读进内存，WebView 上是 OOM 风险；返回 null 走流式降级
        if (r2.status !== 206) return null;
        return r2.arrayBuffer();
      });
    }).then(function (ab) {
      if (!ab) return null;
      tailBuf = new DataView(ab);

      // ── Step 3: 从尾部向前搜索 EOCD 签名 0x06054b50 ──
      var eocdPos = -1;
      for (var i = tailBuf.byteLength - 22; i >= 0; i--) {
        if (tailBuf.getUint32(i, true) === 0x06054b50) { eocdPos = i; break; }
      }
      if (eocdPos === -1) return null;

      var cdSize   = tailBuf.getUint32(eocdPos + 12, true);
      var cdOffset = tailBuf.getUint32(eocdPos + 16, true);

      // ── ZIP64 检测：如果 cdOffset/cdSize 是 0xFFFFFFFF，需要解析 Zip64 EOCD ──
      if (cdOffset === 0xFFFFFFFF || cdSize === 0xFFFFFFFF) {
        // 搜索 Zip64 EOCD Locator 签名 0x07064b50（在 EOCD 前 20 字节）
        if (eocdPos < 20 || tailBuf.getUint32(eocdPos - 20, true) !== 0x07064b50) return null;
        var z64EocdOffset = _readUint64LE(tailBuf, eocdPos - 20 + 8);
        // 如果 Zip64 EOCD 在 tail 范围内，直接读；否则再发一次 Range
        var z64InTail = (z64EocdOffset >= tailOffset);
        var getZ64 = z64InTail
          ? Promise.resolve(tailBuf.buffer)
          : _fetchWithTimeout(url, { cache: 'no-store', headers: { 'Range': 'bytes=' + z64EocdOffset + '-' + (z64EocdOffset + 55) } })
              .then(function (r) { return r.status === 206 ? r.arrayBuffer() : null; });
        return getZ64.then(function (z64ab) {
          if (!z64ab) return null;
          var z64dv = new DataView(z64ab);
          var off   = z64InTail ? (z64EocdOffset - tailOffset) : 0;
          if (z64dv.getUint32(off, true) !== 0x06064b50) return null;
          cdSize   = _readUint64LE(z64dv, off + 40);
          cdOffset = _readUint64LE(z64dv, off + 48);
          return _fetchCdSection(url, cdOffset, cdSize, tailBuf, tailOffset, fileSize);
        });
      }

      return _fetchCdSection(url, cdOffset, cdSize, tailBuf, tailOffset, fileSize);
    }).catch(function (e) {
      console.warn('[SongResources] _fetchZipCentralDir 失败:', e.message);
      return null;
    });
  }

  /** 读 Uint64 LE（JS 只有 53-bit 安全整数，足够处理合理大小的文件） */
  function _readUint64LE(dv, offset) {
    var lo = dv.getUint32(offset, true);
    var hi = dv.getUint32(offset + 4, true);
    return hi * 0x100000000 + lo;
  }

  // ── CRC32（ZIP 校验）─────────────────────────────────────────────────────
  // 标准 IEEE 802.3 CRC-32，与 ZIP 中央目录中存储的 crc32 一致。
  var _crcTable = null;
  function _crc32Table() {
    if (_crcTable) return _crcTable;
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    _crcTable = t;
    return t;
  }
  /** 计算 Uint8Array 数据的 CRC32（IEEE 802.3），返回无符号 32 位整数 */
  function _crc32(buf) {
    var table = _crc32Table();
    var crc = 0xffffffff;
    for (var i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  /** 取 Central Directory 字节段并解析所有条目 */
  function _fetchCdSection(url, cdOffset, cdSize, tailBuf, tailOffset, fileSize) {
    var cdEnd    = cdOffset + cdSize - 1;
    var cdInTail = (cdOffset >= tailOffset);

    var getCd = cdInTail
      ? Promise.resolve(tailBuf.buffer.slice(cdOffset - tailOffset, cdOffset - tailOffset + cdSize))
      : _fetchWithTimeout(url, { cache: 'no-store', headers: { 'Range': 'bytes=' + cdOffset + '-' + cdEnd } })
          .then(function (r) { return r.status === 206 ? r.arrayBuffer() : null; });

    return getCd.then(function (cdab) {
      if (!cdab) return null;
      var dv      = new DataView(cdab);
      var entries = [];
      var pos     = 0;
      var dec     = (typeof TextDecoder !== 'undefined') ? new TextDecoder('utf-8', { fatal: false }) : null;

      while (pos + 46 <= cdab.byteLength) {
        if (dv.getUint32(pos, true) !== 0x02014b50) break; // not a CD entry
        var method           = dv.getUint16(pos + 10, true);
        var crc32            = dv.getUint32(pos + 16, true);
        var compressedSize   = dv.getUint32(pos + 20, true);
        var uncompressedSize = dv.getUint32(pos + 24, true);
        var localHeaderOffset= dv.getUint32(pos + 42, true);
        var fileNameLen      = dv.getUint16(pos + 28, true);
        var extraLen         = dv.getUint16(pos + 30, true);
        var commentLen       = dv.getUint16(pos + 32, true);

        var nameBytes = new Uint8Array(cdab, pos + 46, fileNameLen);
        var name = dec
          ? dec.decode(nameBytes)
          : String.fromCharCode.apply(null, nameBytes);

        // Zip64 扩展字段：uncompressedSize / compressedSize / localHeaderOffset 可能在 extra 中
        // Zip64 字段顺序固定为：uncompressedSize(8) → compressedSize(8) → localHeaderOffset(8)，仅记录为 0xFFFFFFFF 的字段
        var gpFlag = dv.getUint16(pos + 8, true);
        if (uncompressedSize === 0xFFFFFFFF || compressedSize === 0xFFFFFFFF || localHeaderOffset === 0xFFFFFFFF) {
          var extraStart = pos + 46 + fileNameLen;
          var extraEnd   = extraStart + extraLen;
          var ep = extraStart;
          while (ep + 4 <= extraEnd) {
            var tag = dv.getUint16(ep, true);
            var sz  = dv.getUint16(ep + 2, true);
            if (tag === 0x0001) { // Zip64 extended info
              var ei = ep + 4, eiEnd = ei + sz;
              if (uncompressedSize === 0xFFFFFFFF && ei + 8 <= eiEnd) { uncompressedSize = _readUint64LE(dv, ei); ei += 8; }
              if (compressedSize   === 0xFFFFFFFF && ei + 8 <= eiEnd) { compressedSize   = _readUint64LE(dv, ei); ei += 8; }
              if (localHeaderOffset=== 0xFFFFFFFF && ei + 8 <= eiEnd) { localHeaderOffset= _readUint64LE(dv, ei); }
              break;
            }
            ep += 4 + sz;
          }
        }

        // 修正 Latin-1 误编码的中文路径（ZIP spec: UTF-8 flag bit 11）
        var isUtf8 = !!(gpFlag & 0x0800);
        if (!isUtf8 && dec) {
          try {
            var fixed = decodeURIComponent(escape(name));
            if (fixed && fixed !== name) name = fixed;
          } catch (e) { /* already valid */ }
        }

        entries.push({
          name:              name.replace(/^\/+/, ''),
          localHeaderOffset: localHeaderOffset,
          compressedSize:    compressedSize,
          uncompressedSize:  uncompressedSize,
          crc32:             crc32,
          method:            method,
        });
        pos += 46 + fileNameLen + extraLen + commentLen;
      }

      if (entries.length === 0) return null;
      return { fileSize: fileSize, entries: entries };
    });
  }

/**
   * 基于 ZIP Range 请求的真正断点续传下载（单源尝试，源由 candidates[0] 指定）。
   *
   * 首次全量下载：HEAD + ≤2 次小 Range（取 CD）+ 1 次 Range（数据）
   * 断点恢复：若 checkpoint v3 已缓存 cdEntries，直接跳到数据 Range，
   *           计算仍缺少的文件的最小 localHeaderOffset，只下载那之后的字节。
   *
   * 若 Range 不支持（服务端或网络拦截），返回 null，调用方降级到流式下载。
   *
   * 停滞防护：数据 Range 请求挂看门狗（首字节 15s / 数据块间隔 30s）。
   * 看门狗触发或网络失败时，将当前源冷却（_cooldownR2）并 reject 一个
   * 带 ._watchdogSwitch 的错误，由 _downloadPackWithRetry 编排切换下一候选源
   * （checkpoint 仍在，天然断点续传）。
   *
   * opts: { cdEntries?, extractedFiles?, signal?, candidates? }
   *   candidates — 候选源数组（按优先级排序），本函数仅使用 candidates[0]；
   *                为空时回退到 pickFastestR2 测速最快源（独立调用场景）。
   */
  function _downloadPackRanged(pack, onProgress, opts) {
    opts = opts || {};
    var signal         = opts.signal         || null;
    var extractedFiles = opts.extractedFiles || [];
    var cdEntries      = opts.cdEntries      || null;
    var candidates     = opts.candidates     || null;

    if (onProgress) onProgress(0);

    // 单源：candidates[0] 优先（编排器已按优先级/冷却过滤），否则回退测速
    var getBase = (candidates && candidates.length)
      ? Promise.resolve(candidates[0])
      : getManifest().then(function (manifest) { return pickFastestR2(manifest); });

    return getBase.then(function (r2Base) {
      var url = r2Base + '/r2-packs/' + pack.file;

      // ── 1. 获取 Central Directory（可能复用缓存） ──
      var getCd = cdEntries
        ? Promise.resolve({ fileSize: 0, entries: cdEntries })
        : _fetchZipCentralDir(url);

      return getCd.then(function (cd) {
        if (!cd || !cd.entries || cd.entries.length === 0) return null; // 降级

        cdEntries = cd.entries;

        // ── 2. 立即保存 v3 checkpoint（含 cdEntries），防止崩溃丢失 ──
        var ckpt = { v: 3, cdEntries: cdEntries, extractedFiles: extractedFiles };
        idbSaveFileCheckpoint(pack.id, ckpt).catch(function () {});

        // ── 3. 构建 extractedSet ──
        var extractedSet = {};
        extractedFiles.forEach(function (f) { extractedSet[f] = true; });

        // ── 4. 找出所有"还需要下载"的条目，按 localHeaderOffset 升序排列 ──
        var needed = cdEntries.filter(function (e) {
          return e.name && e.name.slice(-1) !== '/' && !extractedSet[e.name];
        }).sort(function (a, b) { return a.localHeaderOffset - b.localHeaderOffset; });

        if (needed.length === 0) {
          // 全部已提取，只需写 STORE_PACKS 记录（先做数量核对：跳过集可能含旧版本残留）
          return _assertPackComplete(pack)
            .then(function () {
              return idbPut(STORE_PACKS, pack.id, { packId: pack.id, installedAt: Date.now(), version: pack.version || null });
            })
            .then(function () { return idbDelPartial(pack.id); })
            .then(function () { if (onProgress) onProgress(1, 0, 'done'); });
        }

        var firstOffset = needed[0].localHeaderOffset;
        // 总字节数（近似）：全部条目 compressedSize 之和（含 header 估算）
        var totalAllBytes    = cdEntries.reduce(function (s, e) { return s + e.compressedSize + 200; }, 0);
        var totalNeededBytes = needed.reduce(function (s, e) { return s + e.compressedSize + 200; }, 0);
        // 已完成的字节比例（用于让进度从中途开始，而非每次都从 0）
        var alreadyBytes     = totalAllBytes - totalNeededBytes;
        var _ratioBase       = totalAllBytes > 0 ? alreadyBytes / totalAllBytes : 0;

        // ── 5. 单次 Range 请求：从 firstOffset 到文件末尾 ──
        var rangeHeader = 'bytes=' + firstOffset + '-';
        return new Promise(function (resolve, reject) {
          var newlyExtracted   = [];
          var _checkpointedCount = 0;
          var CHECKPOINT_EVERY   = 10;
          var bytesReceived    = 0;
          var fatalErr         = null;
          var writeErr         = null; // 个别文件写入 IDB 失败（与流式下载的 writeErr 一致）
          var _spT0 = Date.now(), _spBytes = 0, _spKBs = 0;

          // 合并外部 signal（用户暂停）与内部看门狗 controller（停滞切源），互不误判
          var merged = _mergeSignal(signal);
          var fetchSignal = merged.signal;
          // 本次数据请求使用的控制器（供看门狗 abort，与用户暂停分离）
          var fetchAc = (typeof AbortController !== 'undefined') ? new AbortController() : null;
          var watchdog = null;

          function _checkpoint() {
            var all = extractedFiles.concat(newlyExtracted);
            idbSaveFileCheckpoint(pack.id, { v: 3, cdEntries: cdEntries, extractedFiles: all }).catch(function () {});
            _checkpointedCount = newlyExtracted.length;
          }

          function _saveAndReject(err) {
            _checkpoint();
            reject(err);
          }

          var fetchOpts = { cache: 'no-store', headers: { 'Range': rangeHeader } };

          // ── 组合两个信号：外部暂停 signal ∪ 看门狗 controller ──
          // 看门狗 abort 与用户 abort 都触发 fetch abort；但只有外部 signal.aborted
          // 才算用户暂停（看门狗 aborted 会标记 ._watchdog=true 以便上层切源）
          function _combinedSignal() {
            if (!fetchAc) return fetchSignal;
            if (fetchSignal) {
              var onUserAbort = function () { try { fetchAc.abort(); } catch (e) {} };
              if (fetchSignal.aborted) onUserAbort();
              else fetchSignal.addEventListener('abort', onUserAbort);
            }
            return fetchAc.signal;
          }

          var fetchSig = _combinedSignal();
          if (fetchSig) fetchOpts.signal = fetchSig;
          // 看门狗仅 abort 内部 fetchAc；用户暂停由外部 signal 负责
          watchdog = fetchAc ? _startStreamWatchdog(fetchAc, STALL_FIRST_BYTE_MS, STALL_STALL_MS) : null;

          fetch(url, fetchOpts).then(function (r) {
            if (watchdog) watchdog.feed(); // 响应头已返回，算「有数据」
            if (r.status !== 206) {
              // Range 不支持（含被 CDN 忽略而返回 200 全量响应）：返回 null 触发降级。
              // 本解析器按「响应体从 firstOffset 开始」定位，200 的响应体从字节 0 开始，
              // 放行会读错条目触发 CRC 校验失败并废弃整包；流式降级对全量响应天然正确。
              if (watchdog) watchdog.stop();
              merged.dispose();
              resolve(null);
              return;
            }
            if (signal && signal.aborted) { if (watchdog) watchdog.stop(); merged.dispose(); reject(_makeAbortErr()); return; }

            var reader = r.body ? r.body.getReader() : null;
            if (!reader) { if (watchdog) watchdog.stop(); merged.dispose(); resolve(null); return; }

            // ── Buffer Accumulator ──
            // accumBuf: Uint8Array，保存已读但未处理的字节
            var accumBuf = new Uint8Array(0);
            var streamDone = false;

            /** 从 reader 读入更多数据，追加到 accumBuf */
            function _feed() {
              if (streamDone) return Promise.resolve(false);
              return reader.read().then(function (result) {
                if (result.done) { streamDone = true; if (watchdog) watchdog.stop(); return false; }
                var chunk = result.value;
                if (watchdog) watchdog.feed(); // 有新数据，重置停滞计时
                bytesReceived += chunk.length;
                _spBytes += chunk.length;
                var _now = Date.now(), _dt = _now - _spT0;
                if (_dt >= 700) { _spKBs = Math.round(_spBytes / _dt * 1000 / 1024); _spBytes = 0; _spT0 = _now; }
                if (onProgress) {
                  // _ratioBase：已完成部分占比；剩余部分按 bytesReceived/totalNeededBytes 线性插值
                  var _remaining = 1 - _ratioBase;
                  var ratio = _ratioBase + Math.min(0.95 * _remaining, bytesReceived / totalNeededBytes * _remaining);
                  onProgress(ratio, _spKBs, 'download');
                }
                // 将 chunk 追加到 accumBuf
                var merged = new Uint8Array(accumBuf.length + chunk.length);
                merged.set(accumBuf);
                merged.set(chunk, accumBuf.length);
                accumBuf = merged;
                return true;
              });
            }

            /**
             * 确保 accumBuf 中有至少 n 字节可用。
             * 返回 Promise<bool>：true=成功，false=流已结束且字节不足
             */
            function ensureBytes(n) {
              if (accumBuf.length >= n) return Promise.resolve(true);
              return _feed().then(function (got) {
                if (!got && accumBuf.length < n) return false;
                return ensureBytes(n);
              });
            }

            /** 从 accumBuf 取 n 字节并推进游标（返回 Uint8Array slice） */
            function consumeBytes(n) {
              var out = accumBuf.slice(0, n);
              accumBuf = accumBuf.subarray(n);
              return out;
            }

            /**
             * 丢弃 n 字节，分批 feed，不积累内存。
             * 返回 Promise<bool>：false=提前遇到流结束
             */
            function skipBytes(n) {
              if (n <= 0) return Promise.resolve(true);
              if (accumBuf.length >= n) {
                accumBuf = accumBuf.subarray(n);
                return Promise.resolve(true);
              }
              var toSkip = n - accumBuf.length;
              accumBuf = new Uint8Array(0);
              return _feed().then(function (got) {
                if (!got) return false;
                return skipBytes(toSkip);
              });
            }

            // ── 流式解析：按 localHeaderOffset 顺序处理每个 needed 条目 ──
            // 当前在文件中的绝对偏移 = firstOffset + (bytesConsumed)
            var bytesConsumed = 0; // 已从 accumBuf 取走的字节数（用于定位）

            /** pos 当前处于 absoluteOffset，跳到目标 absoluteTarget */
            function seekTo(absoluteTarget) {
              var absoluteCur = firstOffset + bytesConsumed;
              var skip = absoluteTarget - absoluteCur;
              if (skip < 0) return Promise.reject(new Error('ZIP Range 解析：目标偏移在当前位置之前'));
              if (skip === 0) return Promise.resolve();
              return skipBytes(skip).then(function (ok) {
                bytesConsumed = absoluteTarget - firstOffset;
                if (!ok) throw new Error('ZIP Range 解析：流提前结束（seekTo）');
              });
            }

            // 顺序处理 needed 数组
            var needIdx = 0;

            function processNext() {
              if (fatalErr) return Promise.reject(fatalErr);
              if (needIdx >= needed.length) {
                // 全部完成
                if (watchdog) watchdog.stop();
                merged.dispose();
                if (writeErr) {
                  // 有文件写入 IDB 失败：整包不应标记为「已下载」，交给重试/失败流程
                  return Promise.reject(writeErr);
                }
                if (onProgress) onProgress(0.97, 0, 'write');
                // 落记录前最终数量核对（同流式路径）：不达标不写「已下载」，保留 checkpoint
                return _assertPackComplete(pack)
                  .then(function () {
                    return idbPut(STORE_PACKS, pack.id, { packId: pack.id, installedAt: Date.now(), version: pack.version || null });
                  })
                  .then(function () { return idbDelPartial(pack.id); })
                  .then(function () { if (onProgress) onProgress(1, 0, 'done'); resolve(); });
              }

              var entry = needed[needIdx++];

              // 1. 跳到 local header
              return seekTo(entry.localHeaderOffset).then(function () {
                // 2. 读 local header（固定 30 字节）
                return ensureBytes(30);
              }).then(function (ok) {
                if (!ok) throw new Error('ZIP Range：local header 数据不足');
                var lhBytes = consumeBytes(30);
                bytesConsumed += 30;
                var lhDv = new DataView(lhBytes.buffer, lhBytes.byteOffset, 30);
                if (lhDv.getUint32(0, true) !== 0x04034b50) {
                  throw new Error('ZIP Range：local header 签名错误 at ' + entry.localHeaderOffset);
                }
                var fnLen    = lhDv.getUint16(26, true);
                var extraLen = lhDv.getUint16(28, true);
                // 3. 跳过 filename + extra
                return skipBytes(fnLen + extraLen).then(function () {
                  bytesConsumed += fnLen + extraLen;
                  // 4. 收集文件数据（compressedSize 字节）
                  var size = entry.compressedSize;
                  if (size === 0) {
                    // 空文件：CRC 必须为 0（ZIP 约定）
                    if (entry.crc32 !== undefined && entry.crc32 !== 0) {
                      throw new Error('ZIP 校验失败（空文件 CRC 非 0）: ' + entry.name);
                    }
                    newlyExtracted.push(entry.name);
                    if (newlyExtracted.length - _checkpointedCount >= CHECKPOINT_EVERY) _checkpoint();
                    return processNext();
                  }
                  return _collectBytes(size).then(function (dataBuf) {
                    bytesConsumed += size;
                    var finalBuf;
                    if (entry.method === 8) {
                      // DEFLATE（极少见，降级用 fflate）
                      try { finalBuf = win.fflate ? win.fflate.inflateSync(dataBuf).buffer : dataBuf.buffer; }
                      catch (e) { throw new Error('DEFLATE 解压失败: ' + entry.name + ' ' + e.message); }
                    } else {
                      finalBuf = dataBuf.buffer.slice(dataBuf.byteOffset, dataBuf.byteOffset + dataBuf.byteLength);
                    }
                    // ── 完整性校验：未压缩大小 + CRC32（与 ZIP 中央目录权威值对比）──
                    var finalBytes = new Uint8Array(finalBuf);
                    if (finalBytes.length !== entry.uncompressedSize) {
                      throw new Error('ZIP 校验失败（大小不符）: ' + entry.name +
                        ' 期望 ' + entry.uncompressedSize + ' 实际 ' + finalBytes.length);
                    }
                    if (entry.crc32 !== undefined && _crc32(finalBytes) !== entry.crc32) {
                      throw new Error('ZIP 校验失败（CRC 不符）: ' + entry.name);
                    }
                    return idbPut(STORE_FILES, entry.name, finalBuf).then(function () {
                      newlyExtracted.push(entry.name);
                      if (newlyExtracted.length - _checkpointedCount >= CHECKPOINT_EVERY) _checkpoint();
                      return processNext();
                    }).catch(function (e) {
                      if (!writeErr) writeErr = e;
                      // 文件写入失败：继续写完其余文件以保留 checkpoint，但最终会因 writeErr 失败
                      return processNext();
                    });
                  });
                });
              });
            }

            /** 从 accumBuf/reader 中收集精确 n 字节（返回 Promise<Uint8Array>） */
            function _collectBytes(n) {
              return ensureBytes(n).then(function (ok) {
                if (!ok && accumBuf.length < n) {
                  throw new Error('ZIP Range 解析：流提前结束（collectBytes ' + n + '）');
                }
                return consumeBytes(n);
              });
            }

            processNext().catch(function (err) {
              // 处理流中抛出的错误（含读流 reject）
              if (watchdog) watchdog.stop();
              merged.dispose();
              err = err instanceof Error ? err : new Error(String(err));
              // 区分三类失败：
              // 1) 用户暂停：外部 signal.aborted === true → 不切源，直接以 AbortError 结束
              // 2) 看门狗停滞 abort：内部 fetchAc 被看门狗 abort，外部 signal 未 aborted → 标记可切源
              // 3) 网络失败：非 abort → 标记可切源
              var isUserAbort = _isUserAbort(err, signal);
              if (!isUserAbort) {
                if (err.name === 'AbortError' || err.aborted) {
                  // 看门狗触发的内部 abort（或 fetch 层 abort）→ 冷却当前源并请求切源
                  err._watchdogSwitch = true;
                }
                _cooldownR2(r2Base);
              }
              if (isUserAbort) err.aborted = true;
              _saveAndReject(err);
            });
          }).catch(function (err) {
            if (watchdog) watchdog.stop();
            merged.dispose();
            err = err instanceof Error ? err : new Error(String(err));
            var isUserAbort = _isUserAbort(err, signal);
            if (!isUserAbort) {
              // fetch 层失败（网络错误 / 看门狗 abort）→ 冷却当前源并请求切源
              if (err.name === 'AbortError' || err.aborted) err._watchdogSwitch = true;
              _cooldownR2(r2Base);
            }
            if (isUserAbort) err.aborted = true;
            _saveAndReject(err);
          });
        });
      });
    });
  }

  function _makeAbortErr() {
    var e = new Error('AbortError'); e.name = 'AbortError'; e.aborted = true; return e;
  }

  /** 是否为「数据完整性」损坏类失败。这类失败意味着已下载的字节可能有坏数据，
   *  不能继续依赖断点 checkpoint 续传，必须废弃该包缓存后整包重新下载。 */
  function _isIntegrityError(err) {
    var m = err && err.message ? String(err.message) : '';
    return m.indexOf('ZIP 校验失败') === 0       // CRC / 大小不符
      || m.indexOf('ZIP Range：local header') === 0  // 签名错误 / 数据不足
      || m.indexOf('ZIP Range 解析：') === 0        // 流提前结束 / seekTo 异常
      || m.indexOf('解压') === 0                    // DEFLATE 解压失败
      || m.indexOf('签名错误') >= 0;
  }

  /**
   * 计算某包对应的 songs JSON 在 IDB 中的 key 列表。
   * 资源包解压时 songs/{分类名}.json 自动写入 IDB，删除包时需一并清理。
   */
  function _packSongsJsonKeys(pack) {
    var keys = [];
    if (pack.type === 'mp3' || pack.type === 'mp3-gqbz') {
      // 人声/伴奏版都携带同名分类 JSON
      if (pack.book) keys.push('songs/' + pack.book + '.json');
    } else if (pack.type === 'pdf') {
      // 蓝版合集包含全部 6 个分类
      if (pack.bookLetter === 'all') {
        ['大本','补充本','新歌颂咏','青年诗歌','儿童诗歌','唱诗人'].forEach(function (n) {
          keys.push('songs/' + n + '.json');
        });
      }
    } else if (pack.type === 'pdf-white') {
      // 白版合集无歌曲数据 JSON（纯 PDF 页面）
    } else if (pack.type === 'xuanji') {
      keys.push('songs/唱诗人选辑.json');
    } else if (pack.type === 'tehui') {
      keys.push('songs/特会标语诗歌.json');
    } else if (pack.type === 'grad') {
      keys.push('songs/毕业诗歌.json');
    } else if (pack.type === 'combined') {
      if (pack.book) keys.push('songs/' + pack.book + '.json');
    }
    return keys;
  }

  /**
   * 废弃某包的所有已下载文件与断点 checkpoint，强制下次整包重新下载。
   * 返回 Promise。仅在校验失败时调用，避免污染正常断点续传的续传能力。
   */
  function _discardPackData(pack) {
    var prefixes = _packFilePrefixes(pack);
    return prefixes.reduce(function (p, prefix) {
      return p.then(function () { return idbDeleteByPrefix(STORE_FILES, prefix); });
    }, Promise.resolve()).then(function () {
      // 删除该包携带的 songs JSON（所有包类型均可能携带）
      var songsKeys = _packSongsJsonKeys(pack);
      return songsKeys.reduce(function (p, key) {
        return p.then(function () { return idbDeleteByPrefix(STORE_FILES, key); });
      }, Promise.resolve());
    }).then(function () {
      return idbDelPartial(pack.id);
    }).then(function () {
      console.warn('[SongResources] 已废弃包 ' + pack.id + ' 的缓存数据，将整包重新下载');
    }).catch(function (e) {
      console.warn('[SongResources] 废弃包缓存失败（忽略）:', e.message);
    });
  }

  /**
   * 下载资源包（支持断点续传、多候选源自动切源）。
   * 支持文件级断点续传（v2 格式）及旧字节级 checkpoint（v1，一次性迁移）。
   *
   * 停滞/网络失败时：看门狗已冷却当前源（_cooldownR2）并 reject 带
   * ._watchdogSwitch 的错误；本函数从 _r2ListCache 取下一候选源重试
   * （checkpoint 仍在，天然断点续传）。全部候选源都冷却中 → 清空竞速缓存
   * 重新测速一轮兜底。用户暂停（外部 signal.aborted）不重试、不清理缓存。
   */
  function _downloadPackWithRetry(pack, onProgress, signal, existingKeys) {
    // 总轮次上限：防止「全源失败 → 清竞速缓存 → 重新测速」链路无限递归
    // （冷却中的源可能被 pickFastestR2 重新选中并再次失败）。达上限直接
    // 结束，保留文件级 checkpoint 供用户下次续传。
    var MAX_TRY_ROUNDS = 2;
    var _roundCount = 0;

    // 尝试指定源列表（不含冷却源）下载，返回 {result} 或 reject
    function attemptWithCandidates(candidates) {
      return idbLoadPartial(pack.id).then(function (partial) {
        var rangedOpts = { signal: signal, candidates: candidates };

        if (partial) {
          if (partial.v === 3 && partial.cdEntries) {
            // v3：Range 续传，携带已缓存的 Central Directory
            rangedOpts.cdEntries      = partial.cdEntries;
            rangedOpts.extractedFiles = partial.extractedFiles || [];
          } else if (partial.v === 2 && partial.extractedFiles) {
            // v2：有 extractedFiles，无 cdEntries → Range 续传，触发 CD 重解析（一次）
            rangedOpts.extractedFiles = partial.extractedFiles;
          }
        }

        // 修复重下（文件不全）：合并已存在的文件 key，下载时跳过这些条目只补缺失部分
        if (existingKeys && existingKeys.length) {
          var merged = (rangedOpts.extractedFiles || []).slice();
          existingKeys.forEach(function (k) {
            if (merged.indexOf(k) === -1) merged.push(k);
          });
          rangedOpts.extractedFiles = merged;
        }

        // ── 优先尝试 Range 断点续传 ──
        return _downloadPackRanged(pack, onProgress, rangedOpts).then(function (result) {
          if (result !== null) return result; // null = Range 不支持，降级
          // ── 降级：原有流式下载 ──
          console.warn('[SongResources] Range 下载不可用，降级为流式下载: ' + pack.id);
          var fallbackOpts = { signal: signal, candidates: candidates };
          if (rangedOpts.extractedFiles && rangedOpts.extractedFiles.length > 0) {
            fallbackOpts.extractedFiles = rangedOpts.extractedFiles;
          }
          return downloadPack(pack, onProgress, fallbackOpts);
        });
      });
    }

    // 主循环：逐个尝试候选源，失败切源；全部失败 → 清竞速缓存重新测速一轮
    function run(candidates) {
      return attemptWithCandidates(candidates).catch(function (err) {
        // 用户暂停：不重试、不废弃缓存
        if (_isUserAbort(err, signal)) return Promise.reject(err);

        // ── 数据完整性校验失败：废弃该包全部缓存，整包重新下载一次 ──
        if (_isIntegrityError(err)) {
          if (_roundCount >= MAX_TRY_ROUNDS) {
            console.warn('[SongResources] 完整性校验失败已达重试上限，保留 checkpoint: ' + pack.id);
            return Promise.reject(err);
          }
          console.warn('[SongResources] 完整性校验失败，废弃并重新下载: ' + pack.id + ' — ' + err.message);
          _invalidateRaceCache();
          return _discardPackData(pack).then(function () {
            return tryWithCandidates(null);
          });
        }

        // ── 一般网络失败（含看门狗切源）：若还有其他候选源，递归重试 ──
        var remaining = candidates && candidates.length > 1 ? candidates.slice(1) : null;
        if (remaining && remaining.length > 0) {
          if (onProgress) onProgress(0); // 切源时进度回退到断点比例起点
          console.warn('[SongResources] 当前源失败，切换到下一候选源: ' + pack.id);
          return run(remaining);
        }

        // ── 全部候选源（含测速首选）均失败：清竞速缓存，重新测速一轮 ──
        if (_roundCount >= MAX_TRY_ROUNDS) {
          console.warn('[SongResources] 全部源失败已达重试上限，保留 checkpoint 供下次续传: ' + pack.id);
          return Promise.reject(err);
        }
        console.warn('[SongResources] 候选源全部失败，清竞速缓存重新测速: ' + (err.message || err));
        _invalidateRaceCache();
        return tryWithCandidates(null).catch(function (err2) {
          // 第二轮仍失败：保留 checkpoint 供下次续传
          console.warn('[SongResources] 重测速后仍失败: ' + (err2.message || err2));
          return Promise.reject(err2);
        });
      });
    }

    // 先获取当前可用候选源（含测速首选），再进入主循环；每轮计数 +1 防无限递归
    function tryWithCandidates(candidates) {
      _roundCount++;
      var c = candidates || _getR2Candidates() || [];
      return run(c);
    }

    return tryWithCandidates(null);
  }

  function deletePack(packId) {
    return getManifest().then(function (manifest) {
      var pack = (manifest.packs || []).find(function (p) { return p.id === packId; });
      if (!pack) return;
      // 计算需要删除的文件前缀列表（与 ObjectURL 回收/更新检测计数共用同一逻辑）
      var prefixList = _packFilePrefixes(pack);
      // 串行删除各前缀下的文件，再移除 STORE_PACKS 记录
      return prefixList.reduce(function (p, prefix) {
        return p.then(function () { return idbDeleteByPrefix(STORE_FILES, prefix); });
      }, Promise.resolve())
        .then(function () {
          // 删除该包携带的 songs JSON（所有包类型均可能携带）
          var songsKeys = _packSongsJsonKeys(pack);
          return songsKeys.reduce(function (p, key) {
            return p.then(function () { return idbDeleteByPrefix(STORE_FILES, key); });
          }, Promise.resolve());
        })
        .then(function () {
          // 清理该包的断点续传临时数据（download-temp），避免删除后仍显示"续传暂停"
          return idbDelPartial(packId);
        })
        .then(function () {
          return openDb().then(function (db) {
            return new Promise(function (resolve, reject) {
              var tx  = db.transaction(STORE_PACKS, 'readwrite');
              tx.oncomplete = resolve;
              tx.onerror    = function () { reject(tx.error); };
              tx.objectStore(STORE_PACKS).delete(packId);
            });
          });
        });
    });
  }

  // ── combined 包：load-t.txt 解析 + 歌词 JSON 自动生成 ─────────────────────

  function _parseLoadTxt(text) {
    var result = {};
    text.replace(/\r/g, '').split('\n').forEach(function (line) {
      var eq = line.indexOf('=');
      if (eq > 0) result[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    });
    return result;
  }

  function _parseSongsFromTxt(text, meta) {
    var pinyin = meta.pinyin;
    var songs  = [];
    // 按"序号："切割每首
    var blocks = text.split(/(?=^序号[：:])/m);
    blocks.forEach(function (block) {
      block = block.trim();
      if (!block) return;
      var noMatch    = block.match(/^序号[：:]\s*([A-Za-z]\d+)/);
      var titleMatch = block.match(/^标题[：:]\s*(.+)/m);
      var lyricMatch = block.match(/^歌词[：:]([\s\S]*)/);
      if (!noMatch) return;
      var rawNo  = noMatch[1];                   // e.g. T011
      var digits = rawNo.replace(/[^0-9]/g, ''); // "011"
      var no     = parseInt(digits, 10);
      var noStr  = digits;
      var subdir = digits.charAt(0);             // 首位数字 = 子目录
      var title  = titleMatch ? titleMatch[1].trim() : rawNo;
      var lyrics = lyricMatch ? lyricMatch[1].trim() : '';
      var firstVerse = lyrics
        .replace(/^[一二三四五六七八九十]+[、，,.。]\s*/, '')
        .split(/[。\n]/)[0]
        .slice(0, 40);
      songs.push({
        no:         no,
        noStr:      noStr,
        path:       '../resource/' + pinyin + '/' + subdir + '/' + noStr + '.pdf',
        title:      title,
        firstVerse: firstVerse,
        lyrics:     lyrics,
      });
    });
    return songs;
  }

  function _generateAndStoreSongsJson(pack) {
    var pinyin = pack.pinyin || pack.id;
    // 若 zip 解压时已将 songs/{book}.json 写入 IDB（v0.5.12+ 资源包内置 JSON），
    // 无需再从 load-t.txt 生成——内置 JSON 由 merge-hymn-info.js 生成，数据更完整。
    var songsKey = 'songs/' + pack.book + '.json';
    return idbGet(STORE_FILES, songsKey).then(function (existing) {
      if (existing) return; // 已有内置 JSON，跳过 load-t.txt 生成
      // 兼容 load-t.txt（诗歌）和 load-p.txt（器乐）等命名（旧包降级路径）
      var _loadKeys = ['load-t.txt', 'load-p.txt'];
      function _tryNextLoadKey(idx) {
        if (idx >= _loadKeys.length) return Promise.resolve(null);
        return idbGet(STORE_FILES, 'resource/' + pinyin + '/res/' + _loadKeys[idx])
          .then(function (buf) { return buf || _tryNextLoadKey(idx + 1); });
      }
      return _tryNextLoadKey(0).then(function (buf) {
        if (!buf) return;
        var loadTxt = new TextDecoder('utf-8').decode(buf);
        var meta    = _parseLoadTxt(loadTxt);
        if (!meta.msg) return;
        return idbGet(STORE_FILES, 'resource/' + pinyin + '/res/' + meta.msg).then(function (songBuf) {
          if (!songBuf) return;
          var text    = new TextDecoder('utf-8').decode(songBuf);
          meta.pinyin = pinyin;
          var songs   = _parseSongsFromTxt(text, meta);
          var json    = JSON.stringify(songs);
          var encoded = new TextEncoder().encode(json);
          return idbPut(STORE_FILES, songsKey, encoded.buffer);
        });
      });
    }).catch(function (e) {
      console.warn('[SongResources] 生成歌词JSON失败:', pack.id, e);
    });
  }

  // ── 动态分类 API ──────────────────────────────────────────────────────────

  function getDynamicCats() {
    // 冷启动路径只用本地清单缓存，不触发网络请求
    return getCachedManifest().then(function (manifest) {
      if (!manifest) return [];
      var combinedPacks = (manifest.packs || []).filter(function (p) { return p.type === 'combined'; });
      if (combinedPacks.length === 0) return [];
      return openDb().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx  = db.transaction(STORE_PACKS, 'readonly');
          var req = tx.objectStore(STORE_PACKS).getAllKeys();
          req.onsuccess = function () { resolve(req.result || []); };
          req.onerror   = function () { reject(req.error); };
        });
      }).then(function (installedIds) {
        var activePacks = combinedPacks.filter(function (p) {
          return installedIds.indexOf(p.id) !== -1;
        });
        return Promise.all(activePacks.map(function (p) {
          return idbGet(STORE_FILES, 'songs/' + p.book + '.json').then(function (buf) {
            if (!buf) return null;
            try {
              var songs = JSON.parse(new TextDecoder('utf-8').decode(buf));
              return { id: p.book, name: p.book, letter: p.bookLetter, total: songs.length };
            } catch (e) { return null; }
          });
        }));
      }).then(function (cats) { return cats.filter(Boolean); });
    }).catch(function () { return []; });
  }

  function resolveSongData(catName) {
    return idbGet(STORE_FILES, 'songs/' + catName + '.json').then(function (buf) {
      if (!buf) return null;
      return JSON.parse(new TextDecoder('utf-8').decode(buf));
    }).catch(function () { return null; });
  }

  // ── 资源解析 ──────────────────────────────────────────────────────────────

  function normalizeKey(relPath) {
    return relPath.replace(/^(\.\.\/)+/, '');
  }

  var _objectUrls = {};

  // iOS PWA 进入后台时 blob URL 可能被系统回收，回前台时清空缓存强制重建
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) {
      Object.keys(_objectUrls).forEach(function (k) {
        try { URL.revokeObjectURL(_objectUrls[k]); } catch (e) {}
      });
      _objectUrls = {};
    }
  });

  function resolveFromIdb(relPath) {
    var key = normalizeKey(relPath);
    if (_objectUrls[key]) return Promise.resolve(_objectUrls[key]);
    return idbGet(STORE_FILES, key).then(function (buf) {
      if (!buf) {
        // 驱逐检测：若文件不在 IDB 但对应包标记为已安装，说明数据被系统清除
        _detectEviction(key);
        var pages = win.CX_SERVERS && win.CX_SERVERS.resourcePages;
        if (!pages || pages.length === 0) return null;
        // 延迟启动网络探测，不可达则不走远程兜底，直接返回 null
        return _startNetworkCheck().then(function (avail) {
          return avail ? pages[0].replace(/\/$/, '') + '/' + key : null;
        });
      }
      var ext  = key.split('.').pop().toLowerCase();
      var mime = { mp3: 'audio/mpeg', pdf: 'application/pdf', m4a: 'audio/mp4' }[ext] || 'application/octet-stream';
      var url  = URL.createObjectURL(new Blob([buf], { type: mime }));
      _objectUrls[key] = url;
      return url;
    }).catch(function () { return null; });
  }

  // 检查某包是否仍有任意文件残留在 STORE_FILES 中。
  // 用于区分「个别文件缺失」（某首诗歌本就没有对应音频/乐谱，属正常）
  // 与「整包被系统静默清除」（iOS 驱逐 IDB，需重置记录）。
  function _packHasAnyFile(prefixes) {
    return openDb().then(function (db) {
      return new Promise(function (resolve) {
        var req = db.transaction(STORE_FILES, 'readonly').objectStore(STORE_FILES).getAllKeys();
        req.onsuccess = function () {
          var keys = req.result || [];
          var has = keys.some(function (k) {
            return prefixes.some(function (pfx) { return k.startsWith(pfx); });
          });
          resolve(has);
        };
        // 查询失败时保守处理：认为仍有文件，不删除记录
        req.onerror = function () { resolve(true); };
      });
    });
  }

  /** 某包已解压文件总数（按 _packFilePrefixes 前缀统计，与清单 fileCount 同口径；
   *  songs/{分类}.json 等非 resource 前缀文件不计入——经 14 个资源包 zip 实测，
   *  fileCount 与前缀计数严格一致，可作完整性判据）。 */
  function _packInstalledCount(pack) {
    var prefixes = _packFilePrefixes(pack);
    return Promise.all(prefixes.map(function (pfx) { return idbCountByPrefix(STORE_FILES, pfx); }))
      .then(function (counts) { return counts.reduce(function (a, b) { return a + b; }, 0); });
  }

  /**
   * 判定某包是否需要（重新）下载：
   * - 无安装记录 → 需要
   * - 有记录但已解压文件数 < 清单 fileCount → 记录不可信（系统清理/存储损坏导致部分
   *   文件丢失），需要修复重下。此前仅凭「记录存在」就判已下载，残留少量文件即可
   *   永久保持「已下载」状态，用户无感知也无修复入口，离线打开诗歌直接提示未下载。
   */
  function _packNeedsDownload(pack) {
    return Promise.all([idbGet(STORE_PACKS, pack.id), _packInstalledCount(pack)])
      .then(function (res) {
        var rec = res[0], n = res[1];
        if (!rec) return true;
        var expect = pack.fileCount || 0;
        return expect > 0 && n < expect;
      })
      .catch(function () { return true; });
  }

  /** 某包在 IDB 中已存在的文件 key 列表（修复重下时用作跳过集，只补缺失条目） */
  function _packExistingKeys(pack) {
    var prefixes = _packFilePrefixes(pack);
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var req = db.transaction(STORE_FILES, 'readonly').objectStore(STORE_FILES).getAllKeys();
        req.onsuccess = function () {
          var keys = (req.result || []).filter(function (k) {
            return prefixes.some(function (pfx) { return String(k).startsWith(pfx); });
          });
          resolve(keys);
        };
        req.onerror = function () { reject(req.error); };
      });
    });
  }

  /** 落「已下载」记录前的最终数量核对：已解压文件数必须达到清单 fileCount。
   *  Range 路径逐条目 CRC 已保证内容正确，但 checkpoint/修复跳过集可能基于旧版本
   *  残留文件；流式路径截断若恰好落在条目边界，fflate 不会抛错——统一在此兜底：
   *  不达标就不写「已下载」记录并保留 checkpoint（供续传补齐），避免状态与实际不符。 */
  function _assertPackComplete(pack) {
    var expect = pack.fileCount || 0;
    if (!expect) return Promise.resolve(); // 旧清单无 fileCount，退回宽松口径
    return _packInstalledCount(pack).then(function (n) {
      if (n < expect) {
        throw new Error('下载不完整（文件数 ' + n + '/' + expect + '），已保留断点，可重试续传补齐');
      }
    });
  }

  // 驱逐检测：异步检查文件 key 是否属于某个已安装的包。
  // 注意：单个文件缺失 ≠ 整包被系统清除。只有该包「一个文件都不剩」时才判定为
  // 系统驱逐并清除记录；否则（如某首诗歌本就没有对应音频）会误删整包记录，
  // 导致「已下载」被错误回退为「未下载/资源不全」。
  var _evictionChecked = {}; // 避免重复检查同一个 packId
  function _detectEviction(fileKey) {
    if (_isRestoreGuarded()) return; // 恢复保护窗口内不判定驱逐（避免误清刚恢复的记录）
    if (!_manifestCache || !_manifestCache.packs) return;
    var packs = _manifestCache.packs;
    packs.forEach(function (pack) {
      if (_evictionChecked[pack.id]) return;
      var prefixes = _packFilePrefixes(pack);
      var matches = prefixes.some(function (pfx) { return fileKey.startsWith(pfx); });
      if (!matches) return;
      _evictionChecked[pack.id] = true;
      // 检查该包是否标记为已安装
      isPackInstalled(pack.id).then(function (installed) {
        if (!installed) return;
        // 仅当该包「一个文件都不剩」时才判定为系统驱逐
        _packHasAnyFile(prefixes).then(function (hasAny) {
          if (hasAny) {
            // 只是个别文件缺失（如该诗歌无对应音频），不是系统驱逐，不处理
            return;
          }
          console.warn('[SongResources] 驱逐检测: 包 ' + pack.id + ' 标记为已安装但文件数据已全部丢失，清除记录');
          openDb().then(function (db) {
            return new Promise(function (resolve) {
              var tx = db.transaction(STORE_PACKS, 'readwrite');
              tx.oncomplete = resolve;
              tx.onerror    = resolve;
              tx.objectStore(STORE_PACKS).delete(pack.id);
            });
          }).then(function () {
            // 清除对应的 ObjectURL 缓存
            Object.keys(_objectUrls).forEach(function (k) {
              if (prefixes.some(function (pfx) { return k.startsWith(pfx); })) {
                try { URL.revokeObjectURL(_objectUrls[k]); } catch (e) {}
                delete _objectUrls[k];
              }
            });
          });
        });
      });
    });
  }

  function resolveAudio(relPath) { return resolveFromIdb(relPath); }
  function resolvePdf(relPath)   { return resolveFromIdb(relPath); }

  function revokeUrl(url) {
    Object.keys(_objectUrls).forEach(function (k) {
      if (_objectUrls[k] === url) { URL.revokeObjectURL(url); delete _objectUrls[k]; }
    });
  }

  // ── 下载管理弹框 ──────────────────────────────────────────────────────────

  // 渲染某个资源行的状态和按钮
  // rowKey: 用于 DOM id 后缀，如 "mp3-d" / "pdf-d" / "pdf-white"
  function _renderPackRow(dlg, rowKey, packs) {
    // 若该行正在后台下载，直接挂 UI 即可
    if (_activeDownloads[rowKey]) {
      _attachDownloadUI(rowKey, dlg);
      return;
    }
    Promise.all(packs.map(function (p) {
      // 读取完整安装记录（含 version）+ 已解压文件数，用于更新检测与「文件不全」修复
      return Promise.all([idbGet(STORE_PACKS, p.id), idbLoadPartial(p.id), _packInstalledCount(p)])
        .then(function (res) { return { pack: p, rec: res[0], ok: !!res[0], partial: res[1], count: res[2] }; });
    })).then(function (states) {
      var statusEl  = dlg.mask.querySelector('#sgResStatus-' + rowKey);
      var actionsEl = dlg.mask.querySelector('#sgResActions-' + rowKey);
      if (!statusEl || !actionsEl) return;
      // 老记录迁移：0.5.11 之前写入的安装记录无 version 字段。若本地已解压文件数
      // 与清单 fileCount 一致，视为内容已是最新，静默回填 version（不弹更新、不重下）；
      // 不一致（如旧包 204 文件 vs 新包 213 文件）才提示可更新。回填只发生一次。
      Promise.all(states.map(function (s) {
        if (!s.ok || !s.pack.version || (s.rec && s.rec.version)) return Promise.resolve(null);
        var prefixes = _packFilePrefixes(s.pack);
        return Promise.all(prefixes.map(function (pfx) { return idbCountByPrefix(STORE_FILES, pfx); }))
          .then(function (counts) {
            var n = counts.reduce(function (a, b) { return a + b; }, 0);
            if (n >= (s.pack.fileCount || 0)) {
              var newRec = { packId: s.pack.id, installedAt: (s.rec && s.rec.installedAt) || Date.now(), version: s.pack.version };
              return idbPut(STORE_PACKS, s.pack.id, newRec).then(function () { s.rec = newRec; }).catch(function () {});
            }
            return null;
          }).catch(function () { return null; });
      })).then(function () {
        _renderPackRowStates(dlg, rowKey, statusEl, actionsEl, states);
      });
    });
  }

  // _renderPackRow 第二阶段：迁移完成后按状态渲染（states 元素含 pack/rec/ok/partial/count）
  function _renderPackRowStates(dlg, rowKey, statusEl, actionsEl, states) {
      var installedCount = states.filter(function (s) { return s.ok; }).length;
      // 完整 = 有记录且已解压文件数达到清单 fileCount（清单无 fileCount 的旧包退回仅看记录）
      function _isComplete(s) {
        if (!s.ok) return false;
        var fc = s.pack.fileCount || 0;
        return fc > 0 ? (s.count || 0) >= fc : true;
      }
      var incomplete = states.filter(function (s) { return s.ok && !_isComplete(s); });
      var total = states.length;
      var totalMB = states.reduce(function (s, st) { return s + (st.pack.sizeBytes || 0); }, 0);
      var sizeTxt = totalMB ? '约 ' + (totalMB / 1024 / 1024).toFixed(0) + ' MB' : '';
      if (installedCount === total && incomplete.length === 0) {
        var _s = 'width:auto;white-space:nowrap;min-height:44px;padding:4px 8px;font-size:12px';
        // 更新检测：清单包 version 与已安装记录 version 对比。
        // rec.version 与清单不一致（或迁移后仍无 version，说明本地文件数对不上）→ 可更新。
        // pack.version 为空（旧清单）时无法判断，保持"已下载"不变。
        var needsUpdate = states.some(function (s) {
          return s.pack.version && (!s.rec || !s.rec.version || s.rec.version !== s.pack.version);
        });
        if (needsUpdate) {
          statusEl.textContent = '可更新' + (sizeTxt ? '（' + sizeTxt + '）' : '');
          statusEl.style.color = '#e67e22';
          actionsEl.innerHTML  =
            '<div style="display:inline-flex;gap:4px">' +
            '<button class="action-btn primary" data-action="update" data-rowkey="' + rowKey + '" style="' + _s + '">更新</button>' +
            '<button class="action-btn danger" data-action="delete-ask" data-rowkey="' + rowKey + '" style="' + _s + '">删除</button>' +
            '</div>';
          return;
        }
        statusEl.textContent = '已下载' + (sizeTxt ? '（' + sizeTxt + '）' : '');
        statusEl.style.color = 'var(--brand)';
        actionsEl.innerHTML  = '<button class="action-btn danger" data-action="delete-ask" data-rowkey="' + rowKey + '" style="' + _s + '">删除</button>';
      } else if (installedCount === total) {
        // 有记录但文件不全：记录与实际数据不一致（部分文件被系统清理/存储损坏丢失），
        // 离线打开诗歌会提示未下载。给出修复入口：重新下载只补缺失文件。
        var _have = states.reduce(function (s, st) { return s + (st.count || 0); }, 0);
        var _need = states.reduce(function (s, st) { return s + (st.pack.fileCount || 0); }, 0);
        var _s4 = 'width:auto;white-space:nowrap;min-height:44px;padding:4px 8px;font-size:12px';
        statusEl.textContent = '⚠️ 文件不全（' + _have + '/' + _need + '）' + (sizeTxt ? '（' + sizeTxt + '）' : '');
        statusEl.style.color = '#e53e3e';
        actionsEl.innerHTML  =
          '<div style="display:inline-flex;gap:4px">' +
          '<button class="action-btn primary" data-action="download" data-rowkey="' + rowKey + '" style="' + _s4 + '">重新下载</button>' +
          '<button class="action-btn danger" data-action="delete-ask" data-rowkey="' + rowKey + '" style="' + _s4 + '">删除</button>' +
          '</div>';
      } else if (installedCount === 0) {
        // 检查是否有断点 checkpoint（上次关闭前已部分下载）
        var pausedPct = -1;
        states.forEach(function (s) {
          if (s.partial && s.partial.extractedFiles && s.partial.extractedFiles.length > 0) {
            if (s.partial.cdEntries && s.partial.cdEntries.length > 0) {
              pausedPct = Math.max(pausedPct,
                Math.round(s.partial.extractedFiles.length / s.partial.cdEntries.length * 100));
            } else {
              pausedPct = Math.max(pausedPct, 0); // 有 checkpoint 但算不出百分比
            }
          }
        });
        var _s2 = 'width:auto;white-space:nowrap;min-height:44px;padding:4px 8px;font-size:12px';
        if (pausedPct >= 0) {
          var pctTxt = pausedPct > 0 ? pausedPct + '%' : '部分';
          statusEl.textContent = '⏸ 已暂停（续传 ' + pctTxt + (sizeTxt ? '，' + sizeTxt : '') + '）';
          statusEl.style.color = '#e67e22';
          actionsEl.innerHTML  =
            '<div style="display:inline-flex;gap:4px">' +
            '<button class="action-btn" data-action="download" data-rowkey="' + rowKey + '" style="' + _s2 + '">继续</button>' +
            '<button class="action-btn danger" data-action="delete-ask" data-rowkey="' + rowKey + '" style="' + _s2 + '">删除</button>' +
            '</div>';
        } else {
          statusEl.textContent = '未下载' + (sizeTxt ? '（' + sizeTxt + '）' : '');
          statusEl.style.color = 'var(--text-muted)';
          actionsEl.innerHTML  = '<button class="action-btn" data-action="download" data-rowkey="' + rowKey + '" style="' + _s2 + '">下载</button>';
        }
      } else {
        var _s3 = 'width:auto;white-space:nowrap;min-height:44px;padding:4px 8px;font-size:12px';
        statusEl.textContent = '部分下载（' + installedCount + '/' + total + ' 包' + (sizeTxt ? '，' + sizeTxt : '') + '）';
        statusEl.style.color = 'var(--text-secondary)';
        actionsEl.innerHTML  =
          '<div style="display:inline-flex;gap:4px">' +
          '<button class="action-btn" data-action="download" data-rowkey="' + rowKey + '" style="' + _s3 + '">继续</button>' +
          '<button class="action-btn danger" data-action="delete-ask" data-rowkey="' + rowKey + '" style="' + _s3 + '">删除</button>' +
          '</div>';
      }
  }

  /**
   * 将 ArrayBuffer 转换为 base64 字符串（不含 data:xxx; 前缀）。
   * 使用 Uint8Array + btoa 实现，避免 FileReader.readAsDataURL 一次性占满内存。
   */
  function _ab2b64(ab) {
    var bytes = (ab instanceof Uint8Array) ? ab : new Uint8Array(ab);
    var binary = '';
    var CHUNK = 8192;
    for (var i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
  }

  function _saveBlobBackup(blob, filename, isCapacitorEnv, onDone, onErr, msgEl) {
    if (isCapacitorEnv && win.Capacitor && win.Capacitor.Plugins && win.Capacitor.Plugins.Filesystem) {
      var Filesystem = win.Capacitor.Plugins.Filesystem;
      // 分块读取 + appendFile，避免 readAsDataURL 一次转 base64 导致 OOM
      var CHUNK_SIZE = 512 * 1024; // 512 KB per chunk
      var totalChunks = Math.ceil(blob.size / CHUNK_SIZE);
      var dirs = [
        { directory: 'EXTERNAL_STORAGE', path: 'Download/' + filename, label: '下载文件夹' },
        { directory: 'EXTERNAL', path: 'Download/' + filename, label: 'App 外部目录' },
      ];
      var chosenDir = null;

      function readChunk(chunkIdx) {
        return new Promise(function (res, rej) {
          var start = chunkIdx * CHUNK_SIZE;
          var end = Math.min(start + CHUNK_SIZE, blob.size);
          var slice = blob.slice(start, end);
          var reader = new FileReader();
          reader.onload = function (e) { res(e.target.result); };
          reader.onerror = function () { rej(reader.error); };
          reader.readAsArrayBuffer(slice);
        });
      }

      function writeChunks(dirIdx, chunkIdx) {
        if (dirIdx >= dirs.length) { onErr(new Error('无法写入外部存储')); return; }
        var d = dirs[dirIdx];
        readChunk(chunkIdx).then(function (ab) {
          var b64 = _ab2b64(ab);
          var op;
          if (chunkIdx === 0) {
            // 第一块：创建/覆盖文件
            op = Filesystem.writeFile({ path: d.path, data: b64, directory: d.directory, recursive: true });
          } else {
            op = Filesystem.appendFile({ path: d.path, data: b64, directory: d.directory });
          }
          op.then(function () {
            chosenDir = d;
            if (chunkIdx + 1 < totalChunks) {
              writeChunks(dirIdx, chunkIdx + 1);
            } else {
              onDone('✅ 已保存到' + d.label + '<br><small style="word-break:break-all">' + d.path + '</small><br><small style="color:#e67e22">卸载 App 前请将此文件复制到安全位置</small>');
            }
          }).catch(function () {
            // 写入失败时尝试下一个目录（仅在第一块时切换，已写块不可换目录）
            if (chunkIdx === 0) { writeChunks(dirIdx + 1, 0); }
            else { onErr(new Error('写入中断：' + d.label)); }
          });
        }).catch(onErr);
      }

      writeChunks(0, 0);
    } else {
      // Web 路径：传递 blob 与 url 到 onDone，由对话框关闭时再释放
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click();
      setTimeout(function () { document.body.removeChild(a); }, 100);
      onDone('✅ 备份文件已下载：' + filename, { type: 'web', blob: blob, filename: filename, url: url });
    }
  }

  // ── 长任务进度弹框（备份/恢复共用）─────────────────────────────────────
  // 备份/恢复是长任务（全量可达数 GB），误关等于整段工作作废。进行中：
  //   • 点击遮罩空白区 / 熄屏唤醒瞬间的幻影触摸 → 触发二次确认（onAttemptClose），绝不直接关闭
  //   • 系统返回键（backButton / popstate）   → 同样只弹二次确认
  //   • 关闭按钮隐藏，任务结束 setRunning(false) 后才恢复
  // keepAwake=true 时申请屏幕常亮：Capacitor 走原生 KeepScreenOn 插件
  // （FLAG_KEEP_SCREEN_ON，无需权限），Web/PWA 降级 Screen Wake Lock API；
  // 熄屏会导致 Wake Lock 自动释放，回前台由 visibilitychange 补申请。
  // 返回 null（同 id 弹框已存在）或 { mask, close, destroy, setRunning }。
  function _openLockedProgressDlg(opts) {
    if (!opts || !opts.id || document.getElementById(opts.id)) return null;
    var mask = document.createElement('div');
    mask.id = opts.id;
    mask.className = 'cx-dialog-mask';
    mask.innerHTML = '<div class="cx-dialog" style="max-width:320px;padding:20px">' + (opts.html || '') + '</div>';
    document.body.appendChild(mask);
    // 触摸遮罩/点击空白：进行中触发二次确认（onAttemptClose），绝不直接关闭；
    // 任务结束后也不再响应遮罩（长任务弹框只提供显式关闭按钮）
    function _onMaskAttempt() {
      if (_running && !_destroyed && opts.onAttemptClose) opts.onAttemptClose();
    }
    if (win.CX && win.CX.lockOverlayScroll) win.CX.lockOverlayScroll(mask, _onMaskAttempt);
    mask.addEventListener('click', function (e) {
      if (e.target === mask) { e.stopPropagation(); _onMaskAttempt(); }
    });

    var _destroyed = false;
    var _running   = true;
    var _wakeLock  = null;
    var _lockReleased = false;

    // 长任务锁：backButton 监听器在锁定期间直接吸收返回键（不发起 history 导航），
    // 即使快速连按也不会产生位移叠加；popstate 守卫仍保留，作为 PWA/浏览器的纵深防御
    function _lockOff() {
      if (_lockReleased) return;
      _lockReleased = true;
      if (win.CX && win.CX.backStack && win.CX.backStack.unlock) win.CX.backStack.unlock();
    }

    function _wakeAcquire() {
      if (!_running || _destroyed) return;
      try {
        var KSO = win.Capacitor && win.Capacitor.Plugins && win.Capacitor.Plugins.KeepScreenOn;
        if (KSO && KSO.enable) {
          var p = KSO.enable();
          if (p && p.catch) p.catch(function () {});
        }
      } catch (e) {}
      // Web/PWA：Screen Wake Lock API（需安全上下文 + 页面可见）
      try {
        if (navigator.wakeLock && document.visibilityState === 'visible' && !_wakeLock) {
          navigator.wakeLock.request('screen').then(function (s) {
            _wakeLock = s;
            s.addEventListener('release', function () { _wakeLock = null; });
          }).catch(function () {});
        }
      } catch (e) {}
    }
    function _wakeRelease() {
      try {
        var KSO = win.Capacitor && win.Capacitor.Plugins && win.Capacitor.Plugins.KeepScreenOn;
        if (KSO && KSO.disable) {
          var p = KSO.disable();
          if (p && p.catch) p.catch(function () {});
        }
      } catch (e) {}
      try { if (_wakeLock) _wakeLock.release(); } catch (e) {}
      _wakeLock = null;
    }
    function _onVisibility() {
      if (!document.hidden) _wakeAcquire(); // 熄屏→点亮后补申请常亮
    }
    if (opts.keepAwake) {
      _wakeAcquire();
      document.addEventListener('visibilitychange', _onVisibility);
    }

    function destroy() {
      if (_destroyed) return;
      _destroyed = true;
      _lockOff();
      if (opts.keepAwake) {
        _wakeRelease();
        document.removeEventListener('visibilitychange', _onVisibility);
      }
      if (opts.onClose) { try { opts.onClose(); } catch (e) {} }
      if (mask.parentNode) mask.parentNode.removeChild(mask);
    }
    function close() {
      destroy();
      if (win.CX && win.CX.backStack) win.CX.backStack.pop();
    }
    // 系统返回键（popstate 路径）：进行中先弹二次确认，再重新注册守卫吸收返回；
    // 结束后销毁（popstate 已消耗本条目，不再 pop）
    function _backGuard() {
      if (_running && !_destroyed) {
        if (opts.onAttemptClose) opts.onAttemptClose();
        if (win.CX && win.CX.backStack) win.CX.backStack.push(_backGuard);
        return;
      }
      destroy();
    }
    // APK 硬件返回走 backButton 监听器：锁定期不发起 history 导航，
    // 由锁回调触发二次确认（快速连按也不会产生位移叠加）
    function _onLockedBack() {
      if (_running && !_destroyed && opts.onAttemptClose) opts.onAttemptClose();
    }
    if (win.CX && win.CX.backStack) {
      win.CX.backStack.push(_backGuard);
      if (win.CX.backStack.lock) win.CX.backStack.lock(_onLockedBack);
    }

    return {
      mask: mask,
      close: close,
      destroy: destroy,
      setRunning: function (v) {
        _running = !!v;
        if (!v) {
          _lockOff(); // 任务结束：返回键恢复常规行为
          _wakeRelease(); // 屏幕常亮同步释放
        }
      },
    };
  }

  // ── 长任务「退出确认」弹框 ────────────────────────────────────────────
  // 点空白/返回键触发的二次确认，叠在进度弹框之上（z-index 更高）；
  // 点它自己的空白区不关闭，只能选「继续 / 退出」；
  // 不注册 backStack（避免多余 history 条目），锁定期硬件返回已被吸收。
  function _confirmLongTaskExit(opts) {
    if (!opts || !opts.id) return;
    if (document.getElementById(opts.id)) return; // 已在显示，忽略重复触发
    var mask = document.createElement('div');
    mask.id = opts.id;
    mask.className = 'cx-dialog-mask';
    mask.style.zIndex = '1200';
    mask.innerHTML =
      '<div class="cx-dialog" style="max-width:300px;padding:20px">' +
        '<div style="font-size:15px;font-weight:600;margin-bottom:8px">' + (opts.title || '任务正在进行中') + '</div>' +
        '<div style="font-size:13px;color:var(--text-muted);line-height:1.6;margin-bottom:16px">' + (opts.message || '') + '</div>' +
        '<div style="display:flex;gap:8px">' +
          '<button id="' + opts.id + '-stay" class="action-btn primary" style="flex:1">' + (opts.stayText || '继续') + '</button>' +
          '<button id="' + opts.id + '-quit" class="action-btn" style="flex:1">' + (opts.quitText || '退出') + '</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(mask);
    if (win.CX && win.CX.lockOverlayScroll) win.CX.lockOverlayScroll(mask); // 空白区点击不关闭
    function _remove() { if (mask.parentNode) mask.parentNode.removeChild(mask); }
    mask.querySelector('#' + opts.id + '-stay').addEventListener('click', _remove);
    mask.querySelector('#' + opts.id + '-quit').addEventListener('click', function () {
      _remove();
      if (opts.onConfirm) opts.onConfirm();
    });
  }

  function _showBackupExportDlg() {
    if (!win.CX || !win.CX.openDialog) return;
    var isCapacitorEnv = !!(win.Capacitor && win.Capacitor.isNativePlatform && win.Capacitor.isNativePlatform());
    var filename = 'sg-backup-' + new Date().toISOString().slice(0, 10) + '.zip'; // 占位，选择完后再更新

    // ── 先加载已安装的 pack 列表，显示选择对话框 ──
    Promise.all([getManifest(), openDb()]).then(function (results) {
      var manifest = results[0];
      var db = results[1];
      var allPacks = manifest.packs || [];
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE_PACKS, 'readonly');
        var req = tx.objectStore(STORE_PACKS).getAllKeys();
        req.onsuccess = function () { resolve(req.result || []); };
        req.onerror = function () { reject(req.error); };
      }).then(function (installedIds) {
        if (installedIds.length === 0) {
          alert('没有已下载的资源，无需备份。');
          return;
        }
        // 若已通过 picker 且无需选择（全部），可以直接开始；否则显示选择框
        var installedPacks = allPacks.filter(function (p) { return installedIds.indexOf(p.id) !== -1; });
        installedIds.forEach(function (id) {
          if (!installedPacks.some(function (p) { return p.id === id; })) {
            installedPacks.push({ id: id, name: id });
          }
        });
        // 排序：PDF 类（pdf-all / pdf / pdf-white）在前，MP3 在后
        var _typeOrder = { 'pdf-all': 0, 'pdf': 1, 'pdf-white': 2, 'mp3': 3, 'mp3-gqbz': 3, 'xuanji': 4, 'tehui': 4, 'grad': 4, 'combined': 5 };
        installedPacks.sort(function (a, b) {
          var oa = (_typeOrder[a.type] !== undefined ? _typeOrder[a.type] : 5);
          var ob = (_typeOrder[b.type] !== undefined ? _typeOrder[b.type] : 5);
          return oa !== ob ? oa - ob : (a.id < b.id ? -1 : 1);
        });

        function _packLabel(p) {
          if (p.type === 'mp3') return '🎵 ' + (BOOK_NAMES[p.bookLetter] || p.bookLetter) + ' MP3';
          if (p.type === 'mp3-gqbz') return '🎵 ' + (BOOK_NAMES[p.bookLetter] || p.bookLetter) + ' MP3 伴奏';
          if (p.type === 'pdf-white') return '📄 ' + BOOK_NAMES['white'] + ' PDF';
          if (p.type === 'pdf-all' || p.type === 'pdf') return '📘 ' + (BOOK_NAMES[p.bookLetter] || BOOK_NAMES['all'] || p.id) + ' PDF';
          if (p.type === 'xuanji') return '🎶 ' + (p.book || BOOK_NAMES[p.bookLetter] || p.id);
          if (p.type === 'tehui') return '🎶 ' + (p.book || BOOK_NAMES[p.bookLetter] || p.id);
          if (p.type === 'grad') return '🎓 ' + (p.book || BOOK_NAMES[p.bookLetter] || p.id);
          if (p.type === 'combined') return '📦 ' + (p.book || p.id);
          return p.name || p.id;
        }

        var checkboxRows = installedPacks.map(function (p, idx) {
          return '<label style="display:flex;align-items:center;gap:8px;padding:4px 0;cursor:pointer">' +
            '<input type="checkbox" name="sg-backup-sel" class="sg-backup-chk" value="' + p.id + '" checked style="width:16px;height:16px">' +
            '<span style="font-size:13px">' + _packLabel(p) + '</span>' +
          '</label>';
        }).join('');

        var dlgSel = win.CX.openDialog({
          id: 'sgBackupSelectDlg',
          html: '<div class="cx-dialog" style="max-width:320px;padding:20px">' +
            '<div style="font-size:15px;font-weight:600;margin-bottom:8px">选择要备份的资源<br><small style="font-weight:400;color:var(--text-muted)">默认全选，可取消不需要的资源。</small></div>' +
            // 主控行：反映子项状态（全选=勾选 / 部分=半选 / 全不选=空），点击一键全选或取消全选
            '<label id="sgBackupSelAll" style="display:flex;align-items:center;gap:8px;padding:6px 0;cursor:pointer;border-bottom:1px solid var(--border)">' +
              '<input type="checkbox" id="sgBackupSelAllChk" style="width:16px;height:16px">' +
              '<span style="font-size:13px;font-weight:600">全选</span>' +
              '<span id="sgBackupSelCount" style="font-size:12px;color:var(--text-muted);margin-left:auto"></span>' +
            '</label>' +
            '<div style="max-height:220px;overflow-y:auto;margin-bottom:12px;padding-top:4px">' + checkboxRows + '</div>' +
            '<div style="display:flex;gap:8px">' +
              '<button id="sgBackupSelCancel" class="action-btn" style="flex:1">取消</button>' +
              '<button id="sgBackupSelOk" class="action-btn primary" style="flex:1">开始备份</button>' +
            '</div>' +
          '</div>',
        });
        if (!dlgSel) return;
        // ── 全选/取消全选：主控勾选框只作状态展示与一键切换，子项变化反向同步 ──
        var _allChk  = dlgSel.mask.querySelector('#sgBackupSelAllChk');
        var _countEl = dlgSel.mask.querySelector('#sgBackupSelCount');
        function _updSelState() {
          var _chks = dlgSel.mask.querySelectorAll('.sg-backup-chk');
          var _n = 0;
          for (var _i = 0; _i < _chks.length; _i++) if (_chks[_i].checked) _n++;
          _allChk.checked = _n === _chks.length;
          _allChk.indeterminate = _n > 0 && _n < _chks.length; // 部分选中显示半选态
          if (_countEl) _countEl.textContent = _n + '/' + _chks.length;
        }
        _allChk.addEventListener('change', function () {
          var _chks = dlgSel.mask.querySelectorAll('.sg-backup-chk');
          for (var _i = 0; _i < _chks.length; _i++) _chks[_i].checked = _allChk.checked;
          _updSelState();
        });
        dlgSel.mask.addEventListener('change', function (e) {
          if (e.target && e.target.classList && e.target.classList.contains('sg-backup-chk')) _updSelState();
        });
        _updSelState();
        dlgSel.mask.querySelector('#sgBackupSelCancel').addEventListener('click', dlgSel.close);
        dlgSel.mask.querySelector('#sgBackupSelOk').addEventListener('click', function () {
          var checkedEls = dlgSel.mask.querySelectorAll('.sg-backup-chk:checked');
          if (!checkedEls.length) { alert('请至少选择一项。'); return; }
          var selectedIds = [];
          for (var _ci = 0; _ci < checkedEls.length; _ci++) selectedIds.push(checkedEls[_ci].value);
          // ── File System Access API，在用户点击手势中立即发起（不能在 async 后）──
          var pickerPromise = null;
          if (win.showSaveFilePicker && !isCapacitorEnv) {
            try {
              pickerPromise = win.showSaveFilePicker({
                suggestedName: filename,
                types: [{ description: 'ZIP 备份', accept: { 'application/zip': ['.zip'] } }],
              });
            } catch (e) { /* API 不支持时降级 */ }
          }
          dlgSel.close();
          // 按所选资源 id 生成最终文件名：单包用包 id，多包/全量统一 all
          filename = selectedIds.length === 1
            ? 'sg-backup-' + selectedIds[0] + '-' + new Date().toISOString().slice(0, 10) + '.zip'
            : 'sg-backup-all-' + selectedIds.length + '-' + new Date().toISOString().slice(0, 10) + '.zip';
          // 计算文件前缀（PDF 文件存储路径为 resource/中文本名/...）
          // 统一复用 _packFilePrefixes，避免与下载/删除/完整性校验的前缀映射分叉
          var filePrefixes = [];
          selectedIds.forEach(function (id) {
            var p = allPacks.find(function (x) { return x.id === id; });
            if (!p) { filePrefixes.push(id + '/'); return; }
            filePrefixes = filePrefixes.concat(_packFilePrefixes(p));
          });
          _doExport(selectedIds, filePrefixes, pickerPromise);
        });
      });
    }).catch(function (err) {
      console.error('[SongResources] 读取已安装资源失败:', err);
    });

    function _doExport(selectedIds, filePrefixes, pickerPromise) {
      var _pendingShareOpts = null; // 备份完成后待分享的参数
      var _token = { cancelled: false }; // 取消令牌：导出管线在每个阶段检查并中止
      var _cancelRequested = false;
      // 长任务进度弹框：进行中不可被遮罩触摸/返回键误关（改为二次确认）+ 屏幕常亮
      var dlg = _openLockedProgressDlg({
        id: 'sgBackupExportDlg',
        keepAwake: true,
        onAttemptClose: _askExitConfirm,
        html:
          '<div style="font-size:15px;font-weight:600;margin-bottom:12px">💾 备份资源</div>' +
          '<div id="sgBackupExportMsg" style="font-size:13px;color:var(--text-muted);margin-bottom:12px">正在准备…</div>' +
          '<progress id="sgBackupExportProg" max="100" value="0" style="width:100%;margin-bottom:12px"></progress>' +
          '<div id="sgBackupExportHint" style="font-size:12px;color:var(--text-muted);margin-bottom:12px">🔒 备份进行中：点空白或按返回键会先弹确认，不会直接退出</div>' +
          '<div style="display:flex;gap:8px">' +
            '<button id="sgBackupShareBtn" class="action-btn" style="display:none;flex:1">📤 分享文件</button>' +
            '<button id="sgBackupExportClose" class="action-btn" style="display:none;flex:1">关闭</button>' +
          '</div>',
        onClose: function () {
          // 关闭对话框时释放 web blob URL
          if (_pendingShareOpts && _pendingShareOpts.type === 'web' && _pendingShareOpts.url) {
            try { URL.revokeObjectURL(_pendingShareOpts.url); } catch (e) {}
          }
          // OPFS 备份副本兑底清理：分享完成后（或用户放弃）关闭弹框时移除，
          // 避免与 IDB 资源长期双占用同一 origin 配额；失败静默（下次同名覆盖重建）
          if (_pendingShareOpts && _pendingShareOpts.type === 'web' && _pendingShareOpts.file) {
            _cleanupOpfsBackup(_pendingShareOpts.filename || filename);
          }
          _pendingShareOpts = null;
        },
      });
      if (!dlg) { if (pickerPromise) pickerPromise.catch(function () {}); return; } // 若用户在此前关闭了 picker 也静默取消
      var msgEl   = dlg.mask.querySelector('#sgBackupExportMsg');
      var progEl  = dlg.mask.querySelector('#sgBackupExportProg');
      var hintEl  = dlg.mask.querySelector('#sgBackupExportHint');
      var closeEl = dlg.mask.querySelector('#sgBackupExportClose');
      var shareEl = dlg.mask.querySelector('#sgBackupShareBtn');

      // 点空白/返回键 → 二次确认（进行中才会被触发）
      function _askExitConfirm() {
        if (_cancelRequested) return;
        _confirmLongTaskExit({
          id: 'sgBackupExitConfirm',
          title: '⚠️ 备份正在进行中',
          message: '退出将中断本次备份，已写入的部分文件会被清理。',
          stayText: '继续备份',
          quitText: '退出备份',
          onConfirm: _cancelBackup,
        });
      }
      // 二次确认选「退出备份」：置取消令牌，导出管线在下一个检查点中止并清理残文件
      function _cancelBackup() {
        if (_cancelRequested) return;
        _cancelRequested = true;
        _token.cancelled = true;
        dlg.setRunning(false); // 解除误关保护与屏幕常亮，关闭按钮可用
        if (hintEl) hintEl.style.display = 'none';
        if (progEl) progEl.value = 0;
        if (msgEl) msgEl.textContent = '⏹️ 已取消备份';
        if (closeEl) closeEl.style.display = '';
      }
      if (closeEl) closeEl.addEventListener('click', dlg.close);
      if (shareEl) shareEl.addEventListener('click', function () {
        if (!_pendingShareOpts) return;
        var opts = _pendingShareOpts;
        if (opts.type === 'native') {
          var Share = win.Capacitor && win.Capacitor.Plugins && win.Capacitor.Plugins.Share;
          if (Share && opts.uri) {
            Share.share({ title: opts.filename, url: opts.uri, dialogTitle: '保存备份文件' }).catch(function () {});
          }
        } else if (opts.type === 'web') {
          // iOS（含 iPadOS 13+ 伪装 Mac）判定：a[download] 对 blob 在 iOS Safari/PWA 无效，
          // 不能静默点一个死链接，必须给可见反馈与指引
          var isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
                      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
          // OPFS getFile() 返回的 File 无 MIME 类型，iOS canShare 可能因此拒绝；
          // 统一包成带 application/zip 类型的 File（仅引用原数据，不展开 GB 级内存）
          var file = null;
          try {
            var srcFile = opts.file || opts.blob;
            file = (srcFile && srcFile.type) ? srcFile
                 : new File([srcFile], opts.filename, { type: 'application/zip' });
          } catch (e) { file = opts.file || opts.blob || null; }

          function shareFail(reason) {
            // 可见反馈：不再只 console.warn 导致「点了没反应」
            if (msgEl) msgEl.innerHTML = '⚠️ 分享未成功' + (reason ? '：' + reason : '') +
              '<br><small style="color:#e67e22">iOS 建议：① 在备份选择中分批勾选、减小单个文件后重试；' +
              '② 或用 Safari 浏览器（非主屏幕图标）打开本页再点分享，选「存储到文件」。</small>';
          }

          var canShareFiles = false;
          try {
            canShareFiles = !!(navigator.share && navigator.canShare && file &&
                               navigator.canShare({ files: [file] }));
          } catch (e) { canShareFiles = false; }

          if (canShareFiles) {
            try {
              navigator.share({ files: [file], title: opts.filename }).then(function () {
                // 分享完成：文件已交给系统面板，OPFS 副本可立即清理
                if (opts.file) _cleanupOpfsBackup(opts.filename);
              }).catch(function (e) {
                if (e && e.name === 'AbortError') return; // 用户主动取消分享面板，不算失败
                shareFail(e && e.message ? e.message : '系统分享面板拒绝');
              });
            } catch (e) { shareFail(e && e.message ? e.message : '调用分享失败'); }
          } else if (!isIOS) {
            // 非 iOS：a[download] 可用（OPFS File 同样可 createObjectURL）
            try {
              var src = opts.blob || opts.file;
              var url = opts.url || URL.createObjectURL(src);
              var a = document.createElement('a');
              a.href = url; a.download = opts.filename;
              document.body.appendChild(a); a.click(); document.body.removeChild(a);
              if (!opts.url && opts.file) setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e2) {} }, 5000);
            } catch (e) { shareFail(e && e.message ? e.message : '下载失败'); }
          } else {
            // iOS 且 Web Share 不可用：a[download] 在 iOS 对 blob 无效，直接给指引而非死链接
            shareFail('当前环境不支持文件分享');
          }
        }
      });

      function onProg(ratio, phase) {
        if (progEl) progEl.value = Math.round(ratio * 100);
        if (msgEl) {
          // 收尾阶段（写盘/校验）单独提示，避免 GB 级备份在 97% 长时间无反馈、
          // 用户误以为卡死或未完成
          var label = phase === 'write' ? '正在写入磁盘…'
                    : phase === 'verify' ? '正在校验备份完整性…'
                    : '正在打包…';
          msgEl.textContent = label + ' ' + Math.round(ratio * 100) + '%';
        }
      }
      // shareOpts: { type:'native', uri, filename } | { type:'web', blob|file, filename, url? } | undefined
      function onDone(msg, shareOpts) {
        if (_cancelRequested) return; // 已取消：不覆盖「已取消备份」状态
        dlg.setRunning(false); // 任务结束：解除误关保护与屏幕常亮
        if (progEl) progEl.value = 100;
        if (msgEl) msgEl.innerHTML = msg;
        if (hintEl) hintEl.style.display = 'none';
        if (closeEl) closeEl.style.display = '';
        // 展示分享按钮（仅当环境支持时）
        if (shareOpts && shareEl) {
          var canShare = false;
          if (shareOpts.type === 'native') {
            canShare = !!(win.Capacitor && win.Capacitor.Plugins && win.Capacitor.Plugins.Share && shareOpts.uri);
          } else if (shareOpts.type === 'web') {
            // navigator.share + canShare 或至少可以下载
            canShare = true;
          }
          if (canShare) {
            _pendingShareOpts = shareOpts;
            shareEl.style.display = '';
          }
        }
      }
      function onErr(err) {
        if (_cancelRequested) return; // 已取消：状态已展示，不再覆盖为错误
        dlg.setRunning(false);
        if (msgEl) msgEl.textContent = '❌ ' + (err.message || '备份失败');
        if (hintEl) hintEl.style.display = 'none';
        if (closeEl) closeEl.style.display = '';
      }
      function fallbackBlob() {
        if (isCapacitorEnv) {
          // Capacitor：流式写盘，彻底绕过 Blob，峰值内存 ≈ 1 文件大小
          _streamExportCapacitor(filename, selectedIds, filePrefixes, onProg, onDone, onErr, _token);
        } else if (navigator.storage && navigator.storage.getDirectory) {
          // Web/iOS PWA：OPFS 流式写盘（Safari 16.4+），峰值内存 ≈ 1 文件大小；
          // 不可用时 onFallback 回落内存 Blob（现状行为）
          _streamExportOpfs(filename, selectedIds, filePrefixes, onProg, onDone, onErr, _token, fallbackBlobInMemory);
        } else {
          fallbackBlobInMemory();
        }
      }
      function fallbackBlobInMemory() {
        exportBackup(onProg, selectedIds, filePrefixes, _token).then(function (blob) {
          if (_cancelRequested) return; // 已取消：丢弃内存中的 Blob
          _saveBlobBackup(blob, filename, false, onDone, onErr, msgEl);
        }).catch(onErr);
      }

      if (pickerPromise) {
        // ① File System Access API：流式写文件，内存峰值 ≈ 1 个文件大小
        pickerPromise.then(function (fileHandle) {
          if (msgEl) msgEl.textContent = '正在准备数据…';
          return fileHandle.createWritable().then(function (writer) {
            // 写入端拿到的是本模块 ZIP 写入器新建的缓冲，仍复制一份交给 FileSystem
            // writer，避免与后续输出共享引用
            return _buildExportZip(function (chunk) { writer.write(chunk.slice()); }, onProg, selectedIds, filePrefixes, null, _token)
              .then(function () { return writer.close(); })
              .catch(function (e) {
                if (_token.cancelled) { try { writer.abort(); } catch (e2) {} } // 取消：丢弃已写入数据
                throw e;
              });
          }).then(function () {
            onDone('✅ 备份已保存：' + filename);
          });
        }).catch(function (err) {
          if (err && err.name === 'AbortError') { dlg.close(); return; } // 用户取消选择器
          if (_cancelRequested) return; // 用户主动取消：不降级重试
          console.warn('[SongResources] File System Access API 失败，降级 Blob:', err.message);
          fallbackBlob();
        });
      } else {
        // ② Capacitor Filesystem 或 ③ Blob <a> 下载
        fallbackBlob();
      }
    }
  }

  // ── 备份 ZIP 完整性校验工具（截断/错位检测）──────────────────────────────────
  // 根因链（v0.5.25）：导出写盘或过桥任一环节被截断/丢字节 → 备份 ZIP 尾部损坏；
  // 而 IndexedDB getAllKeys() 按 UTF-16 码元排序，中文路径包（大本/补充本/唱诗人选辑等
  // resource/<中文目录>/…）码元远大于 ASCII，必然排在 ZIP 尾部 → 截断恰好吞掉这些包
  // + songs/*.json + __sg_meta__.json；ASCII 路径包（resource/MP3/…）在头部幸存 →
  // 症状表现为「只有中文路径的包乱码/资料错误，其他包正常」。
  // 修复策略：导出端落盘字节校验 + 导入端 EOCD 结束标记校验 + 乱码文件名检测，
  // 把静默半成功/含糊报错变成明确的「请重新备份」。

  /** 滚动跟踪流经解压器的最后 22 字节，收口时校验 EOCD（PK\x05\x06）是否存在 */
  function _makeZipTailTracker() {
    var tail = new Uint8Array(22);
    return {
      track: function (u8) {
        if (!u8 || u8.length === 0) return;
        if (u8.length >= 22) {
          tail.set(u8.subarray(u8.length - 22));
        } else {
          tail.copyWithin(0, u8.length, 22);
          tail.set(u8, 22 - u8.length);
        }
      },
      hasEocd: function () {
        return tail[0] === 0x50 && tail[1] === 0x4B && tail[2] === 0x05 && tail[3] === 0x06;
      },
    };
  }

  /** 统计含替换符（U+FFFD）或控制字符的乱码文件名数量——流错位后 fflate 解出的垃圾路径 */
  function _countGarbledKeys(keys) {
    var n = 0;
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k.indexOf('\uFFFD') !== -1 || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(k)) n++;
    }
    return n;
  }

  function _showBackupImportDlg() {
    if (!win.CX || !win.CX.openDialog) return;
    var isCapacitorEnv = !!(win.Capacitor && win.Capacitor.isNativePlatform && win.Capacitor.isNativePlatform());

    // 错误消息清洗：损坏 ZIP 的条目名可能含控制字符/乱码字节，避免原样渲染到界面后整行变成不可读乱码
    var _cleanErrMsg = function (msg) {
      var s = String(msg || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFFFD]/g, '');
      return s.length > 120 ? s.slice(0, 120) + '…' : s;
    };

    // Capacitor 环境：检查上次备份记录，提供直接恢复选项（绕过文件选择器路径限制）
    var lastBackupInfo = null;
    if (isCapacitorEnv) {
      try {
        var _raw = localStorage.getItem('cx_last_backup_info');
        if (_raw) {
          var _info = JSON.parse(_raw);
          // 仅使用 30 天内的备份记录
          if (_info && _info.path && _info.directory && _info.ts && (Date.now() - _info.ts) < 30 * 86400000) {
            lastBackupInfo = _info;
          }
        }
      } catch(e) {}
    }

    if (isCapacitorEnv && lastBackupInfo) {
      // 显示两个选项：直接恢复（流式 fetch）+ 文件选择器
      var _date = new Date(lastBackupInfo.ts).toLocaleDateString('zh-CN');
      var dlgChoice = win.CX.openDialog({
        id: 'sgBackupImportChoiceDlg',
        html: '<div class="cx-dialog" style="max-width:320px;padding:20px">' +
          '<div style="font-size:15px;font-weight:600;margin-bottom:14px">📂 恢复资源</div>' +
          '<button id="sgImportDirect" class="action-btn primary" style="width:100%;margin-bottom:10px;line-height:1.5">' +
            '⚡ 直接恢复上次备份<br>' +
            '<small style="font-weight:400;opacity:.8">' + _date + '  ' + (lastBackupInfo.filename || '') + '</small>' +
          '</button>' +
          '<button id="sgImportPicker" class="action-btn" style="width:100%;margin-bottom:10px">📁 从文件选择备份文件</button>' +
          '<button id="sgImportCancel" class="action-btn" style="width:100%">取消</button>' +
        '</div>',
      });
      if (!dlgChoice) return;
      dlgChoice.mask.querySelector('#sgImportCancel').addEventListener('click', dlgChoice.close);
      dlgChoice.mask.querySelector('#sgImportDirect').addEventListener('click', function () {
        dlgChoice.close();
        _importFromCapacitorPath(lastBackupInfo);
      });
      dlgChoice.mask.querySelector('#sgImportPicker').addEventListener('click', function () {
        dlgChoice.close();
        _openFilePicker();
      });
    } else {
      _openFilePicker();
    }

    function _importFromCapacitorPath(info) {
      var Filesystem = win.Capacitor && win.Capacitor.Plugins && win.Capacitor.Plugins.Filesystem;
      if (!Filesystem) { _openFilePicker(); return; }
      var _token = { cancelled: false }; // 取消令牌：解压/写盘在每个检查点中止
      // 长任务进度弹框：进行中不可被遮罩触摸/返回键误关（改为二次确认）+ 屏幕常亮
      var dlg = _openLockedProgressDlg({
        id: 'sgBackupImportDlg',
        keepAwake: true,
        onAttemptClose: _askExitConfirm,
        html:
          '<div style="font-size:15px;font-weight:600;margin-bottom:12px">📂 恢复资源</div>' +
          '<div id="sgBackupImportMsg" style="font-size:13px;color:var(--text-muted);margin-bottom:12px">正在读取备份文件…</div>' +
          '<progress id="sgBackupImportProg" max="100" value="0" style="width:100%;margin-bottom:12px"></progress>' +
          '<div id="sgBackupImportHint" style="font-size:12px;color:var(--text-muted);margin-bottom:12px">🔒 恢复进行中：点空白或按返回键会先弹确认，不会直接退出</div>' +
          '<button id="sgBackupImportClose" class="action-btn" style="display:none">关闭</button>',
      });
      if (!dlg) return;
      var msgEl   = dlg.mask.querySelector('#sgBackupImportMsg');
      var progEl  = dlg.mask.querySelector('#sgBackupImportProg');
      var closeEl = dlg.mask.querySelector('#sgBackupImportClose');
      var hintEl  = dlg.mask.querySelector('#sgBackupImportHint');
      var _importDone = function () {
        if (_token.cancelled) return; // 已取消：状态已展示，不再覆盖
        dlg.setRunning(false);
        if (hintEl) hintEl.style.display = 'none';
      };
      if (closeEl) closeEl.addEventListener('click', dlg.close);

      // 点空白/返回键 → 二次确认（进行中才会被触发）
      function _askExitConfirm() {
        if (_token.cancelled) return;
        _confirmLongTaskExit({
          id: 'sgBackupImportExitConfirm',
          title: '⚠️ 恢复正在进行中',
          message: '退出将中断本次恢复。已写入的文件会保留，可稍后重新恢复。',
          stayText: '继续恢复',
          quitText: '退出恢复',
          onConfirm: _cancelImport,
        });
      }
      // 二次确认选「退出恢复」：置取消令牌，解压/写盘在下一个检查点中止。
      // 已写入 IDB 的文件保留（同 key 覆盖写，不会损坏原有内容），
      // 资源包记录不会写入，完整性校验会提示「文件不全」并给出重新下载入口。
      function _cancelImport() {
        if (_token.cancelled) return;
        _token.cancelled = true;
        _restoreGuardUntil = 0; // 解除恢复保护窗口，恢复正常校验
        dlg.setRunning(false);  // 解除误关保护与屏幕常亮，关闭按钮可用
        if (hintEl) hintEl.style.display = 'none';
        if (progEl) progEl.value = 0;
        if (msgEl) msgEl.textContent = '⏹️ 已取消恢复（已写入的文件保留）';
        if (closeEl) closeEl.style.display = '';
      }

      // 损坏文件提示（readFile 回落路径使用）
      var failBadFile = function (why) {
        console.error('[SongResources] 备份文件损坏:', why);
        _importDone();
        if (msgEl) msgEl.textContent = '❌ 备份文件损坏或被截断，无法恢复，请重新备份';
        if (closeEl) {
          closeEl.textContent = '手动选择文件';
          closeEl.style.display = '';
          closeEl.addEventListener('click', function () { dlg.close(); _openFilePicker(); });
        }
      };

      // 流式读取不可用（fetch 失败 / WebView 不支持 Response 流）时回落
      // readFile 整读（大文件有 base64 过桥内存风险，仅兜底）
      var _fallbackReadFile = function () {
        if (streamDone || _token.cancelled) return;
        Filesystem.readFile({ path: info.path, directory: info.directory }).then(function (res) {
          if (_token.cancelled) return;
          var b64 = res.data || '';
          if (b64.indexOf('base64,') !== -1) b64 = b64.slice(b64.indexOf('base64,') + 7);
          b64 = b64.replace(/[\s\r\n]+/g, '');
          if (b64.length < 64 || b64.length % 4 !== 0) { failBadFile('base64 长度异常 ' + b64.length); return; }
          var bStr;
          try { bStr = atob(b64); } catch (e2) { failBadFile('base64 解码失败'); return; }
          var bytes = new Uint8Array(bStr.length);
          for (var i = 0; i < bStr.length; i++) bytes[i] = bStr.charCodeAt(i);
          pushChunk(bytes, true);
        }).catch(function () {
          _importDone();
          if (msgEl) msgEl.textContent = '⚠️ 未找到上次备份文件，请手动选择';
          if (closeEl) {
            closeEl.textContent = '手动选择文件';
            closeEl.style.display = '';
            closeEl.addEventListener('click', function () { dlg.close(); _openFilePicker(); });
          }
        });
      };

      // 流式导入状态：解压器与统计变量提前声明，_ensureImportUnzipper 与
      // 分段 fetch 回调直接引用；tryResolve 依赖 streamDone/pendingWrites
      var fileCount     = 0;
      var importedKeys  = []; // 实际写入 IDB 的文件 key，用于无元数据时从清单推断 pack
      var pendingWrites = 0;
      var streamDone    = false;
      var writeErr      = null;
      var backupMeta    = null; // ZIP 内 __sg_meta__.json（导出端写入的包记录）
      var unzip         = null;
      // 截断/乱码检测：跟踪喂给解压器的字节流末尾（EOCD）+ 乱码 key 检查位
      var _tail = _makeZipTailTracker();
      var _badKeyChecked = false;

      // 恢复保护窗口：从导入开始到全部 pack 记录写入完成，期间禁用
      // verifyIntegrity / _detectEviction（避免半途状态误判驱逐清记录）
      _restoreGuardUntil = Date.now() + 2 * 3600 * 1000; // 上限 2h，由完成/失败路径收口

      function tryResolve() {
        if (_token.cancelled) return; // 已取消：不写包记录、不改完成态
        if (!streamDone || pendingWrites > 0) return;
        // 乱码文件名检测：流错位后 fflate 会解出含替换符/控制字符的垃圾路径并写进
        // IDB——这些 key App 按正常路径查不到（表现为「资料错误」），发现即判损坏
        if (!writeErr && !_badKeyChecked) {
          _badKeyChecked = true;
          var _bad = _countGarbledKeys(importedKeys);
          if (_bad > 0) writeErr = new Error('备份内容损坏（检测到 ' + _bad + ' 个乱码文件名）：请更新 App 后重新备份，再导入新备份文件');
        }
        if (writeErr) {
          _restoreGuardUntil = 0; // 恢复失败，解除保护
          console.error('[SongResources] 直接恢复失败:', writeErr);
          _importDone();
          var _failMsg = _cleanErrMsg((writeErr && writeErr.message) ? writeErr.message : '解压出错');
          if (msgEl) msgEl.textContent = '❌ 恢复失败：' + _failMsg + '（若提示乱码/解压出错，备份文件可能已损坏，请重新备份后再试）';
          if (closeEl) closeEl.style.display = '';
          return;
        }

        // 收口：写入 pack 记录并刷新 UI（与 importBackup 的 finishWithPacks 同逻辑）
        var finishWithPacks = function (inferred) {
          var promises = Object.keys(inferred).map(function (packId) {
            return idbPut(STORE_PACKS, packId, inferred[packId]);
          });
          return Promise.all(promises).then(function () {
            _restoreGuardUntil = Date.now() + 10 * 1000; // 全部记录已写入，保留 10s 防抖后解除
            _requestPersistAfterRestore(); // 用户刚完成恢复交互，此刻 grant 率最高
            if (progEl) progEl.value = 100;
            if (msgEl) msgEl.textContent = '✅ 恢复完成！共 ' + fileCount + ' 个文件，' + Object.keys(inferred).length + ' 个资源包';
            _needsReload = true;
            if (_resourcesDlg) _refreshAllPackRows(_resourcesDlg);
            // combined 包：异步生成歌词 JSON
            getManifest().then(function (manifest) {
              (manifest.packs || []).forEach(function (p) {
                if (p.type === 'combined') _generateAndStoreSongsJson(p);
              });
            }).catch(function () {});
            _importDone();
            if (closeEl) closeEl.style.display = '';
          });
        };

        // 优先使用备份内自带的包记录（新版导出写入 __sg_meta__.json），
        // 其次才从清单前缀反推（兼容旧备份 / 无元数据的第三方 ZIP）
        if (backupMeta && backupMeta.packs && Object.keys(backupMeta.packs).length > 0) {
          var metaNow = Date.now();
          var metaInferred = {};
          Object.keys(backupMeta.packs).forEach(function (pid) {
            var rec = backupMeta.packs[pid] || {};
            metaInferred[pid] = {
              packId: pid,
              installedAt: rec.installedAt || metaNow,
              version: rec.version || null,
            };
          });
          finishWithPacks(metaInferred).catch(function (e) {
            _restoreGuardUntil = 0;
            _importDone();
            if (msgEl) msgEl.textContent = '❌ 恢复失败：' + ((e && e.message) ? String(e.message).slice(0, 120) : '写入资源包记录出错');
            if (closeEl) closeEl.style.display = '';
          });
          return;
        }

        // 无元数据（旧版备份）：从在线清单按前缀推断已导入的包
        getManifest().then(function (manifest) {
          var packs    = manifest.packs || [];
          var inferred = {};
          var now      = Date.now();
          packs.forEach(function (p) {
            var _prefixes = _packFilePrefixes(p);
            if (!importedKeys.some(function (k) {
              return _prefixes.some(function (sp) { return k.indexOf(sp) === 0; });
            })) return;
            inferred[p.id] = { packId: p.id, installedAt: now, version: p.version || null };
          });
          return finishWithPacks(inferred);
        }).catch(function () {
          // 清单不可用：文件已写入，仅 pack 记录缺失，提示联网后重新校验
          _restoreGuardUntil = Date.now() + 10 * 1000;
          _importDone();
          if (progEl) progEl.value = 100;
          if (msgEl) msgEl.textContent = '⚠️ 文件已恢复，但资源包状态需联网后重新校验';
          if (closeEl) closeEl.style.display = '';
        });
      }

      // 解压器构建：Capacitor 直接恢复与 readFile 回落共用。
      // 必须定义在 _importFromCapacitorPath 内部——它直接读写 unzip / backupMeta /
      // pendingWrites / fileCount / importedKeys / writeErr / tryResolve，这些状态
      // 都声明在本函数作用域内；放到外层会触发 ReferenceError 使恢复流程全断。
      function _ensureImportUnzipper() {
        if (unzip) return;
        unzip = new win.fflate.Unzip();
        unzip.register(win.fflate.UnzipInflate);
        unzip.onfile = function (f) {
          var name = f.name.replace(/^\/+/, '');
          // 修复：部分 ZIP 工具未设置 UTF-8 标志位，fflate 可能按 Latin-1 解码中文路径
          try {
            var _fixed = decodeURIComponent(escape(name));
            if (_fixed && _fixed !== name) name = _fixed;
          } catch (e) { /* 已是有效 UTF-8，忽略 */ }
          var isDir = (!name || /\/$/.test(name));
          var isMeta = (name === '__sg_meta__.json');
          var fChunks = [];

          f.ondata = function (err, data, final) {
            if (err) { if (!writeErr) writeErr = new Error('备份内容解析失败（条目数据结构不符合 ZIP 规范）：这类备份多由旧版本导出，请更新 App 后重新备份再导入'); return; }
            fChunks.push(new Uint8Array(data.buffer, data.byteOffset, data.length));
            if (final) {
              var total = fChunks.reduce(function (s, c) { return s + c.length; }, 0);
              var merged = new Uint8Array(total);
              var off = 0;
              fChunks.forEach(function (c) { merged.set(c, off); off += c.length; });
              fChunks = null;

              if (isDir) return; // 目录条目跳过

              if (isMeta) {
                try {
                  backupMeta = JSON.parse(new TextDecoder().decode(merged));
                } catch (e) {
                  console.warn('[SongResources] 备份元数据解析失败，改用清单推断:', e && e.message);
                  backupMeta = null;
                }
                return; // 元数据不写入 STORE_FILES
              }

              pendingWrites++;
              idbPut(STORE_FILES, name, merged.buffer).then(function () {
                merged = null;
                fileCount++;
                importedKeys.push(name);
                pendingWrites--;
                tryResolve();
              }).catch(function (e) {
                merged = null;
                pendingWrites--;
                if (!writeErr) writeErr = e;
                tryResolve();
              });
            }
          };
          f.start();
        };
      }

      // 通过 WebView 本地服务器流式读取文件（https://localhost/_capacitor_file_/...），
      // 单次 fetch + ReadableStream 逐块喂给解压器，内存峰值 ≈ 单块大小而非整文件 base64，
      // 彻底绕开 Capacitor readFile 对大文件「base64 整文件过桥」导致的内存尖峰闪退。
      // 注意：不能用「分段 Range fetch」——Capacitor WebViewLocalServer 的 handle() 忽略
      // Range 头，206/Content-Range 仅是响应头假象，body 实际总是返回整个文件
      var fileUrl = null;
      try {
        var uri = info.uri || '';
        var dirPath = '';
        if (info.directory === 'EXTERNAL_STORAGE') dirPath = '/storage/emulated/0/';
        else if (info.directory === 'EXTERNAL') dirPath = '/sdcard/Android/data/com.hymn.offline/files/';
        else dirPath = '/sdcard/Download/';
        var localPath = uri.indexOf('file://') === 0 ? uri.slice(7) : (uri || dirPath + info.path);
        fileUrl = win.Capacitor.convertFileSrc(localPath);
      } catch (e) { fileUrl = null; }
      if (!fileUrl) { dlg.close(); _openFilePicker(); return; }

      // 构建解压器（onfile → 分文件写 IDB）
      _ensureImportUnzipper();

      function pushChunk(u8, isFinal) {
        if (_token.cancelled) return;
        if (u8 && u8.length) _tail.track(u8);
        try { unzip.push(u8, isFinal); } catch (ex) { writeErr = writeErr || ex; streamDone = true; tryResolve(); return; }
        if (isFinal) {
          // 完整性收口：完整 ZIP 必以 EOCD（PK\x05\x06）结束，fetch 流与 readFile 回落
          // 共用此收口。缺少即被截断（导出中断/过桥丢字节/读取流提前结束）——此前会
          // 静默半成功，表象是「只有中文路径包乱码/资料错误」（它们按 IDB 键序排在
          // ZIP 尾部，恰好全部落在截断区，ASCII 包在头部幸存）
          if (!writeErr && !_tail.hasEocd()) {
            writeErr = new Error('备份文件不完整（缺少 ZIP 结束标记）：备份可能在中途损坏或被截断，请更新 App 后重新备份，再导入新备份文件');
          }
          streamDone = true; tryResolve();
        }
      }

      function updateProg(readBytes, totalSize) {
        if (_token.cancelled) return;
        if (totalSize > 0) {
          var pct = Math.min(97, Math.round(readBytes / totalSize * 97));
          if (progEl) progEl.value = pct;
          if (msgEl) msgEl.textContent = '正在恢复资源… ' + pct + '%';
        } else {
          // 总大小未知：进度条切为不确定态（移除 value），避免视觉上卡死在 0%
          if (progEl && progEl.hasAttribute('value')) progEl.removeAttribute('value');
          if (msgEl) msgEl.textContent = '正在恢复资源… ' + (readBytes / 1048576).toFixed(1) + 'MB';
        }
      }

      // stat 仅用于进度百分比；失败或超时都不阻断（超时 3s 按未知大小继续，
      // 文件不存在时 fetch 会失败 → 回落 readFile）
      var FsPlugin = win.Capacitor.Plugins.Filesystem;
      var statPromise = (FsPlugin && FsPlugin.stat)
        ? FsPlugin.stat({ path: info.path, directory: info.directory }).then(function (st) { return (st && st.size) || 0; }).catch(function () { return 0; })
        : Promise.resolve(0);
      Promise.race([
        statPromise,
        new Promise(function (resolve) { setTimeout(function () { resolve(0); }, 3000); })
      ])
        .then(function (totalSize) {
          if (msgEl) msgEl.textContent = '正在打开备份文件…';
          return fetch(fileUrl).then(function (resp) {
            // WebView 不支持 Response 流式读取 → readFile 兜底
            if (!resp || !resp.ok || !resp.body || !resp.body.getReader) { _fallbackReadFile(); return; }
            var reader = resp.body.getReader();
            var readBytes = 0;
            var startedPush = false; // 是否已向解压器推送过数据
            function pump() {
              if (_token.cancelled) {
                // 已取消：停止读取并向底层请求取消，避免继续下载/解压
                try { reader.cancel(); } catch (e2) {}
                return Promise.resolve();
              }
              return reader.read().then(function (r) {
                if (r.done) { pushChunk(new Uint8Array(0), true); return; }
                startedPush = true;
                readBytes += r.value.byteLength;
                updateProg(readBytes, totalSize);
                pushChunk(r.value, false);
                if (streamDone) return; // 解压出错已收口
                return pump();
              });
            }
            return pump().catch(function (e) {
              if (startedPush) {
                // 已推送部分数据，再整读重放会导致解压状态错乱，只能明确报错
                console.error('[SongResources] 流式读取中断:', e);
                failBadFile('流式读取中断');
              } else {
                console.error('[SongResources] 流式读取备份失败，回落 readFile:', e);
                _fallbackReadFile();
              }
            });
          }).catch(function (e) {
            console.error('[SongResources] fetch 备份失败，回落 readFile:', e);
            _fallbackReadFile();
          });
        });
    }

    function _openFilePicker() {
      var input = document.createElement('input');
      input.type = 'file'; input.accept = '.zip';
      input.style.display = 'none';
      document.body.appendChild(input);
      input.addEventListener('change', function () {
        var file = input.files && input.files[0];
        document.body.removeChild(input);
        if (!file) return;
        var _token = { cancelled: false }; // 取消令牌：分块读取/解压/写盘在检查点中止
        // 长任务进度弹框：进行中不可被遮罩触摸/返回键误关（改为二次确认）+ 屏幕常亮
        var dlg = _openLockedProgressDlg({
          id: 'sgBackupImportDlg',
          keepAwake: true,
          onAttemptClose: _askExitConfirm,
          html:
            '<div style="font-size:15px;font-weight:600;margin-bottom:12px">📂 恢复资源</div>' +
            '<div id="sgBackupImportMsg" style="font-size:13px;color:var(--text-muted);margin-bottom:12px">正在读取备份文件…</div>' +
            '<progress id="sgBackupImportProg" max="100" value="0" style="width:100%;margin-bottom:12px"></progress>' +
            '<div id="sgBackupImportHint" style="font-size:12px;color:var(--text-muted);margin-bottom:12px">🔒 恢复进行中：点空白或按返回键会先弹确认，不会直接退出</div>' +
            '<button id="sgBackupImportClose" class="action-btn" style="display:none">关闭</button>',
        });
        if (!dlg) return;
        var msgEl   = dlg.mask.querySelector('#sgBackupImportMsg');
        var progEl  = dlg.mask.querySelector('#sgBackupImportProg');
        var closeEl = dlg.mask.querySelector('#sgBackupImportClose');
        var hintEl  = dlg.mask.querySelector('#sgBackupImportHint');
        if (closeEl) closeEl.addEventListener('click', dlg.close);

        // 点空白/返回键 → 二次确认（进行中才会被触发）
        function _askExitConfirm() {
          if (_token.cancelled) return;
          _confirmLongTaskExit({
            id: 'sgBackupImportExitConfirm',
            title: '⚠️ 恢复正在进行中',
            message: '退出将中断本次恢复。已写入的文件会保留，可稍后重新恢复。',
            stayText: '继续恢复',
            quitText: '退出恢复',
            onConfirm: _cancelImport,
          });
        }
        // 二次确认选「退出恢复」：置取消令牌，分块读取在下一个检查点停止
        function _cancelImport() {
          if (_token.cancelled) return;
          _token.cancelled = true;
          _restoreGuardUntil = 0; // 解除恢复保护窗口，恢复正常校验
          dlg.setRunning(false);  // 解除误关保护与屏幕常亮，关闭按钮可用
          if (hintEl) hintEl.style.display = 'none';
          if (progEl) progEl.value = 0;
          if (msgEl) msgEl.textContent = '⏹️ 已取消恢复（已写入的文件保留）';
          if (closeEl) closeEl.style.display = '';
        }

        _validateAndImport(dlg, msgEl, progEl, closeEl, hintEl, _token, file);
      });
      input.click();
    }

    /** 文件选择器路径的前置校验：读头部 4 字节确认是合法 ZIP，避免损坏文件
     *  进入解压流程后抛出无法理解的模糊错误 */
    function _validateAndImport(dlg, msgEl, progEl, closeEl, hintEl, token, file) {
      var rejectFile = function (why) {
        console.error('[SongResources] 备份文件校验失败:', why);
        dlg.setRunning(false);
        if (msgEl) msgEl.textContent = '❌ 这不是有效的备份文件（' + why + '），请选择本 App 导出的 .zip 备份';
        if (closeEl) closeEl.style.display = '';
      };
      if (!file || !file.size) { rejectFile('文件为空'); return; }
      if (file.size < 22) { rejectFile('文件过小'); return; }
      var reader = new FileReader();
      reader.onload = function (e) {
        var head = new Uint8Array(e.target.result);
        var ok = head.length >= 4 && head[0] === 0x50 && head[1] === 0x4B &&
                 (head[2] === 0x03 || head[2] === 0x05 || head[2] === 0x07);
        if (!ok) { rejectFile('缺少 ZIP 文件头'); return; }
        // 尾部校验：完整 ZIP 必以 EOCD（PK\x05\x06）结束。被截断的备份头部仍合法，
        // 只有尾部能暴露——尾部恰好是中文路径包（按 IDB 键序排在最后）的条目区
        var tailReader = new FileReader();
        tailReader.onload = function (ev) {
          var tail = new Uint8Array(ev.target.result);
          if (!(tail.length === 22 && tail[0] === 0x50 && tail[1] === 0x4B && tail[2] === 0x05 && tail[3] === 0x06)) {
            rejectFile('缺少 ZIP 结束标记，导出可能被中断或文件已损坏');
            return;
          }
          _runImport(dlg, msgEl, progEl, closeEl, hintEl, token, file);
        };
        tailReader.onerror = function () { rejectFile('文件读取失败'); };
        tailReader.readAsArrayBuffer(file.slice(file.size - 22));
      };
      reader.onerror = function () { rejectFile('文件读取失败'); };
      reader.readAsArrayBuffer(file.slice(0, 4));
    }

    function _runImport(dlg, msgEl, progEl, closeEl, hintEl, token, file) {
      importBackup(file, function (ratio) {
        if (token && token.cancelled) return;
        if (progEl) progEl.value = Math.round(ratio * 100);
        if (msgEl) msgEl.textContent = '正在恢复资源… ' + Math.round(ratio * 100) + '%';
      }, token).then(function (result) {
        if (token && token.cancelled) return; // 已取消：状态已展示，不覆盖
        dlg.setRunning(false);
        if (hintEl) hintEl.style.display = 'none';
        if (progEl) progEl.value = 100;
        if (msgEl) msgEl.textContent = '✅ 恢复完成！共恢复 ' + result.packCount + ' 个资源包（' + result.fileCount + ' 个文件）';
        _needsReload = true;
        if (closeEl) closeEl.style.display = '';
        // 立即刷新资源管理对话框中每行的安装状态
        if (_resourcesDlg) _refreshAllPackRows(_resourcesDlg);
        // combined 包：异步生成歌词 JSON
        getManifest().then(function (manifest) {
          (manifest.packs || []).forEach(function (p) {
            if (p.type === 'combined') _generateAndStoreSongsJson(p);
          });
        }).catch(function () {});
      }).catch(function (err) {
        if (token && token.cancelled) return; // 已取消：状态已展示，不覆盖为错误
        dlg.setRunning(false);
        if (hintEl) hintEl.style.display = 'none';
        var errMsg = _cleanErrMsg((err && err.message) ? err.message : '恢复失败');
        if (msgEl) msgEl.textContent = '❌ ' + errMsg + '（若提示乱码/解压出错，备份文件可能已损坏，请重新备份后再试）';
        if (closeEl) closeEl.style.display = '';
      });
    }
  }

  /** 刷新已打开的资源管理对话框中所有行的状态（用于下载/导入完成后） */
  function _refreshAllPackRows(dlg) {
    if (!dlg) return;
    getManifest().then(function (manifest) {
      var packs = manifest.packs || [];
      var bookLetters = ['d', 'b', 'x', 'q', 'e', 'c'];
      var mp3Groups = {}, pdfGroups = {}, combinedGroups = {}, xuanjiGroups = {}, tehuiGroups = {};
      packs.forEach(function (p) {
        if (p.type === 'mp3' || p.type === 'mp3-gqbz') {
          if (!mp3Groups[p.bookLetter]) mp3Groups[p.bookLetter] = [];
          mp3Groups[p.bookLetter].push(p);
        } else if (p.type === 'pdf') {
          if (!pdfGroups[p.bookLetter]) pdfGroups[p.bookLetter] = [];
          pdfGroups[p.bookLetter].push(p);
        } else if (p.type === 'pdf-white') {
          if (!pdfGroups['white']) pdfGroups['white'] = [];
          pdfGroups['white'].push(p);
        } else if (p.type === 'xuanji') {
          if (!xuanjiGroups[p.bookLetter]) xuanjiGroups[p.bookLetter] = [];
          xuanjiGroups[p.bookLetter].push(p);
        } else if (p.type === 'tehui') {
          if (!tehuiGroups[p.bookLetter]) tehuiGroups[p.bookLetter] = [];
          tehuiGroups[p.bookLetter].push(p);
        } else if (p.type === 'combined') {
          var _key = p.pinyin || p.id;
          if (!combinedGroups[_key]) combinedGroups[_key] = [];
          combinedGroups[_key].push(p);
        }
      });
      if (pdfGroups['all'])   _renderPackRow(dlg, 'pdf-all',   pdfGroups['all']);
      if (pdfGroups['white']) _renderPackRow(dlg, 'pdf-white', pdfGroups['white']);
      bookLetters.forEach(function (letter) {
        if (mp3Groups[letter]) _renderPackRow(dlg, 'mp3-' + letter, mp3Groups[letter]);
      });
      Object.keys(xuanjiGroups).forEach(function (key) {
        _renderPackRow(dlg, 'xuanji-' + key, xuanjiGroups[key]);
      });
      Object.keys(tehuiGroups).forEach(function (key) {
        _renderPackRow(dlg, 'tehui-' + key, tehuiGroups[key]);
      });
      Object.keys(combinedGroups).forEach(function (key) {
        _renderPackRow(dlg, 'combined-' + key, combinedGroups[key]);
      });
    }).catch(function () {});
  }

  function showDialog() {
    if (!win.CX || !win.CX.openDialog) { console.warn('SongResources: CX.openDialog 不可用'); return; }

    var dlg = win.CX.openDialog({
      id: 'sgResourcesDlg',
      html: '<div class="cx-dialog" role="dialog" aria-modal="true" aria-labelledby="sgResDlgTitle" style="max-width:440px;padding:0 0 8px">' +
        '<div id="sgResDlgTitle" style="padding:14px 16px 0;font-size:16px;font-weight:600;color:var(--heading)">资源管理</div>' +
        '<div id="sgResDlgBody" style="padding:8px 16px;max-height:60vh;overflow-y:auto">' +
          '<div style="text-align:center;padding:20px;color:var(--text-muted)">加载中…</div>' +
        '</div>' +
        '<div style="padding:8px 16px;display:flex;gap:8px;border-top:1px solid var(--border)">' +
          '<button id="sgResDlgBackup" class="action-btn" style="flex:1">备份</button>' +
          '<button id="sgResDlgRestore" class="action-btn" style="flex:1">恢复</button>' +
          '<button id="sgResDlgClose" class="action-btn primary" style="flex:1">关闭</button>' +
        '</div>' +
      '</div>',
    });
    if (!dlg) return;
    _resourcesDlg = dlg;

    var _origClose = dlg.close;
    dlg.close = function () {
      _resourcesDlg = null;
      _origClose();
      if (_needsReload) {
        _needsReload = false;
        setTimeout(function () { location.reload(); }, 100);
      }
    };

    dlg.mask.querySelector('#sgResDlgClose').addEventListener('click', dlg.close);
    dlg.mask.querySelector('#sgResDlgBackup').addEventListener('click', _showBackupExportDlg);
    dlg.mask.querySelector('#sgResDlgRestore').addEventListener('click', _showBackupImportDlg);

    function _doLoad() {
      var body = dlg.mask.querySelector('#sgResDlgBody');
      if (!body) return;

      function _applyManifest(manifest) {
        var b = dlg.mask.querySelector('#sgResDlgBody');
        if (!b) return;
        var packs = manifest.packs || [];

        // 显示已选服务器（若已测速完毕）
        if (_r2SelectedLabel) {
          var titleEl = dlg.mask.querySelector('#sgResDlgTitle');
          if (titleEl) titleEl.title = '已选线路：' + _r2SelectedLabel;
        }
        var bookLetters = ['d','b','x','q','e','c'];
        var mp3Groups = {}, pdfGroups = {}, combinedGroups = {}, xuanjiGroups = {}, tehuiGroups = {}, gradGroups = {};
        packs.forEach(function (p) {
          if (p.type === 'mp3' || p.type === 'mp3-gqbz') {
            if (!mp3Groups[p.bookLetter]) mp3Groups[p.bookLetter] = [];
            mp3Groups[p.bookLetter].push(p);
          } else if (p.type === 'pdf') {
            if (!pdfGroups[p.bookLetter]) pdfGroups[p.bookLetter] = [];
            pdfGroups[p.bookLetter].push(p);
          } else if (p.type === 'pdf-white') {
            if (!pdfGroups['white']) pdfGroups['white'] = [];
            pdfGroups['white'].push(p);
          } else if (p.type === 'xuanji') {
            if (!xuanjiGroups[p.bookLetter]) xuanjiGroups[p.bookLetter] = [];
            xuanjiGroups[p.bookLetter].push(p);
          } else if (p.type === 'tehui') {
            if (!tehuiGroups[p.bookLetter]) tehuiGroups[p.bookLetter] = [];
            tehuiGroups[p.bookLetter].push(p);
          } else if (p.type === 'grad') {
            if (!gradGroups[p.bookLetter]) gradGroups[p.bookLetter] = [];
            gradGroups[p.bookLetter].push(p);
          } else if (p.type === 'combined') {
            var _ckey = p.pinyin || p.id;
            if (!combinedGroups[_ckey]) combinedGroups[_ckey] = [];
            combinedGroups[_ckey].push(p);
          }
        });

        var hasAny = false;
        var html = '';

        // ── 辅助：生成单行资源 ──
        function _row(rowKey, label, typeBadge, isLast) {
          hasAny = true;
          return '<div style="padding:10px 0' + (isLast ? '' : ';border-bottom:1px solid var(--border)') + '">' +
            '<div style="display:flex;align-items:center;gap:8px">' +
              '<span style="font-size:13px;font-weight:600;flex:1">' + label + '</span>' +
              '<span style="font-size:12px;color:var(--text-secondary);background:var(--surface-alt);padding:2px 7px;border-radius:10px">' + typeBadge + '</span>' +
            '</div>' +
            '<div style="display:flex;align-items:center;gap:8px;margin-top:4px">' +
              '<span id="sgResStatus-' + rowKey + '" style="flex:1;font-size:12px;color:var(--text-muted)">检查中…</span>' +
              '<span id="sgResActions-' + rowKey + '"></span>' +
            '</div>' +
          '</div>';
        }

        // ── 顺序：蓝版PDF → 白版PDF → MP3（各本）→ 唱诗人选辑 → 特会标语 → 毕业诗歌 → 综合包 ──
        if (pdfGroups['all'])   html += _row('pdf-all',   '📘 ' + BOOK_NAMES['all'],  'PDF');
        if (pdfGroups['white']) html += _row('pdf-white', '📄 ' + BOOK_NAMES['white'], 'PDF');
        bookLetters.forEach(function (letter) {
          if (mp3Groups[letter]) html += _row('mp3-' + letter, '🎵 ' + (BOOK_NAMES[letter] || letter), 'MP3');
        });
        Object.keys(xuanjiGroups).forEach(function (key) {
          var x0 = xuanjiGroups[key][0];
          html += _row('xuanji-' + key, '🎶 ' + (x0.book || BOOK_NAMES[key] || key), '选辑');
        });
        Object.keys(tehuiGroups).forEach(function (key) {
          var t0 = tehuiGroups[key][0];
          html += _row('tehui-' + key, '🎶 ' + (t0.book || BOOK_NAMES[key] || key), '标语');
        });
        Object.keys(gradGroups).forEach(function (key) {
          var g0 = gradGroups[key][0];
          html += _row('grad-' + key, '🎓 ' + (g0.book || BOOK_NAMES[key] || key), '毕业');
        });
        Object.keys(combinedGroups).forEach(function (key) {
          var p0 = combinedGroups[key][0];
          html += _row('combined-' + key, '📦 ' + (p0.book || key), '综合包');
        });

        if (!hasAny) {
          b.innerHTML = '<div style="text-align:center;padding:24px;color:var(--text-muted)">CDN 清单中暂无可用资源包</div>';
          return;
        }
        b.innerHTML = html;

        // 异步刷新每行状态
        if (pdfGroups['all'])   _renderPackRow(dlg, 'pdf-all',   pdfGroups['all']);
        if (pdfGroups['white']) _renderPackRow(dlg, 'pdf-white', pdfGroups['white']);
        bookLetters.forEach(function (letter) {
          if (mp3Groups[letter]) _renderPackRow(dlg, 'mp3-' + letter, mp3Groups[letter]);
        });
        Object.keys(xuanjiGroups).forEach(function (key) {
          _renderPackRow(dlg, 'xuanji-' + key, xuanjiGroups[key]);
        });
        Object.keys(tehuiGroups).forEach(function (key) {
          _renderPackRow(dlg, 'tehui-' + key, tehuiGroups[key]);
        });
        Object.keys(gradGroups).forEach(function (key) {
          _renderPackRow(dlg, 'grad-' + key, gradGroups[key]);
        });
        Object.keys(combinedGroups).forEach(function (key) {
          _renderPackRow(dlg, 'combined-' + key, combinedGroups[key]);
        });
      }

      // 若已有缓存，立即同步渲染，无加载闪烁
      var _rendered = false, _appliedJson = null;
      if (_manifestCache) {
        _rendered = true;
        try { _appliedJson = JSON.stringify(_manifestCache); } catch (e) {}
        _applyManifest(_manifestCache);
      } else {
        body.innerHTML = '<div style="text-align:center;padding:20px;color:var(--text-muted)">加载中…</div>';
      }

      // 打开资源管理时强制联网刷新清单（失败回退缓存），启动阶段不再探测 R2
      getManifest({ refresh: true }).then(function (manifest) {
        if (!dlg.mask || !dlg.mask.parentNode) return; // 弹框已关闭，放弃更新
        var snapshot = '';
        try { snapshot = JSON.stringify(manifest); } catch (e) {}
        if (!_rendered || snapshot !== _appliedJson) {
          _rendered = true;
          _appliedJson = snapshot;
          _applyManifest(manifest);
        }
      }).catch(function (err) {
        if (!dlg.mask || !dlg.mask.parentNode) return;
        if (_rendered) return; // 已有缓存内容，忽略网络错误
        console.error('[SongResources] showDialog 加载失败:', err);
        var b = dlg.mask.querySelector('#sgResDlgBody');
        if (!b) return;
        b.innerHTML =
          '<div style="padding:10px 0 6px;color:#e53e3e;font-size:13px">加载失败：' + err.message + '</div>' +
          '<div style="font-size:12px;color:var(--text-muted);margin-bottom:6px">所有服务器不可用，可手动输入地址重试：</div>' +
          '<div style="display:flex;gap:6px;align-items:center">' +
            '<input id="sgResCustomUrl" type="url" placeholder="https://pub-xxx.r2.dev"' +
              ' style="flex:1;padding:5px 8px;border:1px solid var(--border);border-radius:6px;' +
              'font-size:12px;background:var(--bg-card,var(--bg));color:var(--text);min-width:0;outline:none">' +
            '<button id="sgResCustomUrlBtn" class="action-btn primary" style="white-space:nowrap">连接</button>' +
          '</div>';
        b.querySelector('#sgResCustomUrlBtn').addEventListener('click', function () {
          var input = b.querySelector('#sgResCustomUrl');
          var url = (input.value || '').trim().replace(/\/$/, '');
          if (!url) { input.focus(); return; }
          _r2BestCache = url;
          _manifestCache = null;
          _doLoad();
        });
        b.querySelector('#sgResCustomUrl').addEventListener('keydown', function (e) {
          if (e.key === 'Enter') b.querySelector('#sgResCustomUrlBtn').click();
        });
      });
    }
    _doLoad();

    // 事件委托：下载 / 删除 / 暂停 / 继续
    dlg.mask.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-action]');
      if (!btn) return;
      var action = btn.getAttribute('data-action');
      var rowKey = btn.getAttribute('data-rowkey');
      if (!rowKey) return;
      if (action === 'download')        _startPackOp(rowKey, dlg, false);
      if (action === 'update')          _startPackOp(rowKey, dlg, false, true);
      if (action === 'delete')          _startPackOp(rowKey, dlg, true);
      if (action === 'pause-download')  _pauseDownload(rowKey);
      if (action === 'resume-download') _resumeDownload(rowKey, dlg);
      if (action === 'delete-ask') {
        var actEl2 = dlg.mask.querySelector('#sgResActions-' + rowKey);
        if (actEl2) {
          var _sc = 'width:auto;white-space:nowrap;min-height:44px;padding:4px 8px;font-size:12px';
          actEl2.innerHTML =
            '<div style="display:inline-flex;gap:4px">' +
            '<button class="action-btn danger" data-action="delete" data-rowkey="' + rowKey + '" style="' + _sc + '">确认删除</button>' +
            '<button class="action-btn" data-action="delete-cancel" data-rowkey="' + rowKey + '" style="' + _sc + '">取消</button>' +
            '</div>';
        }
      }
      if (action === 'delete-cancel') {
        getManifest().then(function (manifest) {
          var packs = _resolvePacksForRow(rowKey, manifest.packs || []);
          _renderPackRow(dlg, rowKey, packs);
        }).catch(function () {});
      }
    });
  }

  // rowKey 格式："mp3-d" | "pdf-all" | "pdf-white" | "combined-{pinyin}" | "xuanji-{letter}" | "tehui-{letter}" | "grad-{letter}"
  function _resolvePacksForRow(rowKey, allPacks) {
    var parts = rowKey.split('-');           // ['mp3','d'] | ['pdf','all'] | ['pdf','white'] | ['combined','xxx'] | ['xuanji','xuanji'] | ['tehui','tehui'] | ['grad','biye']
    var type   = parts[0];                  // 'mp3' | 'pdf' | 'combined' | 'xuanji' | 'tehui' | 'grad'
    var letter = parts.slice(1).join('-');  // 'd' | 'all' | 'white' | 'tehuibiaoyushige' | 'xuanji' | 'tehui' | 'biye'
    return allPacks.filter(function (p) {
      if (type === 'combined')  return p.type === 'combined'  && (p.pinyin || p.id) === letter;
      if (type === 'xuanji')    return p.type === 'xuanji'    && p.bookLetter === letter;
      if (type === 'tehui')     return p.type === 'tehui'     && p.bookLetter === letter;
      if (type === 'grad')      return p.type === 'grad'      && p.bookLetter === letter;
      if (type === 'mp3')       return (p.type === 'mp3' || p.type === 'mp3-gqbz') && p.bookLetter === letter;
      if (letter === 'white')   return p.type === 'pdf-white';
      if (letter === 'all')     return p.type === 'pdf'       && p.bookLetter === 'all';
      return p.type === 'pdf' && p.bookLetter === letter;
    });
  }

  /** 统一计算某包对应的已解压文件 key 前缀列表（deletePack / ObjectURL 回收 / 计数共用） */
  function _packFilePrefixes(pack) {
    var prefixes = [];
    if (pack.type === 'mp3') {
      prefixes.push('resource/MP3/' + pack.bookLetter + '/');
    } else if (pack.type === 'mp3-gqbz') {
      prefixes.push('resource/MP3/' + pack.bookLetter + '-gqbz/');
    } else if (pack.type === 'pdf-white') {
      prefixes.push('resource/white/');
    } else if (pack.type === 'xuanji') {
      prefixes.push('resource/唱诗人选辑/');
    } else if (pack.type === 'tehui') {
      prefixes.push('resource/特会标语诗歌/tehuibiaoyushige/');
      prefixes.push('resource/特会标语诗歌/tehuiwhite/');
      prefixes.push('resource/特会标语诗歌/t/');
      prefixes.push('resource/特会标语诗歌/res/');
    } else if (pack.type === 'grad') {
      prefixes.push('resource/毕业诗歌/grad_pdf/');
      prefixes.push('resource/毕业诗歌/gradwhite/');
      prefixes.push('resource/毕业诗歌/grad_mp3/');
      prefixes.push('resource/毕业诗歌/res/');
    } else if (pack.type === 'combined') {
      // combined 包同时包含 MP3 和 PDF（pinyin 路径）两类文件
      prefixes.push('resource/MP3/' + pack.bookLetter + '/');
      prefixes.push('resource/' + (pack.pinyin || pack.id) + '/');
    } else if (pack.bookLetter === 'all' || pack.type === 'pdf-all') {
      ['d', 'b', 'x', 'q', 'e', 'c'].forEach(function (letter) {
        prefixes.push('resource/' + (BOOK_NAMES[letter] || letter) + '/');
      });
    } else {
      prefixes.push('resource/' + (pack.book || BOOK_NAMES[pack.bookLetter] || pack.bookLetter) + '/');
    }
    return prefixes;
  }

  /** 删除/更新包后：按文件前缀回收已解压文件的 ObjectURL */
  function _revokePackObjectUrls(packs) {
    packs.forEach(function (p) {
      var prefixes = _packFilePrefixes(p);
      Object.keys(_objectUrls).forEach(function (k) {
        if (prefixes.some(function (pfx) { return k.startsWith(pfx); })) {
          URL.revokeObjectURL(_objectUrls[k]); delete _objectUrls[k];
        }
      });
    });
  }

  function _startPackOp(rowKey, dlg, isDelete, isUpdate) {
    getManifest().then(function (manifest) {
      var packs     = _resolvePacksForRow(rowKey, manifest.packs || []);
      var actionsEl = dlg.mask.querySelector('#sgResActions-' + rowKey);
      if (!packs.length || !actionsEl) return;

      if (isDelete) {
        if (actionsEl) actionsEl.innerHTML = '<span style="font-size:12px;color:var(--text-muted)">删除中…</span>';
        // 若该行有活跃下载，先中止并移除任务，避免下载回调继续写文件、删除后又被写回
        var active = _activeDownloads[rowKey];
        if (active) {
          if (active.abortController) active.abortController.abort();
          delete _activeDownloads[rowKey];
          _updateFloatingIndicator();
        }
        Promise.all(packs.map(function (p) { return deletePack(p.id); })).then(function () {
          _revokePackObjectUrls(packs);
          // 文件已删除：标记重载，关闭弹框后刷新，避免内存中已解析的 PDF 文档 /
          // 正在播放的 blob 音频继续可用，与下载、恢复完成后的行为保持一致
          _needsReload = true;
          _renderPackRow(dlg, rowKey, packs);
        }).catch(function (err) {
          console.error('[SongResources] 删除失败:', err);
          if (actionsEl) actionsEl.innerHTML = '<span style="color:#e53e3e;font-size:12px">删除失败</span>';
        });
        return;
      }

      // 更新：先中止活跃下载并删除旧包（deletePack 会连带清理断点 checkpoint，
      // 避免新 zip 复用旧断点数据），清完后再走正常下载流程
      if (isUpdate) {
        var activeU = _activeDownloads[rowKey];
        if (activeU) {
          if (activeU.abortController) activeU.abortController.abort();
          delete _activeDownloads[rowKey];
          _updateFloatingIndicator();
        }
        if (actionsEl) actionsEl.innerHTML = '<span style="font-size:12px;color:var(--text-muted)">准备更新…</span>';
        Promise.all(packs.map(function (p) { return deletePack(p.id); })).then(function () {
          _revokePackObjectUrls(packs);
          _startPackOp(rowKey, dlg, false, false);
        }).catch(function (err) {
          console.error('[SongResources] 更新前清理旧包失败:', err);
          if (actionsEl) actionsEl.innerHTML = '<span style="color:#e53e3e;font-size:12px">更新失败</span>';
        });
        return;
      }

      // 若该行已有后台下载任务，直接把 UI 挂上去即可
      if (_activeDownloads[rowKey]) {
        _attachDownloadUI(rowKey, dlg);
        return;
      }

      // 新建下载任务
      var ac = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      _activeDownloads[rowKey] = {
        progress: 0, speedKBs: 0, packIdx: 0, packCount: 0, stage: 'download',
        paused: false, abortController: ac, onUpdate: null,
      };

      // 预读 checkpoint：若有已完成部分，初始进度从断点处开始，避免 UI 闪 0%
      Promise.all(packs.map(function (p) { return idbLoadPartial(p.id); })).then(function (partials) {
        var initPct = 0;
        partials.forEach(function (partial) {
          if (partial && partial.cdEntries && partial.cdEntries.length > 0 && partial.extractedFiles) {
            var pct = Math.round(partial.extractedFiles.length / partial.cdEntries.length * 100);
            initPct = Math.max(initPct, pct);
          }
        });
        var st = _activeDownloads[rowKey];
        if (st && initPct > 0) {
          st.progress = initPct;
          if (st.onUpdate) st.onUpdate(initPct, 0, 0, 0);
          _updateFloatingIndicator();
        }
      }).catch(function () {});

      _attachDownloadUI(rowKey, dlg);

      Promise.all(packs.map(function (p) {
        // 完整性判定：无记录或文件不全（部分丢失）的包都需要（重）下载
        return _packNeedsDownload(p).then(function (need) {
          return need ? _packExistingKeys(p).then(function (keys) { return { pack: p, existingKeys: keys }; }) : null;
        });
      })).then(function (arr) {
        var needPacks = arr.filter(Boolean);
        var state = _activeDownloads[rowKey];
        if (!state) return;
        state.packCount = needPacks.length;
        if (state.onUpdate) state.onUpdate(state.progress || 0, 0, 0, needPacks.length);

        var idx = 0;
        function next() {
          if (idx >= needPacks.length) {
            _needsReload = true; // 标记资源已变更
            delete _activeDownloads[rowKey];
            _updateFloatingIndicator();
            if (_resourcesDlg) _renderPackRow(_resourcesDlg, rowKey, packs);
            // combined 包：异步生成歌词 JSON
            packs.forEach(function (p) {
              if (p.type === 'combined') _generateAndStoreSongsJson(p);
            });
            return;
          }
          var need = needPacks[idx++];
          var pack = need.pack;
          var st = _activeDownloads[rowKey];
          if (!st) return;
          // 若已被标记为暂停，不继续下一包
          if (st.paused) return;
          st.packIdx = idx;
          // 每包重建 AbortController
          var packAc = (typeof AbortController !== 'undefined') ? new AbortController() : null;
          st.abortController = packAc;
          var baseRatio = (idx - 1) / needPacks.length;
          return _downloadPackWithRetry(pack, function (ratio, speedKBs, stage) {
            var s = _activeDownloads[rowKey];
            if (!s) return;
            s.progress  = Math.round((baseRatio + ratio / needPacks.length) * 100);
            s.speedKBs  = speedKBs || 0;
            s.stage     = stage || 'download';
            if (s.onUpdate) s.onUpdate(s.progress, s.speedKBs, s.packIdx, s.packCount, null, s.stage);
            _updateFloatingIndicator();
          }, packAc ? packAc.signal : null, need.existingKeys)
          .then(next)
          .catch(function (err) {
            var s = _activeDownloads[rowKey];
            if (!s) return;
            // 用户主动暂停：s.paused 已在 _pauseDownload 中同步设为 true
            if (s.paused) return;
            // 网络错误 → 转为暂停，保留 checkpoint 供下次续传
            console.warn('[SongResources] 下载中断，转为暂停:', err.message || err);
            s.paused = true;
            if (s.onUpdate) s.onUpdate(s.progress, 0, s.packIdx, s.packCount, null, 'paused');
            var stEl = _resourcesDlg && _resourcesDlg.mask.querySelector('#sgResStatus-' + rowKey);
            if (stEl) { stEl.textContent = '⚠️ 网络中断（已暂停 ' + s.progress + '%）'; stEl.style.color = '#e67e22'; }
            _updateFloatingIndicator();
          });
        }
        return next();
      }).catch(function (err) {
        console.error('[SongResources] _startPackOp 失败:', err);
        delete _activeDownloads[rowKey];
        _updateFloatingIndicator();
        if (_resourcesDlg) {
          var el = _resourcesDlg.mask.querySelector('#sgResActions-' + rowKey);
          if (el) el.innerHTML = '<span style="color:#e53e3e;font-size:12px">失败: ' + err.message + '</span>';
        }
      });
    });
  }

  /** 暂停某行的下载 */
  function _pauseDownload(rowKey) {
    var st = _activeDownloads[rowKey];
    if (!st || st.paused) return;
    st.paused = true; // 立即标记，不等异步 catch
    if (st.onUpdate) st.onUpdate(st.progress, 0, st.packIdx, st.packCount, null, 'paused');
    _updateFloatingIndicator();
    if (st.abortController) st.abortController.abort();
  }

  /** 继续某行已暂停的下载（从断点 IDB 恢复） */
  function _resumeDownload(rowKey, dlg) {
    var st = _activeDownloads[rowKey];
    if (!st || !st.paused) return;
    st.paused = false;
    // 重建 AbortController
    var ac = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    st.abortController = ac;
    _attachDownloadUI(rowKey, dlg);

    // 找到还未安装或文件不全的包（从当前 packIdx 开始）
    getManifest().then(function (manifest) {
      var packs = _resolvePacksForRow(rowKey, manifest.packs || []);
      return Promise.all(packs.map(function (p) {
        return _packNeedsDownload(p).then(function (need) {
          return need ? _packExistingKeys(p).then(function (keys) { return { pack: p, existingKeys: keys }; }) : null;
        });
      }));
    }).then(function (arr) {
      var needPacks = arr.filter(Boolean);
      var st2 = _activeDownloads[rowKey];
      if (!st2) return;
      st2.packCount = needPacks.length;

      var idx = 0;
      function next() {
        if (idx >= needPacks.length) {
          _needsReload = true; // 续传完成，关闭弹框时刷新页面
          delete _activeDownloads[rowKey];
          _updateFloatingIndicator();
          // 刷新所有已注册的弹框行
          if (_resourcesDlg) {
            getManifest().then(function (manifest) {
              var packs2 = _resolvePacksForRow(rowKey, manifest.packs || []);
              _renderPackRow(_resourcesDlg, rowKey, packs2);
              // combined 包：异步生成歌词 JSON
              packs2.forEach(function (p) {
                if (p.type === 'combined') _generateAndStoreSongsJson(p);
              });
            });
          }
          return;
        }
        var need = needPacks[idx++];
        var pack = need.pack;
        var s = _activeDownloads[rowKey];
        if (!s || s.paused) return;
        s.packIdx = idx;
        var packAc = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        s.abortController = packAc;
        var baseRatio = (idx - 1) / needPacks.length;
        return _downloadPackWithRetry(pack, function (ratio, speedKBs, stage) {
          var ss = _activeDownloads[rowKey];
          if (!ss) return;
          ss.progress  = Math.round((baseRatio + ratio / needPacks.length) * 100);
          ss.speedKBs  = speedKBs || 0;
          ss.stage     = stage || 'download';
          if (ss.onUpdate) ss.onUpdate(ss.progress, ss.speedKBs, ss.packIdx, ss.packCount, null, ss.stage);
          _updateFloatingIndicator();
        }, packAc ? packAc.signal : null, need.existingKeys)
        .then(next)
        .catch(function (err) {
          var ss = _activeDownloads[rowKey];
          if (!ss) return;
          // 用户主动暂停：ss.paused 已在 _pauseDownload 中同步设置
          if (ss.paused) return;
          // 网络错误 → 转为暂停，保留 checkpoint
          console.warn('[SongResources] 继续下载中断，转为暂停:', err.message || err);
          ss.paused = true;
          if (ss.onUpdate) ss.onUpdate(ss.progress, 0, ss.packIdx, ss.packCount, null, 'paused');
          var stEl2 = _resourcesDlg && _resourcesDlg.mask.querySelector('#sgResStatus-' + rowKey);
          if (stEl2) { stEl2.textContent = '⚠️ 网络中断（已暂停 ' + ss.progress + '%）'; stEl2.style.color = '#e67e22'; }
          _updateFloatingIndicator();
        });
      }
      return next();
    }).catch(function (err) {
      console.error('[SongResources] _resumeDownload 失败:', err);
      delete _activeDownloads[rowKey];
      _updateFloatingIndicator();
    });
  }

  /** 将进度条 UI 挂接到当前弹框中的某一行 */
  function _attachDownloadUI(rowKey, dlg) {
    var state = _activeDownloads[rowKey];
    if (!state || !dlg) return;
    var actionsEl = dlg.mask.querySelector('#sgResActions-' + rowKey);
    if (!actionsEl) return;

    var isPaused = state.paused;
    var pauseBtnHtml = '<button class="action-btn" data-action="' +
      (isPaused ? 'resume-download' : 'pause-download') +
      '" data-rowkey="' + rowKey + '" style="width:auto;white-space:nowrap;min-height:44px;padding:4px 8px;font-size:12px;margin-left:4px">' +
      (isPaused ? '▶' : '⏸') + '</button>';
    // 下载中 / 暂停状态下也提供删除入口（需二次确认）
    var delBtnHtml = '<button class="action-btn danger" data-action="delete-ask" data-rowkey="' + rowKey +
      '" style="width:auto;white-space:nowrap;min-height:44px;padding:4px 8px;font-size:12px;margin-left:4px">删除</button>';
    actionsEl.innerHTML =
      '<progress id="sgResProg-' + rowKey + '" max="100" value="' + state.progress +
      '" style="width:70px;vertical-align:middle"></progress>' + pauseBtnHtml + delBtnHtml;

    state.onUpdate = function (progress, speedKBs, packIdx, packCount, errMsg, stage) {
      var progEl = dlg.mask.querySelector('#sgResProg-' + rowKey);
      if (!progEl) { state.onUpdate = null; return; } // 弹框已关闭

      if (errMsg) {
        var aEl = dlg.mask.querySelector('#sgResActions-' + rowKey);
        if (aEl) aEl.innerHTML =
          '<span style="color:#e53e3e;font-size:12px">失败: ' + errMsg + '</span>' +
          '<button class="action-btn" data-action="download" data-rowkey="' + rowKey +
          '" style="margin-left:6px">重试</button>';
        return;
      }

      // 暂停状态：切换按钮为继续
      if (stage === 'paused') {
        progEl.value = progress;
        var pauseBtn = dlg.mask.querySelector('[data-action="pause-download"][data-rowkey="' + rowKey + '"]');
        if (pauseBtn) { pauseBtn.setAttribute('data-action', 'resume-download'); pauseBtn.textContent = '▶'; }
        var stEl2 = dlg.mask.querySelector('#sgResStatus-' + rowKey);
        if (stEl2) { stEl2.textContent = '已暂停 ' + progress + '%'; stEl2.style.color = 'var(--text-muted)'; }
        return;
      }

      // 重试通知
      var retryMatch = (stage || '').match(/^retry:(\d+):(\d+)$/);
      if (retryMatch) {
        var stEl3 = dlg.mask.querySelector('#sgResStatus-' + rowKey);
        if (stEl3) { stEl3.textContent = '下载中 (重试 ' + retryMatch[1] + '/' + retryMatch[2] + ') ' + progress + '%'; stEl3.style.color = 'var(--text-muted)'; }
        return;
      }

      // 正常下载中：确保暂停按钮存在且图标为 ⏸
      var resumeBtn = dlg.mask.querySelector('[data-action="resume-download"][data-rowkey="' + rowKey + '"]');
      if (resumeBtn) { resumeBtn.setAttribute('data-action', 'pause-download'); resumeBtn.textContent = '⏸'; }

      progEl.value = progress;
      var stEl = dlg.mask.querySelector('#sgResStatus-' + rowKey);
      if (stEl) {
        var stageMap = { unzip: '解压中', extract: '解压文件', write: '写入缓存', done: '完成' };
        var stageLabel = stageMap[stage] || '下载中';
        var spTxt = (!stage || stage === 'download') && speedKBs > 0
          ? (speedKBs >= 1024 ? (speedKBs / 1024).toFixed(1) + ' MB/s' : speedKBs + ' KB/s')
          : '';
        var pkTxt = (packCount > 1 && packIdx > 0) ? '(' + packIdx + '/' + packCount + ') ' : '';
        stEl.textContent = stageLabel + ' ' + pkTxt + progress + '%' + (spTxt ? ' · ' + spTxt : '');
        stEl.style.color = 'var(--brand)';
      }
    };
    // 触发一次立即刷新
    state.onUpdate(state.progress, state.speedKBs, state.packIdx, state.packCount, null, state.paused ? 'paused' : state.stage);
  }

  /** 更新右下角后台下载悬浮指示器 */
  function _updateFloatingIndicator() {
    var keys = Object.keys(_activeDownloads);
    var indicator = document.getElementById('sgDlIndicator');
    if (keys.length === 0) {
      if (indicator) indicator.parentNode && indicator.parentNode.removeChild(indicator);
      return;
    }
    // 计算活跃下载的平均进度
    var total = 0;
    var paused = true;
    keys.forEach(function (k) {
      total += _activeDownloads[k].progress || 0;
      if (!_activeDownloads[k].paused) paused = false;
    });
    var avg = Math.round(total / keys.length);
    var label = paused ? ('⏸ ' + avg + '%') : ('↓ ' + avg + '%');
    if (!indicator) {
      indicator = document.createElement('div');
      indicator.id = 'sgDlIndicator';
      indicator.style.cssText = [
        'position:fixed', 'right:12px', 'bottom:64px', 'z-index:9000',
        'background:var(--brand,#4a90e2)', 'color:#fff',
        'font-size:11px', 'font-weight:600', 'line-height:1',
        'padding:5px 9px', 'border-radius:12px',
        'box-shadow:0 2px 8px rgba(0,0,0,0.2)',
        'cursor:pointer', 'user-select:none',
      ].join(';');
      indicator.addEventListener('click', function () {
        if (win.SongResources && win.SongResources.showDialog) win.SongResources.showDialog();
      });
      document.body.appendChild(indicator);
    }
    indicator.textContent = label;
    indicator.style.background = paused ? 'var(--text-secondary,#888)' : 'var(--brand,#4a90e2)';
  }

  // ── 备份导出 ──────────────────────────────────────────────────────────────

  /**
   * Capacitor 专用：流式打包 + 逐文件立即写盘，彻底避免 Blob 堆积。
   * 背压机制：每个文件 entry.push() 后，等 appendFile 完成再处理下一文件。
   * 内存峰值 ≈ 1 个文件大小（而非 ZIP 总大小）。
   */
  function _streamExportCapacitor(filename, selectedIds, filePrefixes, onProg, onDone, onErr, token) {
    var Filesystem = win.Capacitor.Plugins.Filesystem;
    var Share = win.Capacitor && win.Capacitor.Plugins && win.Capacitor.Plugins.Share;
    // 先写到 EXTERNAL（App 私有外部目录，始终可写，无需额外权限）
    // 写完后通过系统分享面板让用户选择保存位置
    var dirs = [
      { directory: 'EXTERNAL_STORAGE', path: 'Download/' + filename, label: '公共下载文件夹' },
      { directory: 'EXTERNAL', path: 'Download/' + filename, label: 'App 外部存储' },
    ];
    var chosenDir = null;
    var savedUri = null;  // writeFile 返回的完整 file:// URI
    // base64 需 3 字节对齐；跨调用保留 0-2 个余字节
    var remainder = new Uint8Array(0);
    var isFirstWrite = true;
    // 预期落盘总字节数：写完后与 Filesystem.stat 的磁盘大小比对，任何静默截断
    //（过桥消息被内核截断/丢弃、appendFile 半途失败未抛错）都会在收口变成明确报错
    var _bytesQueued = 0;
    // onChunk 同步收集当前文件的输出块
    var pendingChunks = [];
    // 跨文件攒批：不足阈值不落盘，继续攒到下一文件再一并写入，
    // 大幅减少桥接往返次数（歌谱 JSON 等小文件首当其冲受益）。
    // final 时必须强制刷全，保证中央目录完整落盘。
    var BATCH_THRESHOLD = 3 * 1024 * 1024;

    function _cancelled() { return !!(token && token.cancelled); }

    function _encodeAndWrite(bytes, isFinal) {
      if (_cancelled()) return Promise.reject(new Error('已取消备份'));
      var combined;
      if (remainder.length > 0) {
        combined = new Uint8Array(remainder.length + bytes.length);
        combined.set(remainder);
        combined.set(bytes, remainder.length);
      } else {
        combined = bytes;
      }
      var encLen = isFinal ? combined.length : Math.floor(combined.length / 3) * 3;
      if (encLen === 0) {
        if (combined.length > 0) remainder = combined.slice();
        return Promise.resolve();
      }
      remainder = encLen < combined.length ? combined.subarray(encLen).slice() : new Uint8Array(0);

      // 分块写入：每次最多 384KB raw（≈512KB base64）过桥。
      // ⚠️ 勿随意调大：v0.5.22 曾升至 1MB raw（≈1.4MB base64），真机（尤其华为 ArkWeb
      // 等非标准 WebView 内核）上单条过桥大消息被截断/损坏，导出的备份 ZIP 落盘即坏，
      // 文件管理器/电脑打开条目名乱码、导入解压失败；384KB/512KB base64 是自 5 月起
      // 全量 7GB 备份真机验证过的安全值。小文件的往返次数已由 3MB 跨文件攒批吸收
      // （每次 flush 合并后仍按此值分块过桥），无需再靠加大单块体积省往返。
      var MAX_BRIDGE = 384 * 1024;
      function _writeAt(offset) {
        if (_cancelled()) return Promise.reject(new Error('已取消备份'));
        if (offset >= encLen) return Promise.resolve();
        var end = offset + MAX_BRIDGE;
        if (end < encLen) end = Math.floor(end / 3) * 3; // 对齐 3 字节
        else end = encLen;
        var b64 = _ab2b64(combined.subarray(offset, end));
        _bytesQueued += end - offset; // 计入预期落盘字节数（过桥 raw 字节）
        var p;
        if (isFirstWrite && offset === 0) {
          isFirstWrite = false;
          p = _tryDirs(0, b64); // writeFile 创建文件并写入首块
        } else {
          p = Filesystem.appendFile({ path: chosenDir.path, data: b64, directory: chosenDir.directory });
        }
        return p.then(function () { return _writeAt(end); });
      }
      return _writeAt(0);
    }

    function _tryDirs(idx, b64) {
      if (idx >= dirs.length) return Promise.reject(new Error('无法写入外部存储'));
      var d = dirs[idx];
      return Filesystem.writeFile({ path: d.path, data: b64, directory: d.directory, recursive: true })
        .then(function (res) { chosenDir = d; savedUri = (res && res.uri) || null; })
        .catch(function () { return _tryDirs(idx + 1, b64); });
    }

    // 每文件结束后由 _buildExportZip 通过 onChunkAsync 触发：
    // 不足阈值时数据留在 pendingChunks 跨文件攒批，达到阈值或 final 才合并写盘
    function _flushPending(isFinal) {
      if (_cancelled()) return Promise.reject(new Error('已取消备份'));
      var buffered = pendingChunks.reduce(function (s, c) { return s + c.length; }, 0);
      if (!isFinal && buffered < BATCH_THRESHOLD) {
        return Promise.resolve(); // 数据攒住，跨文件继续累积
      }
      var chunks = pendingChunks.splice(0);
      if (chunks.length === 0) return Promise.resolve();
      var totalLen = chunks.reduce(function (s, c) { return s + c.length; }, 0);
      var buf = new Uint8Array(totalLen);
      var off = 0;
      chunks.forEach(function (c) { buf.set(c, off); off += c.length; });
      chunks = null;
      return _encodeAndWrite(buf, false);
    }

_buildExportZip(
      function (chunk) { if (!_cancelled()) pendingChunks.push(chunk.slice()); },
      onProg, selectedIds, filePrefixes,
      /* onChunkAsync */ function () { return _flushPending(false); },
      token
    ).then(function () {
      if (_cancelled()) throw new Error('已取消备份');
      // final：先强制刷全 pendingChunks（中央目录已在其中），刷全调用按
      // 非 final 语义编码（3 字节对齐），可能再留下 0-2 字节余量；
      // 最后一次 isFinal 写入把余量补齐落盘，保证中央目录完整。
      return _flushPending(true).then(function () {
        return _encodeAndWrite(new Uint8Array(0), true);
      });
    }).then(function () {
      if (_cancelled()) throw new Error('已取消备份');
      if (!chosenDir) { onErr(new Error('无法写入外部存储')); return; }
      // 落盘完整性校验：磁盘字节数必须与过桥写入字节数完全一致。不一致说明过桥链路
      // 静默截断/丢弃了数据（部分 WebView 内核对超长过桥消息的行为），落盘的 ZIP 已
      // 损坏——尾部条目缺失会让恢复时中文路径包乱码/资料错误（它们按 IDB 键序排在
      // ZIP 尾部）。宁可此刻明确失败，不留一份「导出成功」的坏备份
      var _verifyP = Filesystem.stat
        ? Filesystem.stat({ path: chosenDir.path, directory: chosenDir.directory }).catch(function () { return null; })
        : Promise.resolve(null);
      return _verifyP.then(function (st) {
        if (st && typeof st.size === 'number' && st.size !== _bytesQueued) {
          throw new Error('备份写入不完整（磁盘 ' + st.size + ' 字节 / 预期 ' + _bytesQueued + ' 字节），备份文件已损坏；请重新备份');
        }
        if (!st) console.warn('[SongResources] 导出完成后无法读取文件大小，跳过落盘校验');
        var displayPath = savedUri
          ? decodeURIComponent(savedUri.replace(/^file:\/\//, ''))
          : chosenDir.path;

        // 记录备份信息，供恢复时直接读取（绕过文件选择器路径限制）
        var backupInfo = { path: chosenDir.path, directory: chosenDir.directory, uri: savedUri, filename: filename, ts: Date.now() };
        try { localStorage.setItem('cx_last_backup_info', JSON.stringify(backupInfo)); } catch(e) {}

        var isPrivatePath = displayPath.indexOf('/Android/data/') !== -1;
        var shareHint = isPrivatePath
          ? '<br><small style="color:#e67e22">⚠️ 文件在 App 私有目录，恢复时请点"直接恢复"；或通过分享移到下载文件夹后再用文件选择恢复</small>'
          : '<br><small style="color:#888">可通过下方分享按钮发送到微信/QQ等位置，或在"下载"文件夹选取恢复</small>';

        var successMsg = '✅ 已保存到' + chosenDir.label +
          '<br><small style="word-break:break-all;user-select:all;font-size:11px">' + displayPath + '</small>' +
          shareHint;
        if (Share && savedUri) {
          onDone(successMsg, { type: 'native', uri: savedUri, filename: filename });
        } else {
          onDone(successMsg);
        }
      });
    }).catch(function (err) {
      if (_cancelled()) {
        // 取消：删除已落盘的部分备份文件，避免留下一截打不开的 ZIP
        var _cleanup = Promise.resolve();
        if (chosenDir) {
          try {
            _cleanup = Filesystem.deleteFile({ path: chosenDir.path, directory: chosenDir.directory })
              .catch(function () { /* 文件可能尚未创建，忽略 */ });
          } catch (e) {}
        }
        _cleanup.then(function () { onErr(new Error('已取消备份')); });
        return;
      }
      onErr(err);
    });
  }

  // ── Web/OPFS 流式导出（iOS PWA / 不支持文件选择器的浏览器）────────────────
  //
  // 背景：iOS Safari 与添加到主屏幕的独立 PWA 均无 showSaveFilePicker，
  // 旧路径只能走 exportBackup() 把整个 ZIP 在内存里累积成 Blob——全量备份
  // 可达数 GB，WKWebView 进程内存预算远不够，会被 Jetsam 直接杀掉（页面
  // 重载、备份静默丢失）。本路径对齐 Android _streamExportCapacitor 的架构：
  // OPFS（Origin Private File System，Safari 16.4+ / 2023-03 起广泛可用）
  // 流式写盘，内存峰值 ≈ 1 个文件大小；完成后拿到磁盘引用（File），
  // 由用户手势点「分享文件」→ 系统分享面板「存储到文件」导出——全程零
  // GB 级内存驻留。
  //
  // 兼容链：OPFS 不可用（<16.4 或非安全上下文）→ onFallback 回落内存 Blob
  //（现状行为，无回归）；准备期失败同样回落；写入期失败（含 QuotaExceeded，
  // IDB 资源与 OPFS 备份同属一个 origin 配额，GB 级副本可能触发）→ 明确报错
  // + 分包指引，不回落。
  //
  // 注意：OPFS 对用户不可见（沙盒内）；副本是临时中转，分享完成后由
  // _cleanupOpfsBackup 清理（见下），进度弹框 onClose 兜底。
  function _streamExportOpfs(filename, selectedIds, filePrefixes, onProg, onDone, onErr, token, onFallback) {
    var root = null, handle = null, writer = null;
    var _bytesQueued = 0;     // 预期写入字节，完成后与 file.size 比对（同 Capacitor stat 校验）
    var _started = false;     // 是否已进入写入阶段（准备期 vs 写入期失败分流依据）
    // 跨文件攒批：不足阈值不落盘，继续攒到下一文件再一并写入，减少小块 IO
    //（对齐 _streamExportCapacitor 的 BATCH_THRESHOLD）；final 时强制刷全
    var pendingChunks = [];
    var BATCH_THRESHOLD = 3 * 1024 * 1024;

    function _cancelled() { return !!(token && token.cancelled); }

    // 背压：合并攒批后写入 FileSystemWritableFileStream。
    // OPFS 的 createWritable 写 swap 文件、close 时原子替换，无需手动 truncate
    function _flushPending() {
      if (_cancelled()) return Promise.reject(new Error('已取消备份'));
      var chunks = pendingChunks.splice(0);
      if (chunks.length === 0) return Promise.resolve();
      var totalLen = chunks.reduce(function (s, c) { return s + c.length; }, 0);
      var buf = new Uint8Array(totalLen);
      var off = 0;
      chunks.forEach(function (c) { buf.set(c, off); off += c.length; });
      _bytesQueued += totalLen;
      return writer.write(buf);
    }

    function _shouldFlush() {
      var buffered = pendingChunks.reduce(function (s, c) { return s + c.length; }, 0);
      return buffered >= BATCH_THRESHOLD;
    }

    var _opfsP = null;
    try {
      if (!(navigator.storage && navigator.storage.getDirectory)) throw new Error('OPFS 不可用');
      _opfsP = navigator.storage.getDirectory();
    } catch (e) {
      _opfsP = Promise.reject(e);
    }

    _opfsP.then(function (r) {
      root = r;
      // 备份中转目录独立于根，避免与未来可能的 OPFS 用途互相干扰
      return root.getDirectoryHandle('sg-backup', { create: true });
    }).then(function (dir) {
      return dir.getFileHandle(filename, { create: true });
    }).then(function (h) {
      handle = h;
      return handle.createWritable();
    }).then(function (w) {
      writer = w;
      _started = true; // 进入写入期：此后失败不再回落（避免半写状态污染重试）
      return _buildExportZip(
        function (chunk) { if (!_cancelled()) pendingChunks.push(chunk.slice()); },
        onProg, selectedIds, filePrefixes,
        /* onChunkAsync */ function () {
          if (_shouldFlush()) return _flushPending();
          return Promise.resolve(); // 攒批未达阈值：跨文件继续累积
        },
        token
      );
    }).then(function () {
      if (_cancelled()) throw new Error('已取消备份');
      if (onProg) onProg(0.98, 'write'); // 收尾写盘：GB 级 close 原子提交耗时，给出进度避免误判卡死
      return _flushPending().then(function () { return writer.close(); });
    }).then(function () {
      if (_cancelled()) throw new Error('已取消备份');
      if (onProg) onProg(0.99, 'verify'); // 落盘完整性校验阶段
      // 落盘完整性校验：磁盘字节数必须与写入字节数完全一致（对齐
      // _streamExportCapacitor 的 stat 校验语义；Web Blob 路径无过桥中间
      // 环节故不需要，OPFS 写盘属于落盘介质，需要校验）
      return handle.getFile();
    }).then(function (file) {
      if (_cancelled()) throw new Error('已取消备份');
      if (file.size !== _bytesQueued) {
        throw new Error('备份写入不完整（磁盘 ' + file.size + ' 字节 / 预期 ' + _bytesQueued + ' 字节），备份文件已损坏；请重新备份');
      }
      // File 是磁盘文件引用，不会在内存里展开；交由用户手势分享导出。
      // _pendingShareOpts 持有 { type:'web', file }，分享按钮直接用 File。
      onDone('✅ 备份已就绪' +
        '<br><small style="color:#e67e22">请点「分享文件」，在系统面板选「存储到文件」/「保存到"文件"」完成导出</small>',
        { type: 'web', file: file, filename: filename });
    }).catch(function (err) {
      // 统一失败清理：abort 丢 swap 文件之外，还必须删掉 getFileHandle({create:true})
      // 已创建的 0 字节文件条目（实测残留：取消后 sg-backup 目录留一个空 .zip）。
      // 各失败分支都调用，删除失败静默（下次同名备份覆盖重建）
      var _cleanupFail = function () {
        try { _cleanupOpfsBackup(filename); } catch (e) {}
      };
      if (_cancelled()) {
        // 取消：依规范 abort 丢弃 swap 文件（原文件不被替换），再删残留条目
        var _ab = Promise.resolve();
        try { if (writer && writer.abort) _ab = writer.abort(); } catch (e) {}
        _ab.catch(function () {}).then(function () {
          _cleanupFail();
          onErr(new Error('已取消备份'));
        });
        return;
      }
      if (!_started) {
        // 准备期失败（OPFS 不支持/被拒/句柄不可建）：清理残留后回落内存 Blob 路径
        if (writer) { try { writer.abort(); } catch (e) {} }
        _cleanupFail();
        if (onFallback) { onFallback(); return; }
        onErr(err);
        return;
      }
      // 写入期失败：QuotaExceeded 单独识别（IDB 资源与 OPFS 备份同配额，
      // GB 级备份可能触发），给出分包指引；其余按原错误报出，均不回落
      var msg = (err && err.name === 'QuotaExceededError')
        ? '存储空间不足：请在备份选择中分批勾选资源包（分次备份）'
        : ((err && err.message) || 'OPFS 写入失败');
      var _ab2 = Promise.resolve();
      try { if (writer && writer.abort) _ab2 = writer.abort(); } catch (e) {}
      _ab2.catch(function () {}).then(function () {
        _cleanupFail();
        onErr(new Error(msg));
      });
    });
  }

  // OPFS 备份副本清理：分享完成（分享按钮已把文件交给系统）或进度弹框关闭时的
  // 兜底。失败静默（下次同名备份 createWritable 覆盖重建，长期残留上限 = 一次）
  function _cleanupOpfsBackup(filename) {
    try {
      if (!(navigator.storage && navigator.storage.getDirectory)) return;
      navigator.storage.getDirectory().then(function (root) {
        return root.getDirectoryHandle('sg-backup').then(function (dir) {
          return dir.removeEntry(filename).catch(function () {});
        }).catch(function () {});
      }).catch(function () {});
    } catch (e) {}
  }

  // ── 标准 ZIP 写入器（STORE 不压缩）────────────────────────────────────────
  //
  // 为什么不再用 fflate.Zip + ZipPassThrough：它写出的条目是「数据描述符」格式——
  // 本地头里 csize/usize 留 0 并置 bit3，真实大小放在条目数据之后的描述符里。
  // 这类 ZIP 的流式解析器（含 fflate.Unzip、archiver 产出的线上资源包同理）只能
  // 扫描流内的 ZIP 签名来判定条目边界：条目数据里一旦出现 PK\x03\x04，解析立刻
  // 错位，其后所有条目损坏（实测「唱诗人选辑/…/06 约翰一书五章二十至二十一节.mp3」
  // 第 2,985,804 字节正好是这 4 个字节，导致 1.05GB 备份导入固定在中途失败）。
  // 本写入器把真实 crc/大小直接写进本地头、不置 bit3，任何读取实现（含第三方
  // 解压工具）都能确定性切分，与条目内容无关。顺带补上 ZIP64（>4GB 偏移 /
  // >65535 条目），fflate 写端不产出 ZIP64，超大备份此前的偏移是会溢出的。
  // 复用本文件既有的 CRC32 实现（_crc32，下载校验同一份），避免重复建表

  function _dosDateTime(d) {
    return {
      time: ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() >> 1) & 31),
      date: (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31),
    };
  }

  /**
   * 流式 ZIP 写入器：add(name, bytes) 逐条写出，finish() 写中央目录与结束记录。
   * onChunk 收到的 Uint8Array 是新建的，可安全持引用（写盘侧仍按需复制）。
   */
  function _createZipWriter(onChunk) {
    var enc = new TextEncoder();
    var entries = [];
    var offset = 0;
    var dt = _dosDateTime(new Date());

    function emit(u8) {
      if (!u8 || !u8.length) return;
      offset += u8.length;
      onChunk(u8);
    }

    function writeU64(dv, pos, v) {
      var lo = v >>> 0;
      var hi = Math.floor(v / 4294967296);
      dv.setUint32(pos, lo, true);
      dv.setUint32(pos + 4, hi, true);
    }

    function add(name, bytes) {
      var nameBytes = enc.encode(name);
      var size = bytes.length;
      var crc = _crc32(bytes);
      var size64 = size >= 0xFFFFFFFF;   // 单条目 >4GB 才需要（正常资源远达不到，留作兜底）
      var localOffset = offset;
      var extraLen = size64 ? 20 : 0;

      var hdr = new Uint8Array(30 + nameBytes.length + extraLen);
      var dv = new DataView(hdr.buffer);
      dv.setUint32(0, 0x04034b50, true);          // 本地文件头签名
      dv.setUint16(4, size64 ? 45 : 20, true);    // version needed（45 = ZIP64）
      dv.setUint16(6, 0x0800, true);              // UTF-8 文件名；不置 bit3（无数据描述符）
      dv.setUint16(8, 0, true);                   // 压缩方法 0 = STORE
      dv.setUint16(10, dt.time, true);
      dv.setUint16(12, dt.date, true);
      dv.setUint32(14, crc, true);
      dv.setUint32(18, size64 ? 0xFFFFFFFF : size, true); // csize
      dv.setUint32(22, size64 ? 0xFFFFFFFF : size, true); // usize
      dv.setUint16(26, nameBytes.length, true);
      dv.setUint16(28, extraLen, true);
      hdr.set(nameBytes, 30);
      if (extraLen) {
        var p = 30 + nameBytes.length;
        dv.setUint16(p, 0x0001, true);      // ZIP64 extended information
        dv.setUint16(p + 2, 16, true);
        writeU64(dv, p + 4, size);          // usize
        writeU64(dv, p + 12, size);         // csize
      }
      emit(hdr);
      emit(bytes);
      entries.push({ nameBytes: nameBytes, crc: crc, size: size, offset: localOffset, size64: size64, off64: localOffset >= 0xFFFFFFFF });
    }

    function finish() {
      var cdStart = offset;
      for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        // ZIP64 扩展字段：仅把溢出的字段放进 extra，未溢出的保持 32 位真实值
        var extraLen = 0;
        if (e.size64) extraLen += 16;
        if (e.off64) extraLen += 8;
        if (extraLen) extraLen += 4;

        var cd = new Uint8Array(46 + e.nameBytes.length + extraLen);
        var dv = new DataView(cd.buffer);
        dv.setUint32(0, 0x02014b50, true);                     // 中央目录项签名
        dv.setUint16(4, 0x0014, true);                         // version made by (DOS, 2.0)
        dv.setUint16(6, (e.size64 || e.off64) ? 45 : 20, true); // version needed
        dv.setUint16(8, 0x0800, true);                         // flags（UTF-8，无 bit3）
        dv.setUint16(10, 0, true);                             // method STORE
        dv.setUint16(12, dt.time, true);
        dv.setUint16(14, dt.date, true);
        dv.setUint32(16, e.crc, true);
        dv.setUint32(20, e.size64 ? 0xFFFFFFFF : e.size, true); // csize
        dv.setUint32(24, e.size64 ? 0xFFFFFFFF : e.size, true); // usize
        dv.setUint16(28, e.nameBytes.length, true);
        dv.setUint16(30, extraLen, true);
        dv.setUint16(32, 0, true);                              // comment length
        dv.setUint16(34, 0, true);                              // disk number start
        dv.setUint16(36, 0, true);                              // internal attrs
        dv.setUint32(38, 0, true);                              // external attrs
        dv.setUint32(42, e.off64 ? 0xFFFFFFFF : e.offset, true); // 本地头偏移
        cd.set(e.nameBytes, 46);
        if (extraLen) {
          var p = 46 + e.nameBytes.length;
          dv.setUint16(p, 0x0001, true);
          dv.setUint16(p + 2, extraLen - 4, true);
          var zp = p + 4;
          if (e.size64) { writeU64(dv, zp, e.size); writeU64(dv, zp + 8, e.size); zp += 16; }
          if (e.off64) { writeU64(dv, zp, e.offset); }
        }
        emit(cd);
      }
      var cdSize = offset - cdStart;
      var total = entries.length;
      var needZip64 = total > 0xFFFF || cdStart >= 0xFFFFFFFF || cdSize >= 0xFFFFFFFF;

      if (needZip64) {
        var z64Off = offset;
        var z64 = new Uint8Array(56);
        var dz = new DataView(z64.buffer);
        dz.setUint32(0, 0x06064b50, true);
        writeU64(dz, 4, 44);                 // 本记录剩余字节数
        dz.setUint16(12, 45, true);          // version made by
        dz.setUint16(14, 45, true);          // version needed
        dz.setUint32(16, 0, true);           // 本磁盘号
        dz.setUint32(20, 0, true);           // 中央目录起始磁盘
        writeU64(dz, 24, total);
        writeU64(dz, 32, total);
        writeU64(dz, 40, cdSize);
        writeU64(dz, 48, cdStart);
        emit(z64);
        var loc = new Uint8Array(20);
        var dl = new DataView(loc.buffer);
        dl.setUint32(0, 0x07064b50, true);
        dl.setUint32(4, 0, true);
        writeU64(dl, 8, z64Off);
        dl.setUint32(16, 1, true);
        emit(loc);
      }

      var eocd = new Uint8Array(22);
      var de = new DataView(eocd.buffer);
      de.setUint32(0, 0x06054b50, true);
      de.setUint16(4, 0, true);
      de.setUint16(6, 0, true);
      de.setUint16(8, needZip64 ? 0xFFFF : total, true);
      de.setUint16(10, needZip64 ? 0xFFFF : total, true);
      de.setUint32(12, needZip64 ? 0xFFFFFFFF : cdSize, true);
      de.setUint32(16, needZip64 ? 0xFFFFFFFF : cdStart, true);
      de.setUint16(20, 0, true);
      emit(eocd);
    }

    return { add: add, finish: finish };
  }

  /**
   * 内部：流式构建备份 ZIP（本地头写真实 crc/大小，标准格式，无数据描述符）。
   * onChunk(chunk: Uint8Array) — 每生成一段输出时调用（可直接写文件流）
   * onProgress(0~1)           — 可选进度回调
   * 返回 Promise<void>（finish() 写完中央目录后 resolve）
   *
   * 逐文件从 IDB 读取并立即释放，内存峰值约 = 当前文件大小。
   * token（可选）：{cancelled:boolean} 取消令牌。每处理下一个文件前检查，
   * 已取消则直接 reject('已取消备份')，不再投递任何数据给下游写盘。
   */
  function _buildExportZip(onChunk, onProgress, selectedPackIds, filePrefixes, onChunkAsync, token) {
    var manifestPacks = [];
    return getManifest().then(function (m) {
      manifestPacks = (m && m.packs) || [];
    }).catch(function () { /* 清单不可用时退化为只导出物理文件 */ }).then(function () {
      return ensureUnzipper();
    }).then(function () {
      return openDb();
    }).then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction([STORE_FILES, STORE_PACKS], 'readonly');
        var fileKeys = [];
        var packMeta = {};
        var pending  = 2;
        function done() { if (--pending === 0) resolve({ fileKeys: fileKeys, packMeta: packMeta }); }

        // 选中包对应的 songs/*.json（曲目/歌词数据）也需随备份带走，
        // 否则换机恢复后本地没有 songs JSON，歌词等信息会缺失。
        var allowedSongKeys = {};
        manifestPacks.forEach(function (p) {
          if (selectedPackIds && selectedPackIds.length && selectedPackIds.indexOf(p.id) === -1) return;
          _packSongsJsonKeys(p).forEach(function (k) { allowedSongKeys[k] = true; });
        });

        var fkReq = tx.objectStore(STORE_FILES).getAllKeys();
        fkReq.onsuccess = function () {
          var all = fkReq.result || [];
          // 若指定了文件前缀，只保留匹配前缀的文件（songs JSON 单独放行）
          if (filePrefixes && filePrefixes.length > 0) {
            all = all.filter(function (k) {
              if (k.indexOf('songs/') === 0) return !!allowedSongKeys[k];
              return filePrefixes.some(function (prefix) { return k.indexOf(prefix) === 0; });
            });
          }
          fileKeys = all;
          done();
        };
        fkReq.onerror   = function () { reject(fkReq.error); };

        var packCursor = tx.objectStore(STORE_PACKS).openCursor();
        packCursor.onsuccess = function (e) {
          var cursor = e.target.result;
          if (cursor) {
            // 只保留选中的 pack meta
            if (!selectedPackIds || selectedPackIds.length === 0 || selectedPackIds.indexOf(cursor.key) !== -1) {
              packMeta[cursor.key] = cursor.value;
            }
            cursor.continue();
          } else { done(); }
        };
        packCursor.onerror = function () { reject(packCursor.error); };
        tx.onerror = function () { reject(tx.error); };
      });
    }).then(function (data) {
      if (data.fileKeys.length === 0) return Promise.reject(new Error('没有已下载的资源，无需备份'));

      return new Promise(function (resolve, reject) {
        var total = data.fileKeys.length;
        var i     = 0;

        var _zip = _createZipWriter(function (chunk) {
          if (token && token.cancelled) return;   // 已取消：不再向写盘侧投递数据
          onChunk(chunk);
        });

        // 备份元数据：把包记录直接写进 ZIP，恢复端无需依赖清单下载
        // 成功 + 前缀反推（换机/离线恢复时清单可能拿不到，导致全显示未下载）
        var metaEntry = null;
        (function () {
          var meta = {
            v: 1,
            exportedAt: Date.now(),
            packs: data.packMeta || {},
          };
          var bytes = new TextEncoder().encode(JSON.stringify(meta));
          metaEntry = { bytes: bytes };
        })();

        // 预读管线：处理第 i 个文件时就发起第 i+1 个文件的 IDB 读取，
        // 与当前文件打包、写盘重叠，消除「读 N+1 必须等写 N 完成」的串行等待。
        // 代价是内存峰值 +1 个文件大小（约 5-10MB，可接受）。
        var nextP = total > 0 ? idbGet(STORE_FILES, data.fileKeys[0]) : null;

        function nextFile() {
          if (token && token.cancelled) { reject(new Error('已取消备份')); return; }
          if (i >= total) {
            if (metaEntry) {
              _zip.add('__sg_meta__.json', metaEntry.bytes);
              metaEntry = null;
            }
            _zip.finish();
            // 背压模式：中央目录/结束记录已进入 pendingChunks，先写盘再 resolve
            if (onChunkAsync) { onChunkAsync().then(resolve).catch(reject); }
            else { resolve(); }
            return;
          }
          var key = data.fileKeys[i++];
          var curP = nextP || idbGet(STORE_FILES, key); // 命中预读则直接取结果
          nextP = (i < total) ? idbGet(STORE_FILES, data.fileKeys[i]) : null;
          curP.then(function (buf) {
            if (token && token.cancelled) { reject(new Error('已取消备份')); return; }
            if (buf) {
              _zip.add(key, new Uint8Array(buf));
              buf = null; // 立即释放
            }
            if (onProgress) onProgress(i / total * 0.97);
            // 微任务续跑替代 setTimeout 宏任务跳转：
            // 每文件一次宏任务调度在几千文件累积下额外耗费数秒
            var advance = function () { Promise.resolve().then(nextFile); };
            if (onChunkAsync) {
              // 背压：写盘（或攒批未达阈值直接放行）完成后再处理下一文件
              onChunkAsync().then(advance).catch(reject);
            } else {
              advance();
            }
          }).catch(reject);
        }
        nextFile();
      });
    });
  }

  /**
   * 将 IndexedDB 中所有已下载资源打包成 Blob（Blob fallback 路径）。
   * 内部使用 _buildExportZip 流式打包；内存峰值约 = ZIP 总大小
   * （优化前 JSZip 约为 2× 文件总大小）。
   */
  function exportBackup(onProgress, selectedPackIds, filePrefixes, token) {
    var chunks = [];
    // 关键：写盘侧一律复制一份再持引用（Buffer 可能来自 IDB、也可能被后续复用），
    // 此路径内存峰值仍为 ZIP 总大小。
    return _buildExportZip(function (chunk) { chunks.push(chunk.slice()); }, onProgress, selectedPackIds, filePrefixes, null, token).then(function () {
      if (token && token.cancelled) { chunks = null; throw new Error('已取消备份'); }
      if (onProgress) onProgress(0.99, 'write'); // 收尾合并 Blob，避免停在 97% 无反馈
      var blob = new Blob(chunks, { type: 'application/zip' });
      chunks = null;
      return blob;
    });
  }

  // ── 备份导入 ──────────────────────────────────────────────────────────────

  /**
   * 从 zip 文件流式恢复资源到 IndexedDB。
   * 分块读取 File（4MB/块）→ fflate.Unzip → 每个文件完成后立即写 IDB，
   * 写完后立即释放引用。内存峰值：约 1× ZIP 大小 + 1 文件大小
   * （优化前约 3× ZIP：file buf + JSZip 内部 + entries[] 全积累）。
   */
  function importBackup(file, onProgress, token) {
    return ensureUnzipper().then(function () {
      return new Promise(function (resolve, reject) {
        var fileCount     = 0;
        var importedKeys  = []; // 实际写入 IDB 的文件 key，用于从清单推断 pack
        var pendingWrites = 0;
        var streamDone    = false;
        var writeErr      = null;
        var fileSize      = file.size;
        var bytesRead     = 0;
        var backupMeta    = null; // ZIP 内 __sg_meta__.json（导出端写入的包记录）
        var cancelled     = false;
        // 截断/乱码检测：跟踪喂给解压器的字节流末尾（EOCD）+ 乱码 key 检查位
        var _tail = _makeZipTailTracker();
        var _badKeyChecked = false;

        // 取消检查点：分块读取的每个边界都调用，取消后立即 reject 并停止投递数据
        function _checkCancel() {
          if (cancelled) return true;
          if (token && token.cancelled) {
            cancelled = true;
            _restoreGuardUntil = 0; // 解除恢复保护窗口，恢复正常校验
            reject(new Error('已取消恢复'));
            return true;
          }
          return false;
        }

        // 恢复保护窗口：从导入开始到全部 pack 记录写入完成，期间禁用
        // verifyIntegrity / _detectEviction（避免半途状态误判驱逐清记录）
        _restoreGuardUntil = Date.now() + 2 * 3600 * 1000; // 上限 2h，由下方完成/失败路径收口

        function tryResolve() {
          if (cancelled) return; // 已取消：不写包记录、不改完成态
          if (!streamDone || pendingWrites > 0) return;
          // 乱码文件名检测：流错位产生的垃圾路径写进 IDB 后 App 按正常路径查不到
          //（表现为「资料错误」），发现即判损坏并提示重新备份
          if (!writeErr && !_badKeyChecked) {
            _badKeyChecked = true;
            var _bad = _countGarbledKeys(importedKeys);
            if (_bad > 0) writeErr = new Error('备份内容损坏（检测到 ' + _bad + ' 个乱码文件名）：请更新 App 后重新备份，再导入新备份文件');
          }
          if (writeErr) {
            _restoreGuardUntil = 0; // 恢复失败，解除保护
            reject(writeErr);
            return;
          }

          // 优先使用备份内自带的包记录（新版导出写入 __sg_meta__.json），
          // 其次才从清单前缀反推（兼容旧备份 / 无元数据的第三方 ZIP）
          var finishWithPacks = function (inferred) {
            var promises = Object.keys(inferred).map(function (packId) {
              return idbPut(STORE_PACKS, packId, inferred[packId]);
            });
            return Promise.all(promises).then(function () {
              _restoreGuardUntil = Date.now() + 10 * 1000; // 全部记录已写入，保留 10s 防抖后解除
              _requestPersistAfterRestore(); // 用户刚完成恢复交互，此刻 grant 率最高
              Object.keys(_objectUrls).forEach(function (k) { URL.revokeObjectURL(_objectUrls[k]); });
              _objectUrls = {};
              if (onProgress) onProgress(1);
              resolve({ fileCount: fileCount, packCount: Object.keys(inferred).length });
            });
          };

          if (backupMeta && backupMeta.packs && Object.keys(backupMeta.packs).length > 0) {
            var metaNow = Date.now();
            var metaInferred = {};
            Object.keys(backupMeta.packs).forEach(function (pid) {
              var rec = backupMeta.packs[pid] || {};
              metaInferred[pid] = {
                packId: pid,
                installedAt: rec.installedAt || metaNow,
                version: rec.version || null,
              };
            });
            finishWithPacks(metaInferred).catch(function (e) { reject(e); });
            return;
          }

          // 从清单推断已导入的 pack
          getManifest().then(function (manifest) {
            var packs    = manifest.packs || [];
            var inferred = {};
            var now      = Date.now();
            packs.forEach(function (p) {
              // 统一复用 _packFilePrefixes：与导出侧/完整性校验同一份前缀映射，
              // 覆盖 combined、pdf-all（bookLetter='all'）展开为各本中文目录、
              // tehui/grad 只认实际子目录等所有包类型，避免父目录残留文件误推断
              var _prefixes = _packFilePrefixes(p);
              if (!importedKeys.some(function (k) {
                return _prefixes.some(function (sp) { return k.indexOf(sp) === 0; });
              })) return;
              inferred[p.id] = { packId: p.id, installedAt: now, version: p.version || null };
            });
            return finishWithPacks(inferred);
          }).catch(function () {
            // 获取清单失败：文件已写入，仅 pack 元数据丢失
            _restoreGuardUntil = Date.now() + 10 * 1000;
            Object.keys(_objectUrls).forEach(function (k) { URL.revokeObjectURL(_objectUrls[k]); });
            _objectUrls = {};
            if (onProgress) onProgress(1);
            resolve({ fileCount: fileCount, packCount: 0 });
          });
        }

        var unzip = new win.fflate.Unzip();
        unzip.register(win.fflate.UnzipInflate);

        unzip.onfile = function (f) {
          var name = f.name.replace(/^\/+/, '');
          // 修复：部分 ZIP 工具未设置 UTF-8 标志位，fflate 可能按 Latin-1 解码中文路径
          try {
            var _fixed = decodeURIComponent(escape(name));
            if (_fixed && _fixed !== name) name = _fixed;
          } catch (e) { /* 已是有效 UTF-8，忽略 */ }
          // 目录条目（name 以 / 结尾，常见于 JSZip 等工具生成的 ZIP）不写 IDB，
          // 否则会留下 0 字节的垃圾 key
          var isDir = (!name || /\/$/.test(name));
          var isMeta = (name === '__sg_meta__.json');
          var fChunks = [];

          f.ondata = function (err, data, final) {
            if (cancelled) return; // 已取消：丢弃剩余解压数据，不再写 IDB
            if (err) { if (!writeErr) writeErr = new Error('备份内容解析失败（条目数据结构不符合 ZIP 规范）：这类备份多由旧版本导出，请更新 App 后重新备份再导入'); return; }
            fChunks.push(new Uint8Array(data.buffer, data.byteOffset, data.length));
            if (final) {
              var total = fChunks.reduce(function (s, c) { return s + c.length; }, 0);
              var merged = new Uint8Array(total);
              var off = 0;
              fChunks.forEach(function (c) { merged.set(c, off); off += c.length; });
              fChunks = null;

              if (isDir) return; // 目录条目跳过

              if (isMeta) {
                try {
                  backupMeta = JSON.parse(new TextDecoder().decode(merged));
                } catch (e) {
                  console.warn('[SongResources] 备份元数据解析失败，改用清单推断:', e && e.message);
                  backupMeta = null;
                }
                return; // 元数据不写入 STORE_FILES
              }

              pendingWrites++;
              idbPut(STORE_FILES, name, merged.buffer).then(function () {
                merged = null;
                fileCount++;
                importedKeys.push(name);
                pendingWrites--;
                tryResolve();
              }).catch(function (e) {
                merged = null;
                pendingWrites--;
                if (!writeErr) writeErr = e;
                tryResolve();
              });
            }
          };
          f.start();
        };

        // 分块读取 File 喂给 fflate.Unzip，避免一次性 arrayBuffer() 占用全量内存
        var CHUNK_SIZE = 4 * 1024 * 1024; // 4MB/块
        var offset = 0;

        function readNextChunk() {
          if (_checkCancel()) return;
          if (offset >= fileSize) {
            streamDone = true;
            tryResolve();
            return;
          }
          var end     = Math.min(offset + CHUNK_SIZE, fileSize);
          var slice   = file.slice(offset, end);
          var isFinal = end >= fileSize;
          offset      = end;

          var reader = new FileReader();
          reader.onload = function (e) {
            if (_checkCancel()) return;
            bytesRead += e.target.result.byteLength;
            if (onProgress && fileSize) onProgress(Math.min(0.97, bytesRead / fileSize));
            var _u8 = new Uint8Array(e.target.result);
            _tail.track(_u8);
            try {
              unzip.push(_u8, isFinal);
            } catch (ex) {
              if (!writeErr) writeErr = ex;
              streamDone = true;
              tryResolve();
              return;
            }
            if (isFinal) {
              // 完整性收口：完整 ZIP 必以 EOCD（PK\x05\x06）结束。缺少即被截断
              //（导出中断/过桥丢字节）——静默半成功的表象是「只有中文路径包乱码/
              // 资料错误」：它们按 IDB 键序恰排在 ZIP 尾部，ASCII 包在头部幸存
              if (!writeErr && !_tail.hasEocd()) {
                writeErr = new Error('备份文件不完整（缺少 ZIP 结束标记）：备份可能在中途损坏或被截断，请更新 App 后重新备份，再导入新备份文件');
              }
              streamDone = true;
              tryResolve();
            } else {
              setTimeout(readNextChunk, 0); // 让出主线程，让 IDB 写入推进
            }
          };
          reader.onerror = function () {
            writeErr = reader.error || new Error('读取备份文件失败');
            streamDone = true;
            tryResolve();
          };
          reader.readAsArrayBuffer(slice);
        }

        readNextChunk();
      });
    });
  }

  // ── 按需提示下载 ──────────────────────────────────────────────────────────

  var _promptShown = {};
  // type: 'mp3' | 'pdf'（默认 'mp3'）
  function promptDownload(bookLetter, type, useScore) {
    var key = bookLetter + '-' + (type || 'mp3');
    if (_promptShown[key]) return;
    _promptShown[key] = true;
    if (!win.CX || !win.CX.openDialog) { showDialog(); return; }

    var bookName = BOOK_NAMES[bookLetter] || bookLetter;
    var typeName = (type === 'pdf') ? 'PDF 乐谱' : 'MP3 音频';
    var dlg = win.CX.openDialog({
      id: 'sgResPrompt-' + key,
      onClose: function () { _promptShown[key] = false; },
      html: '<div class="cx-dialog" style="max-width:320px;padding:20px 20px 16px">' +
        '<div style="font-size:15px;font-weight:600;margin-bottom:8px">📥 ' + bookName + ' ' + typeName + ' 未下载</div>' +
        '<div style="font-size:13px;color:var(--text-muted);margin-bottom:16px">' +
          (useScore ? '这首诗歌有内置简谱，无需下载 PDF 即可查看。' :
            '此诗歌本的 ' + typeName + ' 尚未下载，<br>前往资源管理下载后可离线使用。') + '</div>' +
        '<div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap">' +
          (useScore ? '<button id="sgResUseScore" class="action-btn primary" style="min-height:44px">看简谱</button>' : '') +
          '<button id="sgResPromptOk" class="action-btn' + (useScore ? '' : ' primary') + '" style="min-height:44px">前往下载</button>' +
          '<button id="sgResPromptCancel" class="action-btn" style="min-height:44px">稍后</button>' +
        '</div>' +
      '</div>',
    });
    if (!dlg) return;
    if (useScore) dlg.mask.querySelector('#sgResUseScore').addEventListener('click', function () {
      dlg.close();
      useScore();
    });
    dlg.mask.querySelector('#sgResPromptCancel').addEventListener('click', function () {
      _promptShown[key] = false;
      dlg.close();
    });
    dlg.mask.querySelector('#sgResPromptOk').addEventListener('click', function () {
      dlg.close();
      showDialog();
    });
  }

  // ── 完整性校验（检测 iOS 静默驱逐 IDB 数据）────────────────────────────────
  // 检查 STORE_PACKS 中标记为已安装的包是否在 STORE_FILES 中确实有文件数据。
  // 如果文件被系统清除，则清除对应的 pack 记录，使 UI 正确显示"未下载"。

// 统一复用上方定义的 _packFilePrefixes（删除此前重复定义的第二份，
  // 两份从分支顺序到 fallback 都有差异，长期维护易出现一处改了另一处没改）

  function _isRestoreGuarded() {
    return Date.now() < _restoreGuardUntil;
  }

  function verifyIntegrity() {
    if (_isRestoreGuarded()) return Promise.resolve({ checked: 0, evicted: 0, skipped: 'restore' });
    return Promise.all([
      openDb().then(function (db) {
        return new Promise(function (resolve, reject) {
          var req = db.transaction(STORE_PACKS, 'readonly').objectStore(STORE_PACKS).getAll();
          req.onsuccess = function () { resolve(req.result || []); };
          req.onerror   = function () { reject(req.error); };
        });
      }),
      openDb().then(function (db) {
        return new Promise(function (resolve, reject) {
          var req = db.transaction(STORE_FILES, 'readonly').objectStore(STORE_FILES).getAllKeys();
          req.onsuccess = function () { resolve(req.result || []); };
          req.onerror   = function () { reject(req.error); };
        });
      }),
      getCachedManifest(),
    ]).then(function (results) {
      var packRecords = results[0];
      var fileKeys    = results[1];
      var manifest    = results[2];
      if (!packRecords.length || !manifest) return { checked: 0, evicted: 0 };

      // 构建文件 key 集合用于快速查找
      var fileSet = {};
      fileKeys.forEach(function (k) { fileSet[k] = true; });

      var packs = manifest.packs || [];
      var evictedIds = [];

      packRecords.forEach(function (record) {
        var pack = packs.find(function (p) { return p.id === record.packId; });
        if (!pack) return; // manifest 中找不到对应包定义，跳过
        var prefixes = _packFilePrefixes(pack);
        var n = fileKeys.filter(function (k) {
          return prefixes.some(function (pfx) { return String(k).startsWith(pfx); });
        }).length;
        var expect = pack.fileCount || 0;
        var lost, reason;
        if (record.version && pack.version && record.version === pack.version && expect > 0) {
          // 记录版本与清单一致 → 安装完成时文件数必然完整；不足即部分丢失
          //（系统清理/存储损坏），重置记录使 UI 显示未下载，用户可重新下载修复
          lost = n < expect;
          reason = '文件不全 ' + n + '/' + expect;
        } else {
          // 旧版本/无版本记录：保持宽松口径——一个文件都不剩才判定丢失
          //（旧版包的文件数与当前清单 fileCount 本就不同，不能按数量判）
          lost = n === 0;
          reason = '文件全部丢失';
        }
        if (lost) {
          console.warn('[SongResources] 包 ' + pack.id + ' 数据丢失（' + reason + '），已重置为未下载');
          evictedIds.push(pack.id);
        }
      });

      if (evictedIds.length === 0) return { checked: packRecords.length, evicted: 0 };

      // 清除被驱逐的 pack 记录
      console.warn('[SongResources] 检测到 ' + evictedIds.length + ' 个包数据被系统清除:', evictedIds);
      return openDb().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(STORE_PACKS, 'readwrite');
          tx.oncomplete = function () {
            // 同时清除对应的 ObjectURL 缓存
            evictedIds.forEach(function (pid) {
              var pack = packs.find(function (p) { return p.id === pid; });
              if (!pack) return;
              var prefixes = _packFilePrefixes(pack);
              Object.keys(_objectUrls).forEach(function (k) {
                if (prefixes.some(function (pfx) { return k.startsWith(pfx); })) {
                  try { URL.revokeObjectURL(_objectUrls[k]); } catch (e) {}
                  delete _objectUrls[k];
                }
              });
            });
            resolve({ checked: packRecords.length, evicted: evictedIds.length, ids: evictedIds });
          };
          tx.onerror = function () { reject(tx.error); };
          evictedIds.forEach(function (id) { tx.objectStore(STORE_PACKS).delete(id); });
        });
      });
    }).catch(function (err) {
      console.warn('[SongResources] verifyIntegrity 跳过:', err.message);
      return { checked: 0, evicted: 0, error: err.message };
    });
  }

  // 启动时异步执行完整性校验（不阻塞其他逻辑）
  verifyIntegrity().then(function (result) {
    if (result.evicted > 0) {
      console.warn('[SongResources] 完整性校验：' + result.evicted + ' 个包数据已丢失，已重置状态');
    }
  }).catch(function () {});

  // ── 清除全部远程资源（供「清除数据 → 远程资源」方向调用）───────────────────
  // 删除 sg-resources 数据库中所有 store 的数据（files/packs/download-temp），
  // 并回收内存中的 ObjectURL。不清 SW 缓存、不清 localStorage（那是「安装与记忆」方向）。
  function deleteAllResources() {
    return openDb().then(function (db) {
      return new Promise(function (resolve) {
        var tx = db.transaction([STORE_FILES, STORE_PACKS, STORE_TEMP], 'readwrite');
        tx.oncomplete = resolve;
        tx.onerror    = function () { resolve(); }; // 失败也不阻塞，尽力而为
        [STORE_FILES, STORE_PACKS, STORE_TEMP].forEach(function (store) {
          try { tx.objectStore(store).clear(); } catch (e) {}
        });
      });
    }).then(function () {
      // 回收内存中由 IDB 生成的 ObjectURL
      Object.keys(_objectUrls).forEach(function (k) {
        try { URL.revokeObjectURL(_objectUrls[k]); } catch (e) {}
      });
      _objectUrls = {};
      // 清内存清单缓存，下次重新拉取
      _manifestCache = null;
    });
  }

  // ── 暴露 ──────────────────────────────────────────────────────────────────

  win.SongResources = {
    getManifest:     getManifest,
    getBookStatus:   getBookStatus,
    isPackInstalled: isPackInstalled,
    downloadPack:    downloadPack,
    deletePack:      deletePack,
    deleteAllResources: deleteAllResources,
    resolveAudio:    resolveAudio,
    resolvePdf:      resolvePdf,
    revokeUrl:       revokeUrl,
    showDialog:      showDialog,
    promptDownload:  promptDownload,
    exportBackup:    exportBackup,
    importBackup:    importBackup,
    getCachedManifest: getCachedManifest,
    getDynamicCats:  getDynamicCats,
    resolveSongData: resolveSongData,
    verifyIntegrity: verifyIntegrity,
    startNetworkCheck: _startNetworkCheck,   // 供外部触发网络检测（延迟启动）
    invalidateRaceCache: _invalidateRaceCache, // 供外部清理竞速缓存（请求失败时调用）
    get networkCheckP() { return _networkCheckP; }, // 供外部等待网络检测完成（需先触发）
    get networkAvail() { return _networkAvail; }, // 供外部同步读取（null=未检测）
  };

}(window));
