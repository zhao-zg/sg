/**
 * 主题切换功能模块
 * 支持暖色/冷色/夜间模式切换
 */

// ── 笔记备份/恢复守卫：防止升级或意外 reload 导致 cx_highlights 丢失 ─────────
(function() {
    'use strict';
    var NOTES_KEY   = 'cx_highlights';
    var BACKUP_KEY  = 'cx_highlights_bak';
    var BACKUP_TS_KEY = 'cx_highlights_bak_ts';

    // 已迁移到 IndexedDB：备份守卫置空，旧 localStorage 备份键无意义
    try {
        if (localStorage.getItem('cx_hl_migrated') === '1') {
            window.CX = window.CX || {};
            window.CX.notesGuard = { save: function() {} };
            return;
        }
    } catch(e) {}

    // 启动时：若主键为空但备份存在（30天内），静默恢复
    try {
        var current = localStorage.getItem(NOTES_KEY);
        var backup  = localStorage.getItem(BACKUP_KEY);
        var backupTs = parseInt(localStorage.getItem(BACKUP_TS_KEY) || '0', 10);
        var day30 = 30 * 24 * 60 * 60 * 1000;
        if ((!current || current === '{}' || current === '[]') &&
            backup && backup.length > 2 &&
            backupTs && (Date.now() - backupTs) < day30) {
            localStorage.setItem(NOTES_KEY, backup);
            console.log('[笔记守卫] 从备份恢复笔记，备份时间:', new Date(backupTs).toLocaleString());
        }
    } catch(e) {}

    // 当 app 切入后台时刷新备份（visibilitychange 比 beforeunload 在移动端更可靠）
    function saveNotesBackup() {
        try {
            var notes = localStorage.getItem(NOTES_KEY);
            if (notes && notes.length > 2 && notes !== '{}' && notes !== '[]') {
                localStorage.setItem(BACKUP_KEY, notes);
                localStorage.setItem(BACKUP_TS_KEY, Date.now().toString());
            }
        } catch(e) {}
    }

    document.addEventListener('visibilitychange', function() {
        if (document.hidden) saveNotesBackup();
    });
    window.addEventListener('beforeunload', saveNotesBackup);

    // 暴露给外部调用（如 clearAllCachesAndMemory 清除 cx_ 键时同步清备份）
    window.CX = window.CX || {};
    window.CX.notesGuard = { save: saveNotesBackup };
})();


// ── 应用版本统一读取 ──────────────────────────────────────────────────────────
// 优先级：热更实际版本(cx_hot_version) > 原生 APK 版本(cx_apk_version)/PWA 缓存版本(cx_pwa_version)
//        > 构建注入的 meta app-version > window.CX_APP_VERSION / __CX_HOT__.version
// 热更实际版本保存在 Cache Storage 的 hot-meta（activeVersion），启动时异步回填到
// localStorage，供反馈、错误日志、管理面板等同步读取；发送反馈时再实时读取一次。
(function() {
    'use strict';
    var LS_HOT = 'cx_hot_version';
    var LS_PWA = 'cx_pwa_version';
    var LS_APK = 'cx_apk_version';
    var _resolving = null;

    function isNativePlatform() {
        try {
            return !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' &&
                      window.Capacitor.isNativePlatform());
        } catch(e) { return false; }
    }

    function stripV(v) {
        return String(v || '').replace(/^v/i, '').trim();
    }

    function readStored() {
        try { return stripV(localStorage.getItem(LS_HOT)); } catch(e) { return ''; }
    }

    function readMeta() {
        try {
            var vEl = document.querySelector('meta[name="app-version"]');
            return vEl ? stripV(vEl.getAttribute('content')) : '';
        } catch(e) { return ''; }
    }

    function getAppVersionSync() {
        var v = readStored();
        if (v) return v;
        var meta = readMeta();
        if (meta) return meta;
        try {
            var stored = isNativePlatform() ? localStorage.getItem(LS_APK) : localStorage.getItem(LS_PWA);
            v = stripV(stored);
            if (v) return v;
        } catch(e) {}
        try {
            v = stripV(window.CX_APP_VERSION || (window.__CX_HOT__ && window.__CX_HOT__.version));
            if (v) return v;
        } catch(e) {}
        return '';
    }

    // 将热更实际版本写回 localStorage / meta；返回写入的版本（无则空串）
    function persistHotVersion(st) {
        var v = stripV(st && st.activeVersion);
        if (!v) return '';
        try { localStorage.setItem(LS_HOT, v); } catch(e) {}
        if (!isNativePlatform()) {
            try { localStorage.setItem(LS_PWA, v); } catch(e) {}
        }
        try {
            var vEl = document.querySelector('meta[name="app-version"]');
            if (vEl && vEl.getAttribute('content') !== v) vEl.setAttribute('content', v);
        } catch(e) {}
        return v;
    }

    function fetchHotVersion() {
        if (!(window.CXHotUpdate && typeof window.CXHotUpdate.getState === 'function')) {
            return Promise.resolve('');
        }
        return window.CXHotUpdate.getState().then(function(st) {
            return persistHotVersion(st);
        }).catch(function() { return ''; });
    }

    // 异步解析当前版本：优先实时读取热更状态，失败/超时回落同步版本
    function resolveAppVersion(cb) {
        if (typeof cb !== 'function') return;
        var sync = getAppVersionSync();
        var called = false;
        function done(v) {
            if (called) return;
            called = true;
            cb(stripV(v) || sync || '');
        }
        try {
            if (window.CXHotUpdate && typeof window.CXHotUpdate.getState === 'function') {
                var timer = setTimeout(function() { done(sync); }, 1000);
                fetchHotVersion().then(function(v) {
                    clearTimeout(timer);
                    done(v || sync);
                }).catch(function() {
                    clearTimeout(timer);
                    done(sync);
                });
                return;
            }
        } catch(e) {}
        done(sync);
    }

    // 启动回填（热更脚本异步加载，未就绪时短轮询重试）
    function hydrate() {
        if (!(window.CXHotUpdate && typeof window.CXHotUpdate.getState === 'function')) return false;
        if (_resolving) return true;
        _resolving = fetchHotVersion().then(function() { _resolving = null; }, function() { _resolving = null; });
        return true;
    }
    function bootHydrate() {
        if (hydrate()) return;
        var tries = 0;
        var t = setInterval(function() {
            tries++;
            if (hydrate() || tries >= 20) clearInterval(t);
        }, 300);
    }

    window.CX = window.CX || {};
    window.CX.getAppVersionSync = getAppVersionSync;
    window.CX.resolveAppVersion = resolveAppVersion;
    window.CX.hydrateAppVersion = hydrate;
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootHydrate);
    } else {
        bootHydrate();
    }
})();

