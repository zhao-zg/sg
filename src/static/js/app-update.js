/**
 * APK 内部更新功能
 * 支持应用内下载和安装APK
 */
(function() {
    'use strict';

    // ==================== 公共工具函数 ====================
    
    // 获取 CapacitorHttp（兼容多种访问方式）
    function getCapacitorHttp() {
        if (!window.Capacitor) return null;
        if (window.Capacitor.CapacitorHttp) return window.Capacitor.CapacitorHttp;
        if (window.Capacitor.Plugins) {
            if (window.Capacitor.Plugins.CapacitorHttp) return window.Capacitor.Plugins.CapacitorHttp;
            if (window.Capacitor.Plugins.Http) return window.Capacitor.Plugins.Http;
        }
        return null;
    }
    
    // 使用 CapacitorHttp 下载文件（返回 Blob）
    async function downloadWithCapacitorHttp(url, options) {
        var CapacitorHttp = getCapacitorHttp();
        if (!CapacitorHttp) throw new Error('CapacitorHttp 不可用');
        
        var httpResponse = await CapacitorHttp.get({
            url: url,
            responseType: 'blob',
            connectTimeout: options.connectTimeout || 60000,
            readTimeout: options.readTimeout || 120000,
            headers: options.headers || {}
        });
        
        if (httpResponse.status !== 200 && httpResponse.status !== 206) {
            throw new Error('HTTP ' + httpResponse.status);
        }
        
        if (httpResponse.data instanceof Blob) return httpResponse.data;
        if (typeof httpResponse.data === 'string') {
            var binaryString = atob(httpResponse.data);
            var bytes = new Uint8Array(binaryString.length);
            for (var i = 0; i < binaryString.length; i++) {
                bytes[i] = binaryString.charCodeAt(i);
            }
            return new Blob([bytes], { type: options.mimeType || 'application/octet-stream' });
        }
        throw new Error('未知的响应数据类型');
    }
    
    // 模拟下载进度动画（CapacitorHttp 降级时使用，ease-out cubic 曲线）
    function simulateDownloadProgress(onProgress, fromPct, toPct, estimatedMs) {
        var stopped = false;
        var startTime = Date.now();
        function tick() {
            if (stopped) return;
            var elapsed = Date.now() - startTime;
            var t = Math.min(elapsed / estimatedMs, 0.99);
            var eased = 1 - Math.pow(1 - t, 3);
            var pct = Math.round(fromPct + eased * (toPct - fromPct));
            onProgress('下载中...', pct, 0, 0);
            setTimeout(tick, 400);
        }
        setTimeout(tick, 400);
        return function stop() { stopped = true; };
    }

    // 下载 APK 文件，优先使用 fetch 流式读取（实时进度+速度），失败时降级到 CapacitorHttp
    async function downloadApkBlob(downloadUrl, onProgress) {
        if (onProgress) onProgress('正在连接...', 8, 0, 0);

        // ── 优先：fetch 流式（逐 chunk 读取，实时进度和速度）
        try {
            var response = await fetch(downloadUrl, { cache: 'no-cache' });
            if (!response.ok) throw new Error('HTTP ' + response.status);

            var contentLength = parseInt(response.headers.get('content-length') || '0', 10);

            if (response.body) {
                var reader = response.body.getReader();
                var chunks = [];
                var received = 0;
                var spT0 = Date.now(), spBytes = 0, spKBs = 0;

                for (;;) {
                    var _r = await reader.read();
                    if (_r.done) break;
                    var chunk = _r.value;
                    chunks.push(chunk);
                    received += chunk.length;
                    spBytes += chunk.length;
                    var now = Date.now(), dt = now - spT0;
                    if (dt >= 700) {
                        spKBs = Math.round(spBytes / dt * 1000 / 1024);
                        spBytes = 0; spT0 = now;
                    }
                    if (onProgress) {
                        var pct = contentLength
                            ? Math.min(Math.round(received / contentLength * 68) + 10, 78)
                            : 30;
                        onProgress('下载中...', pct, spKBs, received);
                    }
                }

                var blob = new Blob(chunks, { type: 'application/vnd.android.package-archive' });
                return { blob: blob, size: blob.size };
            }
            // body 不可读（极老 WebView），走降级
        } catch (fetchErr) {
            console.warn('[APK下载] fetch 流式失败，降级到 CapacitorHttp:', fetchErr.message);
        }

        // ── 降级：CapacitorHttp（不支持流式，使用模拟进度动画）
        var CapacitorHttp = getCapacitorHttp();
        if (!CapacitorHttp) throw new Error('CapacitorHttp 不可用');
        if (onProgress) onProgress('正在下载...', 8, 0, 0);
        var stopSimulate = simulateDownloadProgress(onProgress, 8, 72, 120000);
        try {
            var blob2 = await downloadWithCapacitorHttp(downloadUrl, {
                connectTimeout: 60000,
                readTimeout: 300000,
                mimeType: 'application/vnd.android.package-archive'
            });
            stopSimulate();
            return { blob: blob2, size: blob2.size };
} catch (e) {
            stopSimulate();
            throw e;
        }
    }

    // APK 候选源列表缓存（测速后按响应时间升序），供运行中体检切源使用。
    // 每次 downloadApk 开始时重置；单源或无切换能力时保持 null。
    var _apkSourceList = null;

    // 运行中体检 + 自动切源的多源流式下载（仅 Capacitor fetch 主路径）。
    // candidates: [{name, url}]，已按响应时间升序（第一个为最优）。
    // 每个候选启动流式下载，累计到同一 Blob；若某源持续过慢则 Abort 并
    // 用 Range 从已下载字节续传到下一候选，避免重下。
    // 返回 { blob, size }；全部候选失败才抛错。
    // opts: { minBytes, slowKBs, slowWindows, windowMs } 可覆盖体检阈值（便于测试/调优）。
    async function downloadApkSmartBlob(candidates, onProgress, opts) {
        var allChunks  = [];
        var received   = 0;            // 跨源累计已下载字节
        var contentLength = 0;         // 文件总长度（首次响应时确定）
        var lastErr    = null;

        opts = opts || {};
        // 体检 / 切源参数（保守阈值，仅针对「几乎卡死/被限速」的场景）
        var SWITCH_MIN_BYTES = opts.minBytes   || 2 * 1024 * 1024; // 已下载 >2MB 才允许切换，避免小文件误判
        var SLOW_SPEED_KB    = opts.windowKBs  || 60;              // 单窗口均速 <60KB/s 记为慢
        var SWITCH_WINDOWS   = opts.slowWindows|| 3;               // 连续 N 个窗口慢才切换
        var WINDOW_MS        = opts.windowMs   || 2000;            // 体检窗口

        // 报告进度（沿用 downloadApkBlob 的 10~78 映射，最终由保存阶段补到 100）
        function reportProgress(msg, speedKBs) {
            if (!onProgress) return;
            var pct = contentLength ? Math.min(Math.round(received / contentLength * 68) + 10, 78) : 30;
            onProgress(msg || '下载中...', pct, speedKBs || 0, received);
        }

        for (var i = 0; i < candidates.length; i++) {
            var src     = candidates[i];
            var isLast  = (i === candidates.length - 1);
            var aborted = false;       // 主动切源标志
            var ac      = null;
            if (typeof AbortController !== 'undefined') ac = opts.controller || new AbortController();

            // 该源体检状态
            var winBytes = 0, winPrev = 0, winT0 = Date.now(), slowStreak = 0, healthTimer = null;

            reportProgress('正在使用 ' + src.name + ' 下载...', 0);

            try {
                var headers = {};
                if (received > 0) headers['Range'] = 'bytes=' + received + '-';
                var request = { cache: 'no-cache', headers: headers };
                if (ac) request.signal = ac.signal;

                var response = await fetch(src.url, request);
                if (response.status !== 200 && response.status !== 206) throw new Error('HTTP ' + response.status);
                if (!contentLength) {
                    var rawCl = parseInt(response.headers.get('content-length') || '0', 10);
                    contentLength = rawCl + (response.status === 206 ? received : 0);
                }
                var reader = response.body ? response.body.getReader() : null;
                if (!reader) throw new Error('响应体不可读');

                // 仅非最后候选时启用运行中体检（最后候选应尽力下载到底）
                if (!isLast && ac) {
                    healthTimer = setInterval(function () {
                        var now = Date.now();
                        var dt  = (now - winT0) / 1000;
                        if (dt <= 0) return;
                        var speedKB = (winBytes - winPrev) / dt / 1024;
                        winPrev = winBytes; winT0 = now;
                        if (received >= SWITCH_MIN_BYTES && speedKB < SLOW_SPEED_KB) {
                            slowStreak++;
                            if (slowStreak >= SWITCH_WINDOWS) {
                                console.warn('[APK下载] ' + src.name + ' 速度过慢(' + speedKB.toFixed(0) + 'KB/s)，切换线路');
                                aborted = true;
                                if (ac) ac.abort();
                            }
                        } else {
                            slowStreak = 0;
                        }
                    }, WINDOW_MS);
                }

                var spT0 = Date.now(), spBytes = 0;
                for (;;) {
                    var r = await reader.read();
                    if (r.done) break;
                    allChunks.push(r.value);
                    received += r.value.length;
                    winBytes += r.value.length;
                    spBytes  += r.value.length;
                    var now = Date.now(), dt = now - spT0;
                    if (dt >= 700) {
                        reportProgress('下载中...', Math.round(spBytes / dt * 1000 / 1024));
                        spBytes = 0; spT0 = now;
                    }
                    if (aborted) break;
                }
                if (healthTimer) { clearInterval(healthTimer); healthTimer = null; }

                if (aborted) {
                    console.log('[APK下载] 已切到下一个线路，当前进度 ' + (contentLength ? (received / contentLength * 100).toFixed(1) : received) + '%');
                    continue; // 切到下一候选，从 received 续传
                }

                // 下载完成
                reportProgress('下载中...', 0);
                var blob = new Blob(allChunks, { type: 'application/vnd.android.package-archive' });
                return { blob: blob, size: blob.size };
            } catch (e) {
                if (healthTimer) { clearInterval(healthTimer); healthTimer = null; }
                if (aborted) {
                    // 主动切源：正常进入下一候选
                    continue;
                }
                lastErr = e;
                console.warn('[APK下载] 线路 ' + src.name + ' 失败:', e.message);
            }
        }

        if (lastErr) throw lastErr;
        throw new Error('所有下载线路均不可用');
    }

    // 分块写入文件（Capacitor Filesystem），避免整体 base64 转换 ~155MB 字符串经桥 OOM
    async function saveToFilesystemChunked(filepath, blob, directory, onProgress, checkCancelled) {
        var Filesystem = window.Capacitor.Plugins.Filesystem;
        if (!Filesystem) throw new Error('Filesystem 插件未加载');

        var dirPath = filepath.substring(0, filepath.lastIndexOf('/'));
        if (dirPath) {
            try {
                await Filesystem.mkdir({ path: dirPath, directory: directory, recursive: true });
            } catch (e) { }
        }

        // 先删除已有文件，防止 append 追加到旧数据后面
        if (checkCancelled) checkCancelled();
        try { await Filesystem.deleteFile({ path: filepath, directory: directory }); } catch (e) { }

        var WRITE_CHUNK = 512 * 1024; // 512 KB 原始数据 → base64 约 680 KB
        var offset = 0;
        var size = blob.size;
        var first = true;

        while (offset < size) {
            if (checkCancelled) checkCancelled();
            var end = Math.min(offset + WRITE_CHUNK, size);
            var chunkBuf = await blob.slice(offset, end).arrayBuffer();
            if (checkCancelled) checkCancelled();
            var bytes = new Uint8Array(chunkBuf);
            var binary = '';
            var inner = 8192;
            for (var i = 0; i < bytes.length; i += inner) {
                binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + inner, bytes.length)));
            }
            await Filesystem.writeFile({
                path: filepath,
                data: btoa(binary),
                directory: directory,
                recursive: true,
                append: !first,
            });
            first = false;
            offset = end;
            if (onProgress) onProgress(Math.round((offset / size) * 100));
        }

        if (checkCancelled) checkCancelled();
        var getUriResult = await Filesystem.getUri({ path: filepath, directory: directory });
        return getUriResult.uri;
    }

    // ==================== 版本检查竞速缓存 ====================
    // 缓存 Cloudflare 版本检查结果，避免每次打开对话框都重新竞速
    var _cfVersionCache = null;      // { serverUrl, versionInfo, timestamp, netType }
    var _CF_CACHE_TTL = 5 * 60 * 1000;  // 5 分钟有效期

    function _getNetType() {
        var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
        return conn ? (conn.type || conn.effectiveType || 'unknown') : 'unknown';
    }

    // ==================== AppUpdate 对象 ====================

    const AppUpdate = {
        config: {
            versionUrl: null,
            currentVersion: null,
            get mirrors() {
                return (window.CX_SERVERS && window.CX_SERVERS.githubMirrors) || [];
            }
        },
        isCapacitor: false,

        init: function() {
            this.isCapacitor = window.Capacitor && window.Capacitor.isNativePlatform();
            if (!this.isCapacitor) return;
            console.log('[更新] 初始化更新模块');
            this.cleanupOldApks();
            this.loadConfig();
        },

        // 清理上次更新遗留的 APK 文件（安装完成后重启时执行）
        cleanupOldApks: async function() {
            var Filesystem = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem;
            if (!Filesystem) return;
            var dirs = [
                { dir: 'EXTERNAL', path: 'Download' },
                { dir: 'CACHE',    path: 'downloads' },
                { dir: 'DATA',     path: 'downloads' }
            ];
            for (var i = 0; i < dirs.length; i++) {
                try {
                    var result = await Filesystem.readdir({ path: dirs[i].path, directory: dirs[i].dir });
                    var files = result && result.files;
                    if (!files) continue;
                    for (var j = 0; j < files.length; j++) {
                        var entry = files[j];
                        var name = typeof entry === 'string' ? entry : (entry && entry.name);
                        if (name && name.endsWith('.apk')) {
                            try {
                                await Filesystem.deleteFile({ path: dirs[i].path + '/' + name, directory: dirs[i].dir });
                                console.log('[更新] 已清理旧 APK:', name);
                            } catch (e) { /* 删除失败忽略 */ }
                        }
                    }
                } catch (e) { /* 目录不存在忽略 */ }
            }
        },

        loadConfig: function() {
            // 优先从 localStorage 读取已缓存的版本号（Capacitor 启动时由 App.getInfo() 写入）
            var self = this;
            var cached = null;
            try { cached = localStorage.getItem('cx_apk_version'); } catch(e) {}
            if (cached) {
                self.config.currentVersion = cached;
                console.log('[更新] 当前版本 (cached):', cached);
                return Promise.resolve();
            }
            // 降级：尝试相对路径 fetch
            return fetch('./app_config.json', { cache: 'no-cache' })
                .then(function(response) {
                    if (!response.ok) throw new Error('HTTP ' + response.status);
                    return response.text();
                })
                .then(function(text) {
                    if (!text || !text.trim()) throw new Error('empty response');
                    var config = JSON.parse(text);
                    self.config.currentVersion = config.version;
                    console.log('[更新] 当前版本:', self.config.currentVersion);
                })
                .catch(function(error) { console.warn('[更新] 加载配置失败（已忽略）:', error.message || error); });
        },

        compareVersion: function(v1, v2) {
            if (v1 === '未知' || v2 === '未知') return null;
            var parts1 = v1.replace('v', '').split('.').map(function(n) { return parseInt(n) || 0; });
            var parts2 = v2.replace('v', '').split('.').map(function(n) { return parseInt(n) || 0; });
            for (var i = 0; i < Math.max(parts1.length, parts2.length); i++) {
                var p1 = parts1[i] || 0, p2 = parts2[i] || 0;
                if (p1 > p2) return 1;
                if (p1 < p2) return -1;
            }
            return 0;
        },

        downloadApk: async function(url, onProgress, onComplete, onError) {
            if (!window.Capacitor || !window.Capacitor.Plugins) {
                if (onError) onError(new Error('非 Capacitor 环境'));
                return;
            }
            
            var Filesystem = window.Capacitor.Plugins.Filesystem;
            if (!Filesystem) {
                if (onError) onError(new Error('Filesystem 插件未加载'));
                return;
            }
            
            var CapacitorHttp = getCapacitorHttp();
            var filename = url.split('/').pop();
            var saveAttempts = [
                { dir: 'EXTERNAL', path: 'Download/' + filename, name: 'Download 目录' },
                { dir: 'CACHE', path: 'downloads/' + filename, name: '缓存目录' },
                { dir: 'DATA', path: 'downloads/' + filename, name: '数据目录' }
            ];
            
            try {
var blob, downloadUrl;
            var startDownloadTime = Date.now();
            var isGitHubUrl = url.indexOf('github.com') !== -1 || url.indexOf('githubusercontent.com') !== -1;
            // 重置候选源缓存，每次下载独立
            _apkSourceList = null;
                
                if (CapacitorHttp) {
                    if (isGitHubUrl) {
                        // GitHub URL：测速选择最快线路
                        console.log('[APK下载] GitHub URL，使用快速测速策略');
                        if (onProgress) onProgress('正在选择最快线路...', 0, 0, 0);
                        
                        var downloadSources = [{ name: '线路 1', url: url }];
                        this.config.mirrors.forEach(function(mirror, index) {
                            downloadSources.push({ name: '线路 ' + (index + 2), url: mirror + url });
                        });
                        
                        // 竞速测速
                        var testPromises = downloadSources.map(function(source) {
                            return new Promise(function(resolve) {
                                var startTime = Date.now();
                                var timeout = setTimeout(function() {
                                    resolve({ source: source, responseTime: Infinity, success: false });
                                }, 5000);
                                
                                CapacitorHttp.get({
                                    url: source.url,
                                    headers: { 'Range': 'bytes=0-102399' },
                                    connectTimeout: 5000,
                                    readTimeout: 5000
                                }).then(function(response) {
                                    clearTimeout(timeout);
                                    var responseTime = Date.now() - startTime;
                                    if (response.status === 200 || response.status === 206) {
                                        console.log('[测速]', source.name, ':', responseTime, 'ms');
                                        resolve({ source: source, responseTime: responseTime, success: true });
                                    } else {
                                        resolve({ source: source, responseTime: Infinity, success: false });
                                    }
                                }).catch(function() {
                                    clearTimeout(timeout);
                                    resolve({ source: source, responseTime: Infinity, success: false });
                                });
                            });
                        });
                        
                        // 等待最快的源
                        var fastestSource = null, fastestTime = Infinity;
                        var racePromise = Promise.race(testPromises.map(function(p) {
                            return p.then(function(r) { return r.success ? r : new Promise(function(){}); });
                        }));
                        
                        var quickResult = await Promise.race([
                            racePromise,
                            new Promise(function(resolve) { setTimeout(function() { resolve(null); }, 2000); })
                        ]);
                        
                        if (quickResult && quickResult.success) {
                            fastestSource = quickResult.source;
                            fastestTime = quickResult.responseTime;
                        } else {
                            var testResults = await Promise.all(testPromises);
                            testResults.forEach(function(r) {
                                if (r.success && r.responseTime < fastestTime) {
                                    fastestTime = r.responseTime;
                                    fastestSource = r.source;
                                }
                            });
                        }
                        
                        if (!fastestSource) throw new Error('所有下载线路都不可用');
                        
                        console.log('[APK下载] 选择:', fastestSource.name, '(', fastestTime, 'ms)');
                        downloadUrl = fastestSource.url;

                        // 聚合全部可达候选（按响应时间升序），供运行中体检切源
                        var ghResults = await Promise.all(testPromises);
                        _apkSourceList = ghResults
                            .filter(function(r) { return r.success; })
                            .sort(function(a, b) { return a.responseTime - b.responseTime; })
                            .map(function(r) { return r.source; });
                    } else {
                        // 非 GitHub URL（如 Cloudflare），多地址时测速选最快
                        var CF_SERVERS = (window.CX_SERVERS && window.CX_SERVERS.appPages) || [];
                        // 构建候选列表：从 URL 中提取 APK 文件名，拼接每个服务器
                        var apkFileName = url.split('/').pop();
                        var cfCandidates = [];
                        for (var ci = 0; ci < CF_SERVERS.length; ci++) {
                            var cfBase = CF_SERVERS[ci].replace(/\/$/, '');
                            cfCandidates.push({ name: 'CF线路 ' + (ci + 1), url: cfBase + '/' + apkFileName });
                        }
                        // 去重（避免原始 URL 重复）
                        var seen = {};
                        cfCandidates = cfCandidates.filter(function(s) {
                            if (seen[s.url]) return false;
                            seen[s.url] = true;
                            return true;
                        });

                        if (cfCandidates.length > 1 && CapacitorHttp) {
                            // 多地址：测速选最快
                            console.log('[APK下载] Cloudflare 多地址，测速选择最快线路');
                            if (onProgress) onProgress('正在选择最快线路...', 0, 0, 0);

                            var cfTestPromises = cfCandidates.map(function(source) {
                                return new Promise(function(resolve) {
                                    var st = Date.now();
                                    var tmo = setTimeout(function() {
                                        resolve({ source: source, responseTime: Infinity, success: false });
                                    }, 5000);
                                    CapacitorHttp.get({
                                        url: source.url,
                                        headers: { 'Range': 'bytes=0-102399' },
                                        connectTimeout: 5000,
                                        readTimeout: 5000
                                    }).then(function(resp) {
                                        clearTimeout(tmo);
                                        var elapsed = Date.now() - st;
                                        if (resp.status === 200 || resp.status === 206) {
                                            console.log('[测速]', source.name, ':', elapsed, 'ms');
                                            resolve({ source: source, responseTime: elapsed, success: true });
                                        } else {
                                            resolve({ source: source, responseTime: Infinity, success: false });
                                        }
                                    }).catch(function() {
                                        clearTimeout(tmo);
                                        resolve({ source: source, responseTime: Infinity, success: false });
                                    });
                                });
                            });

                            var cfRacing = Promise.race(cfTestPromises.map(function(p) {
                                return p.then(function(r) { return r.success ? r : new Promise(function(){}); });
                            }));
                            var cfQuick = await Promise.race([
                                cfRacing,
                                new Promise(function(resolve) { setTimeout(function() { resolve(null); }, 2000); })
                            ]);

                            var cfBest = null, cfBestTime = Infinity;
                            if (cfQuick && cfQuick.success) {
                                cfBest = cfQuick.source;
                                cfBestTime = cfQuick.responseTime;
                            } else {
                                var cfResults = await Promise.all(cfTestPromises);
                                cfResults.forEach(function(r) {
                                    if (r.success && r.responseTime < cfBestTime) {
                                        cfBestTime = r.responseTime;
                                        cfBest = r.source;
                                    }
                                });
                            }

                            if (cfBest) {
                                console.log('[APK下载] Cloudflare 选择:', cfBest.name, '(', cfBestTime, 'ms)');
                                downloadUrl = cfBest.url;
                                // 聚合全部可达候选（按响应时间升序），供运行中体检切源
                                var cfAll = await Promise.all(cfTestPromises);
                                _apkSourceList = cfAll
                                    .filter(function(r) { return r.success; })
                                    .sort(function(a, b) { return a.responseTime - b.responseTime; })
                                    .map(function(r) { return r.source; });
                            } else {
                                console.log('[APK下载] Cloudflare 测速全失败，使用原始 URL');
                                downloadUrl = url;
                                _apkSourceList = null;
                            }
                        } else {
                            // 单地址或无 CapacitorHttp，直接下载
                            console.log('[APK下载] 直接下载:', url);
                            downloadUrl = url;
                        }
                    }
                    
                    var result;
                    if (_apkSourceList && _apkSourceList.length > 1) {
                        // 多候选：运行中体检 + 自动切源
                        result = await downloadApkSmartBlob(_apkSourceList, onProgress);
                    } else {
                        result = await downloadApkBlob(downloadUrl, onProgress);
                    }
                    blob = result.blob;
                    
                    var downloadTime = ((Date.now() - startDownloadTime) / 1000).toFixed(1);
                    console.log('[APK下载] 下载完成:', (result.size / 1024 / 1024).toFixed(2), 'MB, 耗时:', downloadTime, 's');
                    
                } else {
                    // 降级到镜像站（无 CapacitorHttp 时使用 fetch）
                    console.log('[APK下载] CapacitorHttp 不可用，使用 fetch 备用线路');
                    if (onProgress) onProgress('正在选择最快线路...', 0, 0, 0);
                    
                    // 构建候选下载列表
                    var isGitHubUrlFallback = url.indexOf('github.com') !== -1 || url.indexOf('githubusercontent.com') !== -1;
                    var fallbackSources = [];
                    if (isGitHubUrlFallback) {
                        // GitHub URL：原始 + 镜像
                        fallbackSources.push(url);
                        this.config.mirrors.forEach(function(mirror) {
                            fallbackSources.push(mirror + url);
                        });
                    } else {
                        // Cloudflare URL：多服务器候选
                        var CF_SRV = (window.CX_SERVERS && window.CX_SERVERS.appPages) || [];
                        var apkFn = url.split('/').pop();
                        if (CF_SRV.length > 1) {
                            CF_SRV.forEach(function(s) {
                                fallbackSources.push(s.replace(/\/$/, '') + '/' + apkFn);
                            });
                            // 去重
                            var seenU = {};
                            fallbackSources = fallbackSources.filter(function(u) {
                                if (seenU[u]) return false; seenU[u] = true; return true;
                            });
                        } else {
                            fallbackSources.push(url);
                        }
                    }
                    
                    if (fallbackSources.length > 1) {
                        // 并发 HEAD 测速选最快
                        var fbTests = fallbackSources.map(function(sUrl) {
                            return new Promise(function(resolve) {
                                var st = Date.now();
                                var tmo = setTimeout(function() { resolve({ url: sUrl, time: Infinity, ok: false }); }, 5000);
                                fetch(sUrl, { method: 'HEAD', cache: 'no-store' }).then(function(r) {
                                    clearTimeout(tmo);
                                    resolve({ url: sUrl, time: Date.now() - st, ok: r.ok || r.status === 206 });
                                }).catch(function() {
                                    clearTimeout(tmo);
                                    resolve({ url: sUrl, time: Infinity, ok: false });
                                });
                            });
                        });
                        // 2 秒竞速
                        var fbRacing = Promise.race(fbTests.map(function(p) {
                            return p.then(function(r) { return r.ok ? r : new Promise(function(){}); });
                        }));
                        var fbQuick = await Promise.race([
                            fbRacing,
                            new Promise(function(resolve) { setTimeout(function() { resolve(null); }, 2000); })
                        ]);
                        var fbBest = null, fbBestTime = Infinity;
                        if (fbQuick && fbQuick.ok) {
                            fbBest = fbQuick.url;
                            fbBestTime = fbQuick.time;
                        } else {
                            var fbAll = await Promise.all(fbTests);
                            fbAll.forEach(function(r) {
                                if (r.ok && r.time < fbBestTime) { fbBestTime = r.time; fbBest = r.url; }
                            });
                        }
                        if (fbBest) {
                            console.log('[APK下载] fetch 测速最快:', fbBest, '(', fbBestTime, 'ms)');
                            // 聚合全部可达候选（按响应时间升序），供运行中体检切源
                            var fbAllRes = await Promise.all(fbTests);
                            _apkSourceList = fbAllRes
                                .filter(function(r) { return r.ok; })
                                .sort(function(a, b) { return a.time - b.time; })
                                .map(function(r, idx) { return { name: '线路 ' + (idx + 1), url: r.url }; });
                            var resultFb;
                            if (_apkSourceList.length > 1) {
                                resultFb = await downloadApkSmartBlob(_apkSourceList, onProgress);
                                blob = resultFb.blob;
                            } else {
                                var response = await fetch(fbBest, { method: 'GET', cache: 'no-cache' });
                                if (!response.ok) throw new Error('HTTP ' + response.status);
                                blob = await response.blob();
                            }
                        } else {
                            throw new Error('所有下载线路都失败');
                        }
                    } else {
                        // 单地址直接下载
                        var response = await fetch(fallbackSources[0] || url, { method: 'GET', cache: 'no-cache' });
                        if (!response.ok) throw new Error('HTTP ' + response.status);
                        blob = await response.blob();
                    }
                }
                
                if (onProgress) onProgress('下载完成，正在保存...', 80, 0, blob.size);

                // 直接分块写入，不做整体 base64 转换，避免 ~155MB 字符串经 Capacitor 桥时 OOM
                var fileUri = null, savedDir = null;
                for (var i = 0; i < saveAttempts.length; i++) {
                    try {
                        fileUri = await saveToFilesystemChunked(
                            saveAttempts[i].path, blob, saveAttempts[i].dir,
                            function(pct) {
                                if (onProgress) onProgress('正在保存 (' + pct + '%)...', 80 + Math.round(pct * 0.15), 0, blob.size);
                            }
                        );
                        savedDir = saveAttempts[i].name;
                        console.log('[APK下载] 文件已保存到:', savedDir, fileUri);
                        break;
                    } catch (e) {
                        if (i === saveAttempts.length - 1) throw new Error('无法保存文件: ' + e.message);
                    }
                }
                
                if (!fileUri) throw new Error('文件保存失败');
                
                if (onProgress) onProgress('准备安装...', 95, 0, blob.size);
                
                // 安装 APK
                var installed = false;
                var ApkInstaller = window.Capacitor.Plugins && window.Capacitor.Plugins.ApkInstaller;
                
                if (ApkInstaller) {
                    try {
                        if (onProgress) onProgress('打开安装程序...', 98, 0, blob.size);
                        await ApkInstaller.install({ filePath: fileUri });
                        installed = true;
                    } catch (e) {
                        console.error('[APK安装] ApkInstaller 失败:', e);
                    }
                }
                
                if (!installed) {
                    alert('无法自动打开安装器\n\n文件已下载到: ' + savedDir + '\n文件: ' + filename + '\n\n请手动到文件管理器安装');
                }
                
                if (onProgress) onProgress('完成', 100, 0, blob.size);
                if (onComplete) onComplete();
                
            } catch (error) {
                console.error('[APK下载] 失败:', error);
                if (onError) onError(error);
            }
        }
    };

    // ==================== UI 工具函数 ====================
    
    // 获取主题颜色（从全局 THEME 或使用默认值）
    function getTheme() {
        return window.THEME || {
            brand: '#667eea',
            brandDark: '#5b7ce6',
            bg: 'linear-gradient(135deg, #667eea 0%, #5b7ce6 100%)',
            success: '#48bb78',
            successDark: '#38a169'
        };
    }
    
    // 实际运行版本：安装过热更时取热更版本（如 0.8.6），否则取安装包版本（如 0.8.0）。
    // 包更弹窗显示「当前版本」若只取安装包 versionName，0.8.6 用户会看到 0.8.0，以为版本先退回去了
    function preferRunningVersion(apkVersion) {
        try {
            if (window.CXHotUpdate && typeof window.CXHotUpdate.getState === 'function') {
                return Promise.resolve(window.CXHotUpdate.getState()).then(function(st) {
                    var av = (st && st.activeVersion) ? String(st.activeVersion) : '';
                    // 只认正式版号 X.Y.Z；开发版标签（如 0.9.1045-dev.3.abc）留给开发版通道处理，避免版本比较算出乱值
                    return /^\d+\.\d+\.\d+$/.test(av) ? av : apkVersion;
                }).catch(function() { return apkVersion; });
            }
        } catch (e) {}
        return Promise.resolve(apkVersion);
    }

    // 获取当前 APK 版本（异步）
    async function getCurrentApkVersion() {
        var version;
        try { version = localStorage.getItem('cx_apk_version'); } catch (_) {}
        var app = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
        if (app) {
            try {
                var info = await app.getInfo();
                if (info && info.version) {
                    version = info.version;
                    try { localStorage.setItem('cx_apk_version', version); } catch (_) {}
                }
            } catch (err) { console.warn('获取 Capacitor 版本失败:', err); }
        }
        // 原生插件和缓存均不可用时，热更引擎仍可独立提供实际运行版本。
        return preferRunningVersion(version || '未知');
    }
    
    // APK 下载进度对话框
    function showApkDownloadProgress(message, progress, speed, downloaded) {
        var THEME = getTheme();
        var dialogId = 'apkDownloadProgressDialog';
        var oldDialog = document.getElementById(dialogId);
        if (oldDialog) oldDialog.remove();
        
        var html = '<div style="position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.8); z-index: 10001; display: flex; align-items: center; justify-content: center; padding: 20px;" id="' + dialogId + '">';
        html += '<div style="background: white; border-radius: 12px; padding: 24px; max-width: 400px; width: 100%;">';
        html += '<h3 style="color: ' + THEME.brand + '; margin-bottom: 15px; font-size: 18px; text-align: center;">📱 正在下载 APK</h3>';
        html += '<p style="color: #666; margin-bottom: 10px; text-align: center; font-size: 14px;" id="apkProgressMessage">' + message + '</p>';
        
        html += '<p style="color: #999; margin-bottom: 15px; text-align: center; font-size: 12px;" id="apkProgressInfo">';
        if (speed > 0) html += '速度: ' + (speed >= 1024 ? (speed / 1024).toFixed(1) + ' MB/s' : speed + ' KB/s');
        if (downloaded > 0) {
            if (speed > 0) html += ' | ';
            html += '已下载: ' + (downloaded / 1024 / 1024).toFixed(2) + ' MB';
        }
        html += '</p>';
        
        html += '<div style="background: #e2e8f0; border-radius: 10px; height: 20px; overflow: hidden; margin-bottom: 10px;">';
        html += '<div id="apkProgressBar" style="background: ' + THEME.bg + '; height: 100%; width: ' + progress + '%; transition: width 0.3s;"></div>';
        html += '</div>';
        
        html += '<p style="color: #999; text-align: center; font-size: 12px;" id="apkProgressPercent">' + progress + '%</p>';
        html += '</div></div>';
        
        document.body.insertAdjacentHTML('beforeend', html);
        window.CX.lockOverlayScroll(document.getElementById(dialogId));
    }
    
    function updateApkDownloadProgress(message, progress, speed, downloaded) {
        var msgEl = document.getElementById('apkProgressMessage');
        var barEl = document.getElementById('apkProgressBar');
        var pctEl = document.getElementById('apkProgressPercent');
        var infoEl = document.getElementById('apkProgressInfo');
        
        if (msgEl) msgEl.textContent = message;
        if (barEl) barEl.style.width = progress + '%';
        if (pctEl) pctEl.textContent = progress + '%';
        
        if (infoEl) {
            var info = '';
            if (speed > 0) info += '速度: ' + (speed >= 1024 ? (speed / 1024).toFixed(1) + ' MB/s' : speed + ' KB/s');
            if (downloaded > 0) {
                if (info) info += ' | ';
                info += '已下载: ' + (downloaded / 1024 / 1024).toFixed(2) + ' MB';
            }
            infoEl.textContent = info || ' ';
        }
    }
    
    function closeApkDownloadProgress() {
        var dialog = document.getElementById('apkDownloadProgressDialog');
        if (dialog) dialog.remove();
    }
    
    // 显示 APK 更新对话框
    function showApkUpdateDialog(release, apk, currentVersion, comparison) {
        var THEME = getTheme();
        var latestVersion = release.tag_name;
        var isVersionUnknown = (currentVersion === '未知');

        // 内部 box（外层遮罩由 CX.openDialog 统一创建）
        var html = '<div style="background: white; border-radius: 12px; padding: 24px; max-width: 400px; width: 100%; max-height: 80vh; overflow-y: auto;">';

        if (isVersionUnknown) {
            html += '<h3 style="color: ' + THEME.brand + '; margin-bottom: 15px; font-size: 20px;">📱 APK 下载</h3>';
        } else if (comparison > 0) {
            html += '<h3 style="color: ' + THEME.brand + '; margin-bottom: 15px; font-size: 20px;">🎉 发现新版本</h3>';
        } else if (comparison === 0) {
            html += '<h3 style="color: ' + THEME.success + '; margin-bottom: 15px; font-size: 20px;">✅ 已是最新版本</h3>';
        } else {
            html += '<h3 style="color: ' + THEME.brand + '; margin-bottom: 15px; font-size: 20px;">📱 版本信息</h3>';
        }

        html += '<div style="color: #333; margin-bottom: 20px; font-size: 14px; line-height: 1.6;">';
        html += '<p style="margin-bottom: 10px;">';
        html += '<strong>当前版本：</strong>' + (isVersionUnknown ? '未知' : 'v' + currentVersion) + '<br>';
        html += '<strong>最新版本：</strong>' + latestVersion;
        html += '</p>';

        if (isVersionUnknown) {
            html += '<div style="background: #fff3cd; padding: 10px; border-radius: 8px; font-size: 13px; text-align: center; color: #856404; margin-bottom: 15px;">';
            html += '⚠️ 无法获取当前版本号<br>建议下载最新版本';
            html += '</div>';
        } else if (comparison === 0) {
            html += '<div style="background: #e6f7ed; padding: 10px; border-radius: 8px; font-size: 13px; text-align: center; color: ' + THEME.success + '; margin-bottom: 15px;">';
            html += '✨ 您使用的已经是最新版本';
            html += '</div>';
        } else if (comparison > 0) {
            html += '<div style="background: #fff3cd; padding: 10px; border-radius: 8px; font-size: 13px; text-align: center; color: #856404; margin-bottom: 15px;">';
            html += '🎉 发现新版本可更新';
            html += '</div>';
        } else if (comparison < 0) {
            html += '<div style="background: #fff3cd; padding: 10px; border-radius: 8px; font-size: 13px; text-align: center; color: #856404; margin-bottom: 15px;">';
            html += '⚠️ 您的版本比最新版本还新（测试版）';
            html += '</div>';
        }

        // 按钮
        var sizeText = apk ? ' (' + (apk.size / 1024 / 1024).toFixed(1) + ' MB)' : '';
        if (isVersionUnknown || comparison > 0) {
            var btnText = isVersionUnknown ? '💾 立即下载' : '💾 立即更新';
            html += '<button style="width: 100%; padding: 12px; margin-bottom: 10px; background: linear-gradient(135deg, ' + THEME.success + ' 0%, ' + THEME.successDark + ' 100%); color: white; border: none; border-radius: 8px; font-size: 15px; font-weight: 600; cursor: pointer;" onclick="window.AppUpdate.downloadApkWithUI(\'' + apk.browser_download_url + '\')">';
            html += btnText + sizeText;
            html += '</button>';
        } else {
            html += '<button style="width: 100%; padding: 12px; margin-bottom: 10px; background: ' + THEME.bg + '; color: white; border: none; border-radius: 8px; font-size: 15px; font-weight: 600; cursor: pointer;" onclick="window.AppUpdate.downloadApkWithUI(\'' + apk.browser_download_url + '\')">';
            html += '💾 重新下载' + sizeText;
            html += '</button>';
        }

        html += '</div>';
        html += '<button id="apkUpdateDialogCloseBtn" style="width: 100%; padding: 12px; background: #f0f0f0; color: #666; border: none; border-radius: 8px; font-size: 15px; font-weight: 600; cursor: pointer;">关闭</button>';
        html += '</div>';

        var dlg = window.CX.openDialog({ id: 'apkUpdateDialog', html: html });
        if (!dlg) return;
        document.getElementById('apkUpdateDialogCloseBtn').addEventListener('click', dlg.close);
    }
    
    // ==================== 公开接口 ====================
    
    AppUpdate.getCurrentVersion = getCurrentApkVersion;
    
    // 带 UI 的下载 APK 函数
    AppUpdate.downloadApkWithUI = function(url) {
        console.log('[APK下载] 开始下载:', url);
        
        if (!window.Capacitor || !window.Capacitor.Plugins) {
            console.log('[APK下载] 非 Capacitor 环境，使用浏览器下载');
            var link = document.createElement('a');
            link.href = url;
            link.download = url.split('/').pop();
            link.style.display = 'none';
            document.body.appendChild(link);
            link.click();
            setTimeout(function() {
                document.body.removeChild(link);
            }, 100);
            return;
        }
        
        if (!window.AppUpdate) {
            alert('AppUpdate 模块未加载');
            return;
        }
        
        showApkDownloadProgress('正在准备下载...', 0, 0, 0);
        
        window.AppUpdate.downloadApk(
            url,
            function(message, progress, speed, downloaded) {
                updateApkDownloadProgress(message, progress, speed, downloaded);
            },
            function() {
                setTimeout(function() {
                    closeApkDownloadProgress();
                }, 500);
            },
            function(error) {
                closeApkDownloadProgress();
                if (confirm('APK 下载失败\n\n' + error.message + '\n\n是否在浏览器中打开下载链接？')) {
                    window.open(url, '_blank');
                }
            }
        );
    };
    
    // ——————————————————————————————————
    // Changelog 辅助函数
    // ——————————————————————————————————

    // 从服务器 fetch changelog.json，失败时返回 null
    function fetchChangelog(serverUrl) {
        return fetch(serverUrl + 'changelog.json?t=' + Date.now(), { cache: 'no-cache' })
            .then(function(resp) { return resp.ok ? resp.json() : null; })
            .catch(function() { return null; });
    }

    // 筛选 fromVer < v <= toVer 的版本列表，版本号倒序
    function getVersionsBetween(changelog, fromVer, toVer) {
        if (!changelog) return [];
        var from = fromVer.replace('v', '');
        var to = toVer.replace('v', '');
        return Object.keys(changelog).filter(function(v) {
            return AppUpdate.compareVersion(v, from) > 0 && AppUpdate.compareVersion(v, to) <= 0;
        }).sort(function(a, b) {
            var c = AppUpdate.compareVersion(b, a);
            return c > 0 ? -1 : (c < 0 ? 1 : 0);
        });
    }

    // 渲染单版本 changelog HTML
    function renderSingleVersionHtml(version, entry) {
        var THEME = getTheme();
        var html = '<div style="margin-bottom:12px;padding-bottom:12px;border-bottom:1px solid #eee;">';
        html += '<div style="font-weight:600;color:' + THEME.brand + ';margin-bottom:5px;">v' + version;
        if (entry.date) html += ' <span style="font-weight:400;color:#999;font-size:12px;">' + entry.date + '</span>';
        html += '</div>';
        if (entry['new'] && entry['new'].length) {
            html += '<div style="margin-bottom:3px;"><span style="color:#16a34a;font-size:12px;font-weight:600;">✨ 新增</span>';
            html += '<ul style="margin:2px 0 0 14px;padding:0;font-size:13px;color:#333;">';
            entry['new'].forEach(function(item) { html += '<li>' + item + '</li>'; });
            html += '</ul></div>';
        }
        if (entry['opt'] && entry['opt'].length) {
            html += '<div style="margin-bottom:3px;"><span style="color:#2563eb;font-size:12px;font-weight:600;">⚡ 优化</span>';
            html += '<ul style="margin:2px 0 0 14px;padding:0;font-size:13px;color:#333;">';
            entry['opt'].forEach(function(item) { html += '<li>' + item + '</li>'; });
            html += '</ul></div>';
        }
        if (entry['fix'] && entry['fix'].length) {
            html += '<div style="margin-bottom:3px;"><span style="color:#dc2626;font-size:12px;font-weight:600;">🔧 修复</span>';
            html += '<ul style="margin:2px 0 0 14px;padding:0;font-size:13px;color:#333;">';
            entry['fix'].forEach(function(item) { html += '<li>' + item + '</li>'; });
            html += '</ul></div>';
        }
        html += '</div>';
        return html;
    }

    // 填充对话框 changelog（两面板版本）
    // comparison > 0：更新内容内联区显示 (currentVer, latestVer] 区间
    // 历史版本面板显示 <= currentVer 的版本
    function fillChangelogPanel(dialogId, changelog, currentVer, latestVer, comparison) {
        var clInline    = document.getElementById(dialogId + '-cl-inline');
        var histContent = document.getElementById(dialogId + '-hist-content');
        var histBtn     = document.getElementById(dialogId + '-hist-btn');

        var currentClean = currentVer.replace('v', '');
        var latestClean  = latestVer.replace('v', '');

        // 更新内容内联区（仅 comparison > 0 时填充）
        if (comparison > 0 && clInline) {
            var displayVersions = getVersionsBetween(changelog, currentClean, latestClean);
            if (displayVersions.length > 0) {
                var html = '';
                if (displayVersions.length > 1) {
                    html += '<div style="margin-bottom:8px;font-size:12px;color:#666;">本次更新包含以下版本：</div>';
                }
                displayVersions.forEach(function(v) {
                    if (changelog[v]) html += renderSingleVersionHtml(v, changelog[v]);
                });
                clInline.innerHTML = html;
            } else {
                clInline.innerHTML = '<div style="color:#999;font-size:13px;text-align:center;padding:4px 0;">暂无更新说明</div>';
            }
            clInline.style.display = 'block';
        }

        // 历史版本面板（<= currentVer），倒序，每次显示 5 条
        var historyVersions = Object.keys(changelog).filter(function(v) {
            return AppUpdate.compareVersion(v, currentClean) <= 0;
        }).sort(function(a, b) {
            return AppUpdate.compareVersion(b, a); // 倒序：最新在前
        });
        if (histContent && historyVersions.length > 0) {
            var _PAGE = 5;
            var _histShown = 0;
            function _renderHistPage() {
                var end = Math.min(_histShown + _PAGE, historyVersions.length);
                var frag = '';
                for (var i = _histShown; i < end; i++) {
                    if (changelog[historyVersions[i]]) frag += renderSingleVersionHtml(historyVersions[i], changelog[historyVersions[i]]);
                }
                _histShown = end;
                var oldMore = histContent.querySelector('.hist-more-btn');
                if (oldMore) histContent.removeChild(oldMore);
                var tmp = document.createElement('div');
                tmp.innerHTML = frag;
                while (tmp.firstChild) histContent.appendChild(tmp.firstChild);
                if (_histShown < historyVersions.length) {
                    var moreBtn = document.createElement('button');
                    moreBtn.className = 'hist-more-btn';
                    moreBtn.style.cssText = 'width:100%;padding:9px;background:#f8fafc;color:#475569;border:1px solid #e2e8f0;border-radius:6px;font-size:13px;cursor:pointer;margin-top:4px;';
                    moreBtn.textContent = '更多（还有 ' + (historyVersions.length - _histShown) + ' 个版本）';
                    moreBtn.onclick = _renderHistPage;
                    histContent.appendChild(moreBtn);
                }
            }
            _renderHistPage();
            if (histBtn) histBtn.style.display = 'block';
        }
    }

    // 创建通用更新对话框（两面板：主面板 / 历史版本）
    function createUpdateDialog(dialogId, title, statusId, btnId) {
        var THEME = getTheme();

        // 内部 box + 两面板（外层遮罩由 CX.openDialog 统一创建）
        var html = '<div style="background:white;border-radius:12px;max-width:400px;width:100%;max-height:88vh;overflow:hidden;">';

        // ── 主面板 ──
        html += '<div id="' + dialogId + '-panel-main" style="display:block;">';
        html += '<div style="padding:20px 20px 16px;overflow-y:auto;max-height:88vh;">';
        html += '<h3 style="color:' + THEME.brand + ';margin-bottom:14px;font-size:18px;text-align:center;">' + title + '</h3>';
        html += '<div style="padding:14px;background:#f8f9ff;border-radius:8px;border:1px solid #e0e4ff;margin-bottom:12px;">';
        html += '<div id="' + statusId + '" style="color:#666;font-size:14px;line-height:1.7;">正在检查...</div>';
        html += '<button id="' + btnId + '" style="display:none;width:100%;padding:10px;margin-top:10px;background:' + THEME.bg + ';color:white;border:none;border-radius:6px;font-size:14px;font-weight:600;cursor:pointer;">立即更新应用</button>';
        html += '</div>';
        html += '<div id="' + dialogId + '-cl-inline" style="display:none;background:#f6fff8;border:1px solid #bbf7d0;border-radius:8px;padding:12px 14px;margin-bottom:12px;overflow-y:auto;max-height:260px;font-size:13px;"></div>';
        html += '<button id="' + dialogId + '-hist-btn" style="display:none;width:100%;padding:9px 14px;margin-bottom:12px;background:#f8fafc;color:#475569;border:1px solid #e2e8f0;border-radius:6px;font-size:13px;font-weight:600;cursor:pointer;text-align:left;">📖 历史版本 ›</button>';
        html += '<button id="' + dialogId + '-close" style="width:100%;padding:11px;background:#e2e8f0;color:#4a5568;border:none;border-radius:8px;font-size:14px;font-weight:600;cursor:pointer;">关闭</button>';
        html += '</div></div>'; // end panel-main

        // ── 历史版本面板 ──
        html += '<div id="' + dialogId + '-panel-hist" style="display:none;">';
        html += '<div style="padding:12px 16px;border-bottom:1px solid #f0f0f0;display:flex;align-items:center;">';
        html += '<button id="' + dialogId + '-hist-back" style="background:none;border:none;color:' + THEME.brand + ';font-size:14px;font-weight:600;cursor:pointer;padding:4px 10px 4px 0;">← 返回</button>';
        html += '<span style="font-size:15px;font-weight:600;color:#222;">📖 历史版本</span>';
        html += '</div>';
        html += '<div id="' + dialogId + '-hist-content" style="padding:14px 16px;overflow-y:auto;max-height:calc(88vh - 50px);font-size:13px;"></div>';
        html += '</div>'; // end panel-hist

        html += '</div>'; // end box

        var dlg = window.CX.openDialog({ id: dialogId, html: html, noMaskDismiss: true });
        if (!dlg) return function() {};

        // ── 面板切换 ──
        var _panel = 'main';

        function _show(name) {
            ['main', 'hist'].forEach(function(p) {
                var el = document.getElementById(dialogId + '-panel-' + p);
                if (el) el.style.display = (p === name) ? 'block' : 'none';
            });
            _panel = name;
        }

        // 进入子面板：向 CX.backStack 注册一条「回主面板」回调
        function _navTo(name) {
            window.CX.backStack.push(function() { _show('main'); });
            _show(name);
        }

        // 关闭对话框：若在子面板先消耗子面板 backStack 记录，再调 openDialog 的 close
        function _close() {
            if (_panel !== 'main') window.CX.backStack.pop();
            dlg.close();
        }

        // 绑定按钮事件
        var el;
        el = document.getElementById(dialogId + '-hist-btn');
        if (el) el.onclick = function() { _navTo('hist'); };
        el = document.getElementById(dialogId + '-hist-back');
        if (el) el.onclick = function() { history.back(); };
        el = document.getElementById(dialogId + '-close');
        if (el) el.onclick = _close;

        return _close;
    }
    
    // 处理版本比较结果并更新 UI
    function handleVersionComparison(statusEl, btnEl, comparison, currentVersion, latestVersion, sizeText, downloadUrl) {
        var currentClean = currentVersion.replace('v', '');
        var latestClean = latestVersion.replace('v', '');
        
        if (comparison > 0) {
            statusEl.innerHTML = '✅ 发现新版本<br>当前: v' + currentClean + '<br>最新: v' + latestClean + sizeText;
            btnEl.style.display = 'block';
            btnEl.textContent = '立即更新' + sizeText;
            btnEl.onclick = function() {
                console.log('[APK更新] 开始下载:', downloadUrl);
                AppUpdate.downloadApkWithUI(downloadUrl);
            };
        } else if (comparison === 0) {
            statusEl.innerHTML = '✅ 已是最新版本<br>版本: v' + currentClean;
            btnEl.style.display = 'block';
            btnEl.textContent = '重新下载' + sizeText;
            btnEl.onclick = function() {
                console.log('[APK更新] 重新下载:', downloadUrl);
                AppUpdate.downloadApkWithUI(downloadUrl);
            };
        } else if (comparison === null) {
            statusEl.innerHTML = '⚠️ 无法比较版本<br>当前: ' + currentVersion + '<br>最新: v' + latestClean;
            btnEl.style.display = 'block';
            btnEl.textContent = '下载最新版' + sizeText;
            btnEl.onclick = function() {
                console.log('[APK更新] 下载最新版:', downloadUrl);
                AppUpdate.downloadApkWithUI(downloadUrl);
            };
        } else {
            statusEl.innerHTML = '当前: v' + currentClean + '<br>远程: v' + latestClean;
        }
    }
    
    // Cloudflare 更新检查
    AppUpdate.showCloudflareUpdateDialog = function(options) {
        // 统一更新由共享模块处理；forceLegacy 用于用户确认后的整包更新
        if (window.CXHotUpdate && !(options && options.forceLegacy)) {
            if (typeof window.CXHotUpdate.checkForUpdates === 'function') {
                window.CXHotUpdate.checkForUpdates({ manual: true });
            }
            return;
        }
        var CLOUDFLARE_SERVERS = (window.CX_SERVERS && window.CX_SERVERS.appPages) || [];
        
        console.log('[更新检查] 显示 Cloudflare 更新对话框');
        
        createUpdateDialog('cloudflareUpdateDialog', '🔄 检查更新', 'cfCheckStatus', 'cfUpdateBtn');
        
        var statusEl = document.getElementById('cfCheckStatus');
        var btnEl = document.getElementById('cfUpdateBtn');
        
        if (!statusEl || !btnEl) {
            console.error('[更新检查] 找不到状态元素');
            return;
        }
        
        getCurrentApkVersion().then(function(currentVersion) {
            statusEl.innerHTML = '当前版本: ' + currentVersion + '<br>正在检查远程版本...';
            
            // 检查缓存是否有效
            var now = Date.now();
            var currentNet = _getNetType();
            if (_cfVersionCache && (now - _cfVersionCache.timestamp < _CF_CACHE_TTL) && _cfVersionCache.netType === currentNet) {
                console.log('[更新检查] 使用缓存的版本检查结果');
                var cached = _cfVersionCache;
                var serverUrl = cached.serverUrl;
                var versionInfo = cached.versionInfo;
                var latestVersion = versionInfo.apk_version || versionInfo.version || '未知';
                var apkFile = versionInfo.apk_file || ('Hymn-v' + latestVersion + '.apk');
                var apkSize = versionInfo.apk_size;
                var currentVersionClean = currentVersion.replace('v', '');
                var latestVersionClean = latestVersion.replace('v', '');
                var downloadUrl = serverUrl + apkFile;
                var comparison = AppUpdate.compareVersion(latestVersionClean, currentVersionClean);
                var sizeText = apkSize ? ' (' + (apkSize / 1024 / 1024).toFixed(1) + ' MB)' : '';

                handleVersionComparison(statusEl, btnEl, comparison, currentVersion, latestVersion, sizeText, downloadUrl);

                if (comparison > 0) {
                    var clInline = document.getElementById('cloudflareUpdateDialog-cl-inline');
                    if (clInline) {
                        clInline.style.display = 'block';
                        clInline.innerHTML = '<div style="color:#999;font-size:13px;text-align:center;padding:4px 0;">📋 正在加载更新内容...</div>';
                    }
                }
                fetchChangelog(serverUrl).then(function(changelog) {
                    if (changelog) fillChangelogPanel('cloudflareUpdateDialog', changelog, currentVersion, latestVersion, comparison);
                });
                return;
            }
            
            // 并发请求所有服务器，最快成功者获胜
            var ts = Date.now();
            var serverPromises = CLOUDFLARE_SERVERS.map(function(serverUrl, idx) {
                var versionUrl = serverUrl + 'version.json?t=' + ts;
                console.log('[更新检查] 并发请求服务器 ' + (idx + 1) + ': ' + serverUrl);
                return fetch(versionUrl, { cache: 'no-cache' })
                    .then(function(response) {
                        if (!response.ok) throw new Error('HTTP ' + response.status);
                        return response.json();
                    })
                    .then(function(versionInfo) {
                        console.log('[更新检查] 服务器 ' + (idx + 1) + ' 响应成功:', versionInfo);
                        return { serverUrl: serverUrl, versionInfo: versionInfo };
                    });
            });
            
            // Promise.any 兼容写法：第一个成功者获胜
            var racePromise = typeof Promise.any === 'function'
                ? Promise.any(serverPromises)
                : new Promise(function(resolve, reject) {
                    var errors = [];
                    serverPromises.forEach(function(p) {
                        p.then(resolve).catch(function(e) {
                            errors.push(e);
                            if (errors.length === serverPromises.length) {
                                reject(new Error('所有服务器均无法访问'));
                            }
                        });
                    });
                });
            
            return racePromise.then(function(result) {
                // 缓存竞速结果
                _cfVersionCache = {
                    serverUrl: result.serverUrl,
                    versionInfo: result.versionInfo,
                    timestamp: Date.now(),
                    netType: _getNetType()
                };
                // 检查更新顺带维护远程赞助开关（version.json → 顾念微工显隐）
                if (window.CX && window.CX.applySponsorState) window.CX.applySponsorState(result.versionInfo);
                
                var serverUrl = result.serverUrl;
                var versionInfo = result.versionInfo;
                
                var latestVersion = versionInfo.apk_version || versionInfo.version || '未知';
                var apkFile = versionInfo.apk_file || ('Hymn-v' + latestVersion + '.apk');
                var apkSize = versionInfo.apk_size;
                var currentVersionClean = currentVersion.replace('v', '');
                var latestVersionClean = latestVersion.replace('v', '');
                
                var downloadUrl = serverUrl + apkFile;
                var comparison = AppUpdate.compareVersion(latestVersionClean, currentVersionClean);
                var sizeText = apkSize ? ' (' + (apkSize / 1024 / 1024).toFixed(1) + ' MB)' : '';

                handleVersionComparison(statusEl, btnEl, comparison, currentVersion, latestVersion, sizeText, downloadUrl);

                // 发现新版本时预显示 changelog 加载占位
                if (comparison > 0) {
                    var clInline = document.getElementById('cloudflareUpdateDialog-cl-inline');
                    if (clInline) {
                        clInline.style.display = 'block';
                        clInline.innerHTML = '<div style="color:#999;font-size:13px;text-align:center;padding:4px 0;">📋 正在加载更新内容...</div>';
                    }
                }

                // 并行获取 changelog，不阻塞主流程
                fetchChangelog(serverUrl).then(function(changelog) {
                    if (changelog) fillChangelogPanel('cloudflareUpdateDialog', changelog, currentVersion, latestVersion, comparison);
                });
            }).catch(function(error) {
                statusEl.innerHTML = '❌ 所有服务器均无法访问';
                console.error('[更新检查] 所有服务器均失败:', error.message);
                // 清理竞速缓存，下次检查时重新竞速
                _cfVersionCache = null;
                if (window.SongResources && typeof window.SongResources.invalidateRaceCache === 'function') {
                    window.SongResources.invalidateRaceCache();
                }
            });
        }).catch(function(error) {
            console.error('[更新检查] 失败:', error);
            if (!statusEl.innerHTML.includes('❌')) {
                statusEl.innerHTML = '❌ 检查失败: ' + error.message;
            }
        });
    };
    
    // GitHub 更新检查
    AppUpdate.showGitHubUpdateDialog = function() {
        var GITHUB_API_URL = (window.CX_SERVERS && window.CX_SERVERS.githubApi) || '';
        if (!GITHUB_API_URL) { console.error('[\u66f4\u65b0\u68c0\u67e5] githubApi \u672a\u914d\u7f6e'); return; }
        
        console.log('[更新检查] 显示 GitHub 更新对话框');
        
        createUpdateDialog('githubUpdateDialog', '🔄 检查更新 (GitHub)', 'ghCheckStatus', 'ghUpdateBtn');
        
        var statusEl = document.getElementById('ghCheckStatus');
        var btnEl = document.getElementById('ghUpdateBtn');
        
        if (!statusEl || !btnEl) {
            console.error('[更新检查] 找不到状态元素');
            return;
        }
        
        getCurrentApkVersion().then(function(currentVersion) {
            statusEl.innerHTML = '当前版本: ' + currentVersion + '<br>正在检查远程版本...';
            
            return fetch(GITHUB_API_URL)
                .then(function(response) {
                    if (!response.ok) throw new Error('HTTP ' + response.status);
                    return response.json();
                })
                .then(function(release) {
                    var apk = release.assets.find(function(a) {
                        return a.name.endsWith('.apk');
                    });
                    
                    if (!apk) {
                        statusEl.innerHTML = '❌ 未找到 APK 文件';
                        return;
                    }
                    
                    var latestVersion = release.tag_name;
                    var comparison = AppUpdate.compareVersion(latestVersion.replace('v', ''), currentVersion.replace('v', ''));
                    var sizeText = ' (' + (apk.size / 1024 / 1024).toFixed(1) + ' MB)';

                    handleVersionComparison(statusEl, btnEl, comparison, currentVersion, latestVersion, sizeText, apk.browser_download_url);

                    // 发现新版本时预显示 changelog 加载占位
                    if (comparison > 0) {
                        var clInline = document.getElementById('githubUpdateDialog-cl-inline');
                        if (clInline) {
                            clInline.style.display = 'block';
                            clInline.innerHTML = '<div style="color:#999;font-size:13px;text-align:center;padding:4px 0;">📋 正在加载更新内容...</div>';
                        }
                    }

                    // 从 Cloudflare 服务器获取 changelog（GitHub API 不提供）
                    var CL_SERVERS = (window.CX_SERVERS && window.CX_SERVERS.appPages) || [];
                    var clFetches = CL_SERVERS.map(function(u) {
                        return fetchChangelog(u).then(function(d) { if (!d) throw new Error('null'); return d; });
                    });
                    var clRace = typeof Promise.any === 'function'
                        ? Promise.any(clFetches)
                        : new Promise(function(resolve) {
                            var done = false;
                            clFetches.forEach(function(p) { p.then(function(d) { if (!done) { done = true; resolve(d); } }).catch(function() {}); });
                            setTimeout(function() { if (!done) { done = true; resolve(null); } }, 5000);
                        });
                    clRace.then(function(changelog) {
                        if (changelog) fillChangelogPanel('githubUpdateDialog', changelog, currentVersion, latestVersion, comparison);
                    }).catch(function() {});
                });
        }).catch(function(error) {
            console.error('[更新检查] 失败:', error);
            statusEl.innerHTML = '❌ 检查失败: ' + error.message;
        });
    };
    
    // PWA 更新检查对话框（清缓存 + 刷新）
    AppUpdate.showPwaUpdateDialog = function(options) {
        // 统一更新由共享模块处理；forceLegacy 用于用户确认后的整包更新
        if (window.CXHotUpdate && !(options && options.forceLegacy)) {
            var hotStatus = (options && options.statusEl) || null;
            if (typeof window.CXHotUpdate.checkForUpdates === 'function') {
                window.CXHotUpdate.checkForUpdates({ manual: true, statusEl: hotStatus });
            }
            return;
        }
        var root = (options && options.root) || './';
        var extStatusEl = (options && options.statusEl) || null;

        console.log('[更新检查] 显示 PWA 更新对话框');

        var closeDialog = createUpdateDialog('pwaUpdateDialog', '🔄 检查更新', 'pwaCheckStatus', 'pwaUpdateBtn');

        var statusEl = document.getElementById('pwaCheckStatus');
        var btnEl    = document.getElementById('pwaUpdateBtn');
        if (!statusEl || !btnEl) return;

        var currentVersion = '';
        var currentDataVersion = '';
        try {
            currentVersion = (window.CX && typeof window.CX.getAppVersionSync === 'function')
                ? window.CX.getAppVersionSync()
                : (localStorage.getItem('cx_pwa_version') || '');
        } catch(e) {}
        try {
            currentDataVersion = (window.CX && window.CX.pwaCache && window.CX.pwaCache.getLocalDataVersion)
                ? window.CX.pwaCache.getLocalDataVersion()
                : (localStorage.getItem('cx_pwa_data_version') || '');
        } catch(e) {}

        statusEl.innerHTML = (currentVersion ? '当前版本: v' + currentVersion + '<br>' : '') + '正在检查远程版本...';

        var fetchP = window.CX && window.CX.getVersionJson
            ? window.CX.getVersionJson(true) // 手动检查更新：跳过 60s 复用缓存，强制回源
            : fetch(root + 'version.json?t=' + Date.now(), { cache: 'no-cache' })
                .then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
        fetchP.then(function(v) {
                if (!v) { statusEl.innerHTML = '❌ 检查失败: 无法获取版本信息'; return; }
                // 检查更新顺带维护远程赞助开关（version.json → 顾念微工显隐）
                if (window.CX && window.CX.applySponsorState) window.CX.applySponsorState(v);
                var remoteVersion = v.version || v.apk_version || '';
                var remoteDataVersion = v.data_version || '';
                var comparison = currentVersion
                    ? AppUpdate.compareVersion(remoteVersion, currentVersion)
                    : 1; // 无本地版本 = 视为有更新
                // 版本号未变但内容数据（资源列表）有变化 → 也要更新
                var dataChanged = !!remoteDataVersion && remoteDataVersion !== currentDataVersion;
                var hasUpdate = comparison > 0 || dataChanged;

                if (!hasUpdate && currentVersion) {
                    // 已是最新
                    statusEl.innerHTML = '✅ 已是最新版本<br>版本: v' + remoteVersion;
                    if (extStatusEl) { extStatusEl.textContent = '✓ 已是最新版本 v' + remoteVersion; extStatusEl.className = 'cache-status success'; }
                    btnEl.style.display = 'block';
                    btnEl.textContent = '重新缓存（当前已是最新）';
                    btnEl.onclick = function() {
                        closeDialog();
                        if (window.CX && window.CX.pwaCache && window.CX.pwaCache.showUpdateProgress) {
                            window.CX.pwaCache.showUpdateProgress('update', remoteVersion, currentVersion, remoteDataVersion);
                        } else if (window.CX && window.CX.pwaCache) {
                            // 兜底路径（无进度框）：重写数据桶后清壳层桶，否则同版本
                            // 重新部署拿不到新 JS/CSS（SW 缓存优先，旧桶一直在）
                            var pc = window.CX.pwaCache;
                            pc.install('update', null, remoteVersion, remoteDataVersion).then(function() {
                                return pc.clearShellCaches ? pc.clearShellCaches() : null;
                            }).then(function() { window.location.reload(); });
                        } else {
                            window.location.replace(root + 'index.html');
                        }
                    };
                } else {
                    // 有新版本（或同版本数据更新）
                    var currentClean = (currentVersion || '').replace('v', '');
                    var remoteClean  = remoteVersion.replace('v', '');
                    var dataOnly = comparison <= 0 && !!currentVersion;
                    statusEl.innerHTML = '✅ 发现' + (dataOnly ? '资源更新' : '新版本') + '<br>' +
                        (currentClean ? '当前: v' + currentClean + '<br>' : '') +
                        '最新: v' + remoteClean +
                        (dataOnly ? '<br><span style="color:#999;font-size:12px">资源数据有更新，版本号未变</span>' : '');
                    if (extStatusEl) { extStatusEl.textContent = '发现' + (dataOnly ? '资源更新' : '新版本') + ' v' + remoteVersion; extStatusEl.className = 'cache-status'; }

                    // 预显示 changelog 加载占位（仅版本升级时）
                    var clInline = document.getElementById('pwaUpdateDialog-cl-inline');
                    if (clInline && !dataOnly) {
                        clInline.style.display = 'block';
                        clInline.innerHTML = '<div style="color:#999;font-size:13px;text-align:center;padding:4px 0;">📋 正在加载更新内容...</div>';
                    }

                    btnEl.style.display = 'block';
                    btnEl.textContent = dataOnly ? '立即更新资源' : '立即更新';
                    btnEl.onclick = function() {
                        closeDialog();
                        if (window.CX && window.CX.pwaCache && window.CX.pwaCache.showUpdateProgress) {
                            window.CX.pwaCache.showUpdateProgress('update', remoteVersion, currentVersion, remoteDataVersion);
                        } else if (window.CX && window.CX.pwaCache) {
                            window.CX.pwaCache.install('update', null, remoteVersion, remoteDataVersion).then(function() { window.location.reload(); });
                        } else {
                            try { localStorage.setItem('cx_pwa_version', remoteVersion); } catch(ex) {}
                            window.location.replace(root + 'index.html');
                        }
                    };
                }

                // 异步填充 changelog，不阻塞主流程（同版本数据更新 comparison<=0，不显示版本说明）
                fetchChangelog(root).then(function(changelog) {
                    if (changelog) fillChangelogPanel('pwaUpdateDialog', changelog, currentVersion || '0', remoteVersion, comparison);
                });
            })
            .catch(function(e) {
                statusEl.innerHTML = '❌ 检查失败: ' + e.message;
                if (extStatusEl) { extStatusEl.textContent = '检查失败：' + e.message; extStatusEl.className = 'cache-status error'; }
            });
    };

    // ── 静默后台检查更新（自动检查更新偏好设置开启时调用）────────────
    AppUpdate.silentCheckUpdate = function() {
        // 自动检查统一由 CXHotUpdate.checkForUpdates 管理，不再重复请求
        if (window.CXHotUpdate) return;
        // 同会话已弹过则跳过
        try { if (sessionStorage.getItem('cx_update_toast_shown')) return; } catch(e) {}

        var isCapacitor = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
        var isStandalone = (window.navigator.standalone === true) ||
                           (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);

        if (isCapacitor) {
            // Capacitor：走 Cloudflare 服务器
            var CLOUDFLARE_SERVERS = (window.CX_SERVERS && window.CX_SERVERS.appPages) || [];
            if (!CLOUDFLARE_SERVERS.length) return;
            getCurrentApkVersion().then(function(currentVersion) {
                // 检查缓存是否有效
                var now = Date.now();
                var currentNet = _getNetType();
                if (_cfVersionCache && (now - _cfVersionCache.timestamp < _CF_CACHE_TTL) && _cfVersionCache.netType === currentNet) {
                    console.log('[更新检查] 静默检查使用缓存');
                    var latest = _cfVersionCache.versionInfo.apk_version || _cfVersionCache.versionInfo.version || '';
                    if (latest) {
                        var cmp = AppUpdate.compareVersion(latest.replace('v', ''), currentVersion.replace('v', ''));
                        if (cmp > 0) showUpdateToast(latest, 'capacitor');
                    }
                    return;
                }

                var ts = Date.now();
                var fetches = CLOUDFLARE_SERVERS.map(function(url) {
                    return fetch(url + 'version.json?t=' + ts, { cache: 'no-cache' })
                        .then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
                        .then(function(d) { return { serverUrl: url, versionInfo: d }; });
                });
                var race = typeof Promise.any === 'function'
                    ? Promise.any(fetches)
                    : new Promise(function(resolve) {
                        var done = false;
                        fetches.forEach(function(p) { p.then(function(d) { if (!done) { done = true; resolve(d); } }).catch(function() {}); });
                        setTimeout(function() { if (!done) resolve(null); }, 8000);
                    });
                race.then(function(result) {
                    if (!result) {
                        // 竞速全部失败，清理缓存
                        _cfVersionCache = null;
                        if (window.SongResources && typeof window.SongResources.invalidateRaceCache === 'function') {
                            window.SongResources.invalidateRaceCache();
                        }
                        return;
                    }
                    // 缓存竞速结果
                    _cfVersionCache = {
                        serverUrl: result.serverUrl,
                        versionInfo: result.versionInfo,
                        timestamp: Date.now(),
                        netType: _getNetType()
                    };
                    // 检查更新顺带维护远程赞助开关（version.json → 顾念微工显隐）
                    if (window.CX && window.CX.applySponsorState) window.CX.applySponsorState(result.versionInfo);
                    var latest = result.versionInfo.apk_version || result.versionInfo.version || '';
                    if (!latest) return;
                    var cmp = AppUpdate.compareVersion(latest.replace('v', ''), currentVersion.replace('v', ''));
                    if (cmp > 0) showUpdateToast(latest, 'capacitor');
                }).catch(function() {});
            }).catch(function() {});
        } else if (isStandalone) {
            // PWA standalone：用共享 CX.getVersionJson 去重（若未就绪则降级直接 fetch）
            var currentPwa = (window.CX && typeof window.CX.getAppVersionSync === 'function')
                ? window.CX.getAppVersionSync()
                : (window.CX && window.CX.pwaCache
                    ? window.CX.pwaCache.getLocalVersion()
                    : (function(){ try{ return localStorage.getItem('cx_pwa_version')||''; }catch(e){ return ''; } })());
            var currentPwaData = (window.CX && window.CX.pwaCache && window.CX.pwaCache.getLocalDataVersion)
                ? window.CX.pwaCache.getLocalDataVersion()
                : (function(){ try{ return localStorage.getItem('cx_pwa_data_version')||''; }catch(e){ return ''; } })();
            var normalizeMeta = function(d){ return d ? { version: d.version || d.apk_version || '', dataVersion: d.data_version || '' } : null; };
            var metaP = window.CX && window.CX.pwaCache && window.CX.pwaCache.fetchRemoteMeta
                ? window.CX.pwaCache.fetchRemoteMeta()
                : window.CX && window.CX.getVersionJson
                    ? window.CX.getVersionJson().then(normalizeMeta)
                    : (function(){
                        var root = window.CX_ROOT || './';
                        return fetch(root + 'version.json?t=' + Date.now(), { cache: 'no-cache' })
                            .then(function(r){ if(!r.ok) throw new Error('HTTP '+r.status); return r.json(); })
                            .then(normalizeMeta);
                      })();
            metaP.then(function(meta) {
                    if (!meta || !meta.version) return;
                    var cmp = currentPwa
                        ? AppUpdate.compareVersion(meta.version, currentPwa)
                        : 1;
                    var dataChanged = !!meta.dataVersion && meta.dataVersion !== currentPwaData;
                    if (cmp > 0) showUpdateToast(meta.version, 'pwa');
                    else if (dataChanged) showUpdateToast(meta.version, 'pwa', true);
                }).catch(function() {});
        }
    };

    // ── 更新 toast 横幅（顶部非阻塞提示）────────────────────────────
    function showUpdateToast(version, type, isDataOnly) {
        try { if (sessionStorage.getItem('cx_update_toast_shown')) return; } catch(e) {}
        try { sessionStorage.setItem('cx_update_toast_shown', '1'); } catch(e) {}

        if (document.getElementById('cxUpdateToast')) return;

        var toast = document.createElement('div');
        toast.id = 'cxUpdateToast';
        toast.className = 'cx-update-toast';
        toast.innerHTML =
            '<span class="cx-update-toast-text">' + (isDataOnly ? '🆕 发现资源更新（v' + version + '）' : '🆕 发现新版本 v' + version) + '</span>' +
            '<button class="cx-update-toast-action" id="cxUpdateToastAction">查看详情</button>' +
            '<button class="cx-update-toast-close" id="cxUpdateToastClose" aria-label="关闭">×</button>';
        document.body.appendChild(toast);

        function dismiss() {
            toast.style.transition = 'opacity .3s, transform .3s';
            toast.style.opacity = '0';
            toast.style.transform = 'translateY(-100%)';
            setTimeout(function() { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 350);
        }

        document.getElementById('cxUpdateToastClose').addEventListener('click', dismiss);
        document.getElementById('cxUpdateToastAction').addEventListener('click', function() {
            dismiss();
            if (type === 'capacitor') {
                if (window.AppUpdate && window.AppUpdate.showCloudflareUpdateDialog) {
                    window.AppUpdate.showCloudflareUpdateDialog();
                }
            } else {
                var root = window.CX_ROOT || './';
                if (window.AppUpdate && window.AppUpdate.showPwaUpdateDialog) {
                    window.AppUpdate.showPwaUpdateDialog({ root: root });
                }
            }
        });

        // 5s 后自动消失
        setTimeout(dismiss, 5000);
    }

    // 初始化
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function() { AppUpdate.init(); });
    } else {
        AppUpdate.init();
    }

    // PWA standalone 的自动检查统一由 CXHotUpdate 调度

    // ==================== 开发版 APK（GitHub 直链 + 镜像，跳过正式站 CF 镜像） ====================
    function _devDownloadSources(url, mirrors) {
        var list = [];
        function add(u) { if (u && list.indexOf(u) === -1) list.push(u); }
        add(url);
        (mirrors || []).forEach(function(m) {
            var mm = String(m || '');
            if (!mm) return;
            if (!/\/$/.test(mm)) mm += '/';
            add(mm + url);
        });
        return list;
    }

    async function _devRankSources(sources) {
        var CapacitorHttp = getCapacitorHttp();
        if (!CapacitorHttp || sources.length <= 1) return sources.slice();
        var results = await Promise.all(sources.map(function(u, i) {
            var st = Date.now();
            return new Promise(function(resolve) {
                var timer = setTimeout(function() { resolve({ i: i, ok: false, ms: Infinity }); }, 5000);
                CapacitorHttp.get({ url: u, headers: { 'Range': 'bytes=0-102399' }, connectTimeout: 5000, readTimeout: 5000 })
                    .then(function(resp) { clearTimeout(timer); resolve({ i: i, ok: !!resp && (resp.status === 200 || resp.status === 206), ms: Date.now() - st }); })
                    .catch(function() { clearTimeout(timer); resolve({ i: i, ok: false, ms: Infinity }); });
            });
        }));
        var ok = results.filter(function(r) { return r.ok; }).sort(function(a, b) { return a.ms - b.ms; });
        var okSet = {};
        ok.forEach(function(r) { okSet[r.i] = true; });
        var ranked = ok.map(function(r) { return sources[r.i]; });
        sources.forEach(function(u, i) { if (!okSet[i]) ranked.push(u); });
        return ranked;
    }

    async function _devSha256Hex(blob) {
        var bytes;
        try {
            bytes = new Uint8Array(await blob.arrayBuffer());
        } catch (e) { return ''; }
        try {
            if (window.crypto && window.crypto.subtle && typeof window.crypto.subtle.digest === 'function') {
                var buf = await window.crypto.subtle.digest('SHA-256', bytes);
                var arr = new Uint8Array(buf), hex = '';
                for (var i = 0; i < arr.length; i++) { var h = arr[i].toString(16); hex += h.length === 1 ? '0' + h : h; }
                return hex;
            }
        } catch (e) {}
        try {
            if (window.CXHotUpdate && window.CXHotUpdate._internal && typeof window.CXHotUpdate._internal.sha256Hex === 'function') {
                return await window.CXHotUpdate._internal.sha256Hex(bytes);
            }
            if (window.CXHotUpdate && window.CXHotUpdate._internal && typeof window.CXHotUpdate._internal.sha256Pure === 'function') {
                return window.CXHotUpdate._internal.sha256Pure(bytes);
            }
        } catch (e) {}
        return '';
    }

    // 返回键、遮罩、取消按钮都由宿主对话框统一关闭。只允许取消到交给系统安装器之前。
    function openDevApkProgress() {
        var controller, cancelWait, cancelled = false, finished = false;
        var stop = new Promise(function(resolve) { cancelWait = resolve; });
        var dialog = window.CX.openDialog({
            id: 'devApkProgress',
            html: '<div class="cx-dialog" role="dialog" aria-label="下载开发版安装包" style="padding:20px;box-sizing:border-box;max-height:85vh;overflow-y:auto;text-align:center;">' +
                '<strong>下载开发版安装包</strong><p role="status">正在选择下载线路...</p>' +
                '<progress max="100" value="5" style="width:100%"></progress><div data-info></div>' +
                '<button type="button" style="margin-top:12px;min-height:44px;width:100%;color:inherit;background:transparent;border:1px solid currentColor;border-radius:8px;">取消下载</button></div>',
            onClose: function() {
                if (finished) return;
                cancelled = true;
                cancelWait();
                if (controller) controller.abort();
            }
        });
        if (!dialog) throw new Error('已有开发版安装包正在下载');
        dialog.mask.querySelector('button').addEventListener('click', function(e) {
            e.stopPropagation();
            if (!cancelled && !finished) dialog.close();
        });
        function checkCancelled() { if (cancelled) throw new Error('已取消下载'); }
        return {
            checkCancelled: checkCancelled,
            isCancelled: function() { return cancelled; },
            newRequest: function() {
                controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
                return { controller: controller };
            },
            // 原生测速等接口不支持中断，取消后忽略迟到的结果。
            wait: async function(task) {
                var value = await Promise.race([task, stop]);
                checkCancelled();
                return value;
            },
            update: function(message, pct, speed, bytes) {
                if (cancelled || finished) return;
                dialog.mask.querySelector('p').textContent = message;
                dialog.mask.querySelector('progress').value = pct;
                dialog.mask.querySelector('[data-info]').textContent = pct + '%' +
                    (bytes ? ' · ' + (bytes / 1048576).toFixed(2) + ' MB' : '') +
                    (speed ? ' · ' + Math.round(speed) + ' KB/s' : '');
            },
            finish: function() {
                if (cancelled || finished) return;
                finished = true;
                dialog.close();
            }
        };
    }

    AppUpdate.downloadDevApk = async function(meta, opts) {
        opts = opts || {};
        if (!meta || !opts.url) { alert('开发版安装包地址无效'); return { status: 'error', error: '开发版安装包地址无效' }; }
        var filename = meta.file || opts.url.split(/[?#]/)[0].split('/').pop();
        if (typeof filename !== 'string' || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.apk$/i.test(filename) ||
            !Number.isSafeInteger(meta.size) || meta.size <= 0 || typeof meta.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(meta.sha256)) {
            alert('开发版安装包信息无效');
            return { status: 'error', error: '开发版安装包信息无效' };
        }
        var mirrors = opts.mirrors || ((window.CX_SERVERS && window.CX_SERVERS.githubMirrors) || []);
        if (!window.Capacitor || !window.Capacitor.Plugins) {
            var link = document.createElement('a');
            link.href = opts.url;
            link.download = filename;
            link.style.display = 'none';
            document.body.appendChild(link);
            link.click();
            setTimeout(function() { document.body.removeChild(link); }, 100);
            return { status: 'done' };
        }
        var Filesystem = window.Capacitor.Plugins.Filesystem;
        if (!Filesystem) { alert('Filesystem 插件未加载'); return { status: 'error', error: 'Filesystem 插件未加载' }; }
        var saveAttempts = [
            { dir: 'EXTERNAL', path: 'Download/' + filename, name: 'Download 目录' },
            { dir: 'CACHE', path: 'downloads/' + filename, name: '缓存目录' },
            { dir: 'DATA', path: 'downloads/' + filename, name: '数据目录' }
        ];
        var progress;
        try {
            progress = openDevApkProgress();
            var sources = await progress.wait(_devRankSources(_devDownloadSources(opts.url, mirrors)));
            var blob = null, lastErr = null;
            for (var i = 0; i < sources.length; i++) {
                try {
                    progress.checkCancelled();
                    progress.update(i > 0 ? ('线路下载或校验失败，切换线路（' + (i + 1) + '/' + sources.length + '）...') : '正在下载开发版安装包...', 10, 0, 0);
                    var source = { name: '线路 ' + (i + 1), url: sources[i] };
                    var result = await progress.wait(downloadApkSmartBlob([source], progress.update, progress.newRequest()));
                    var candBlob = result && result.blob;
                    if (!candBlob) throw new Error('下载结果为空');
                    if (candBlob.size !== meta.size) throw new Error('APK 大小不匹配: 已下载 ' + candBlob.size + ' 字节, 期望 ' + meta.size + ' 字节');
                    var candSha = await progress.wait(_devSha256Hex(candBlob));
                    if (!candSha || candSha !== meta.sha256.toLowerCase()) throw new Error('APK 校验失败（sha256 不匹配）');
                    blob = candBlob;
                    lastErr = null;
                    break;
                } catch (e) {
                    progress.checkCancelled();
                    lastErr = e;
                    blob = null;
                    console.warn('[开发版APK下载] 线路失败:', sources[i], e && e.message ? e.message : e);
                }
            }
            if (!blob) throw (lastErr || new Error('所有下载线路都失败'));
            progress.update('下载完成，正在保存...', 80, 0, blob.size);
            var fileUri = null, savedDir = null;
            for (var s = 0; s < saveAttempts.length; s++) {
                try {
                    progress.checkCancelled();
                    fileUri = await saveToFilesystemChunked(saveAttempts[s].path, blob, saveAttempts[s].dir, function(pct) {
                        progress.update('正在保存 (' + pct + '%)...', 80 + Math.round(pct * 0.15), 0, blob.size);
                    }, progress.checkCancelled);
                    savedDir = saveAttempts[s].name;
                    break;
                } catch (e) {
                    progress.checkCancelled();
                    if (s === saveAttempts.length - 1) throw new Error('无法保存文件: ' + e.message);
                }
            }
            progress.checkCancelled();
            if (!fileUri) throw new Error('文件保存失败');
            progress.finish();
            var installed = false;
            var ApkInstaller = window.Capacitor.Plugins && window.Capacitor.Plugins.ApkInstaller;
            if (ApkInstaller) {
                try {
                    await ApkInstaller.install({ filePath: fileUri });
                    installed = true;
                } catch (e) { console.error('[APK安装] ApkInstaller 失败:', e); }
            }
            if (!installed) alert('无法自动打开安装器\n\n文件已下载到: ' + savedDir + '\n文件: ' + filename + '\n\n请手动到文件管理器安装');
            return { status: 'done' };
        } catch (error) {
            if (progress && progress.isCancelled()) return { status: 'cancelled' };
            console.error('[开发版APK下载] 失败:', error);
            var message = error && error.message ? error.message : '未知错误';
            alert('开发版安装包下载失败\n\n' + message);
            return { status: 'error', error: message };
        } finally {
            if (progress) progress.finish();
        }
    };

    window.AppUpdate = AppUpdate;
})();
