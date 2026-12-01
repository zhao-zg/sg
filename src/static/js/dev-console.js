/**
 * 开发者调试控制台
 * 脚本加载时立刻开始无条件缓冲所有 console 输出（最多 500 条）。
 * 通过 window.CXDevConsole.init() 创建可视面板（展示历史缓冲）。
 * 通过 window.CXDevConsole.destroy() 仅移除面板，缓冲继续运行。
 * 由 theme-toggle.js 在"开发者模式"开关变更时驱动。
 */
(function() {
    'use strict';

    var _origConsole = {
        log:   console.log.bind(console),
        warn:  console.warn.bind(console),
        error: console.error.bind(console),
        info:  console.info.bind(console),
        debug: console.debug.bind(console)
    };
    var _devLogBuf = [];

    // ── 立即安装拦截，无论面板是否开启 ──────────────────────────────────
    function _hook(level) {
        return function() {
            _origConsole[level].apply(console, arguments);
            var msg = Array.prototype.slice.call(arguments).map(function(a) {
                if (a instanceof Error) return a.message + (a.stack ? '\n' + a.stack : '');
                try { return typeof a === 'object' ? JSON.stringify(a) : String(a); } catch(ex) { return String(a); }
            }).join(' ');
            var entry = { t: Date.now(), level: level, text: msg };
            _devLogBuf.push(entry);
            if (_devLogBuf.length > 500) _devLogBuf.shift();
            // 若面板已打开，实时追加
            var body = document.getElementById('cx-dev-console-body');
            if (body) {
                body.appendChild(_buildLogRow(entry));
                while (body.childNodes.length > 500) body.removeChild(body.firstChild);
                var el = document.getElementById('cx-dev-console');
                if (el && el.classList.contains('expanded')) body.scrollTop = body.scrollHeight;
            }
        };
    }
    console.log   = _hook('log');
    console.warn  = _hook('warn');
    console.error = _hook('error');
    console.info  = _hook('info');
    console.debug = _hook('debug');

    // 捕获未处理的运行时错误（浏览器不走 console.error）
    window.addEventListener('error', function(e) {
        var msg = e.message || String(e);
        if (e.filename) msg += '\n  at ' + e.filename + ':' + e.lineno + ':' + e.colno;
        var entry = { t: Date.now(), level: 'error', text: '[uncaught] ' + msg };
        _devLogBuf.push(entry);
        if (_devLogBuf.length > 500) _devLogBuf.shift();
        var body = document.getElementById('cx-dev-console-body');
        if (body) {
            body.appendChild(_buildLogRow(entry));
            var el = document.getElementById('cx-dev-console');
            if (el && el.classList.contains('expanded')) body.scrollTop = body.scrollHeight;
        }
    }, true);

    // 捕获未处理的 Promise rejection
    window.addEventListener('unhandledrejection', function(e) {
        var reason = e.reason;
        var msg = reason instanceof Error
            ? reason.message + (reason.stack ? '\n' + reason.stack : '')
            : String(reason);
        var entry = { t: Date.now(), level: 'error', text: '[unhandledrejection] ' + msg };
        _devLogBuf.push(entry);
        if (_devLogBuf.length > 500) _devLogBuf.shift();
        var body = document.getElementById('cx-dev-console-body');
        if (body) {
            body.appendChild(_buildLogRow(entry));
            var el = document.getElementById('cx-dev-console');
            if (el && el.classList.contains('expanded')) body.scrollTop = body.scrollHeight;
        }
    });

    // 控制台面板仅由开发者模式开关（cx_dev_mode）触发，不自动初始化

    function _buildLogRow(entry) {
        var d  = new Date(entry.t);
        var hh = String(d.getHours()).padStart(2, '0');
        var mm = String(d.getMinutes()).padStart(2, '0');
        var ss = String(d.getSeconds()).padStart(2, '0');
        var row = document.createElement('div');
        row.className = 'cx-dev-log' + (entry.level === 'log' ? '' : ' ' + entry.level);
        row.textContent = hh + ':' + mm + ':' + ss + ' ' + entry.text;
        return row;
    }

    // ── PDF 底部遮挡诊断（song-app.js 尾部留白问题专用）────────────────────
    // 在真机无调试器的环境里，把关键几何量打日志：视口/容器/末元素/占位块/条状态。
    function _runTailDiag() {
        var inner = document.querySelector('.sg-pdf-inner[data-slot="center"]')
                 || document.querySelector('.sg-pdf-inner');
        function ln(t) { console.log('[tailDiag] ' + t); }
        if (!inner) { ln('未找到 .sg-pdf-inner（请先打开一首歌再诊断）'); return; }
        var vv = window.visualViewport;
        var ir = inner.getBoundingClientRect();
        var last = inner.lastElementChild;
        var st = inner.scrollTop;
        // 用探针元素直接量 env(safe-area-inset-bottom)，不依赖 song-app 内部函数
        var probe = document.createElement('div');
        probe.style.cssText = 'position:fixed;left:-9999px;bottom:0;width:0;height:0;padding-bottom:env(safe-area-inset-bottom,0px);visibility:hidden;pointer-events:none';
        document.body.appendChild(probe);
        var envB = parseFloat(getComputedStyle(probe).paddingBottom) || 0;
        if (probe.parentNode) probe.parentNode.removeChild(probe);
        ln('viewport: innerHeight=' + window.innerHeight +
            (vv ? (' vvH=' + vv.height.toFixed(1) + ' vvTop=' + vv.offsetTop.toFixed(1) + ' vvScale=' + (vv.scale || 1)) : ' (无visualViewport)') +
            ' dpr=' + (window.devicePixelRatio || 1) + ' env安全区=' + envB);
        ln('standalone=' + ((window.navigator.standalone === true) || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)));
        ln('inner: clientH=' + inner.clientHeight + ' scrollH=' + inner.scrollHeight +
            ' scrollTop=' + st.toFixed(1) + ' maxScroll=' + (inner.scrollHeight - inner.clientHeight));
        ln('innerRect: top=' + ir.top.toFixed(1) + ' bottom=' + ir.bottom.toFixed(1) +
            ' (bottom−innerHeight=' + (ir.bottom - window.innerHeight).toFixed(1) + ')');
        var app = document.getElementById('app');
        if (app) {
            var ar = app.getBoundingClientRect();
            ln('#app: top=' + ar.top.toFixed(1) + ' bottom=' + ar.bottom.toFixed(1) + ' h=' + ar.height.toFixed(1));
        }
        var track = document.getElementById('sgCarouselTrack');
        if (track) {
            var tr = track.getBoundingClientRect();
            ln('#track: top=' + tr.top.toFixed(1) + ' bottom=' + tr.bottom.toFixed(1) + ' h=' + tr.height.toFixed(1));
        }
        if (last) {
            var lr = last.getBoundingClientRect();
            var contentTotal = lr.bottom - ir.top + st;
            ln('lastEl: ' + (last.tagName || '?') + ' bottom视口=' + lr.bottom.toFixed(1) +
                ' h=' + lr.height.toFixed(1) + ' contentTotal=' + contentTotal.toFixed(1) +
                ' scrollH−contentTotal=' + (inner.scrollHeight - contentTotal).toFixed(1));
        } else {
            ln('inner 无子元素');
        }
        var cs = getComputedStyle(inner, '::after');
        var spacerEl = inner.querySelector(':scope > .sg-tail-spacer');
        ln('spacer: 元素=' + (spacerEl ? ('有 h=' + spacerEl.offsetHeight + ' 在末尾=' + (spacerEl === inner.lastElementChild)) : '无')
            + ' ::after.height=' + (cs.height || '?')
            + ' tailBase=' + JSON.stringify(inner.style.getPropertyValue('--sg-tail-base'))
            + ' tailExtra=' + JSON.stringify(inner.style.getPropertyValue('--sg-tail-extra'))
            + ' _barsPad=' + inner._barsPad
            + ' --app-h=' + JSON.stringify(getComputedStyle(document.documentElement).getPropertyValue('--app-h')));
        var nav = document.getElementById('sgBottomNav');
        var pb = document.getElementById('sgPlayerBar');
        ln('bars: nav.visible=' + (nav ? nav.classList.contains('visible') : '无') +
            ' player.visible=' + (pb ? (pb.style.display !== 'none' && pb.classList.contains('visible')) : '无') +
            ' player.display=' + (pb ? pb.style.display : '无'));
        // 滚回最底再量一次末元素（用户若没滚到底，给出“到最底后”的预测值）
        if (inner.scrollHeight > inner.clientHeight + 2) {
            inner.scrollTop = inner.scrollHeight;
        }
    }

    function init() {
        if (document.getElementById('cx-dev-console')) return;
        var el = document.createElement('div');
        el.id = 'cx-dev-console';
        el.className = 'collapsed';
        el.innerHTML = [
            '<div id="cx-dev-console-bar">',
            '  <span id="cx-dev-console-title">DEV ▲</span>',
            '  <div id="cx-dev-console-actions">',
            '    <button class="cx-dev-btn" id="cx-dev-clear">清除</button>',
            '    <button class="cx-dev-btn" id="cx-dev-tail">尾部诊断</button>',
            '    <button class="cx-dev-btn" id="cx-dev-copy">复制</button>',
            '    <button class="cx-dev-btn" id="cx-dev-close">✕</button>',
            '  </div>',
            '</div>',
            '<div id="cx-dev-console-body"></div>'
        ].join('');
        document.body.appendChild(el);

        var bar   = document.getElementById('cx-dev-console-bar');
        var body  = document.getElementById('cx-dev-console-body');
        var title = document.getElementById('cx-dev-console-title');

        // 将历史缓冲全部渲染到面板
        if (_devLogBuf.length) {
            var frag = document.createDocumentFragment();
            for (var bi = 0; bi < _devLogBuf.length; bi++) frag.appendChild(_buildLogRow(_devLogBuf[bi]));
            body.appendChild(frag);
        }

        // bar 点击切换收起 / 展开
        bar.addEventListener('click', function(e) {
            if (e.target.classList.contains('cx-dev-btn')) return;
            var c = el.classList;
            if (c.contains('collapsed')) {
                c.remove('collapsed'); c.add('expanded');
                title.textContent = 'DEV ▼';
                body.scrollTop = body.scrollHeight;
            } else {
                c.remove('expanded'); c.add('collapsed');
                title.textContent = 'DEV ▲';
            }
        });

        // 清除
        document.getElementById('cx-dev-clear').addEventListener('click', function(e) {
            e.stopPropagation();
            body.innerHTML = '';
            _devLogBuf = [];
        });

        // 底部遮挡诊断（点一次打一组；滚动到目标位置后再点，数字即当前状态）
        document.getElementById('cx-dev-tail').addEventListener('click', function(e) {
            e.stopPropagation();
            _runTailDiag();
            el.classList.remove('collapsed');
            el.classList.add('expanded');
            document.getElementById('cx-dev-console-title').textContent = 'DEV ▼';
            body.scrollTop = body.scrollHeight;
        });

        // 复制
        document.getElementById('cx-dev-copy').addEventListener('click', function(e) {
            e.stopPropagation();
            var txt = _devLogBuf.map(function(r) { return '[' + r.level + '] ' + r.text; }).join('\n');
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(txt).catch(function() {});
            } else {
                var ta = document.createElement('textarea');
                ta.value = txt;
                ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0';
                document.body.appendChild(ta);
                ta.select();
                try { document.execCommand('copy'); } catch(ex) {}
                document.body.removeChild(ta);
            }
        });

        // 关闭按钮：仅隐藏面板，不停止拦截
        document.getElementById('cx-dev-close').addEventListener('click', function(e) {
            e.stopPropagation();
            try { localStorage.setItem('cx_dev_mode', '0'); } catch(ex) {}
            var tog = document.getElementById('devModeToggle');
            if (tog) tog.checked = false;
            destroy();
        });
    }

    // 仅移除 DOM，console 拦截和缓冲继续运行
    function destroy() {
        var el = document.getElementById('cx-dev-console');
        if (el && el.parentNode) el.parentNode.removeChild(el);
    }

    window.CXDevConsole = { init: init, destroy: destroy };
})();

