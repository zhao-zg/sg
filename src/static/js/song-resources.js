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

  // ── 配置 ──────────────────────────────────────────────────────────────────

  // R2 地址：支持单个字符串或数组，自动测速选最快
  // 示例：CX_SERVERS.r2 = ['https://pub-xxx.r2.dev', 'https://mirror.example.com']
  var R2_ORIGINS = (function() {
    var r2 = win.CX_SERVERS && win.CX_SERVERS.r2;
    if (!r2) return [];
    return Array.isArray(r2) ? r2 : [r2];
  })();
  var PACKS_JSON_PATH = '/resource-packs.json';
  var DB_NAME    = 'sg-resources';
  var DB_VERSION = 2;
  var STORE_FILES = 'files';   // key: relPath (string), value: ArrayBuffer
  var STORE_PACKS = 'packs';   // key: packId,  value: { packId, installedAt }
  var STORE_TEMP  = 'download-temp'; // key: packId, value: { received, buf } — 断点续传临时数据

  var BOOK_NAMES = {
    d: '大本', b: '补充本', x: '新歌颂咏',
    q: '青年诗歌', e: '儿童诗歌', c: '唱诗人',
    white: '白版合集', all: '蓝版PDF合集',
  };

  // ── IndexedDB ─────────────────────────────────────────────────────────────

  var _dbPromise = null;

  function openDb() {
    if (_dbPromise) return _dbPromise;
    _dbPromise = new Promise(function (resolve, reject) {
      if (!win.indexedDB) { reject(new Error('不支持 IndexedDB')); return; }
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
      req.onsuccess  = function (e) { resolve(e.target.result); };
      req.onerror    = function (e) { reject(e.target.error); };
    });
    return _dbPromise;
  }

  function idbGet(store, key) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx  = db.transaction(store, 'readonly');
        var req = tx.objectStore(store).get(key);
        req.onsuccess = function () { resolve(req.result); };
        req.onerror   = function () { reject(req.error); };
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

  function idbGetAllKeys(store) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx  = db.transaction(store, 'readonly');
        var req = tx.objectStore(store).getAllKeys();
        req.onsuccess = function () { resolve(req.result || []); };
        req.onerror   = function () { reject(req.error); };
      });
    });
  }

  /** 断点续传：保存/读取/删除临时下载数据 */
  function idbSavePartial(packId, received, buf) {
    return idbPut(STORE_TEMP, packId, { received: received, buf: buf });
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

  // ── 清单获取 ──────────────────────────────────────────────────────────────

  var _manifestCache = null;

  // 清单和包文件同源均在 R2，先测速再拉取清单
  function getManifest() {
    if (_manifestCache) return Promise.resolve(_manifestCache);
    return pickFastestR2(null).then(function (r2Base) {
      return fetch(r2Base + PACKS_JSON_PATH + '?t=' + Date.now(), { cache: 'no-cache' })
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        })
        .then(function (data) {
          _manifestCache = data;
          return data;
        });
    }).catch(function (err) {
      console.error('[SongResources] getManifest 失败:', err.message);
      return Promise.reject(err);
    });
  }

  // ── R2 最快地址选择 ───────────────────────────────────────────────────────

  var _r2BestCache = null;
  var _r2SelectedLabel = ''; // 测速后记录选中服务器名称（用于 UI 提示）

  // 后台下载状态：rowKey → { progress, speedKBs, packIdx, packCount, stage, paused, abortController, onUpdate }
  var _activeDownloads = {};
  var _needsReload = false;  // 下载或恢复资源后，关闭对话框时需要刷新页面
  // 当前打开的资源管理弹框引用（下载完成后刷新行）
  var _resourcesDlg = null;

  /**
   * 并发 HEAD 测速所有 R2 地址，返回 Promise<string> 最快的根 URL。
   * 首次拉清单前不有 manifest 时传入 null。
   */
  function pickFastestR2(manifest) {
    if (_r2BestCache) return Promise.resolve(_r2BestCache);
    // 收集候选：CX_SERVERS.r2 + manifest.r2BaseUrl（若不在列表中则追加）
    var candidates = R2_ORIGINS.map(function (u) { return u.replace(/\/$/, ''); });
    if (manifest && manifest.r2BaseUrl) {
      var base = manifest.r2BaseUrl.replace(/\/$/, '');
      if (base && candidates.indexOf(base) === -1) candidates.push(base);
    }
    if (candidates.length === 0) return Promise.reject(new Error('未配置 R2 访问地址（CX_SERVERS.r2）'));
    if (candidates.length === 1) {
      _r2BestCache = candidates[0];
      return Promise.resolve(_r2BestCache);
    }
    // 并发测速：哪个 HEAD 请求先成功就用哪个
    return new Promise(function (resolve, reject) {
      var settled = false;
      var errors  = 0;
      candidates.forEach(function (base) {
        var probe = base + PACKS_JSON_PATH + '?_probe=' + Date.now();
        var t0 = Date.now();
        fetch(probe, { method: 'HEAD', cache: 'no-store' })
          .then(function (r) {
            if (settled) return;
            if (r.ok || r.status === 304) {
              settled = true;
              _r2BestCache = base;
              _r2SelectedLabel = base + ' (' + (Date.now() - t0) + 'ms)';
              console.log('[SongResources] R2 最快地址: ' + _r2SelectedLabel);
              resolve(base);
            } else {
              throw new Error('HTTP ' + r.status);
            }
          })
          .catch(function (e) {
            console.warn('[SongResources] R2 地址不可用: ' + base, e.message);
            errors++;
            if (!settled && errors === candidates.length) {
              reject(new Error('所有 R2 地址均不可达'));
            }
          });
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

  function ensureJSZip() {
    if (win.JSZip) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = (win.CX_ROOT || './') + 'vendor/jszip.min.js';
      s.onload  = resolve;
      s.onerror = function () { reject(new Error('JSZip 加载失败')); };
      document.head.appendChild(s);
    });
  }

  /**
   * 下载并解压一个资源包到 IDB。
   * opts.signal      — AbortSignal（可选，用于暂停/取消）
   * opts.resumeFrom  — 已下载字节数，用于 Range 请求断点续传
   * opts.resumeBuf   — 已下载的 ArrayBuffer，拼接到新下载内容前
   * 暂停时 reject { aborted: true, received, buf }；网络错误正常 reject Error。
   */
  function downloadPack(pack, onProgress, opts) {
    opts = opts || {};
    var signal     = opts.signal     || null;
    var resumeFrom = opts.resumeFrom || 0;
    var resumeBuf  = opts.resumeBuf  || null;
    if (onProgress) onProgress(0);
    // 先测速选最快 R2 地址，再下载
    return getManifest().then(function (manifest) {
      return pickFastestR2(manifest);
    }).then(function (r2Base) {
      var url = r2Base + '/r2-packs/' + pack.file;
      var fetchOpts = { signal: signal };
      if (resumeFrom > 0) fetchOpts.headers = { 'Range': 'bytes=' + resumeFrom + '-' };
    return ensureJSZip()
      .then(function () { return fetch(url, fetchOpts); })
      .then(function (r) {
        // 206 Partial Content = Range 成功；200 = 服务器不支持 Range，降级全量下载
        if (r.status === 206) {
          // resumeFrom 保持
        } else if (r.status === 200) {
          resumeFrom = 0; resumeBuf = null; // 降级全量
        } else {
          throw new Error('下载失败 HTTP ' + r.status + ': ' + url);
        }
        var contentLength = parseInt(r.headers.get('content-length') || '0', 10);
        var totalLength = resumeFrom + contentLength; // 完整文件大小（估算）
        if (!contentLength || !r.body) {
          if (onProgress) onProgress(0.4);
          return r.arrayBuffer().then(function (buf) {
            if (resumeBuf) {
              var merged = new Uint8Array(resumeBuf.byteLength + buf.byteLength);
              merged.set(new Uint8Array(resumeBuf), 0);
              merged.set(new Uint8Array(buf), resumeBuf.byteLength);
              return merged.buffer;
            }
            return buf;
          });
        }
        // 将 resumeBuf 的 chunk 放入 chunks 初始列表
        var chunks = resumeBuf ? [new Uint8Array(resumeBuf)] : [];
        var received = resumeFrom; // 已收到的总字节（含断点前的）
        var _spT0 = Date.now(), _spBytes = 0, _spKBs = 0;
        // 断点续传检查点：每隔 CHECKPOINT_BYTES 将当前进度写入 IDB，
        // 这样页面刷新/断电后也能从上次位置续传。
        var CHECKPOINT_BYTES = 4 * 1024 * 1024; // 每 4MB 存一次
        var _nextCheckpoint = resumeFrom + CHECKPOINT_BYTES;
        var _checkpointPending = false; // 防止并发写入
        // _checkpointedReceived：最近一次成功写入 IDB 的字节偏移
        // 暂停/中断时直接用此值，无需重新合并全部 chunks（避免冻结主线程）
        var _checkpointedReceived = resumeFrom;
        function _saveCheckpoint() {
          if (_checkpointPending) return;
          _checkpointPending = true;
          var sofar = chunks.reduce(function (s, c) { return s + c.length; }, 0);
          var cpBuf = new Uint8Array(sofar);
          var off = 0;
          chunks.forEach(function (c) { cpBuf.set(c, off); off += c.length; });
          var cpReceived = received; // 快照当前值
          idbSavePartial(pack.id, cpReceived, cpBuf.buffer).then(function () {
            _checkpointedReceived = cpReceived; // 只在成功后更新
            // 将 chunks 折叠为单个已合并 chunk，限制下次合并代价
            chunks = [cpBuf];
            _checkpointPending = false;
          }).catch(function () { _checkpointPending = false; });
        }
        var reader = r.body.getReader();
        function pump() {
          return reader.read().then(function (result) {
            if (result.done) {
              var total = chunks.reduce(function (s, c) { return s + c.length; }, 0);
              var merged;
              try {
                merged = new Uint8Array(total);
              } catch (allocErr) {
                chunks = []; // 释放 chunks
                var mb = Math.round(total / 1024 / 1024);
                return Promise.reject(new Error('内存不足（需约 ' + mb + ' MB），请关闭其他应用后重试'));
              }
              var offset = 0;
              // 边 shift 边复制，逐步释放旧 chunk 引用，降低峰値内存
              while (chunks.length) {
                var c = chunks.shift();
                merged.set(c, offset);
                offset += c.length;
              }
              return merged.buffer;
            }
            chunks.push(result.value);
            received += result.value.length;
            _spBytes += result.value.length;
            var now = Date.now(), dt = now - _spT0;
            if (dt >= 700) {
              _spKBs = Math.round(_spBytes / dt * 1000 / 1024);
              _spBytes = 0; _spT0 = now;
            }
            if (onProgress && totalLength) onProgress(0.4 * received / totalLength, _spKBs, 'download');
            // 达到检查点：后台写入 IDB（fire-and-forget，不阻塞流）
            if (received >= _nextCheckpoint) {
              _nextCheckpoint = received + CHECKPOINT_BYTES;
              _saveCheckpoint();
            }
            return pump();
          }).catch(function (err) {
            var isAbort = err && (err.name === 'AbortError' || (signal && signal.aborted));
            // 暂停/中止：直接用最近的 IDB 检查点偏移，跳过大合并
            // 若尚无检查点（< 4MB），则合并当前少量 chunks（很快）
            if (isAbort || err) {
              var abortErr = new Error('aborted');
              abortErr.aborted = isAbort;
              if (_checkpointedReceived > 0) {
                // IDB 已有数据，直接用检查点偏移，buf=null 表示无需再次写入
                abortErr.received = _checkpointedReceived;
                abortErr.buf = null;
              } else {
                // 还没写过检查点，数据量 < 4MB，合并代价很小
                var sofar = chunks.reduce(function (s, c) { return s + c.length; }, 0);
                var sofarbuf = new Uint8Array(sofar);
                var off = 0;
                chunks.forEach(function (c) { sofarbuf.set(c, off); off += c.length; });
                abortErr.received = received;
                abortErr.buf = sofarbuf.buffer;
              }
              if (isAbort) return Promise.reject(abortErr);
              // 普通网络错误：异步保存进度（不阻塞 reject）
              if (abortErr.buf) {
                idbSavePartial(pack.id, abortErr.received, abortErr.buf).catch(function () {});
              }
            }
            return Promise.reject(err);
          });
        }
        return pump();
      })
      .then(function (arrayBuf) {
        if (onProgress) onProgress(0.5, 0, 'unzip');
        return new win.JSZip().loadAsync(arrayBuf).catch(function (e) {
          // JSZip 内部分配失败（内存不足）
          if (e && (e.message || '').toLowerCase().indexOf('allocat') !== -1) {
            var mb = Math.round(arrayBuf.byteLength / 1024 / 1024);
            throw new Error('解压失败：内存不足（' + mb + ' MB），请关闭其他应用后重试');
          }
          throw e;
        });
      })
      .then(function (zip) {
        if (onProgress) onProgress(0.6, 0, 'extract');
        var fileNames = Object.keys(zip.files).filter(function (n) { return !zip.files[n].dir; });
        var total = fileNames.length;
        var done  = 0;
        var entries = [];
        function nextFile() {
          if (done >= total) return Promise.resolve();
          var name = fileNames[done++];
          return zip.files[name].async('arraybuffer').then(function (buf) {
            var key = name.replace(/^\/+/, '');
            entries.push({ key: key, buf: buf });
            if (onProgress) onProgress(0.6 + 0.35 * done / total, 0, 'extract');
            return nextFile();
          });
        }
        return nextFile().then(function () { return entries; });
      })
      .then(function (entries) {
        if (onProgress) onProgress(0.97, 0, 'write');
        return idbPutFiles(entries).then(function () {
          return idbPut(STORE_PACKS, pack.id, { packId: pack.id, installedAt: Date.now() });
        });
      })
      .then(function () { if (onProgress) onProgress(1, 0, 'done'); });
    }); // end pickFastestR2.then
  }

  /**
   * 带自动重试（最多 2 次）的断点续传下载。
   * 网络错误时保存已收字节到 IDB STORE_TEMP，等 1500ms 后以 Range 请求重试。
   * 若 signal 已被中止（用户暂停），不重试，直接保存断点数据后 reject。
   */
  function _downloadPackWithRetry(pack, onProgress, signal, retryState) {
    var MAX_RETRY = 2;
    retryState = retryState || { retries: 0, resumeFrom: 0, resumeBuf: null };

    // 首次尝试时，先读取 IDB 中之前暂存的断点数据
    var loadPartial = retryState.retries === 0 && retryState.resumeFrom === 0
      ? idbLoadPartial(pack.id)
      : Promise.resolve(null);

    return loadPartial.then(function (partial) {
      if (partial && partial.received > 0 && partial.buf) {
        retryState.resumeFrom = partial.received;
        retryState.resumeBuf  = partial.buf;
      }
      return downloadPack(pack, onProgress, {
        signal:     signal,
        resumeFrom: retryState.resumeFrom,
        resumeBuf:  retryState.resumeBuf,
      });
    }).catch(function (err) {
      // 用户主动暂停：AbortError（fetch 本身抛）或自定义 aborted 标记，均视为暂停
      var isAbort = (err && err.aborted) || (err && err.name === 'AbortError') || (signal && signal.aborted);
      if (isAbort) {
        // err.buf = null 表示数据已通过检查点存入 IDB，无需再写
        if (err && err.received > 0 && err.buf) {
          return idbSavePartial(pack.id, err.received, err.buf).then(function () {
            return Promise.reject(err);
          });
        }
        return Promise.reject(err);
      }
      // 网络/HTTP 错误：若 signal 已被 abort（说明期间用户又点了暂停），不重试
      if (signal && signal.aborted) return Promise.reject(err);
      // 尝试自动重试
      if (retryState.retries < MAX_RETRY) {
        retryState.retries++;
        console.warn('[SongResources] 下载失败，' + retryState.retries + '/' + MAX_RETRY + ' 次重试: ' + (err.message || err));
        // 通知 UI 显示重试提示（ratio=-1 为约定信号）
        if (onProgress) onProgress(-1, 0, 'retry:' + retryState.retries + ':' + MAX_RETRY);
        return new Promise(function (res) { setTimeout(res, 1500); }).then(function () {
          if (signal && signal.aborted) return Promise.reject(err); // 等待期间用户暂停
          return _downloadPackWithRetry(pack, onProgress, signal, retryState);
        });
      }
      // 重试耗尽：清除断点数据，把错误上报
      return idbDelPartial(pack.id).then(function () { return Promise.reject(err); });
    });
  }

  function deletePack(packId) {
    return getManifest().then(function (manifest) {
      var pack = (manifest.packs || []).find(function (p) { return p.id === packId; });
      if (!pack) return;
      var prefix = pack.type === 'mp3'
        ? 'resource/MP3/' + pack.bookLetter + '/'
        : pack.type === 'pdf-white'
          ? 'resource/white/'
          : 'resource/' + pack.book + '/';
      return idbDeleteByPrefix(STORE_FILES, prefix)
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

  // ── 资源解析 ──────────────────────────────────────────────────────────────

  function normalizeKey(relPath) {
    return relPath.replace(/^(\.\.\/)+/, '');
  }

  var _objectUrls = {};

  function resolveFromIdb(relPath) {
    var key = normalizeKey(relPath);
    if (_objectUrls[key]) return Promise.resolve(_objectUrls[key]);
    return idbGet(STORE_FILES, key).then(function (buf) {
      if (!buf) return null;
      var ext  = key.split('.').pop().toLowerCase();
      var mime = { mp3: 'audio/mpeg', pdf: 'application/pdf', m4a: 'audio/mp4' }[ext] || 'application/octet-stream';
      var url  = URL.createObjectURL(new Blob([buf], { type: mime }));
      _objectUrls[key] = url;
      return url;
    }).catch(function () { return null; });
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
      return isPackInstalled(p.id).then(function (ok) { return { pack: p, ok: ok }; });
    })).then(function (states) {
      var statusEl  = dlg.mask.querySelector('#sgResStatus-' + rowKey);
      var actionsEl = dlg.mask.querySelector('#sgResActions-' + rowKey);
      if (!statusEl || !actionsEl) return;
      var installedCount = states.filter(function (s) { return s.ok; }).length;
      var total = states.length;
      var totalMB = packs.reduce(function (s, p) { return s + (p.sizeBytes || 0); }, 0);
      var sizeTxt = totalMB ? '约 ' + (totalMB / 1024 / 1024).toFixed(0) + ' MB' : '';
      if (installedCount === total) {
        statusEl.textContent = '已下载';
        statusEl.style.color = 'var(--brand)';
        actionsEl.innerHTML  = '';
      } else if (installedCount === 0) {
        statusEl.textContent = '未下载' + (sizeTxt ? '（' + sizeTxt + '）' : '');
        statusEl.style.color = 'var(--text-muted)';
        actionsEl.innerHTML  = '<button class="action-btn" data-action="download" data-rowkey="' + rowKey + '">下载</button>';
      } else {
        statusEl.textContent = '部分下载（' + installedCount + '/' + total + ' 包）';
        statusEl.style.color = 'var(--text-secondary)';
        actionsEl.innerHTML  = '<button class="action-btn" data-action="download" data-rowkey="' + rowKey + '">继续</button>';
      }
    });
  }

  function _showBackupExportDlg() {
    if (!win.CX || !win.CX.openDialog) return;
    var isCapacitorEnv = !!(win.Capacitor && win.Capacitor.isNativePlatform && win.Capacitor.isNativePlatform());
    var dlg = win.CX.openDialog({
      id: 'sgBackupExportDlg',
      html: '<div class="cx-dialog" style="max-width:320px;padding:20px">' +
        '<div style="font-size:15px;font-weight:600;margin-bottom:12px">💾 备份资源</div>' +
        '<div id="sgBackupExportMsg" style="font-size:13px;color:var(--text-muted);margin-bottom:12px">正在读取本地资源…</div>' +
        '<progress id="sgBackupExportProg" max="100" value="0" style="width:100%;margin-bottom:12px"></progress>' +
        '<button id="sgBackupExportClose" class="action-btn" style="display:none">关闭</button>' +
      '</div>',
    });
    if (!dlg) return;
    var msgEl   = dlg.mask.querySelector('#sgBackupExportMsg');
    var progEl  = dlg.mask.querySelector('#sgBackupExportProg');
    var closeEl = dlg.mask.querySelector('#sgBackupExportClose');
    if (closeEl) closeEl.addEventListener('click', dlg.close);
    exportBackup(function (ratio) {
      if (progEl) progEl.value = Math.round(ratio * 100);
      if (msgEl) {
        if (ratio < 0.6) msgEl.textContent = '正在打包文件… ' + Math.round(ratio / 0.6 * 100) + '%';
        else msgEl.textContent = '正在生成 ZIP… ' + Math.round((ratio - 0.6) / 0.4 * 100) + '%';
      }
    }).then(function (blob) {
      var filename = 'sg-resources-backup-' + new Date().toISOString().slice(0, 10) + '.zip';
      if (isCapacitorEnv && win.Capacitor && win.Capacitor.Plugins && win.Capacitor.Plugins.Filesystem) {
        var Filesystem = win.Capacitor.Plugins.Filesystem;
        var reader = new FileReader();
        reader.onload = function (e) {
          var base64 = (e.target.result + '').split(',')[1] || e.target.result;
          var dirs = [
            { directory: 'EXTERNAL_STORAGE', path: 'Downloads/' + filename, label: '下载文件夹' },
            { directory: 'EXTERNAL', path: filename, label: 'App 外部目录' },
          ];
          function tryDir(idx) {
            if (idx >= dirs.length) {
              if (msgEl) msgEl.textContent = '保存失败：无法写入外部存储';
              if (closeEl) closeEl.style.display = '';
              return;
            }
            var d = dirs[idx];
            Filesystem.writeFile({ path: d.path, data: base64, directory: d.directory, recursive: true })
              .then(function () {
                if (progEl) progEl.value = 100;
                if (msgEl) msgEl.innerHTML = '✅ 已保存到' + d.label + '<br><small style="word-break:break-all">' + d.path + '</small><br><small style="color:#e67e22">卸载 App 前请将此文件复制到安全位置</small>';
                if (closeEl) closeEl.style.display = '';
              })
              .catch(function () { tryDir(idx + 1); });
          }
          tryDir(0);
        };
        reader.readAsDataURL(blob);
      } else {
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click();
        setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 500);
        if (progEl) progEl.value = 100;
        if (msgEl) msgEl.textContent = '✅ 备份文件已下载：' + filename;
        if (closeEl) closeEl.style.display = '';
      }
    }).catch(function (err) {
      if (msgEl) msgEl.textContent = '❌ ' + (err.message || '备份失败');
      if (closeEl) closeEl.style.display = '';
    });
  }

  function _showBackupImportDlg() {
    if (!win.CX || !win.CX.openDialog) return;
    var input = document.createElement('input');
    input.type = 'file'; input.accept = '.zip';
    input.style.display = 'none';
    document.body.appendChild(input);
    input.addEventListener('change', function () {
      var file = input.files && input.files[0];
      document.body.removeChild(input);
      if (!file) return;
      var dlg = win.CX.openDialog({
        id: 'sgBackupImportDlg',
        html: '<div class="cx-dialog" style="max-width:320px;padding:20px">' +
          '<div style="font-size:15px;font-weight:600;margin-bottom:12px">📂 恢复资源</div>' +
          '<div id="sgBackupImportMsg" style="font-size:13px;color:var(--text-muted);margin-bottom:12px">正在读取备份文件…</div>' +
          '<progress id="sgBackupImportProg" max="100" value="0" style="width:100%;margin-bottom:12px"></progress>' +
          '<button id="sgBackupImportClose" class="action-btn" style="display:none">关闭</button>' +
        '</div>',
      });
      if (!dlg) return;
      var msgEl   = dlg.mask.querySelector('#sgBackupImportMsg');
      var progEl  = dlg.mask.querySelector('#sgBackupImportProg');
      var closeEl = dlg.mask.querySelector('#sgBackupImportClose');
      if (closeEl) closeEl.addEventListener('click', dlg.close);
      importBackup(file, function (ratio) {
        if (progEl) progEl.value = Math.round(ratio * 100);
        if (msgEl) msgEl.textContent = '正在写入本地数据库… ' + Math.round(ratio * 100) + '%';
      }).then(function (result) {
        if (progEl) progEl.value = 100;
        if (msgEl) msgEl.textContent = '✅ 恢复完成！共恢复 ' + result.packCount + ' 个资源包（' + result.fileCount + ' 个文件）';
        _needsReload = true; // 恢复完成，关闭时刷新
        if (closeEl) closeEl.style.display = '';
      }).catch(function (err) {
        if (msgEl) msgEl.textContent = '❌ ' + (err.message || '恢复失败');
        if (closeEl) closeEl.style.display = '';
      });
    });
    input.click();
  }

  function showDialog() {
    if (!win.CX || !win.CX.openDialog) { console.warn('SongResources: CX.openDialog 不可用'); return; }

    var dlg = win.CX.openDialog({
      id: 'sgResourcesDlg',
      html: '<div class="cx-dialog" style="max-width:440px;padding:0 0 8px">' +
        '<div id="sgResDlgTitle" style="padding:14px 16px 0;font-size:16px;font-weight:600;color:var(--heading)">资源管理</div>' +
        '<div id="sgResDlgBody" style="padding:8px 16px;max-height:60vh;overflow-y:auto">' +
          '<div style="text-align:center;padding:20px;color:var(--text-muted)">加载中…</div>' +
        '</div>' +
        '<div style="padding:8px 16px;display:flex;gap:8px;border-top:1px solid var(--border)">' +
          '<button id="sgResDlgBackup" class="action-btn" style="flex:1">💾 备份</button>' +
          '<button id="sgResDlgRestore" class="action-btn" style="flex:1">📂 恢复</button>' +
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
      if (body) body.innerHTML = '<div style="text-align:center;padding:20px;color:var(--text-muted)">加载中…</div>';

      getManifest().then(function (manifest) {
        var packs = manifest.packs || [];
        var body  = dlg.mask.querySelector('#sgResDlgBody');
        if (!body) return;

        // 显示已选服务器（若已测速完毕）
        if (_r2SelectedLabel) {
          var titleEl = dlg.mask.querySelector('#sgResDlgTitle');
          if (titleEl) titleEl.title = '已选线路：' + _r2SelectedLabel;
        }
        var bookLetters = ['d','b','x','q','e','c'];
        var mp3Groups = {}, pdfGroups = {};
        packs.forEach(function (p) {
          if (p.type === 'mp3') {
            if (!mp3Groups[p.bookLetter]) mp3Groups[p.bookLetter] = [];
            mp3Groups[p.bookLetter].push(p);
          } else if (p.type === 'pdf') {
            if (!pdfGroups[p.bookLetter]) pdfGroups[p.bookLetter] = [];
            pdfGroups[p.bookLetter].push(p);
          } else if (p.type === 'pdf-white') {
            if (!pdfGroups['white']) pdfGroups['white'] = [];
            pdfGroups['white'].push(p);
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
              '<span style="font-size:11px;color:var(--text-secondary);background:var(--bg-card,#f0f0f0);padding:1px 6px;border-radius:10px">' + typeBadge + '</span>' +
            '</div>' +
            '<div style="display:flex;align-items:center;gap:8px;margin-top:4px">' +
              '<span id="sgResStatus-' + rowKey + '" style="flex:1;font-size:12px;color:var(--text-muted)">检查中…</span>' +
              '<span id="sgResActions-' + rowKey + '"></span>' +
            '</div>' +
          '</div>';
        }

        // ── 顺序：蓝版PDF → 白版PDF → MP3（各本）──

        // 1. 蓝版PDF合集（pdf-all）
        if (pdfGroups['all']) {
          html += _row('pdf-all', '📘 ' + BOOK_NAMES['all'], 'PDF');
        }

        // 2. 白版PDF合集
        if (pdfGroups['white']) {
          html += _row('pdf-white', '📄 ' + BOOK_NAMES['white'], 'PDF');
        }

        // 3. MP3（按诗歌本）
        bookLetters.forEach(function (letter) {
          if (!mp3Groups[letter]) return;
          html += _row('mp3-' + letter, '🎵 ' + (BOOK_NAMES[letter] || letter), 'MP3');
        });

        if (!hasAny) {
          body.innerHTML = '<div style="text-align:center;padding:24px;color:var(--text-muted)">CDN 清单中暂无可用资源包</div>';
          return;
        }
        body.innerHTML = html;

        // 异步刷新每行状态
        if (pdfGroups['all'])   _renderPackRow(dlg, 'pdf-all',   pdfGroups['all']);
        if (pdfGroups['white']) _renderPackRow(dlg, 'pdf-white', pdfGroups['white']);
        bookLetters.forEach(function (letter) {
          if (mp3Groups[letter]) _renderPackRow(dlg, 'mp3-' + letter, mp3Groups[letter]);
        });

      }).catch(function (err) {
        console.error('[SongResources] showDialog 加载失败:', err);
        var body = dlg.mask.querySelector('#sgResDlgBody');
        if (!body) return;
        body.innerHTML =
          '<div style="padding:10px 0 6px;color:#e53e3e;font-size:13px">加载失败：' + err.message + '</div>' +
          '<div style="font-size:12px;color:var(--text-muted);margin-bottom:6px">所有服务器不可用，可手动输入地址重试：</div>' +
          '<div style="display:flex;gap:6px;align-items:center">' +
            '<input id="sgResCustomUrl" type="url" placeholder="https://pub-xxx.r2.dev"' +
              ' style="flex:1;padding:5px 8px;border:1px solid var(--border);border-radius:6px;' +
              'font-size:12px;background:var(--bg-card,var(--bg));color:var(--text);min-width:0;outline:none">' +
            '<button id="sgResCustomUrlBtn" class="action-btn primary" style="white-space:nowrap">连接</button>' +
          '</div>';
        body.querySelector('#sgResCustomUrlBtn').addEventListener('click', function () {
          var input = body.querySelector('#sgResCustomUrl');
          var url = (input.value || '').trim().replace(/\/$/, '');
          if (!url) { input.focus(); return; }
          _r2BestCache = url;
          _manifestCache = null;
          _doLoad();
        });
        // 回车也触发
        body.querySelector('#sgResCustomUrl').addEventListener('keydown', function (e) {
          if (e.key === 'Enter') body.querySelector('#sgResCustomUrlBtn').click();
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
      if (action === 'delete')          _startPackOp(rowKey, dlg, true);
      if (action === 'pause-download')  _pauseDownload(rowKey);
      if (action === 'resume-download') _resumeDownload(rowKey, dlg, null);
    });
  }

  // rowKey 格式："mp3-d" | "pdf-all" | "pdf-white"
  function _resolvePacksForRow(rowKey, allPacks) {
    var parts = rowKey.split('-');           // ['mp3','d'] | ['pdf','all'] | ['pdf','white']
    var type   = parts[0];                  // 'mp3' | 'pdf'
    var letter = parts.slice(1).join('-');  // 'd' | 'all' | 'white'
    return allPacks.filter(function (p) {
      if (type === 'mp3')       return p.type === 'mp3'       && p.bookLetter === letter;
      if (letter === 'white')   return p.type === 'pdf-white';
      if (letter === 'all')     return p.type === 'pdf'       && p.bookLetter === 'all';
      return p.type === 'pdf' && p.bookLetter === letter;
    });
  }

  function _startPackOp(rowKey, dlg, isDelete) {
    getManifest().then(function (manifest) {
      var packs     = _resolvePacksForRow(rowKey, manifest.packs || []);
      var actionsEl = dlg.mask.querySelector('#sgResActions-' + rowKey);
      if (!packs.length || !actionsEl) return;

      if (isDelete) {
        if (actionsEl) actionsEl.innerHTML = '<span style="font-size:12px;color:var(--text-muted)">删除中…</span>';
        Promise.all(packs.map(function (p) { return deletePack(p.id); })).then(function () {
          // 回收 ObjectURL
          packs.forEach(function (p) {
            var prefix = p.type === 'mp3'
              ? 'resource/MP3/' + p.bookLetter + '/'
              : p.type === 'pdf-white'
                ? 'resource/white/'
                : 'resource/' + (p.book || p.bookLetter) + '/';
            Object.keys(_objectUrls).forEach(function (k) {
              if (k.startsWith(prefix)) { URL.revokeObjectURL(_objectUrls[k]); delete _objectUrls[k]; }
            });
          });
          _renderPackRow(dlg, rowKey, packs);
        }).catch(function (err) {
          console.error('[SongResources] 删除失败:', err);
          if (actionsEl) actionsEl.innerHTML = '<span style="color:#e53e3e;font-size:12px">删除失败</span>';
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
      _attachDownloadUI(rowKey, dlg);

      Promise.all(packs.map(function (p) {
        return isPackInstalled(p.id).then(function (ok) { return ok ? null : p; });
      })).then(function (arr) {
        var needPacks = arr.filter(Boolean);
        var state = _activeDownloads[rowKey];
        if (!state) return;
        state.packCount = needPacks.length;
        if (state.onUpdate) state.onUpdate(0, 0, 0, needPacks.length);

        var idx = 0;
        function next() {
          if (idx >= needPacks.length) {
            _needsReload = true; // 标记资源已变更
            delete _activeDownloads[rowKey];
            _updateFloatingIndicator();
            if (_resourcesDlg) _renderPackRow(_resourcesDlg, rowKey, packs);
            return;
          }
          var pack = needPacks[idx++];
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
            // ratio === -1 表示重试通知
            if (ratio === -1) {
              var retryMatch = (stage || '').match(/^retry:(\d+):(\d+)$/);
              if (retryMatch && s.onUpdate) {
                s.onUpdate(s.progress, 0, s.packIdx, s.packCount, null, 'retry:' + retryMatch[1] + ':' + retryMatch[2]);
              }
              return;
            }
            s.progress  = Math.round((baseRatio + ratio / needPacks.length) * 100);
            s.speedKBs  = speedKBs || 0;
            s.stage     = stage || 'download';
            if (s.onUpdate) s.onUpdate(s.progress, s.speedKBs, s.packIdx, s.packCount, null, s.stage);
            _updateFloatingIndicator();
          }, packAc ? packAc.signal : null)
          .then(function () {
            return idbDelPartial(pack.id);
          })
          .then(next)
          .catch(function (err) {
            var s = _activeDownloads[rowKey];
            if (!s) return;
            // 用户主动暂停：s.paused 已在 _pauseDownload 中同步设为 true
            if (s.paused) return; // UI 已更新，仅需等待用户点继续
            console.error('[SongResources] 下载失败:', err);
            if (s.onUpdate) s.onUpdate(s.progress, 0, s.packIdx, s.packCount, err.message || '网络错误');
            delete _activeDownloads[rowKey];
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
  function _resumeDownload(rowKey, dlg, allPacks) {
    var st = _activeDownloads[rowKey];
    if (!st || !st.paused) return;
    st.paused = false;
    // 重建 AbortController
    var ac = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    st.abortController = ac;
    _attachDownloadUI(rowKey, dlg);

    // 找到还未安装的包（从当前 packIdx 开始）
    getManifest().then(function (manifest) {
      var packs = _resolvePacksForRow(rowKey, manifest.packs || []);
      return Promise.all(packs.map(function (p) {
        return isPackInstalled(p.id).then(function (ok) { return ok ? null : p; });
      }));
    }).then(function (arr) {
      var needPacks = arr.filter(Boolean);
      var st2 = _activeDownloads[rowKey];
      if (!st2) return;
      st2.packCount = needPacks.length;

      var idx = 0;
      function next() {
        if (idx >= needPacks.length) {
          delete _activeDownloads[rowKey];
          _updateFloatingIndicator();
          // 刷新所有已注册的弹框行
          if (_resourcesDlg) {
            getManifest().then(function (manifest) {
              var packs2 = _resolvePacksForRow(rowKey, manifest.packs || []);
              _renderPackRow(_resourcesDlg, rowKey, packs2);
            });
          }
          return;
        }
        var pack = needPacks[idx++];
        var s = _activeDownloads[rowKey];
        if (!s || s.paused) return;
        s.packIdx = idx;
        var packAc = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        s.abortController = packAc;
        var baseRatio = (idx - 1) / needPacks.length;
        return _downloadPackWithRetry(pack, function (ratio, speedKBs, stage) {
          var ss = _activeDownloads[rowKey];
          if (!ss) return;
          if (ratio === -1) {
            var retryMatch = (stage || '').match(/^retry:(\d+):(\d+)$/);
            if (retryMatch && ss.onUpdate) ss.onUpdate(ss.progress, 0, ss.packIdx, ss.packCount, null, 'retry:' + retryMatch[1] + ':' + retryMatch[2]);
            return;
          }
          ss.progress  = Math.round((baseRatio + ratio / needPacks.length) * 100);
          ss.speedKBs  = speedKBs || 0;
          ss.stage     = stage || 'download';
          if (ss.onUpdate) ss.onUpdate(ss.progress, ss.speedKBs, ss.packIdx, ss.packCount, null, ss.stage);
          _updateFloatingIndicator();
        }, packAc ? packAc.signal : null)
        .then(function () { return idbDelPartial(pack.id); })
        .then(next)
        .catch(function (err) {
          var ss = _activeDownloads[rowKey];
          if (!ss) return;
          // 用户主动暂停：ss.paused 已在 _pauseDownload 中同步设置
          if (ss.paused) return;
          console.error('[SongResources] 继续下载失败:', err);
          if (ss.onUpdate) ss.onUpdate(ss.progress, 0, ss.packIdx, ss.packCount, err.message || '网络错误');
          delete _activeDownloads[rowKey];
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
      '" data-rowkey="' + rowKey + '" style="padding:1px 6px;font-size:11px;margin-left:4px">' +
      (isPaused ? '▶' : '⏸') + '</button>';
    actionsEl.innerHTML =
      '<progress id="sgResProg-' + rowKey + '" max="100" value="' + state.progress +
      '" style="width:70px;vertical-align:middle"></progress>' + pauseBtnHtml;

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
   * 将 IndexedDB 中所有已下载资源打包成 zip blob
   * onProgress(0~1) 进度回调
   */
  function exportBackup(onProgress) {
    return ensureJSZip().then(function () {
      return openDb();
    }).then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction([STORE_FILES, STORE_PACKS], 'readonly');
        var fileKeys = [];
        var packMeta = {};
        var allPackVals = [];
        var allPackKeys = [];
        var pending = 2;
        function done() { if (--pending === 0) resolve({ fileKeys: fileKeys, packMeta: packMeta }); }

        var fkReq = tx.objectStore(STORE_FILES).getAllKeys();
        fkReq.onsuccess = function () { fileKeys = fkReq.result || []; done(); };
        fkReq.onerror   = function () { reject(fkReq.error); };

        // 读取 packs store：getAllKeys + getAll 不能保证顺序，改用 cursor
        var packCursor = tx.objectStore(STORE_PACKS).openCursor();
        packCursor.onsuccess = function (e) {
          var cursor = e.target.result;
          if (cursor) { packMeta[cursor.key] = cursor.value; cursor.continue(); }
          else { done(); }
        };
        packCursor.onerror = function () { reject(packCursor.error); };

        tx.onerror = function () { reject(tx.error); };
      });
    }).then(function (data) {
      if (data.fileKeys.length === 0) return Promise.reject(new Error('没有已下载的资源，无需备份'));
      var zip = new win.JSZip();
      zip.file('sg-backup-meta.json', JSON.stringify(data.packMeta));

      var total = data.fileKeys.length;
      var done  = 0;
      function readNext() {
        if (done >= total) return Promise.resolve();
        var key = data.fileKeys[done];
        return idbGet(STORE_FILES, key).then(function (buf) {
          if (buf) {
            try {
              zip.file(key, buf);
            } catch (allocErr) {
              zip = null; // 释放已积累内存，帮助 GC
              var msg = (allocErr.message || '').toLowerCase();
              if (msg.indexOf('allocat') !== -1 || msg.indexOf('memory') !== -1) {
                throw new Error('内存不足，无法打包备份（共 ' + total + ' 个文件），请关闭其他应用后重试');
              }
              throw allocErr;
            }
          }
          done++;
          if (onProgress) onProgress(done / total * 0.6);
          return readNext();
        });
      }
      return readNext().then(function () {
        // 不压缩（MP3/PDF 已经是压缩格式）
        return zip.generateAsync({ type: 'blob', compression: 'STORE' }, function (meta) {
          if (onProgress) onProgress(0.6 + meta.percent / 100 * 0.35);
        }).catch(function (e) {
          if (e && (e.message || '').toLowerCase().indexOf('allocat') !== -1) {
            throw new Error('内存不足，无法生成备份 ZIP，请关闭其他应用后重试');
          }
          throw e;
        });
      });
    });
  }

  // ── 备份导入 ──────────────────────────────────────────────────────────────

  /**
   * 从 zip 文件恢复资源到 IndexedDB
   * file — File 对象
   * onProgress(0~1) 进度回调
   * 返回 Promise<{fileCount, packCount}>
   */
  function importBackup(file, onProgress) {
    return ensureJSZip().then(function () {
      if (file.arrayBuffer) return file.arrayBuffer();
      return new Promise(function (resolve, reject) {
        var fr = new FileReader();
        fr.onload  = function (e) { resolve(e.target.result); };
        fr.onerror = reject;
        fr.readAsArrayBuffer(file);
      });
    }).then(function (buf) {
      return new win.JSZip().loadAsync(buf);
    }).then(function (zip) {
      var metaFile = zip.file('sg-backup-meta.json');
      return (metaFile ? metaFile.async('string') : Promise.resolve('{}')).then(function (metaStr) {
        var packMeta = {};
        try { packMeta = JSON.parse(metaStr || '{}'); } catch (e) {}
        var fileNames = Object.keys(zip.files).filter(function (n) {
          return !zip.files[n].dir && n !== 'sg-backup-meta.json';
        });
        var total = fileNames.length;
        var done  = 0;
        var entries = [];
        function nextFile() {
          if (done >= total) return Promise.resolve();
          var name = fileNames[done++];
          return zip.files[name].async('arraybuffer').then(function (buf) {
            entries.push({ key: name.replace(/^\/+/, ''), buf: buf });
            if (onProgress) onProgress(done / total * 0.85);
            return nextFile();
          });
        }
        return nextFile().then(function () {
          return idbPutFiles(entries);
        }).then(function () {
          var promises = Object.keys(packMeta).map(function (packId) {
            return idbPut(STORE_PACKS, packId, packMeta[packId]);
          });
          return Promise.all(promises);
        }).then(function () {
          // 清空 ObjectURL 缓存，让下次访问重建
          Object.keys(_objectUrls).forEach(function (k) { URL.revokeObjectURL(_objectUrls[k]); });
          _objectUrls = {};
          if (onProgress) onProgress(1);
          return { fileCount: entries.length, packCount: Object.keys(packMeta).length };
        });
      });
    });
  }

  // ── 按需提示下载 ──────────────────────────────────────────────────────────

  var _promptShown = {};
  // type: 'mp3' | 'pdf'（默认 'mp3'）
  function promptDownload(bookLetter, type) {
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
        '<div style="font-size:13px;color:var(--text-muted);margin-bottom:16px">此诗歌本的 ' + typeName + ' 尚未下载，<br>前往资源管理下载后可离线使用。</div>' +
        '<div style="display:flex;gap:8px;justify-content:flex-end">' +
          '<button id="sgResPromptCancel" class="action-btn">稍后</button>' +
          '<button id="sgResPromptOk" class="action-btn primary">前往下载</button>' +
        '</div>' +
      '</div>',
    });
    if (!dlg) return;
    dlg.mask.querySelector('#sgResPromptCancel').addEventListener('click', function () {
      _promptShown[key] = false;
      dlg.close();
    });
    dlg.mask.querySelector('#sgResPromptOk').addEventListener('click', function () {
      dlg.close();
      showDialog();
    });
  }

  // ── 暴露 ──────────────────────────────────────────────────────────────────

  win.SongResources = {
    getManifest:     getManifest,
    getBookStatus:   getBookStatus,
    isPackInstalled: isPackInstalled,
    downloadPack:    downloadPack,
    deletePack:      deletePack,
    resolveAudio:    resolveAudio,
    resolvePdf:      resolvePdf,
    revokeUrl:       revokeUrl,
    showDialog:      showDialog,
    promptDownload:  promptDownload,
    exportBackup:    exportBackup,
    importBackup:    importBackup,
  };

}(window));