// ── 错误日志收集器 ──────────────────────────────────────────────────────────
(function() {
    'use strict';
    var LOG_KEY     = 'cx_error_log';
    var LOG_VER_KEY = 'cx_error_log_ver'; // 记录日志对应的版本号
    var MAX_ENTRIES = 40;

    // 获取当前版本（统一走 CX.getAppVersionSync，覆盖热更实际版本）
    function getCurrentVersion() {
        try {
            if (window.CX && typeof window.CX.getAppVersionSync === 'function') {
                var v = window.CX.getAppVersionSync();
                if (v) return v;
            }
            return localStorage.getItem('cx_apk_version') ||
                   localStorage.getItem('cx_pwa_version') || '';
        } catch(e) { return ''; }
    }

    // 版本升级时清理旧日志（防止把老版本的错误误报为当前版本）
    function clearStaleErrorLog() {
        try {
            var savedVer = localStorage.getItem(LOG_VER_KEY);
            if (!savedVer) return;
            var curVer = getCurrentVersion();
            if (curVer && curVer !== savedVer) {
                localStorage.removeItem(LOG_KEY);
                localStorage.removeItem(LOG_VER_KEY);
            }
        } catch(e) {}
    }
    clearStaleErrorLog();

    function appendLog(entry) {
        try {
            var arr = [];
            try { arr = JSON.parse(localStorage.getItem(LOG_KEY) || '[]'); } catch(e) {}
            if (!Array.isArray(arr)) arr = [];
            // 写入当前版本（首条时记录，此后保持不变以标识日志所属版本）
            if (arr.length === 0) {
                try { localStorage.setItem(LOG_VER_KEY, getCurrentVersion()); } catch(e) {}
            }
            arr.push(entry);
            if (arr.length > MAX_ENTRIES) arr = arr.slice(arr.length - MAX_ENTRIES);
            localStorage.setItem(LOG_KEY, JSON.stringify(arr));
        } catch(e) {}
    }

    // 捕获同步错误
    var _origOnerror = window.onerror;
    window.onerror = function(msg, src, line, col, err) {
        // 过滤已知无关噪音
        var m = String(msg || '');
        if (m.indexOf('Script error') === 0) return false;
        appendLog({
            t: Date.now(),
            m: m.substring(0, 250),
            s: (src || '').replace(/^.*\//, '') + ':' + line
        });
        if (_origOnerror) return _origOnerror.apply(this, arguments);
        return false;
    };

    // 捕获 Promise 未处理异常
    window.addEventListener('unhandledrejection', function(e) {
        var msg = '';
        try {
            msg = e.reason ? (e.reason.message || String(e.reason)) : 'unhandledrejection';
        } catch(ex) { msg = 'unhandledrejection'; }
        appendLog({ t: Date.now(), m: msg.substring(0, 250) });
    });

    // 暴露工具方法
    window.CX = window.CX || {};
    window.CX.errorLog = {
        get:   function() { try { return JSON.parse(localStorage.getItem(LOG_KEY) || '[]'); } catch(e) { return []; } },
        clear: function() { try { localStorage.removeItem(LOG_KEY); localStorage.removeItem(LOG_VER_KEY); } catch(e) {} }
    };
})();


// ── Native 崩溃日志收集（APK 专用）──────────────────────────────────────────
// 应用启动时向 CrashLogPlugin 请求上次崩溃的堆栈，存入 localStorage；
// 反馈时自动附带；读取后原生侧文件即删除（一次性）。
// 版本升级后自动清理旧版本残留的崩溃日志，避免误报。
(function() {
    'use strict';
    var CRASH_KEY         = 'cx_native_crash';
    var CRASH_VERSION_KEY = 'cx_native_crash_ver'; // 记录日志对应的 APK 版本
    function fetchNativeCrash() {
        try {
            var p = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.CrashLog;
            if (!p || typeof p.getLastCrash !== 'function') return;
            p.getLastCrash().then(function(res) {
                if (res && res.log) {
                    // 从日志第一行提取 "Version: x.x.x"
                    var verLine = res.log.split('\n')[0] || '';
                    var verMatch = verLine.match(/^Version:\s*(.+)/);
                    var logVer = verMatch ? verMatch[1].trim() : '';
                    try {
                        localStorage.setItem(CRASH_KEY, res.log);
                        if (logVer) localStorage.setItem(CRASH_VERSION_KEY, logVer);
                    } catch(e) {}
                }
            }).catch(function() {});
        } catch(e) {}
    }
    // 版本升级时清理旧日志
    function clearStaleVersionLog() {
        try {
            var storedCrashVer = localStorage.getItem(CRASH_VERSION_KEY);
            if (!storedCrashVer) return; // 无版本记录，不清理
            var currentVer = localStorage.getItem('cx_apk_version') || '';
            if (currentVer && currentVer !== storedCrashVer) {
                localStorage.removeItem(CRASH_KEY);
                localStorage.removeItem(CRASH_VERSION_KEY);
            }
        } catch(e) {}
    }
    // bridge 就绪后再调（DOMContentLoaded 后 Capacitor 已初始化）
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function() {
            clearStaleVersionLog();
            fetchNativeCrash();
        });
    } else {
        setTimeout(function() { clearStaleVersionLog(); fetchNativeCrash(); }, 0);
    }
    window.CX = window.CX || {};
    window.CX.nativeCrashLog = {
        get:   function() { try { return localStorage.getItem(CRASH_KEY) || ''; } catch(e) { return ''; } },
        clear: function() { try { localStorage.removeItem(CRASH_KEY); localStorage.removeItem(CRASH_VERSION_KEY); } catch(e) {} }
    };
})();


// ── CX.backStack：统一对话框/弹框返回键调度器 ──────────────────────────────
// 所有弹框/面板通过 push(closeFn) 注册，popstate 统一消费；
// nav-stack.js 通过 setFallback 注册页面跳转，作为最终兜底。
(function() {
    'use strict';
    window.CX = window.CX || {};
    var _stack = [];
    var _skip = 0;
    var _lockCount = 0; // 长任务锁：>0 时 backButton 监听器不发 history 导航，改由锁回调弹二次确认
    var _lockHandler = null; // 锁定期返回键回调（长任务弹框注册，用于触发「继续/退出」确认）
    window.addEventListener('popstate', function() {
        if (_skip > 0) { _skip--; return; }
        if (_stack.length > 0) {
            var fn = _stack.pop();
            if (fn) fn();
        } else if (window.CX.backStack._fallback) {
            window.CX.backStack._fallback();
        }
    });
    window.CX.backStack = {
        _fallback: null,
        push: function(fn) {
            _stack.push(fn);
            try { history.pushState({ cxBack: true }, ''); } catch(e) {}
        },
        pop: function() {
            if (_stack.length > 0) {
                _stack.pop();
                _skip++;
                try { history.back(); } catch(e) {}
            }
        },
        size: function() { return _stack.length; },
        setFallback: function(fn) { this._fallback = fn; },
        // Android Chrome PWA 在 location.hash 赋值后会错误触发 popstate；
        // 路由跳转前调用此方法跳过下一次 popstate，避免误触 fallback。
        skipNext: function() { _skip++; },
        // 弃置栈顶 entry（不调 history.back()），用于弹框内发起导航跳转的场景。
        // _skip++ 确保该 pushState 占位条目触发的 popstate 被静默吸收。
        abandon: function() {
            if (_stack.length > 0) { _stack.pop(); _skip++; }
        },
        // 长任务锁（备份/恢复等）：锁定期间 backButton 监听器直接吸收返回键，
        // 不调 history.back()——避免快速连按时多次 back() 位移叠加穿透栈顶守卫。
        // handler 可选：返回键到来时触发二次确认（如「继续备份 / 退出备份」）。
        lock: function(handler) { _lockCount++; if (typeof handler === 'function') _lockHandler = handler; },
        unlock: function() {
            _lockCount = Math.max(0, _lockCount - 1);
            if (_lockCount === 0) _lockHandler = null;
        },
        isLocked: function() { return _lockCount > 0; },
        triggerLockedBack: function() { if (_lockHandler) { try { _lockHandler(); } catch (e) {} } }
    };

    // ── CX.lockOverlayScroll：弹框遮罩层防滚动穿透 + 防点击穿透（通用工具）──
    // 绑定 touchstart/touchmove/touchend 到 overlay：
    //   • touchmove     — 防滚动穿透（自动识别内部可滚动子元素并处理边界）
    //   • touchend      — 防点击穿透：直接点遮罩时调 preventDefault 阻止浏览器合成 click，
    //                     同时触发可选的 onTapOverlay 回调（由调用方传入关闭逻辑）
    // 返回 cleanup 函数（可选调用，DOM 移除后 GC 自动回收）。
    window.CX.lockOverlayScroll = function(overlay, onTapOverlay) {
        var _tsY = 0;
        function _onTouchStart(e) {
            if (e.touches && e.touches.length) _tsY = e.touches[0].clientY;
        }
        function _onTouchMove(e) {
            // 向上查找 overlay 内最近的可滚动祖先
            var el = e.target;
            var scrollable = null;
            while (el && el !== overlay) {
                var oy = window.getComputedStyle(el).overflowY;
                if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight) {
                    scrollable = el;
                    break;
                }
                el = el.parentElement;
            }
            if (scrollable) {
                var down  = e.touches[0].clientY < _tsY;
                var atTop = scrollable.scrollTop <= 0;
                var atBot = scrollable.scrollTop + scrollable.clientHeight >= scrollable.scrollHeight - 1;
                if ((atTop && !down) || (atBot && down)) {
                    if (e.cancelable) e.preventDefault();
                }
            } else {
                if (e.cancelable) e.preventDefault();
            }
        }
        function _onTouchEnd(e) {
            // 手指落在遮罩空白区（非内部元素）：阻止合成 click（防穿透），并通知调用方
            if (e.target === overlay) {
                e.preventDefault();
                e.stopPropagation();
                if (onTapOverlay) onTapOverlay();
            }
        }
        overlay.addEventListener('touchstart', _onTouchStart, { passive: true });
        overlay.addEventListener('touchmove',  _onTouchMove,  { passive: false });
        overlay.addEventListener('touchend',   _onTouchEnd,   { passive: false });
        return function() {
            overlay.removeEventListener('touchstart', _onTouchStart);
            overlay.removeEventListener('touchmove',  _onTouchMove);
            overlay.removeEventListener('touchend',   _onTouchEnd);
        };
    };

    // ── CX.openDialog：通用弹框工厂 ─────────────────────────────────────────
    // 统一处理：遮罩创建、lockOverlayScroll、backStack 注册、遮罩点击关闭。
    // opts: { id, html, className, onClose, noMaskDismiss }
    //   id             — 重复打开守卫（可选）
    //   html           — 遮罩内的 innerHTML
    //   className      — 遮罩 class，默认 'cx-dialog-mask'
    //   onClose        — 关闭后回调（可选）
    //   noMaskDismiss  — true 时禁止点击遮罩空白区关闭（进行中的更新/下载等不可中断弹框）
    // 返回 { mask, close } 或 null（id 重复时）
    window.CX.openDialog = function(opts) {
        if (opts.id && document.getElementById(opts.id)) return null;
        var mask = document.createElement('div');
        if (opts.id) mask.id = opts.id;
        mask.className = opts.className || 'cx-dialog-mask';
        mask.innerHTML = opts.html || '';
        document.body.appendChild(mask);
        var _closed = false;
        function _destroy() {
            if (_closed) return; _closed = true;
            if (mask.parentNode) mask.parentNode.removeChild(mask);
            if (opts.onClose) opts.onClose();
        }
        // 系统返回键（popstate）触发：只移除 DOM，无需再调 history.back()
        window.CX.backStack.push(function() { _destroy(); });
        // 主动关闭（按钮/遮罩点击）：移除 DOM + 消耗 history 记录
        function close() { _destroy(); window.CX.backStack.pop(); }
        // lockOverlayScroll：noMaskDismiss=true 时不传 onTapOverlay，禁止触摸遮罩关闭
        window.CX.lockOverlayScroll(mask, opts.noMaskDismiss ? null : close);
        // 桌面/鼠标端：click 处理（noMaskDismiss=true 时跳过）
        if (!opts.noMaskDismiss) {
            mask.addEventListener('click', function(e) {
                if (e.target === mask) { e.stopPropagation(); close(); }
            });
        }
        return { mask: mask, close: close };
    };
})();

// 初始化主题切换功能
(function() {
    'use strict';
    
    // 状态栏 / meta[name=theme-color] 统一用页面底色 → 沉浸式阅读
    const themeMetaColors = {
        cool: '#f0f3f9',
        warm: '#f3ede4',
        dark: '#101319'
    };
    let pageScrollLockCount = 0;

    function getStoredTheme() {
        try {
            const theme = localStorage.getItem('readingTheme');
            return theme === 'cool' || theme === 'warm' || theme === 'dark' ? theme : null;
        } catch (e) {
            return null;
        }
    }

    function getPreferredTheme() {
        const savedTheme = getStoredTheme();
        if (savedTheme) {
            return savedTheme;
        }
        try {
            return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'cool';
        } catch (e) {
            return 'cool';
        }
    }

    function syncThemeColor(theme) {
        var color = themeMetaColors[theme] || themeMetaColors.cool;
        const metaThemeColor = document.querySelector('meta[name="theme-color"]');
        if (metaThemeColor) {
            metaThemeColor.setAttribute('content', color);
        }
        // 同步 Capacitor 原生状态栏颜色（DOMContentLoaded 后调用，bridge 已就绪）
        try {
            var sb = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.StatusBar;
            if (sb) {
                sb.setBackgroundColor({ color: color });
                // Capacitor StatusBar setStyle 语义：
                //   'DARK'  → setAppearanceLightStatusBars(false) → 白色图标，用于深色背景
                //   'LIGHT' → setAppearanceLightStatusBars(true)  → 黑色图标，用于浅色背景
                sb.setStyle({ style: theme === 'dark' ? 'DARK' : 'LIGHT' });
            }
        } catch (e) {}
    }

    function lockPageScroll() {
        pageScrollLockCount += 1;
        document.documentElement.classList.add('cx-scroll-locked');
        document.body.classList.add('cx-scroll-locked');
    }

    function unlockPageScroll() {
        pageScrollLockCount = Math.max(0, pageScrollLockCount - 1);
        if (pageScrollLockCount === 0) {
            document.documentElement.classList.remove('cx-scroll-locked');
            document.body.classList.remove('cx-scroll-locked');
        }
    }
    
    // 页面加载时创建主题切换UI
    function initDevConsole()  { window.CXDevConsole && window.CXDevConsole.init(); }
    function destroyDevConsole() { window.CXDevConsole && window.CXDevConsole.destroy(); }

    function initThemeToggle() {
        // 内页启动缓存检测：非主页 + PWA standalone + 缓存缺失 → 跳回主页触发安装
        (function() {
            var root = window.CX_ROOT || './';
            if (root === './') return; // 主页自己处理
            var isStandalone = window.navigator.standalone === true ||
                               window.matchMedia('(display-mode: standalone)').matches;
            var isCapacitor = !!(window.Capacitor && window.Capacitor.isNativePlatform &&
                                 window.Capacitor.isNativePlatform());
            if (!isStandalone || isCapacitor || !('caches' in window)) return;
            var storedVersion = null;
            try { storedVersion = localStorage.getItem('cx_pwa_version'); } catch(e) {}
            // 未记录版本（从未安装缓存）：直接跳回主页
            if (!storedVersion) {
                window.location.replace(root + 'index.html');
                return;
            }
            // 有版本记录但缓存可能已被清除：检查数据桶是否存在
            // 数据桶格式 cx-data-{version}（切换桶方案）；兼容旧版 cx-data / cx-main / cx-main-*
            caches.keys().then(function(keys) {
                var hasCoreCache = keys.some(function(k) {
                    return k.indexOf('cx-data-') === 0 || k === 'cx-data' || k === 'cx-main' || k.indexOf('cx-main-') === 0;
                });
                if (!hasCoreCache) {
                    window.location.replace(root + 'index.html');
                }
            }).catch(function() {});
        })();
        // 查找container元素（优先使用.container，如果没有则使用body）
        const containerEl = document.querySelector('.container') || document.body;
        
        // 创建设置按钮
        const toggleBtn = document.createElement('div');
        toggleBtn.className = 'theme-toggle-btn';
        toggleBtn.onclick = toggleThemePanel;
        toggleBtn.title = '设置';
        toggleBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 1v6m0 6v6M1 12h6m6 0h6"/><path d="M4.2 4.2l4.3 4.3m5.5 5.5l4.3 4.3M4.2 19.8l4.3-4.3m5.5-5.5l4.3-4.3"/></svg>';
        containerEl.appendChild(toggleBtn);
        
        // 创建遮罩层
        const overlay = document.createElement('div');
        overlay.className = 'theme-panel-overlay';
        overlay.id = 'themePanelOverlay';
        overlay.onclick = function() { window.toggleThemePanel(); };
        document.body.appendChild(overlay);

        // 创建设置面板
        const panel = document.createElement('div');
        panel.className = 'theme-panel';
        panel.id = 'themePanel';
        panel.innerHTML = `
            <div class="theme-panel-header">
                <div class="theme-panel-title">设置</div>
                <button class="theme-panel-close" onclick="toggleThemePanel()" title="关闭">×</button>
            </div>
            <div class="theme-section">
                <div class="theme-section-title">阅读模式</div>
                <div class="theme-options">
                    <button class="theme-option" data-theme="warm" onclick="setTheme('warm')">
                        <span class="theme-preview warm"></span>
                        <span class="theme-option-content">
                            <span class="theme-radio"></span>
                            <span class="theme-label">暖色</span>
                        </span>
                    </button>
                    <button class="theme-option" data-theme="cool" onclick="setTheme('cool')">
                        <span class="theme-preview cool"></span>
                        <span class="theme-option-content">
                            <span class="theme-radio"></span>
                            <span class="theme-label">冷色</span>
                        </span>
                    </button>
                    <button class="theme-option" data-theme="dark" onclick="setTheme('dark')">
                        <span class="theme-preview dark"></span>
                        <span class="theme-option-content">
                            <span class="theme-radio"></span>
                            <span class="theme-label">夜间</span>
                        </span>
                    </button>
                </div>
            </div>
            <div class="theme-section" id="settingsActionsSection" style="display:none">
                <div class="theme-section-title">常用功能</div>
                <div class="actions-grid">
                    <button class="action-btn" id="installBtn" style="display:none">
                        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="M4 13v7h16v-7M12 3v12m-5-5 5 5 5-5"/></svg><span class="cache-text">添加到桌面</span>
                    </button>
                    <button class="action-btn" id="androidApkBtn" style="display:none">
                        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="M6 3h12v18H6zM11 18h2"/></svg><span class="cache-text">安卓APK</span>
                    </button>
                    <button class="action-btn danger" id="clearDataBtn" style="display:none">
                        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/></svg><span class="cache-text">清理数据</span>
                    </button>
                    <button class="action-btn" id="checkUpdateBtn" style="display:none">
                        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="M20 10a8 8 0 1 0-1 6m1-12v6h-6"/></svg><span class="cache-text">检查更新</span>
                    </button>
                    <button class="action-btn sponsor" id="sponsorBtn" style="display:none">
                        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="M12 21 4 13C-2 6 6 0 12 7c6-7 14-1 8 6Z"/></svg><span class="cache-text">顾念微工</span>
                    </button>
                    <button class="action-btn feedback" id="feedbackBtn">
                        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="M3 4h18v13H9l-6 4zM7 9h10M7 13h6"/></svg><span class="cache-text">问题反馈</span>
                    </button>
                    <button class="action-btn" id="resourceMgrBtn">
                        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="M3 7l9-4 9 4v11l-9 4-9-4zM3 7l9 4 9-4M12 11v11"/></svg><span class="cache-text">资源管理</span>
                    </button>
                    <button class="action-btn" id="dataSyncBtn" style="min-height:44px">
                        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="M3 8h17l-4-4M21 16H4l4 4"/></svg><span class="cache-text">数据与同步</span>
                    </button>
                </div>
                <div class="cache-status" id="actionStatus"></div>
            </div>
            <div class="theme-section" id="autoCheckSection" style="display:none">
                <div class="theme-section-title">偏好设置</div>
                <div class="pref-row">
                    <div class="pref-label-wrap">
                        <span class="pref-title">自动检查更新</span>
                        <span class="pref-desc">启动时自动检查是否有新版本</span>
                    </div>
                    <label class="pref-toggle">
                        <input type="checkbox" id="autoCheckUpdateToggle">
                        <span class="pref-toggle-slider"></span>
                    </label>
                </div>
            </div>
            <div class="theme-section" id="devModeSection">
                <div class="theme-section-title">开发者</div>
                <div class="pref-row">
                    <div class="pref-label-wrap">
                        <span class="pref-title">开发者模式</span>
                        <span class="pref-desc">在页面底部显示调试日志</span>
                    </div>
                    <label class="pref-toggle">
                        <input type="checkbox" id="devModeToggle">
                        <span class="pref-toggle-slider"></span>
                    </label>
                </div>
            </div>
        `;
        document.body.appendChild(panel);

        // 防滚动穿透：遮罩层外触摸不穿透，面板内触摸正常滚动
        // 传入 toggleThemePanel 作为遮罩点击回调，保证移动端 touchend 也能关闭面板
        window.CX.lockOverlayScroll(overlay, function() { window.toggleThemePanel(); });

        // 加载保存的主题
        const initialTheme = getPreferredTheme();
        document.documentElement.setAttribute('data-theme', initialTheme);
        updateThemeUI(initialTheme);
        syncThemeColor(initialTheme);
        
        // 点击外部关闭面板（对话框弹层内的点击不触发）
        document.addEventListener('click', function(e) {
            const panel = document.getElementById('themePanel');
            const btn = document.querySelector('.theme-toggle-btn');
            if (panel && panel.classList.contains('show') && !panel.contains(e.target) && !btn.contains(e.target)) {
                // 若点击发生在任意弹出对话框内（含已从 DOM 移除的，closest 对 detached 仍有效），不关闭面板
                if (e.target.closest && e.target.closest('.cx-dialog-mask, .stmn-sync-mask, .lan-sync-overlay')) return;
                var masks = document.querySelectorAll('.cx-dialog-mask');
                for (var i = 0; i < masks.length; i++) {
                    if (masks[i].contains(e.target)) return;
                }
                window.toggleThemePanel(); // 通过统一入口关闭，消耗 history
            }
        });
        
        // ESC键关闭面板
        document.addEventListener('keydown', function(e) {
            if (e.key === 'Escape') {
                // 同步页位于设置上层，不能先弹出设置面板的历史记录。
                if (document.querySelector('.stmn-sync-mask, .lan-sync-overlay')) return;
                const panel = document.getElementById('themePanel');
                if (panel && panel.classList.contains('show')) {
                    window.toggleThemePanel(); // 通过统一入口关闭，消耗 history
                }
            }
        });

        // 初始化操作区按钮（所有页面通用）
        initSettingsActions();

        // 如已开启开发者模式，自动初始化控制台
        try { if (localStorage.getItem('cx_dev_mode') === '1') initDevConsole(); } catch(e) {}

        if (window.matchMedia) {
            var themeQuery = window.matchMedia('(prefers-color-scheme: dark)');
            var handleThemeQueryChange = function(event) {
                if (getStoredTheme()) return;
                var nextTheme = event.matches ? 'dark' : 'cool';
                document.documentElement.setAttribute('data-theme', nextTheme);
                updateThemeUI(nextTheme);
                syncThemeColor(nextTheme);
            };
            if (typeof themeQuery.addEventListener === 'function') {
                themeQuery.addEventListener('change', handleThemeQueryChange);
            } else if (typeof themeQuery.addListener === 'function') {
                themeQuery.addListener(handleThemeQueryChange);
            }
        }
    }

    // 初始化设置面板操作区（唯一实现；页面通过 window.CX.xxx 注册钩子覆盖默认行为）
    function initSettingsActions() {
        window.CX = window.CX || {};
        var section = document.getElementById('settingsActionsSection');
        if (section) section.style.display = 'block';
        var statusEl = document.getElementById('actionStatus');

        // ── 顾念微工：累计前台使用时长 + 定时开放（通用逻辑见 sponsor-core.js，四端同一份）──
        // 显示条件：sponsorEnabled 开启、处于开放时间窗，且累计前台活跃时长 ≥ sponsorShowMinutes。
        // 升级迁移：旧版只记录首次启动墙钟时间，这里一次性折算为活跃时长并按当前门槛封顶。
        window.CX = window.CX || {};
        (function() {
            try {
                if (!localStorage.getItem('sg_active_ms')) {
                    var firstUse = parseInt(localStorage.getItem('cx_first_use') || '0', 10);
                    if (firstUse > 0) {
                        var cfg = window.CX_SERVERS || {};
                        var minutes = parseInt(cfg.sponsorShowMinutes, 10);
                        if (!isFinite(minutes)) minutes = parseInt(cfg.sponsor_show_minutes, 10);
                        if (!isFinite(minutes)) minutes = 0;
                        var threshold = Math.max(0, minutes) * 60000;
                        var seed = Math.min(Math.max(0, Date.now() - firstUse), threshold);
                        localStorage.setItem('sg_active_ms', String(seed));
                    }
                }
            } catch(e) {}
        })();

        window.CX.applySponsorState = function(versionInfo) {
            try {
                if (window.CXSponsor && window.CXSponsor.applySponsorConfig) {
                    window.CXSponsor.applySponsorConfig(window.CX_SERVERS, versionInfo);
                }
            } catch(e) {}
            if (window.CX.evaluateSponsor) window.CX.evaluateSponsor();
        };

        if (window.CXSponsor && window.CXSponsor.createSponsor) {
            if (!window.CX.sponsor) {
                window.CX.sponsor = window.CXSponsor.createSponsor({
                    servers: function() { return window.CX_SERVERS || {}; },
                    entryId: 'sponsorBtn',
                    entryDisplay: 'inline-flex',
                    closeId: 'cxSponsorClose',
                    activeKey: 'sg_active_ms',
                    linkClass: 'cx-sponsor-link',
                    linksClass: 'cx-sponsor-links',
                    onOpen: function() { showSponsorDialog(); }
                });
                window.CX.activeTimeTracker = window.CX.sponsor.tracker;
                window.CX.isSponsorOpen = function() { return window.CX.sponsor.isOpen(); };
                window.CX.sponsorEntryVisible = function() { return window.CX.sponsor.entryVisible(); };
                window.CX.evaluateSponsor = function() { window.CX.sponsor.evaluate(); };
                window.CX.sponsor.start();
            } else {
                window.CX.sponsor.evaluate();
            }
        }

        // ── 反馈问题（所有页面）──────────────────────────────────────
        (function() {
            var feedbackBtn = document.getElementById('feedbackBtn');
            if (feedbackBtn) {
                feedbackBtn.addEventListener('click', showFeedbackDialog);
            }
        })();

        // ── 资源管理 ───────────────────────────────────────────────
        (function() {
            var resMgrBtn = document.getElementById('resourceMgrBtn');
            if (!resMgrBtn) return;
            resMgrBtn.addEventListener('click', function() {
                if (window.SongResources && window.SongResources.showDialog)
                    window.SongResources.showDialog();
            });
        })();

        var syncBtn = document.getElementById('dataSyncBtn');
        if (syncBtn) syncBtn.addEventListener('click', function() {
            if (window.CX.sync && window.CX.sync.show) {
                window.CX.sync.show();
            } else if (statusEl) {
                statusEl.className = 'cache-status error';
                statusEl.textContent = '同步模块未加载，请刷新后重试。';
            }
        });

        // 环境检测
        var ua = navigator.userAgent;
        var isCapacitor = !!(window.Capacitor && window.Capacitor.isNativePlatform &&
                             window.Capacitor.isNativePlatform());
        var isAndroid = /Android/i.test(ua);
        var isStandalone = window.CX.isStandalonePWA ? window.CX.isStandalonePWA()
            : navigator.standalone === true || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);

        // ── 清理数据（所有页面）──────────────────────────
        var clearBtn = document.getElementById('clearDataBtn');
        if (clearBtn) {
            clearBtn.style.display = 'inline-flex';
            clearBtn.addEventListener('click', function() {
                if (window.CX.clearData) { window.CX.clearData(); }
                else { defaultPromptClearData(); }
            });
        }

        // ── 检查更新（Capacitor APK / PWA standalone）──────────────────
        var updateBtn = document.getElementById('checkUpdateBtn');
        if (isCapacitor) {
            if (updateBtn) {
                updateBtn.style.display = 'inline-flex';
                updateBtn.addEventListener('click', function() {
                    if (window.AppUpdate && window.AppUpdate.showCloudflareUpdateDialog) {
                        window.AppUpdate.showCloudflareUpdateDialog();
                    }
                });
            }
        } else if (isStandalone && ('caches' in window)) {
            if (updateBtn) {
                updateBtn.style.display = 'inline-flex';
                updateBtn.addEventListener('click', function() {
                    var root = window.CX_ROOT || './';
                    if (window.AppUpdate && window.AppUpdate.showPwaUpdateDialog) {
                        window.AppUpdate.showPwaUpdateDialog({ root: root, statusEl: statusEl });
                    }
                });
            }
        }

        // ── 自动检查更新偏好设置（Capacitor APK / PWA standalone）──────
        if (isCapacitor || (isStandalone && ('caches' in window))) {
            var autoCheckSection = document.getElementById('autoCheckSection');
            var autoCheckToggle  = document.getElementById('autoCheckUpdateToggle');
            if (autoCheckSection) autoCheckSection.style.display = '';
            if (autoCheckToggle) {
                var _autoOn = true;
                try {
                    if (window.CXHotUpdate && typeof window.CXHotUpdate.getAutoCheckSetting === 'function') {
                        _autoOn = window.CXHotUpdate.getAutoCheckSetting();
                    } else {
                        _autoOn = localStorage.getItem('cx_auto_check_update') !== '0';
                    }
                } catch(e) { _autoOn = true; }
                autoCheckToggle.checked = _autoOn;
                autoCheckToggle.addEventListener('change', function() {
                    try {
                        if (window.CXHotUpdate && typeof window.CXHotUpdate.setAutoCheckSetting === 'function') {
                            window.CXHotUpdate.setAutoCheckSetting(!!this.checked);
                        } else {
                            localStorage.setItem('cx_auto_check_update', this.checked ? '1' : '0');
                        }
                    } catch(e) {}
                });
            }
        }

        // ── 开发者模式开关（设置面板内）────────────────────────────────
        (function() {
            var devToggle = document.getElementById('devModeToggle');
            if (!devToggle) return;
            try { devToggle.checked = localStorage.getItem('cx_dev_mode') === '1'; } catch(e) {}
            devToggle.addEventListener('change', function() {
                var on = this.checked;
                try { localStorage.setItem('cx_dev_mode', on ? '1' : '0'); } catch(e) {}
                if (on && window.CXDevConsole) window.CXDevConsole.init();
                else if (!on && window.CXDevConsole) window.CXDevConsole.destroy();
            });
        })();

        // ── 安卓离线 APK（Android 浏览器，非 Capacitor，所有页面可用）──
        var apkBtn = document.getElementById('androidApkBtn');
        if (isAndroid && !isCapacitor) {
            if (apkBtn) {
                apkBtn.style.display = 'inline-flex';
                apkBtn.addEventListener('click', function() {
                    if (window.CX.downloadApk) { window.CX.downloadApk(); return; }
                    // 优先用更新对话框（含版本比较 + changelog）
                    if (window.AppUpdate && window.AppUpdate.showCloudflareUpdateDialog) {
                        window.AppUpdate.showCloudflareUpdateDialog();
                        return;
                    }
                    // 降级：直接下载（共享 CX.getVersionJson 去重）
                    var root = window.CX_ROOT || './';
                    if (statusEl) { statusEl.textContent = '正在获取最新版本...'; statusEl.className = 'cache-status'; }
                    var fetchVer = window.CX && window.CX.getVersionJson
                        ? window.CX.getVersionJson()
                        : fetch(root + 'version.json?t=' + Date.now(), { cache: 'no-cache' })
                            .then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
                    fetchVer.then(function(v) {
                            if (!v) { if (statusEl) { statusEl.textContent = '获取失败'; statusEl.className = 'cache-status error'; } return; }
                            var f = v.apk_file || ('Hymn-v' + (v.apk_version || v.version) + '.apk');
                            var sz = v.apk_size ? ' (' + (v.apk_size / 1024 / 1024).toFixed(1) + ' MB)' : '';
                            if (statusEl) { statusEl.textContent = '正在下载 v' + (v.apk_version || v.version) + sz + '...'; statusEl.className = 'cache-status success'; }
                            window.open(root + f, '_blank');
                        })
                        .catch(function(e) {
                            if (statusEl) { statusEl.textContent = '获取失败: ' + e.message; statusEl.className = 'cache-status error'; }
                        });
                });
            }
        }

        // 安装事件由首页提前捕获，面板重建时读取当前状态。
        var installBtn = document.getElementById('installBtn');
        if (installBtn && window.CX.canInstallPWA && window.CX.canInstallPWA()) {
            installBtn.style.display = 'inline-flex';
            installBtn.addEventListener('click', window.CX.installPWA);
        }
    }

    // 清除数据对话框（所有页面共用）
    // 两个方向：remote — 删除离线资源（PDF/MP3 离线包，IDB sg-resources）
    //           memory — 安装与记忆（本地设置/搜索缓存/高亮等，回到出厂态）
    // onConfirm(selected) selected = 'remote' | 'memory'
    function showClearDialog(onConfirm) {
        var selected = '';
        var dlg = window.CX.openDialog({
            id: 'cxClearDialogMask',
            html: [
                '<div class="cx-dialog">',
                '  <div class="cx-dialog-title">清除数据</div>',
                '  <div class="cx-dialog-desc">选择一项清除，操作无法撤销。</div>',
                '  <div class="cx-dialog-opts">',
                '    <button class="cx-dialog-opt" aria-pressed="false" data-value="memory">',
                '      <span class="cx-dialog-opt-icon" aria-hidden="true"></span>',
                '      <span class="cx-dialog-opt-body">',
                '        <span class="cx-dialog-opt-title">重置本机数据</span>',
                '        <span class="cx-dialog-opt-sub">清除本地缓存、搜索记录、设置和本机同步副本。</span>',
                '      </span>',
                '    </button>',
                '    <button class="cx-dialog-opt" aria-pressed="false" data-value="remote">',
                '      <span class="cx-dialog-opt-icon" aria-hidden="true"></span>',
                '      <span class="cx-dialog-opt-body">',
                '        <span class="cx-dialog-opt-title">删除离线资源</span>',
                '        <span class="cx-dialog-opt-sub">删除已下载的 PDF / MP3 等离线资源包，需重新下载。</span>',
                '      </span>',
                '    </button>',
                '  </div>',
                '  <div class="cx-dialog-actions">',
                '    <button class="cx-dialog-cancel" data-action="cancel">取消</button>',
                '    <button class="cx-dialog-confirm" data-action="confirm" disabled>确定清除</button>',
                '  </div>',
                '</div>'
            ].join('')
        });
        if (!dlg) return;

        dlg.mask.addEventListener('click', async function(e) {
            var t = e.target;
            if (t.getAttribute('data-action') === 'cancel') {
                dlg.close();
                return;
            }
            // 点选卡片或 radio 时切换选中方向
            var opt = t.closest ? t.closest('.cx-dialog-opt') : null;
            if (opt) {
                var val = opt.getAttribute('data-value');
                if (val) {
                    selected = val;
                    dlg.mask.querySelector('.cx-dialog-confirm').disabled = false;
                    var opts = dlg.mask.querySelectorAll('.cx-dialog-opt');
                    for (var i = 0; i < opts.length; i++) {
                        opts[i].setAttribute('aria-pressed', String(opts[i].getAttribute('data-value') === val));
                        if (opts[i].getAttribute('data-value') === val) {
                            opts[i].className = 'cx-dialog-opt selected';
                        } else {
                            opts[i].className = 'cx-dialog-opt';
                        }
                    }
                }
                return;
            }
            if (t.getAttribute('data-action') === 'confirm') {
                // 未选择方向时禁止清除，避免误触删除
                if (!selected) {
                    var tip = dlg.mask.querySelector('.cx-dialog-desc');
                    if (tip) { tip.textContent = '⚠️ 请先选择要清除的方向：'; tip.style.color = '#e67e22'; }
                    return;
                }
                dlg.close();
                var statusEl = document.getElementById('actionStatus');
                if (statusEl) { statusEl.textContent = '🧹 正在清理中，请稍候...'; statusEl.className = 'cache-status'; }
                // 主页委托与默认实现都从这里进入。仅重置设定时清除独立的同步副本。
                if (selected === 'memory' && window.localforage) {
                    try {
                        await window.localforage.createInstance({ name: 'stmn_sync_sg', storeName: 'records' }).clear();
                    } catch (err) {
                        if (statusEl) {
                            statusEl.className = 'cache-status error';
                            statusEl.textContent = '清除本机同步数据失败，已停止重置，请重试。';
                        }
                        return;
                    }
                }
                if (onConfirm) { onConfirm(selected); return; }
                // 内置实现：按方向执行
                var steps = [];
                if (selected === 'remote') {
                    // 方向一：仅清除远程下载的诗歌资源（IDB sg-resources）
                    if (window.SongResources && window.SongResources.deleteAllResources) {
                        steps.push(window.SongResources.deleteAllResources().catch(function() {}));
                    }
                    Promise.all(steps).then(function() {
                        try{window.history.replaceState(null,'',window.location.pathname);}catch(e){}
                        window.location.reload();
                    });
                    return;
                }
                // 方向二：安装与记忆（含搜索缓存，回到出厂态）
                if ('serviceWorker' in navigator) {
                    steps.push(navigator.serviceWorker.getRegistrations().then(function(regs) {
                        return Promise.all(regs.map(function(r) { return r.unregister(); }));
                    }).catch(function() {}));
                }
                if ('caches' in window) {
                    steps.push(caches.keys().then(function(keys) {
                        return Promise.all(keys.map(function(k) { return caches.delete(k); }));
                    }).catch(function() {}));
                }
                if (window.localforage) {
                    steps.push(window.localforage.clear().catch(function() {}));
                }
                try {
                    var theme = localStorage.getItem('readingTheme');
                    var highlights = localStorage.getItem('cx_highlights');
                    var activeMs = localStorage.getItem('sg_active_ms');  // 保留赞助前台活跃时长
                    var footprints = localStorage.getItem('sg_footprints'); // 保留足迹
                    for (var i = localStorage.length - 1; i >= 0; i--) {
                        var k = localStorage.key(i); if (k) localStorage.removeItem(k);
                    }
                    if (theme)      localStorage.setItem('readingTheme', theme);
                    if (highlights) localStorage.setItem('cx_highlights', highlights);
                    if (activeMs)   localStorage.setItem('sg_active_ms', activeMs);
                    if (footprints) localStorage.setItem('sg_footprints', footprints);
                } catch(ex) {}
                Promise.all(steps).then(function() {
                    // 完整页面重载而非 hash 切换，确保 SW 真正注销
                    try{window.history.replaceState(null,'',window.location.pathname);}catch(e){}
                    window.location.reload();
                });
            }
        });
    }
    window.CX = window.CX || {};
    window.CX.showClearDialog = showClearDialog;

    function defaultPromptClearData() { showClearDialog(); }

    // 赞助对话框
    function showSponsorDialog() {
        // 定时开放：窗口外不弹框（入口本应隐藏，此处为二次防护）
        if (window.CX.isSponsorOpen && !window.CX.isSponsorOpen()) return;
        var SPONSOR_SERVERS = (window.CX_SERVERS && (window.CX_SERVERS.cloudflare || window.CX_SERVERS.appPages)) || [];
        var SPONSOR_IMAGES = (window.CX_SERVERS && window.CX_SERVERS.sponsorImages) || {};
        // 兜底：remote-config 未下发图片路径时用旧路径（兼容老版本配置）
        var imgFiles = {
            wx: SPONSOR_IMAGES.wx || 'image/zanzhu-wx.png',
            zfb: SPONSOR_IMAGES.zfb || 'image/zanzhu-zfb.jpg'
        };
        // 底部快捷链接：多链接 HEAD 竞速择优跳转（sponsor-core.js 统一实现）
        var linksHtml = window.CX.sponsor ? window.CX.sponsor.linksHtml() : '';

        var dlg = window.CX.openDialog({
            id: 'cxSponsorMask',
            html: [
                '<div class="cx-sponsor-box">',
                '  <div class="cx-sponsor-close" id="cxSponsorClose">×</div>',
                '  <div class="cx-sponsor-title">❤️ 顾念微工</div>',
                '  <div class="cx-sponsor-desc">蒙福有余，可助这盏灯不灭 🌟</div>',
                '  <div class="cx-sponsor-tabs">',
                '    <button class="cx-sponsor-tab active" data-type="wx">🟢 微信</button>',
                '    <button class="cx-sponsor-tab" data-type="zfb">🔵 支付宝</button>',
                '  </div>',
                '  <div class="cx-sponsor-img-wrap" id="cxSponsorImgWrap"></div>',
                linksHtml,
                '</div>'
            ].join('')
        });
        if (!dlg) return;

        // 关闭 & 标签切换（t === mask 空白区由 openDialog 统一处理）
        dlg.mask.addEventListener('click', function(e) {
            var t = e.target;
            if (t.id === 'cxSponsorClose') { dlg.close(); return; }
            var tab = t.closest ? t.closest('.cx-sponsor-tab') : (t.classList.contains('cx-sponsor-tab') ? t : null);
            if (tab && tab.dataset.type) {
                dlg.mask.querySelectorAll('.cx-sponsor-tab').forEach(function(b) { b.classList.remove('active'); });
                tab.classList.add('active');
                loadImg(tab.dataset.type);
                return;
            }
            // 外部链接点击：多链接竞速择优跳转
            var linkBtn = t.closest ? t.closest('.cx-sponsor-link') : (t.classList.contains('cx-sponsor-link') ? t : null);
            if (linkBtn && linkBtn.dataset.idx != null) {
                e.preventDefault();
                if (window.CX.sponsor) window.CX.sponsor.openLink(parseInt(linkBtn.dataset.idx, 10));
            }
        });

        // 使用统一图片加载工具
        function loadImg(type) {
            var imgWrap = document.getElementById('cxSponsorImgWrap');
            if (!imgWrap) return;
            CX.loadRemoteImage(imgWrap, SPONSOR_SERVERS, imgFiles[type],
                type === 'wx' ? '微信赞助二维码' : '支付宝赞助二维码',
                {
                    className: 'cx-sponsor-qr',
                    loadingText: '加载中…',
                    errorText: '加载失败',
                    onLoad: function(img) {
                        img.style.cursor = 'zoom-in';
                        img.addEventListener('click', function() {
                            if (window.openImageViewer) window.openImageViewer(img.src);
                        });
                    }
                }
            );
        }

        // 初始加载微信
        loadImg('wx');
    }
    window.CX.showSponsorDialog = showSponsorDialog;

    // 反馈问题对话框
    function showFeedbackDialog() {
        var PUSH_URLS = (window.CX_SERVERS && window.CX_SERVERS.push) || [];
        var MAX_LEN = 500;

        var dlg = window.CX.openDialog({
            id: 'cxFeedbackMask',
            html: [
                '<div class="cx-feedback-box">',
                '  <div class="cx-feedback-header">',
                '    <div class="cx-feedback-title">问题反馈</div>',
                '    <button class="cx-feedback-close" id="cxFeedbackClose" aria-label="关闭">×</button>',
                '  </div>',
                '  <div class="cx-feedback-body">',
                '    <textarea class="cx-feedback-textarea" id="cxFeedbackText" aria-label="问题或建议" maxlength="' + MAX_LEN + '" placeholder="请描述您遇到的问题或建议…"></textarea>',
                '    <div class="cx-feedback-count" id="cxFeedbackCount">0/' + MAX_LEN + '</div>',
                '    <div class="cx-feedback-tip">请先检查更新，部分问题可能已在新版修复。</div>',
                '    <div class="cx-feedback-status" id="cxFeedbackStatus"></div>',
                '  </div>',
                '  <div class="cx-feedback-actions">',
                '    <button class="cx-feedback-cancel" id="cxFeedbackCancelBtn">取消</button>',
                '    <button class="cx-feedback-submit" id="cxFeedbackSubmitBtn">发送</button>',
                '  </div>',
                '</div>'
            ].join('')
        });
        if (!dlg) return;

        setTimeout(function() {
            var ta = document.getElementById('cxFeedbackText');
            if (ta) ta.focus();
        }, 100);

        var closeBtn = document.getElementById('cxFeedbackClose');
        if (closeBtn) closeBtn.addEventListener('click', dlg.close);

        var cancelBtn = document.getElementById('cxFeedbackCancelBtn');
        if (cancelBtn) cancelBtn.addEventListener('click', dlg.close);

        var textarea = document.getElementById('cxFeedbackText');
        var countEl = document.getElementById('cxFeedbackCount');
        if (textarea && countEl) {
            var _composing = false;
            function updateCount() {
                countEl.textContent = textarea.value.length + '/' + MAX_LEN;
            }
            textarea.addEventListener('compositionstart', function() { _composing = true; });
            textarea.addEventListener('compositionend', function() { _composing = false; updateCount(); });
            textarea.addEventListener('input', function() { if (!_composing) updateCount(); });
        }

        var submitBtn = document.getElementById('cxFeedbackSubmitBtn');
        var statusEl = document.getElementById('cxFeedbackStatus');
        if (submitBtn) {
            submitBtn.addEventListener('click', function() {
                var text = textarea ? textarea.value.trim() : '';
                if (!text) {
                    if (statusEl) { statusEl.textContent = '请输入反馈内容'; statusEl.className = 'cx-feedback-status error'; }
                    return;
                }
                submitBtn.disabled = true;
                submitBtn.textContent = '发送中…';
                if (statusEl) { statusEl.textContent = ''; statusEl.className = 'cx-feedback-status'; }

                // 收集设备信息
                var ua = navigator.userAgent || '';
                var platform = navigator.platform || '';
                var screenInfo = (screen.width || 0) + 'x' + (screen.height || 0);
                var appVer = '';
                try {
                    if (window.CX && typeof window.CX.getAppVersionSync === 'function') {
                        appVer = window.CX.getAppVersionSync();
                    }
                    if (!appVer) {
                        var vEl = document.querySelector('meta[name="app-version"]');
                        if (vEl) appVer = vEl.getAttribute('content') || '';
                    }
                    if (!appVer) appVer = localStorage.getItem('cx_apk_version') || localStorage.getItem('cx_pwa_version') || '';
                } catch(e) {}

                // 运行环境：APK / PWA / 浏览器
                var runEnv = '浏览器';
                try {
                    if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) {
                        runEnv = 'APK';
                    } else if (window.navigator.standalone === true ||
                               (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)) {
                        runEnv = 'PWA';
                    }
                } catch(e) {}

                // 拆解 UA 字段
                function parseUA(uaStr) {
                    var lines = [];
                    // OS + 机型
                    var os = '';
                    var m;
                    if ((m = uaStr.match(/Android\s+([\d.]+)/i))) {
                        os = 'Android ' + m[1];
                        // 精确匹配 "; 设备型号 Build/" 或 "; 设备型号)"，不用贪婪 [^)]*
                        var dev = uaStr.match(/;\s*([^;()]+?)\s+Build\//i) ||
                                  uaStr.match(/;\s*([^;()]+?)\s*\)/i);
                        if (dev) {
                            var model = dev[1].trim();
                            // 排除 "Android X.X" 本身
                            if (!/^Android\s/i.test(model) && !/^Linux$/i.test(model)) {
                                os += ' / ' + model;
                            }
                        }
                    } else if ((m = uaStr.match(/iPhone OS ([\d_]+)/i))) {
                        var iosVer = m[1].replace(/_/g, '.');
                        // iOS 26+ Safari 的 UA 把系统版本冻结在 18.x，真实版本体现在 Version/xx 上
                        var safariM = uaStr.match(/Version\/(\d+)(?:\.([\d.]+))?.*Safari/i);
                        if (safariM && parseInt(safariM[1], 10) >= 26 && parseInt(iosVer.split('.')[0], 10) < 26) {
                            iosVer = safariM[1] + (safariM[2] ? '.' + safariM[2] : '');
                        }
                        os = 'iOS ' + iosVer;
                    } else if ((m = uaStr.match(/iPad.*OS ([\d_]+)/i))) {
                        var ipadVer = m[1].replace(/_/g, '.');
                        var ipadSafariM = uaStr.match(/Version\/(\d+)(?:\.([\d.]+))?.*Safari/i);
                        if (ipadSafariM && parseInt(ipadSafariM[1], 10) >= 26 && parseInt(ipadVer.split('.')[0], 10) < 26) {
                            ipadVer = ipadSafariM[1] + (ipadSafariM[2] ? '.' + ipadSafariM[2] : '');
                        }
                        os = 'iPadOS ' + ipadVer;
                    } else if (/Macintosh/i.test(uaStr) && /Mobile\//.test(uaStr)) {
                        // iPadOS 13+ 默认 UA 伪装成 Mac；带 Mobile/ 的 Macintosh 即 iPad
                        var padM = uaStr.match(/Version\/(\d+)(?:\.([\d.]+))?.*Safari/i);
                        os = 'iPadOS' + (padM ? ' ' + padM[1] + (padM[2] ? '.' + padM[2] : '') : '');
                    } else if ((m = uaStr.match(/Windows NT ([\d.]+)/i))) {
                        var winMap = {'10.0':'10/11','6.3':'8.1','6.2':'8','6.1':'7'};
                        os = 'Windows ' + (winMap[m[1]] || m[1]);
                    } else if ((m = uaStr.match(/Mac OS X ([\d_]+)/i))) {
                        os = 'macOS ' + m[1].replace(/_/g, '.');
                    } else if (/Linux/i.test(uaStr)) {
                        os = 'Linux';
                    }
                    if (os) lines.push('系统: ' + os);
                    // 浏览器 / WebView
                    var browser = '';
                    if (/wv\)/.test(uaStr) || /; wv/.test(uaStr)) {
                        var wvVer = uaStr.match(/Chrome\/([\d.]+)/i);
                        browser = 'WebView (Chrome/' + (wvVer ? wvVer[1] : '?') + ')';
                    } else if ((m = uaStr.match(/Edg\/([\d.]+)/i))) {
                        browser = 'Edge ' + m[1];
                    } else if ((m = uaStr.match(/OPR\/([\d.]+)/i))) {
                        browser = 'Opera ' + m[1];
                    } else if ((m = uaStr.match(/Chrome\/([\d.]+)/i))) {
                        browser = 'Chrome ' + m[1];
                    } else if ((m = uaStr.match(/Firefox\/([\d.]+)/i))) {
                        browser = 'Firefox ' + m[1];
                    } else if ((m = uaStr.match(/Version\/([\d.]+).*Safari/i))) {
                        browser = 'Safari ' + m[1];
                    }
                    if (browser) lines.push('浏览器: ' + browser);
                    return lines;
                }
                var uaLines = parseUA(ua);

                function doSend(ip, region) {
                    var ipStr = region ? ip + ' (' + region + ')' : ip;
                    var deviceLines = [
                        'IP: ' + ipStr,
                        '环境: ' + runEnv,
                        '平台: ' + platform,
                        '屏幕: ' + screenInfo,
                        appVer ? '版本: ' + appVer : '',
                    ].concat(uaLines).filter(Boolean).join('\n');

                    // 附加 JS 错误日志
                    var errorLog = (window.CX && window.CX.errorLog) ? window.CX.errorLog.get() : [];
                    var logLines = '';
                    if (errorLog.length > 0) {
                        var fmt = errorLog.slice(-12).map(function(e) {
                            var d = new Date(e.t);
                            var ts = (d.getMonth()+1) + '/' + d.getDate() + ' '
                                   + String(d.getHours()).padStart(2,'0') + ':'
                                   + String(d.getMinutes()).padStart(2,'0') + ':'
                                   + String(d.getSeconds()).padStart(2,'0');
                            return '[' + ts + '] ' + (e.s ? e.s + ' ' : '') + e.m;
                        }).join('\n');
                        logLines = '\n\n--- 错误日志 ---\n' + fmt;
                    }

                    // 附加原生崩溃日志（APK 闪退后下次启动时写入）
                    var crashLog = (window.CX && window.CX.nativeCrashLog) ? window.CX.nativeCrashLog.get() : '';
                    if (crashLog) {
                        logLines += '\n\n--- 崩溃日志 ---\n' + crashLog.substring(0, 1200);
                    }

                    var content = text + '\n\n---\n' + deviceLines + logLines;

                    function tryPush(idx) {
                        if (idx >= PUSH_URLS.length) {
                            submitBtn.disabled = false;
                            submitBtn.textContent = '发送';
                            if (statusEl) { statusEl.textContent = '发送失败，请稍后重试'; statusEl.className = 'cx-feedback-status error'; }
                            return;
                        }
                        var ctrl = new AbortController();
                        var timer = setTimeout(function() { ctrl.abort(); }, 10000);
                        fetch(PUSH_URLS[idx], {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ title: '用户反馈', content: content }),
                            signal: ctrl.signal
                        })
                        .then(function(r) {
                            clearTimeout(timer);
                            if (!r.ok) throw new Error('HTTP ' + r.status);
                            return r.json();
                        })
                        .then(function() {
                            // 发送成功，清除错误日志和崩溃日志
                            if (window.CX && window.CX.errorLog) window.CX.errorLog.clear();
                            if (window.CX && window.CX.nativeCrashLog) window.CX.nativeCrashLog.clear();
                            if (statusEl) { statusEl.textContent = '✓ 发送成功，感谢您的反馈！'; statusEl.className = 'cx-feedback-status success'; }
                            setTimeout(dlg.close, 1800);
                        })
                        .catch(function() { clearTimeout(timer); tryPush(idx + 1); });
                    }
                    tryPush(0);
                }

                // 获取真实 IP 及归属地（多级降级，每次最多等 5s）
                // ipip.net 直接返回 "IP: 1.2.3.4 来自于：中国 广东 广州"，一次拿到 IP+地区
                // ipinfo.io / ipapi.co 只返回纯 IP，额外请求 ipapi.co/json 补充地区
                var _ip = window.CX_SERVERS && window.CX_SERVERS.ipApis;
                var IP_APIS = [
                    {
                        url: (_ip && _ip[0]) || '',
                        parse: function(t) {
                            var m = t.match(/(\d{1,3}(?:\.\d{1,3}){3})/);
                            if (!m) return null;
                            var ip = m[1];
                            var rm = t.match(/来自于[：:]\s*(.+)/);
                            var region = rm ? rm[1].trim().replace(/\s+/g, ' ') : '';
                            return { ip: ip, region: region };
                        }
                    },
                    {
                        url: (_ip && _ip[1]) || '',
                        parse: function(t) {
                            try {
                                var d = JSON.parse(t);
                                var ip = d.ip || '';
                                var parts = [d.country, d.region, d.city].filter(Boolean);
                                return ip ? { ip: ip, region: parts.join(' ') } : null;
                            } catch(e) { return null; }
                        }
                    }
                ];
                function fetchIp(idx) {
                    if (idx >= IP_APIS.length) { doSend('未知', ''); return; }
                    var api = IP_APIS[idx];
                    var ctrl = new AbortController();
                    var timer = setTimeout(function() { ctrl.abort(); }, 5000);
                    fetch(api.url, { cache: 'no-cache', signal: ctrl.signal })
                        .then(function(r) { clearTimeout(timer); return r.text(); })
                        .then(function(t) {
                            var res = api.parse(t);
                            if (res && res.ip) { doSend(res.ip, res.region || ''); } else { fetchIp(idx + 1); }
                        })
                        .catch(function() { clearTimeout(timer); fetchIp(idx + 1); });
                }
                // 发送前实时读取一次热更实际版本（覆盖启动回填未完成的情况）
                if (window.CX && typeof window.CX.resolveAppVersion === 'function') {
                    window.CX.resolveAppVersion(function(v) { if (v) appVer = v; fetchIp(0); });
                } else {
                    fetchIp(0);
                }
            });
        }
    }

    function closeThemePanelInternal(panel, overlay) {
        panel.classList.remove('show');
        if (overlay) overlay.classList.remove('show');
        unlockPageScroll();
    }

    // 切换主题面板显示/隐藏
    window.toggleThemePanel = function() {
        var panel = document.getElementById('themePanel');
        if (!panel) return;
        var overlay = document.getElementById('themePanelOverlay');
        var willShow = !panel.classList.contains('show');
        if (willShow) {
            panel.classList.add('show');
            if (overlay) overlay.classList.add('show');
            lockPageScroll();
            // 打开：push 关闭回调
            window.CX.backStack.push(function() {
                closeThemePanelInternal(panel, overlay);
            });
        } else {
            closeThemePanelInternal(panel, overlay);
            // 手动关闭：消耗对应 history 记录
            window.CX.backStack.pop();
        }
    };
    
    // 设置主题
    window.setTheme = function(theme) {
        document.documentElement.setAttribute('data-theme', theme);
        try {
            localStorage.setItem('readingTheme', theme);
        } catch (e) {}
        updateThemeUI(theme);
        syncThemeColor(theme);
    };
    
    // 更新主题UI状态
    function updateThemeUI(theme) {
        document.querySelectorAll('.theme-option').forEach(function(option) {
            option.setAttribute('aria-pressed', String(option.getAttribute('data-theme') === theme));
            if (option.getAttribute('data-theme') === theme) {
                option.classList.add('active');
            } else {
                option.classList.remove('active');
            }
        });
    }
    
    // DOM加载完成后初始化
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initThemeToggle);
    } else {
        initThemeToggle();
    }
})();
