(function () {
  'use strict';

  // ── 状态 ────────────────────────────────────────────────────────────────
  var songsData = null;
  var catCache = {};
  var pdfjsLib = null;
  var currentCat = null;
  var currentSong = null;   // 当前打开的歌曲对象（含 path/whitePdf/whitePage）
  var isWhiteMode = false;
  var _renderToken = 0;     // 每次 renderPdf 自增，旧的异步回调检测到 token 变化则放弃
  var _pdfDocCache = {};    // path → PDFDocumentProxy，缓存已加载的 PDF 文档
  var _barHideTimer = null;
  var _catSongList = [];    // 当前分类歌曲扁平列表（供左右滑动切换）
  var _catSongIdx = -1;     // 当前歌曲在 _catSongList 中的索引
  var _songHistory = [];    // 浏览历史 [{song, label, catList, catIdx}]，最多30条
  var _historyIdx = -1;     // 当前在历史中的位置
  var _pdfZoom = 1.0;       // PDF 缩放级别（捏合手势）
  var _appShown = false;    // 首帧渲染后才淡入 #app
  var _restoreCancelled = false; // 用户手动操作后取消静默恢复上次歌曲
  var _pdfPageCache = {};   // cacheKey → {canvas,vp,dpr}，预渲染 canvas（离屏）
                            // 首屏页 key=pdfPath；相邻歌预热页 key=pdfPath:N（N=2..），
                            // _destroyDocCache 前缀清理天然覆盖两者
  var _activePdfPath = null; // 主渲染器当前正在渲染的 PDF 路径（防止预加载器竞争取消）
  var _docCacheOrder = [];  // _pdfDocCache LRU 访问顺序（最旧→最新）
  var _MAX_DOC_CACHE = 3;   // 最多缓存 3 个 PDF 文档（超出时 destroy 最旧的，防字体缓存污染）
  var _MAX_PREHEAT_PAGES = 30; // 相邻歌空闲预热最大页数（覆盖任意长歌：蓝版多页/长诗全量预热，拖拽预览触摸开始即有内容，无白帧；30 为防御上限，防止极端超长 PDF 无限预热）
  var _activePreloadTasks = []; // 正在进行的预加载 render 任务（主渲染开始前统一 cancel）
  var _activePreloadLoadingTasks = []; // 正在飞行的预加载 getDocument 任务（主渲染开始前统一 destroy）
  var _whiteBtnAvailCache = {}; // whitePdf path → true/false，白版可用性缓存，避免重复 HEAD 请求
  // 版本（蓝版/白版/简版）状态：全局偏好写 localStorage（sg_version_pref），
  // 换歌/冷启动沿用；当前曲无偏好版本时自动回退到有内容的版本显示（不改写偏好）
  var _VERSION_KEY = 'sg_version_pref';
  var _versionPref = 'blue';    // blue | white | jianpu
  var _lastPdfPref = 'blue';    // 最近一次选用的 PDF 版本（从简版返回乐谱时用）
  var isJianpuMode = false;     // 简谱（简版）视图状态（数据 = src/static/jianpu 随 App 打包）
  var _jpIndex = null;          // 可用性索引 {letter:[stems]}（jianpu/index.json）
  var _jpIndexLoading = null;   // 索引请求共享，失败后允许重试
  var _jpDataCache = {};        // 仅旧版单曲请求使用；按书加载时不重复持有已淘汰的曲目
  var _jpInFlight = {};         // 缓存键 → Promise（预取与简版渲染共享，避免同曲重复请求）
  var _jpBookData = {};         // letter → {songs:{stem:单曲对象}}（按书合集 jianpu/<letter>.json，常驻内存）
  var _jpBookInFlight = {};     // letter → Promise（整书包请求共享，同书多曲并发只下一份）
  var _jpBookOrder = [];        // 整书包 LRU 顺序（最多常驻 2 本，大本解析后约 60MB 堆）
  var _JP_BOOK_KEEP = 2;
  var _jpPrefetchTimer = 0;     // 当前曲/相邻曲简谱数据预热防抖定时器
  var _userActivated = false;   // 首次用户交互后才预热简谱数据（冷启动保持零请求）
  try {
    var _markUserActive = function () {
      if (_userActivated) return;
      _userActivated = true;
      try {
        window.removeEventListener('pointerdown', _markUserActive, true);
        window.removeEventListener('touchstart', _markUserActive, true);
        window.removeEventListener('keydown', _markUserActive, true);
      } catch (e) {}
      _scheduleJpPrefetch(); // 交互后若已停留在某曲，立即预热该曲/相邻曲简谱
    };
    window.addEventListener('pointerdown', _markUserActive, true);
    window.addEventListener('touchstart', _markUserActive, true);
    window.addEventListener('keydown', _markUserActive, true);
  } catch (e) {}
  var _openSongToken = 0;       // 目录连续点选时只响应最后一次资源检查
  var _jpRenderToken = 0;       // 简谱渲染竞态令牌
  var _jpLeaveTimer = null;     // 离开简版时的淡出定时器（结束后才隐藏容器）
  try {
    var _savedVer = localStorage.getItem(_VERSION_KEY);
    if (_savedVer === 'blue' || _savedVer === 'white' || _savedVer === 'jianpu') _versionPref = _savedVer;
    else if (localStorage.getItem('sg_jianpu_view') === '1') _versionPref = 'jianpu'; // 旧偏好迁移
    if (_versionPref === 'white') _lastPdfPref = 'white';
  } catch (e) {}
  // 简谱和弦档位（全局偏好）：full 原谱 | easy 简化 | capo 简单指法（变调夹）| off 隐藏
  var _CHORD_MODE_KEY = 'sg_chord_mode';
  var _chordMode = 'full';
  try {
    var _savedChordMode = localStorage.getItem(_CHORD_MODE_KEY);
    if (_savedChordMode === 'full' || _savedChordMode === 'easy' || _savedChordMode === 'capo' || _savedChordMode === 'off') _chordMode = _savedChordMode;
  } catch (e) {}
  // 简谱和弦来源（全局偏好）：auto 自动（原谱优先，缺失/疑似有误时生成保底）| print 原谱 | gen 脚本生成
  var _CHORD_SRC_KEY = 'sg_chord_src';
  var _chordSrc = 'auto';
  try {
    var _savedChordSrc = localStorage.getItem(_CHORD_SRC_KEY);
    if (_savedChordSrc === 'auto' || _savedChordSrc === 'print' || _savedChordSrc === 'gen') _chordSrc = _savedChordSrc;
  } catch (e) {}
  // 简谱「简单指法」按曲手动覆盖（全局默认自动）：{ 'letter/stem': 'C' | 'G' }；无记录=自动
  var _CAPO_OVR_KEY = 'sg_jp_capo_overrides';
  var _capoOverrides = {};
  try {
    var _savedCapoOvr = JSON.parse(localStorage.getItem(_CAPO_OVR_KEY) || '{}') || {};
    for (var _capoK in _savedCapoOvr) {
      if (!Object.prototype.hasOwnProperty.call(_savedCapoOvr, _capoK)) continue;
      if (_savedCapoOvr[_capoK] === 'C' || _savedCapoOvr[_capoK] === 'G') _capoOverrides[_capoK] = _savedCapoOvr[_capoK];
    }
  } catch (e) {}
  // 简谱阅读偏好（全局）：谱面基准字号 16/18/20px（不影响正文），行距 comfort/compact
  var _JP_FONT_KEY = 'sg_jp_font_size';
  var _JP_DENSITY_KEY = 'sg_jp_density';
  var _jpFontSize = 18;
  var _jpDensity = 'comfort';
  try {
    var _savedJpFont = parseInt(localStorage.getItem(_JP_FONT_KEY), 10);
    if (_savedJpFont === 16 || _savedJpFont === 18 || _savedJpFont === 20) _jpFontSize = _savedJpFont;
    var _savedJpDensity = localStorage.getItem(_JP_DENSITY_KEY);
    if (_savedJpDensity === 'comfort' || _savedJpDensity === 'compact') _jpDensity = _savedJpDensity;
  } catch (e) {}
  /** 把阅读偏好写到根元素：--jp-base-fs 控制 .jp-score 基准字号；data-jp-density 切紧凑行距 */
  function _applyJpReadingPrefs() {
    try {
      var de = document.documentElement;
      de.style.setProperty('--jp-base-fs', _jpFontSize + 'px');
      if (_jpDensity === 'compact') de.setAttribute('data-jp-density', 'compact');
      else de.removeAttribute('data-jp-density');
    } catch (e) {}
  }
  _applyJpReadingPrefs();
  var _activeMainLoadingTask = null;   // 主渲染当前飞行中的 PDFDocumentLoadingTask（新渲染开始时 destroy 旧的）
  var _pendingDestroyDocs = []; // 待销毁文档队列（evict 时入队，renderPdf 开头 flush，确保 Worker 先处理 Terminate 再处理新文档）
  // 拖拽兜底预取与相邻歌预加载共用一个在飞去重表（path → loadingTask），
  // 保证同一时刻同一路径绝不并发 getDocument（防字体竞争与重复解码）
  var _prefetchInFlight = {};
  // 等待某路径 doc 就绪的回调队列（path → [cb]）：预取完成后统一通知，
  // 拖拽 _prefill 兜底与后台预加载协同，谁先发起谁负责加载、后到者挂等待
  var _prefetchWaiters = {};
  // 空闲自愈调度锁：防止同一 token 下重复安排相邻歌预渲染的重试回调
  var _prefetchRetryScheduled = false;

  // ── 三页常驻轮播槽位状态 ────────────────────────────────────────────────
  // 轨道三个槽：left/center/right，各对应一首歌（或空）。
  // _slotSongPath[slot]：该槽当前渲染的 PDF 路径（未渲染为 null）
  // _slotSongIdx[slot]：该槽对应的 _catSongList 索引（-1 表示空/越界）
  var _slotSongIdx = { left: -1, center: -1, right: -1 };
  var _slotSongPath = { left: null, center: null, right: null };
  var _trackOffset = 0;          // 轨道当前 translateX（相对 center 的位移 px，0=显示 center 槽）
  var _activeSlot = 'center';    // 当前处于视口的槽位
  var _trackEl = null;           // .sg-carousel-track 元素
  var _songScrollTop = {};       // pdfPath → scrollTop，每首歌滚动位置独立（轮换槽位时恢复）
  var _settleTimer = null;       // _settleShift 的动画结算定时器句柄（_centerCarousel 需清除，防旧结算覆盖新导航）
  var _slotRenderGen = { left: 0, center: 0, right: 0 }; // 每槽渲染代数：槽位歌曲重新分配时自增，守卫旧渲染回调
  var _slotRenderDone = { left: 0, center: 0, right: 0 }; // 每槽渲染完成代数：渲染链全部完成且未失效时记录，用于判定槽内容是否完整

  // ── 导航冻结层（双缓冲切换）───────────────────────────────────────────
  // 程序化跳转（搜索/目录/历史/白版）到未预热的新歌时，旧页不会立刻消失：
  // 对当前视口做位图快照（drawImage 截取可视区，与槽位轮换/缓存复用完全解耦），
  // 盖在画布区上方 + 轻微蒙层示意加载中。
  // 揭层时机由目标歌的渲染进展驱动（见 _renderToSlot 的 inner._onPageRendered）：
  // 等到「全部页渲染完成」或「已渲染高度覆盖 2.5 屏」再揭——旧版在第 1 页就绪就揭层，
  // 目标歌第 2 页起尚未 append，揭层瞬间下方大片空白、内容随后逐页长高还会顶开布局
  //（.sg-pdf-inner 用 margin:auto 居中，总高度变化会带动整页位移），观感很陡。
  // 触摸手势开始立即揭层（手感优先），另有停滞/超时兜底防永久遮挡。
  var _freezeLayer = null;         // 冻结层 DOM（.sg-nav-freeze）
  var _freezeWatch = null;         // 冻结期进展看门狗（停滞/超时揭层）
  var _freezeStartAt = 0;          // 冻结建立时间戳
  var _freezeLastProgressAt = 0;   // 最近一次渲染进展时间戳（0 = 渲染尚未开始）
  var _FREEZE_START_MAX_MS = 8000; // 冻结后迟迟不进入渲染（资源解析异常）的强制揭层
  var _FREEZE_STALL_MS = 3000;     // 渲染中停滞超过该值视为卡死，揭层改走渐进渲染
  var _FREEZE_MAX_MS = 20000;      // 绝对上限（超长 PDF 缓慢渲染兜底）

  /** 创建导航冻结层：对 wrap 可视区位图快照 + 轻微蒙层。
   *  仅当视口内已有真实 canvas 内容时才生效（空屏/骨架无意义）。
   *  返回 true = 冻结层已建立，导航后需在合适时机揭层。 */
  function _createFreezeLayer() {
    // 幂等：预建层已存在（如 openPdf 入口同步预建）则复用，避免 _centerCarousel 内重复快照
    if (_freezeLayer) return true;
    var wrap = document.getElementById('sgCanvasWrap');
    if (!wrap) return false;
    var inner = _slotEl('center');
    // 视口无真实内容不冻结（首次冷启动/已骨架态）
    if (!inner || !inner.querySelector('canvas.sg-pdf-page')) return false;
    // 位图快照：把当前 center 槽可视区画到离屏 canvas，与 DOM 生命周期解耦
    var rect = wrap.getBoundingClientRect();
    var w = Math.max(1, Math.round(rect.width));
    var h = Math.max(1, Math.round(rect.height));
    var dpr = window.devicePixelRatio || 1;
    var shot = document.createElement('canvas');
    shot.width = Math.round(w * dpr);
    shot.height = Math.round(h * dpr);
    var ctx = shot.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, shot.width, shot.height); // 底色防透明叠层
    var drawn = false;
    try {
      var pages = inner.querySelectorAll('canvas.sg-pdf-page');
      for (var i = 0; i < pages.length; i++) {
        // canvas 在视口坐标系中的位置（含缩放 transform 与滚动偏移）
        var pr = pages[i].getBoundingClientRect();
        // 与 wrap 可视区求交，跳过视口外页面（性能：长歌几十页只画可见的 1~2 页）
        var x = Math.max(rect.left, pr.left), y = Math.max(rect.top, pr.top);
        var x2 = Math.min(rect.right, pr.right), y2 = Math.min(rect.bottom, pr.bottom);
        if (x2 <= x || y2 <= y) continue;
        // 源坐标必须在 canvas 自身位图坐标系内（相对 canvas 的偏移 × 位图/CSS 比例），
        // 不能用 wrap 相对坐标——滚动/居中/缩放时 canvas 在 wrap 内有偏移，
        // wrap 相对坐标会指向位图错误位置甚至越界，drawImage 被 clamp 后只画出
        // 部分内容（其余留白），表现为"旧页消失半屏"。
        var sScaleX = pages[i].width / pr.width;   // 位图 px / CSS px（含 zoom 修正）
        var sScaleY = pages[i].height / pr.height;
        ctx.drawImage(
          pages[i],
          (x - pr.left) * sScaleX, (y - pr.top) * sScaleY,         // 源：canvas 位图坐标
          (x2 - x) * sScaleX, (y2 - y) * sScaleY,                   // 源宽高
          (x - rect.left) * dpr, (y - rect.top) * dpr,             // 目标：快照位图坐标
          (x2 - x) * dpr, (y2 - y) * dpr                           // 目标宽高
        );
        drawn = true;
      }
    } catch (e) { /* 快照失败退化为纯白层，仍能遮住骨架 */ }
    if (!drawn) return false; // 无可见内容，无冻结意义
    // 组装冻结层 DOM：快照 + 轻微蒙层 + 等待指示
    shot.className = 'sg-freeze-shot';
    shot.style.width = w + 'px';
    shot.style.height = h + 'px';
    var layer = document.createElement('div');
    layer.className = 'sg-nav-freeze';
    layer.appendChild(shot);
    // 等待指示：三个呼吸点，CSS 延迟 300ms 才淡入——一跳即完的短跳转不会闪出
    var tip = document.createElement('div');
    tip.className = 'sg-freeze-tip';
    tip.innerHTML = '<i></i><i></i><i></i>';
    layer.appendChild(tip);
    wrap.appendChild(layer);
    _freezeLayer = layer;
    // 看门狗：加载异常/渲染停滞时强制揭层，防永久遮挡交互。
    // 注：错误提示不在此处显示——停滞也可能是慢网加载中，误报「失败」；
    // 明确的文档获取失败由 _renderToSlot 失败路径立即揭层并提示（坑B修复）。
    _freezeStartAt = Date.now();
    _freezeLastProgressAt = 0;
    if (_freezeWatch) { clearInterval(_freezeWatch); _freezeWatch = null; }
    _freezeWatch = setInterval(function () {
      if (!_freezeLayer) { clearInterval(_freezeWatch); _freezeWatch = null; return; }
      var now = Date.now();
      var stalled = _freezeLastProgressAt ? (now - _freezeLastProgressAt) : (now - _freezeStartAt);
      var limit = _freezeLastProgressAt ? _FREEZE_STALL_MS : _FREEZE_START_MAX_MS;
      if (stalled > limit || now - _freezeStartAt > _FREEZE_MAX_MS) _removeFreezeLayer();
    }, 300);
    return true;
  }

  /** 标记冻结期有渲染进展：顺延停滞兜底，让长歌有足够时间渲完再揭层。 */
  function _freezeTouch() {
    if (_freezeLayer) _freezeLastProgressAt = Date.now();
  }

  /** 移除冻结层（揭层）。幂等——层已被移除时仅清理看门狗，不影响后续新层。
   *  immediate=true 立即移除（触摸接管/失败提示场景）；否则 160ms 淡出，
   *  与新页内容做一次交叉过渡，避免硬切。 */
  function _removeFreezeLayer(immediate) {
    if (_freezeWatch) { clearInterval(_freezeWatch); _freezeWatch = null; }
    if (!_freezeLayer) return;
    var layer = _freezeLayer;
    _freezeLayer = null;
    _freezeLastProgressAt = 0;
    if (immediate || !layer.parentNode) {
      if (layer.parentNode) layer.parentNode.removeChild(layer);
      return;
    }
    layer.classList.add('sg-freeze-out');
    setTimeout(function () { if (layer.parentNode) layer.parentNode.removeChild(layer); }, 180);
  }

  /** 在 center 槽显示加载失败提示（文档获取失败/资源损坏时）。
   *  仅在槽仍渲染目标路径时写入（stale 守卫由调用方保证），避免覆盖已接管的新内容。 */
  function _showSlotLoadError(inner) {
    if (!inner) return;
    inner.innerHTML =
      '<div class="sg-loading error">文档加载失败，请重试</div>';
  }

  function _revealApp() {
    if (_appShown) return;
    _appShown = true;
    var appEl = document.getElementById('app');
    if (appEl) appEl.style.opacity = '1';
    revealBars();
    // 隐藏冷启动加载页（淡出后移除 DOM）
    var splash = document.getElementById('sgSplash');
    if (splash) {
      splash.classList.add('hide');
      var _splashRemoved = false;
      function _removeSplash() {
        if (_splashRemoved) return;
        _splashRemoved = true;
        if (splash.parentNode) splash.parentNode.removeChild(splash);
      }
      splash.addEventListener('transitionend', _removeSplash, { once: true });
      // 兜底：transition 不触发时（tab 隐藏、浏览器节流等）强制移除
      setTimeout(_removeSplash, 800);
    }
  }

    // 在确认无可用 PDF 资源时，将查看器骨架屏替换为下载提示
    function _showDownloadTip() {
      var wrap = document.getElementById('sgCanvasWrap');
      if (!wrap) return;
      var inner = wrap.querySelector('.sg-pdf-inner');
      if (!inner) {
        inner = document.createElement('div');
        inner.className = 'sg-pdf-inner';
        wrap.innerHTML = '';
        wrap.appendChild(inner);
      }
      inner.innerHTML =
        '<div class="sg-loading" id="sgInitTip">' +
          '<div>📖 请从目录选择诗歌</div>' +
          '<button id="sgGetResTip" style="margin-top:14px;padding:8px 18px;background:var(--brand,#007aff);color:#fff;border:none;border-radius:8px;font:inherit;font-size:13px;cursor:pointer;-webkit-tap-highlight-color:transparent">下载/恢复 蓝版PDF资源</button>' +
        '</div>';
      var resTip = document.getElementById('sgGetResTip');
      if (resTip) resTip.addEventListener('click', function () {
        if (window.SongResources && window.SongResources.showDialog) window.SongResources.showDialog();
      });
    }

    // 目录索引彻底不可用（无本地缓存且网络也拿不到）时显示可重试提示。
    // 已有分类卡片说明缓存已渲染成功，直接放行，不要再提示“网络”让用户误解。
    function _showLoadError() {
      var grid = document.getElementById('sgCatGrid');
      if (!grid) { _showDownloadTip(); _revealApp(); return; }
      if (grid.querySelector('.sg-cat-card[data-idx]')) {
        console.warn('[SongApp] 目录索引获取失败，保留已渲染的缓存内容');
        _revealApp();
        return;
      }
      grid.innerHTML =
        '<div class="home-status error"><div class="home-status-icon">📶</div>' +
        '<div>目录尚未缓存</div>' +
        '<div style="font-size:12px;color:var(--text-muted);margin:6px 0 12px;line-height:1.6">' +
          '离线阅读需先联网完成一次缓存<br>请检查网络后重试' +
        '</div>' +
        '<button onclick="location.reload()" class="home-retry-btn">重试</button></div>';
      _showDownloadTip();
      _revealApp();
    }

    // ── 超时保护：防止 Promise 永远挂起导致 splash 卡死 ──────────────────────
  function _withTimeout(promise, ms, label) {
    var timer;
    var timeout = new Promise(function (_, reject) {
      timer = setTimeout(function () { reject(new Error((label || '操作') + ' 超时 (' + ms + 'ms)')); }, ms);
    });
    return Promise.race([promise, timeout]).then(function (val) { clearTimeout(timer); return val; }, function (err) { clearTimeout(timer); throw err; });
  }

  // ── 目录索引：缓存优先，一次加载 ──────────────────────────────────────
  // 目录数据与版本绑定（构建时生成、随版本发布，同版本内不变）：有本地缓存
  // （PWA 数据桶 / APK 内置）就直接渲染，冷启动零网络请求；数据更新由版本机制
  // 驱动——检测到新版本 → 用户确认 → install 整桶重写，不做启动后台刷新
  // （同版本内刷新只会拿到一模一样的数据，白耗时且引入网络覆盖本地的风险面）。
  var _INDEX_TIMEOUT_MS = 8000;

  /** 带真实中断的超时 fetch（_withTimeout 只放弃等待，不终止请求/不释放连接） */
  function _fetchIndexJson(timeoutMs) {
    var ctrl = ('AbortController' in window) ? new AbortController() : null;
    var opts = {};
    if (ctrl) opts.signal = ctrl.signal;
    var timer = null;
    var req = fetch('songs/index.json', opts).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
    if (ctrl) {
      var timeout = new Promise(function (_, reject) {
        timer = setTimeout(function () {
          ctrl.abort();
          reject(new Error('加载目录索引 超时 (' + timeoutMs + 'ms)'));
        }, timeoutMs);
      });
      req = Promise.race([req, timeout]);
    }
    return req.then(function (v) { if (timer) clearTimeout(timer); return v; },
                    function (e) { if (timer) clearTimeout(timer); throw e; });
  }

  /** 读 Cache Storage 里的目录索引（跨版本桶，SW 切换桶后可命中） */
  function _readCachedIndex() {
    if (!('caches' in window)) return Promise.resolve(null);
    return caches.match('songs/index.json').then(function (r) {
      return (r && r.ok) ? r.json() : null;
    }).catch(function () { return null; });
  }

  /** 目录索引 → 首页分类卡片。动态分类（已安装的个人包）后到，到了再补渲染。 */
  function _renderIndex(data, dynCatsPromise) {
    songsData = data;
    renderHomeCategories();
    if (dynCatsPromise) {
      dynCatsPromise.then(function (dynCats) {
        if (!dynCats || !dynCats.length) return;
        var added = 0;
        dynCats.forEach(function (cat) {
          if (!songsData.categories.some(function (c) { return c.id === cat.id; })) {
            cat.group = 'personal';
            songsData.categories.push(cat);
            _CAT_LETTERS[cat.name] = cat.letter;
            added++;
          }
        });
        if (!added) return;
        renderHomeCategories();
        if (window.SongPlayer && window.SongPlayer.registerCat) {
          dynCats.forEach(function (cat) { window.SongPlayer.registerCat(cat.name, cat.letter); });
        }
      }).catch(function () {});
    }
    _tryRestoreLastSong();
    _prefetchTopCats();
  }

  // ── 共享引用数据（作者档案 / 经节文本，懒加载）─────────────────────────
  var _authorsData = null;   // songs/authors.json → { 中文名: {bio, age} }
  var _versesData  = null;   // songs/verses.json  → { 经节引用: 解析文本 }
  var _sharedDataPromise = null;

  function loadSharedData() {
    if (_authorsData && _versesData) return Promise.resolve();
    if (_sharedDataPromise) return _sharedDataPromise;
    _sharedDataPromise = Promise.all([
      fetch('songs/authors.json').then(function(r) { return r.ok ? r.json() : {}; }).catch(function() { return {}; }),
      fetch('songs/verses.json' ).then(function(r) { return r.ok ? r.json() : {}; }).catch(function() { return {}; }),
    ]).then(function(results) {
      _authorsData = results[0];
      _versesData  = results[1];
    });
    return _sharedDataPromise;
  }

  /** 从 author 字段（如 "Lyric:达秘(J.N.Darby)"）查找并拼接作者简介 */
  function resolveAuthorBio(author) {
    if (!author || !_authorsData) return '';
    var re = /[A-Za-z]+:([^\s(（/,，]+)/g, m;
    var results = [], seen = {};
    while ((m = re.exec(author)) !== null) {
      var cn = m[1].trim();
      if (!cn || seen[cn]) continue;
      seen[cn] = true;
      var entry = _authorsData[cn];
      if (entry && entry.bio) {
        results.push(cn + (entry.age ? '（' + entry.age + '）' : '') + '\n' + entry.bio);
      }
    }
    return results.join('\n\n──────────\n\n');
  }

  /** 从 scripture 字段（"约翰三16；罗马八1"）查表拼接经节文本 */
  function resolveScriptureTexts(scripture) {
    if (!scripture || !_versesData) return '';
    return scripture.split(/[；;]/).map(function(ref) {
      ref = ref.trim();
      return ref ? (_versesData[ref] || ref) : '';
    }).filter(Boolean).join('\n\n');
  }

  // ── 工具：分类前缀 ──────────────────────────────────────────────────────
  var CAT_PREFIX = {
    '大本': 'D', '补充本': 'B', '新歌颂咏': 'X',
    '青年诗歌': 'Q', '儿童诗歌': 'E', '唱诗人': 'C', '特会标语诗歌': 'T',
    '毕业诗歌': 'B',
    '唱诗人选辑': ''
  };
  // 分类字母（用于资源包下载提示）
  var _CAT_LETTERS = {
    '大本':'d','补充本':'b','新歌颂咏':'x','青年诗歌':'q','儿童诗歌':'e','唱诗人':'c','white':'white',
    '唱诗人选辑':'xuanji','特会标语诗歌':'tehui','毕业诗歌':'biye'
  };
  function getCatPrefix(name) {
    // 显式空串（如唱诗人选辑）也是合法前缀，不能因 falsy 回退到首字符
    return Object.prototype.hasOwnProperty.call(CAT_PREFIX, name) ? CAT_PREFIX[name] : name.charAt(0);
  }

  function getSectionKey(song) {
    if (song.no < 0) return '附';
    // 分册式分类（如唱诗人选辑）：用 册号-册内号 的册号分段
    if (song.bookNo && song.subNo) return String(song.bookNo);
    return String(Math.floor(song.no / 100));
  }

  function extractTitle(rawText) {
    if (!rawText) return '';
    var m = rawText.match(/^([^\n]{1,60}?)(?:[A-Za-z]?[降升]?[A-Za-z\d]+大调|[A-Za-z]?[降升]?[A-Za-z\d]+小调)/);
    if (m) {
      var pre = m[1].replace(/[\d\s\-\|\/\\\.,%^&*()（）\[\]]+/g, ' ').trim();
      var titleMatch = pre.match(/[\u4e00-\u9fff\uff00-\uffef\uff0d\u2014\u2013\u00b7]+(?:[\s\uff0d\u2014\u2013\u00b7]+[\u4e00-\u9fff\uff00-\uffef]+)*/);
      if (titleMatch && titleMatch[0].length >= 2) return titleMatch[0].trim();
    }
    var m2 = rawText.match(/[\u4e00-\u9fff\uff0d\u2014]{2,}(?:[\u4e00-\u9fff\uff00-\uffef\uff0d\u2014\u00b7 ]+)?/);
    if (m2 && m2[0].length >= 2) return m2[0].replace(/\s+/g, '').slice(0, 20);
    return '';
  }

  function extractFirstLine(rawText) {
    if (!rawText) return '';
    var chunks = rawText.match(/[\u4e00-\u9fff\uff00-\uffef，。、！？；：\u201c\u201d\u2018\u2019…—]{4,}/g);
    if (!chunks) return '';
    return chunks[0].replace(/[，。！？；：\u201c\u201d\u2018\u2019…—]+$/, '').slice(0, 30);
  }

  function songNoLabel(song) {
    // 分册式分类（如唱诗人选辑）：显示 册号-册内号（1-01），无字母前缀
    if (song.bookNo && song.subNo) {
      return song.bookNo + '-' + (song.subNo < 10 ? '0' + song.subNo : song.subNo);
    }
    var n = song.no < 0 ? '附' + Math.abs(song.no) : song.noStr;
    return n + (song.variant ? '-' + song.variant : '');
  }

  function songFullNo(catName, song) {
    return getCatPrefix(catName) + songNoLabel(song);
  }

  function sortSongs(songs) {
    return songs.slice().sort(function (a, b) {
      var aNeg = a.no < 0, bNeg = b.no < 0;
      if (aNeg !== bNeg) return aNeg ? 1 : -1;
      var cmp = aNeg ? Math.abs(a.no) - Math.abs(b.no) : a.no - b.no;
      return cmp !== 0 ? cmp : (a.variant || 0) - (b.variant || 0);
    });
  }

  // ── 主视图切换（homeView ↔ app；catView 是独立 overlay）────────────────
  function showMain(id) {
    var homeEl = document.getElementById('homeView');
    var appEl  = document.getElementById('app');
    var gearBtn = document.querySelector('.theme-toggle-btn');
    if (id === 'app') {
      if (homeEl) homeEl.style.display = 'none';
      if (appEl)  { appEl.style.display = ''; appEl.classList.add('visible'); }
      if (gearBtn) gearBtn.style.display = 'none';
    } else {
      if (homeEl) homeEl.style.display = '';
      if (appEl)  { appEl.classList.remove('visible'); appEl.style.display = 'none'; }
      if (gearBtn) gearBtn.style.display = '';
      window.scrollTo(0, 0);
    }
  }

  // ── catView overlay 开/关 ────────────────────────────────────────────────
  function openCatOverlay() {
    var toc = document.getElementById('tocOverlay');
    if (!toc) return;
    if (!toc.classList.contains('open')) openTocOverlay();
    toc.classList.add('cat-open');
  }

  function closeCatOverlay() {
    var toc = document.getElementById('tocOverlay');
    if (toc) toc.classList.remove('cat-open');
  }

  // ── 目录弹框开/关 ───────────────────────────────────────────────
  function openTocOverlay() {
    var toc = document.getElementById('tocOverlay');
    if (!toc || toc.classList.contains('open')) return;
    toc.classList.add('open');
    // 重开目录时，把左侧分段高亮与右侧列表定位到当前正在阅读的歌曲
    syncCatViewToCurrentSong();
    if (window.CX && window.CX.backStack) {
      window.CX.backStack.push(function () {
        var t = document.getElementById('tocOverlay');
        if (t) { t.classList.remove('open'); t.classList.remove('cat-open'); t.classList.remove('search-open'); }
        _clearSearchView();
      });
    }
  }

  // ── 目录打开后：左侧索引高亮 + 右侧列表定位到当前歌曲所在分段 ──
  function syncCatViewToCurrentSong() {
    if (_catSongIdx < 0 || !_catSongList.length || !_curSections || !_curSongCards) return;
    var cur = _catSongList[_catSongIdx];
    if (!cur || !cur.path) return;
    // 定位当前歌曲所属分段 key
    var targetKey = null;
    for (var i = 0; i < _curSections.length; i++) {
      var sec = _curSections[i];
      if (!sec.songs) continue;
      for (var j = 0; j < sec.songs.length; j++) {
        if (sec.songs[j].path === cur.path) { targetKey = sec.key; break; }
      }
      if (targetKey !== null) break;
    }
    if (targetKey === null) return;
    // 左侧高亮
    var sectionCol = document.getElementById('sgSectionCol');
    if (sectionCol) {
      sectionCol.querySelectorAll('.sg-section-btn').forEach(function (b) {
        b.classList.toggle('active', b.getAttribute('data-key') === targetKey);
      });
    }
    // 右侧滚动到当前分段（与点击分段按钮一致，scrollTop 赋值不触发 scroll，但高亮已手动设置）
    var target = document.getElementById('sg-sec-' + targetKey);
    if (target) {
      _curSongCards.scrollTop += target.getBoundingClientRect().top - _curSongCards.getBoundingClientRect().top;
    }
  }

  function closeTocOverlay() {
    var toc = document.getElementById('tocOverlay');
    if (!toc || !toc.classList.contains('open')) return;
    toc.classList.remove('open');
    toc.classList.remove('cat-open');
    toc.classList.remove('search-open');
    _clearSearchView();
    if (window.CX && window.CX.backStack) window.CX.backStack.pop();
  }

  function _clearSearchView() {
    _searchToken++;
    if (_searchInputEl) { _searchInputEl.value = ''; _searchInputEl.blur(); }
    if (_searchResultsEl) _searchResultsEl.innerHTML = '<div class="sg-search-hint">输入序号（如 1）或歌词关键词</div>';
  }

  // ── 初始化 ──────────────────────────────────────────────────────────────
  function init() {
    // 伪装页不初始化，彻底阻止 JSON 等资源的 fetch
    if (document.documentElement.classList.contains('cx-disguise')) return;
    _applyAppH(); // 先定容器高度（iOS 100vh≠可见视口，见函数说明）
    buildCatView();
    buildViewer();
    _bindHomeGrid();
    // 冷启动占位骨架：在 index.json 返回前先显示分类骨架，避免空白闪烁
    var _hg = document.getElementById('sgCatGrid');
    if (_hg) _hg.innerHTML = _buildCatSkeleton();
    initSearchOverlay();
    registerGlobalNav();
    initLogoGestures();
    // 初始化目录弹框
    var tocEl = document.getElementById('tocOverlay');
    if (tocEl) {
      var tocBg = tocEl.querySelector('.toc-bg');
      if (tocBg) tocBg.addEventListener('click', closeTocOverlay);
      if (window.CX && window.CX.lockOverlayScroll) window.CX.lockOverlayScroll(tocEl);
    }
    // 首页搜索框点击
    var homeBar = document.getElementById('sgHomeSearchBar');
    if (homeBar) homeBar.addEventListener('click', openSearchOverlay);
    // 目录栏设置齿轮按鈕（已移至 buildViewer 内的 sg-viewer-bar）
    // PWA 恢复前台时防止白屏（iOS canvas 像素丢失 / bfcache 恢复）
    initPwaResilience();
    // 自动弹出目录
    openTocOverlay();
    // P0-1: 并行预加载 PDF.js（与 fetch index.json 并行，不阻塞首屏）
    if (typeof loadPdfJs === 'function') loadPdfJs().catch(function () {});
    // 目录索引加载：缓存优先（见 _fetchIndexJson 上方说明），无缓存才联网拉一次
    var dynCatsPromise = (window.SongResources && window.SongResources.getDynamicCats)
      ? window.SongResources.getDynamicCats().catch(function () { return []; })
      : Promise.resolve([]);

    _readCachedIndex().then(function (cached) {
      if (cached) {
        // splash 盖住直到首页渲染好；PDF 首帧后由 _revealApp 揭除
        _renderIndex(cached, dynCatsPromise);
        return;
      }
      // 本机无缓存（APK 首启 / PWA 未完成安装）：只能联网拉一次
      return _fetchIndexJson(_INDEX_TIMEOUT_MS).then(function (data) {
        _renderIndex(data, dynCatsPromise);
      });
    }).catch(function (e) {
      console.error('[SongApp]', e);
      _showLoadError();
    });
  }

  // ── 首页分类卡片 ────────────────────────────────────────────────────────
  // 《个人收集》静态名单
  var _PERSONAL_CATS = ['青年诗歌', '唱诗人选辑', '特会标语诗歌', '毕业诗歌'];

  // 当前分类渲染数据（供「只绑定一次」的事件处理器读取，避免重复 addEventListener）
  var _curSections = null, _curSongByPath = {}, _curSongCards = null, _curSectionCol = null, _curCatName = '';

  function renderHomeCategories() {
    var grid = document.getElementById('sgCatGrid');
    if (!grid || !songsData) return;
    var group1 = [], group2 = [];
    songsData.categories.forEach(function (cat, i) {
      if (cat.group === 'personal' || _PERSONAL_CATS.indexOf(cat.name) !== -1) {
        group2.push({ cat: cat, idx: i });
      } else {
        group1.push({ cat: cat, idx: i });
      }
    });
    function renderGroup(label, items) {
      if (!items.length) return '';
      var h = '<div class="sg-cat-group-header">' + escHtml(label) + '</div>';
      items.forEach(function (item) {
        h += '<button class="sg-cat-card" data-idx="' + item.idx + '">' +
          '<span class="sg-cat-icon">' + _toolIcon('M5 19V5a2 2 0 0 1 2-2h12v18H7a2 2 0 0 1 0-4h12M9 8h6M9 12h4') + '</span>' +
          '<span class="sg-cat-name">' + escHtml(item.cat.name) + '</span>' +
          '<span class="sg-cat-count">' + item.cat.total + ' 首</span>' +
          '<span class="sg-cat-arrow" aria-hidden="true">›</span>' +
          '</button>';
      });
      return h;
    }
    grid.innerHTML = renderGroup('《一个出版》', group1) + renderGroup('《个人收集》', group2);
  }

  // ── 首页分类网格：点击委托只绑定一次（renderHomeCategories 可能多次调用）──
  function _bindHomeGrid() {
    var grid = document.getElementById('sgCatGrid');
    if (!grid || grid._sgBound) return;
    grid._sgBound = true;
    grid.addEventListener('click', function (e) {
      _restoreCancelled = true; // 用户手动操作，取消静默恢复
      var card = e.target.closest('.sg-cat-card');
      if (!card || !songsData) return;
      var idx = parseInt(card.getAttribute('data-idx'), 10);
      if (!isNaN(idx) && songsData.categories[idx]) openCategory(songsData.categories[idx]);
    });
  }

  // 冷启动分类骨架屏
  function _buildCatSkeleton() {
    var rows = '';
    for (var i = 0; i < 6; i++) {
      rows += '<div class="sg-cat-skel-row"><div class="sg-cat-skel-icon"></div>' +
        '<div class="sg-cat-skel-line"></div><div class="sg-cat-skel-line short"></div></div>';
    }
    return '<div class="sg-cat-skel">' + rows + '</div>';
  }

  // 分类内歌曲列表加载骨架（模仿卡片行布局）
  function _buildListSkeleton() {
    var rows = '';
    for (var i = 0; i < 7; i++) {
      rows += '<div class="sg-list-skel-row"><div class="sg-list-skel-no"></div>' +
        '<div class="sg-list-skel-line title"></div><div class="sg-list-skel-line lyrics"></div></div>';
    }
    return '<div class="sg-list-skel">' + rows + '</div>';
  }

  // ── 加载单个分类数据 ────────────────────────────────────────────────────
  function loadCat(catMeta) {
    if (catCache[catMeta.name]) return Promise.resolve(catCache[catMeta.name]);
    // 优先从 IDB 读取（combined 包安装后存于此）
    if (window.SongResources && window.SongResources.resolveSongData) {
      // IDB 在 iOS PWA 上可能被其它连接阻塞/挂起，加超时兜底，超时后回退到网络
      return _withTimeout(window.SongResources.resolveSongData(catMeta.name), 2500, '读取分类')
        .catch(function () { return null; })
        .then(function (data) {
          if (data) {
            // resolveSongData 返回的是数组，需包装成 {songs:[...]} 供 renderCatList 使用
            var cat = Array.isArray(data) ? { name: catMeta.name, songs: data } : data;
            catCache[catMeta.name] = cat; return cat;
          }
          return fetch('songs/' + encodeURIComponent(catMeta.name) + '.json')
            .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
            .then(function (d) { catCache[catMeta.name] = d; return d; });
        });
    }
    return fetch('songs/' + encodeURIComponent(catMeta.name) + '.json')
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (data) { catCache[catMeta.name] = data; return data; });
  }

  // 优化：空闲时预取前3个分类 JSON，加速搜索首次响应，避免用户搜索时才开始下载
  // 受"自动检查更新"开关控制：关闭时不预取，避免启动时产生多余网络请求
  function _prefetchTopCats() {
    if (!songsData || !songsData.categories) return;
    // 关闭自动检查更新时不预取
    try {
        if (window.CXHotUpdate && typeof window.CXHotUpdate.getAutoCheckSetting === 'function') {
            if (!window.CXHotUpdate.getAutoCheckSetting()) return;
        } else if (localStorage.getItem('cx_auto_check_update') === '0') return;
    } catch(e) {}
    var cats = songsData.categories.slice(0, 3);
    var ric = window.requestIdleCallback || function (cb) { setTimeout(cb, 500); };
    ric(function () {
      cats.forEach(function (cat) {
        if (!catCache[cat.name]) loadCat(cat).catch(function () {});
      });
    });
  }

  // 加载全部未加载的分类（搜索时调用）
  // 单个分类失败不能拖垮整次搜索（离线时某个分类 JSON 未缓存是常态）：
  // 逐条吞掉失败，能搜到的分类照常出结果，失败分类下次搜索自动重试。
  function loadAllCats() {
    if (!songsData) return Promise.resolve();
    var pending = songsData.categories.filter(function (c) { return !catCache[c.name]; });
    return Promise.all(pending.map(function (c) {
      // 单个分类加载加超时，避免某个分类挂起导致整次搜索永远不出结果
      return _withTimeout(loadCat(c), 3000, '加载分类').catch(function (e) {
        console.warn('[SongApp] 分类加载失败（已跳过）:', c.name, e && e.message);
      });
    }));
  }

  function findSongInCache(path) {
    var catNames = Object.keys(catCache);
    for (var i = 0; i < catNames.length; i++) {
      var c = catCache[catNames[i]];
      if (!c || !c.songs) continue;
      for (var j = 0; j < c.songs.length; j++) {
        if (c.songs[j].path === path) return { song: c.songs[j], catName: catNames[i] };
      }
    }
    return null;
  }

  // ── 打开分类 ────────────────────────────────────────────────────────────
  function openCategory(catMeta) {
    var badge = document.getElementById('sgCatBadge');
    if (badge) badge.textContent = catMeta.name;
    if (catCache[catMeta.name]) {
      currentCat = catCache[catMeta.name];
      renderCatList(currentCat);
      openCatOverlay();
    } else {
      openCatOverlay();
      var cards = document.getElementById('sgSongCards');
      if (cards) cards.innerHTML = _buildListSkeleton();
      loadCat(catMeta).then(function (cat) {
        currentCat = cat;
        renderCatList(cat);
      }).catch(function (e) {
        var c2 = document.getElementById('sgSongCards');
        if (c2) {
          c2.innerHTML = '<div class="sg-loading error">该分类尚未缓存<br>' +
            '<span style="font-size:12px;opacity:.8">联网打开一次即可离线阅读</span></div>';
        }
        console.error('[SongApp]', e);
      });
    }
  }

  // ── 构建分类视图骨架 ───────────────────────────────────────────────────
  function buildCatView() {
    var el = document.getElementById('catView');
    if (!el) return;
    el.innerHTML =
      '<div class="sg-cat-bar">' +
        '<button class="sg-cat-back-btn" id="sgCatBackBtn" aria-label="返回首页">' + _toolIcon('M15 5l-7 7 7 7') + '</button>' +
        '<span class="sg-cat-badge" id="sgCatBadge"></span>' +
        '<button class="sg-cat-search-btn" id="sgCatSearchBtn" aria-label="搜索诗歌">' + _toolIcon('M17 10a7 7 0 1 1-14 0a7 7 0 1 1 14 0M15 15l6 6') + '</button>' +
      '</div>' +
      '<div class="sg-cat-body">' +
        '<div class="sg-section-col" id="sgSectionCol"></div>' +
        '<div class="sg-song-cards" id="sgSongCards"></div>' +
      '</div>';

    document.getElementById('sgCatBackBtn').addEventListener('click', function () {
      closeCatOverlay();
    });
    document.getElementById('sgCatSearchBtn').addEventListener('click', openSearchOverlay);
    _bindCatViewOnce();
  }

  // ── 分类视图事件：只绑定一次（#sgSectionCol / #sgSongCards 是常驻元素）──
  function _bindCatViewOnce() {
    var sectionCol = document.getElementById('sgSectionCol');
    var songCards = document.getElementById('sgSongCards');
    if (sectionCol && !sectionCol._sgBound) {
      sectionCol._sgBound = true;
      sectionCol.addEventListener('click', function (e) {
        var btn = e.target.closest('.sg-section-btn');
        if (!btn || !_curSongCards) return;
        var target = document.getElementById('sg-sec-' + btn.getAttribute('data-key'));
        if (target) {
          _curSongCards.scrollTop += target.getBoundingClientRect().top - _curSongCards.getBoundingClientRect().top;
        }
        sectionCol.querySelectorAll('.sg-section-btn').forEach(function (b) { b.classList.remove('active'); });
        btn.classList.add('active');
      });
    }
    if (songCards && !songCards._sgBound) {
      songCards._sgBound = true;
      songCards.addEventListener('click', function (e) {
        var card = e.target.closest('.sg-song-card');
        if (!card) return;
        // 资源检查通过后由 _doOpenPdf 关闭目录；不能在异步检查前就退出到空白阅读页。
        var path = card.getAttribute('data-path');
        var s = _curSongByPath[path] || {};
        openPdf(
          { path: path, whitePdf: card.getAttribute('data-white-pdf') || null,
            lyrics: s.lyrics || '', author: s.author || '', thought: s.thought || '',
            background: s.background || '', scripture: s.scripture || '', catName: _curCatName,
            mp3Path: s.mp3Path || null },
          card.getAttribute('data-label')
        );
      });
      var ticking = false;
      songCards.addEventListener('scroll', function () {
        if (ticking) return; ticking = true;
        requestAnimationFrame(function () {
          ticking = false;
          if (!_curSongCards || !_curSections) return;
          var sy = _curSongCards.scrollTop;
          var active = _curSections[0] && _curSections[0].key;
          _curSections.forEach(function (sec) {
            var secEl = document.getElementById('sg-sec-' + sec.key);
            if (secEl && secEl.offsetTop <= sy + 90) active = sec.key;
          });
          sectionCol.querySelectorAll('.sg-section-btn').forEach(function (b) {
            b.classList.toggle('active', b.getAttribute('data-key') === active);
          });
        });
      }, { passive: true });
    }
  }

  // ── 渲染分类歌曲列表 ───────────────────────────────────────────────────
  function renderCatList(cat) {
    var sectionCol = document.getElementById('sgSectionCol');
    var songCards = document.getElementById('sgSongCards');
    if (!sectionCol || !songCards) return;

    var sorted = sortSongs(cat.songs);

    // 构建扁平歌曲列表（供左右滑动切换）
    _catSongList = [];
    sorted.forEach(function (song) {
      var fNo = songFullNo(cat.name, song);
      var t = song.title || '';
      _catSongList.push({
        path: song.path, whitePdf: song.whitePdf || null,
        label: fNo + (t ? ' ' + t : ''),
        lyrics: song.lyrics || '',
        author: song.author || '',
        thought: song.thought || '', background: song.background || '',
        scripture: song.scripture || '',
        mp3Path: song.mp3Path || null,
        catName: cat.name
      });
    });
    var bdg = document.getElementById('sgCatBadge');
    if (bdg) bdg.textContent = cat.name + ' · ' + sorted.length + '首';
    var sections = [], sectionMap = {};
    sorted.forEach(function (song) {
      var key = getSectionKey(song);
      if (!sectionMap[key]) { sectionMap[key] = { key: key, songs: [] }; sections.push(sectionMap[key]); }
      sectionMap[key].songs.push(song);
    });

    // 左侧索引
    var idxHtml = '';
    sections.forEach(function (sec) {
      idxHtml += '<button class="sg-section-btn" data-key="' + escAttr(sec.key) + '">' + escHtml(sec.key === '附' ? '附' : sec.key) + '</button>';
    });
    sectionCol.innerHTML = idxHtml;
    if (sections[0]) sectionCol.querySelector('.sg-section-btn').classList.add('active');

    // 右侧卡片
    var cardsHtml = '';
    sections.forEach(function (sec) {
      cardsHtml += '<section class="sg-section" id="sg-sec-' + escAttr(sec.key) + '">';
      sec.songs.forEach(function (song) {
        var fullNo = songFullNo(cat.name, song);
        var title = song.title || '';
        var firstLine = song.firstVerse || '';
        cardsHtml +=
          '<div class="sg-song-card" role="button" tabindex="0"' +
            ' data-path="' + escAttr(song.path) + '"' +
            ' data-label="' + escAttr(fullNo + (title ? ' ' + title : '')) + '"' +
            ' data-white-pdf="' + escAttr(song.whitePdf || '') + '">' +
            '<div class="sg-song-card-no">' + escHtml(fullNo) + '</div>' +
            (title ? '<div class="sg-song-card-title">' + escHtml(title) + '</div>' : '') +
            (firstLine ? '<div class="sg-song-card-lyrics">' + escHtml(firstLine) + '</div>' : '') +
          '</div>';
      });
      cardsHtml += '</section>';
    });
    songCards.innerHTML = cardsHtml;
    // path→song 映射（供点击时传递 rawText）
    var songByPath = {};
    sorted.forEach(function (song) { songByPath[song.path] = song; });

    // 绑定一次的事件处理器改为读取模块级变量（见 _bindCatViewOnce），
    // 此处仅更新当前分类的渲染数据，避免每次渲染重复 addEventListener 造成重复触发
    _curSections = sections;
    _curSongByPath = songByPath;
    _curSongCards = songCards;
    _curSectionCol = sectionCol;
    _curCatName = cat.name;
  }

  // ── 查看器骨架 ──────────────────────────────────────────────────────────
  function buildViewer() {
    var app = document.getElementById('app');
    if (!app) return;
    app.innerHTML =
      '<div class="sg-viewer-bar" id="sgViewerBar">' +
        '<button class="sg-white-toggle" id="sgBtnWhite" style="visibility:hidden">白版</button>' +
        '<span class="sg-viewer-title" id="sgViewerTitle"></span>' +
        '<button type="button" class="jp-top-btn" id="sgJpTopBtn" aria-label="回到顶部" title="回到顶部">' +
          '<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h14M6 14l6-6 6 6M12 8v13"/></svg></button>' +
        '<button class="sg-viewer-gear" id="sgBtnGear" title="设置" aria-label="设置">' + _toolIcon('M3 6h3m4 0h11M3 12h11m4 0h3M3 18h5m4 0h9M6 6a2 2 0 1 0 4 0a2 2 0 1 0-4 0M14 12a2 2 0 1 0 4 0a2 2 0 1 0-4 0M8 18a2 2 0 1 0 4 0a2 2 0 1 0-4 0') + '</button>' +
      '</div>' +
      '<div class="sg-canvas-wrap" id="sgCanvasWrap">' +
        '<div class="sg-carousel-track" id="sgCarouselTrack">' +
          '<div class="sg-pdf-inner" data-slot="left">' + _SKEL_HTML + '</div>' +
          '<div class="sg-pdf-inner" data-slot="center">' + _SKEL_HTML + '</div>' +
          '<div class="sg-pdf-inner" data-slot="right">' + _SKEL_HTML + '</div>' +
        '</div>' +
        '<div class="sg-jianpu-wrap" id="sgJianpuWrap">' + _jpWrapInnerHtml() + '</div>' +
      '</div>' +
      '<div class="sg-bottom-nav" id="sgBottomNav">' +
        '<button class="sg-bottom-btn" id="sgBtnToc"><span class="sg-bottom-icon">' + _toolIcon('M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11') + '</span><span class="sg-bottom-label">目录</span></button>' +
        '<button class="sg-bottom-btn" id="sgBtnPlay" style="display:none"><span class="sg-bottom-icon">' + _toolIcon('M6 4l14 8-14 8z') + _toolIcon('M8 5v14M16 5v14') + '</span><span class="sg-bottom-label">播放</span></button>' +
        '<button class="sg-bottom-btn" id="sgBtnDetail"><span class="sg-bottom-icon">' + _toolIcon('M21 12a9 9 0 1 1-18 0a9 9 0 1 1 18 0M12 8v.3M12 12v5') + '</span><span class="sg-bottom-label">详情</span></button>' +
        '<button class="sg-bottom-btn" id="sgBtnMore"><span class="sg-bottom-icon">' + _toolIcon('M5 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2M12 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2M19 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2') + '</span><span class="sg-bottom-label">更多</span></button>' +
      '</div>';

    document.getElementById('sgBtnToc').addEventListener('click', function () {
      openTocOverlay();
    });
    document.getElementById('sgBtnWhite').addEventListener('click', _openVersionSheet);
    document.getElementById('sgBtnGear').addEventListener('click', function (e) {
      e.stopPropagation(); // 防止冒泡到 theme-toggle.js 的全局 click 监听器，避免面板刚开就被关掉
      if (window.toggleThemePanel) window.toggleThemePanel();
    });
    document.getElementById('sgBtnDetail').addEventListener('click', openSongDetail);
    document.getElementById('sgBtnPlay').addEventListener('click', function () {
      if (window.SongPlayer) {
        window.SongPlayer.togglePlay();
        revealBars();
      }
    });
    document.getElementById('sgBtnMore').addEventListener('click', openMoreMenu);
    // 单击画布：若工具栏已显示则立即隐藏，否则显示
    document.getElementById('sgCanvasWrap').addEventListener('click', function () {
      var nav = document.getElementById('sgBottomNav');
      if (nav && nav.classList.contains('visible')) {
        hideBars();
      } else {
        revealBars();
      }
    });
    // 工具栏/播放条点击时重置计时器
    document.getElementById('sgViewerBar').addEventListener('click', revealBars);
    document.getElementById('sgBottomNav').addEventListener('click', revealBars);
    document.getElementById('sgPlayerBar').addEventListener('click', revealBars);
    _trackEl = document.getElementById('sgCarouselTrack');
    setupSwipe(document.getElementById('sgCanvasWrap'));
    setupJpSwipe(document.getElementById('sgJianpuWrap')); // 简版视图横向滑动切歌
    // 放在常驻顶栏，读谱时不遮住最后几个字；槽位轮换后始终操作当前曲。
    document.getElementById('sgJpTopBtn').addEventListener('click', function () {
      var c = _jpSlotEl('center');
      if (!isJianpuMode || !c) return;
      try { c.scrollTo({ top: 0, behavior: 'smooth' }); } catch (err) { c.scrollTop = 0; }
    });
    _loadJpIndex(); // 简谱数据可用性索引（jianpu/index.json）
    // 注入随机导航回调
    if (window.SongPlayer) {
      window.SongPlayer.initControls();
      window.SongPlayer._navigateTo = function(song, autoPlay) {
        var idx = -1;
        for (var i = 0; i < _catSongList.length; i++) {
          if (_catSongList[i].path === song.path) { idx = i; break; }
        }
        if (idx !== -1) {
          _catSongIdx = idx;
          currentSong = song;
          _applyPreferredVersion(song);
          var titleEl = document.getElementById('sgViewerTitle');
          if (titleEl) titleEl.textContent = song.label || '';
          _syncVersionBtn();
          _updateWhiteBtn(song);
          updateNavButtons();
          resetPdfZoom();
          pushHistory(currentSong, song.label || '');
          if (window.SongPlayer) window.SongPlayer.updateSong(song, _catSongList, autoPlay);
          _centerCarousel();
        } else {
          openPdf(song, song.label || song.title || '');
        }
      };
    }
  }

  // ── 底部条遮挡让位（滚动末端动态腾出条高）────────────────────────────────
  // 画布是全屏沉浸式（内容延伸到底部条下面），底部工具栏/播放条显示时会盖住
  // 最后一页尾部，且原滚动范围已顶死、拉不下去。按当前可见条高动态写
  // --sg-tail-base（底部占位块基础高度）：
  // 条显示 → 滚到尽头时尾部抬到条上方；条隐藏 → 收回腾位、内容贴屏底。
  var _SLOT_NAMES = ['left', 'center', 'right'];

  var _safeBottomProbe = null;
  /** 设备真实的底部安全区（未压缩）。工具栏槽高只占用 min(12px, env)，但
   *  .sg-pdf-inner 的基础 padding 仍按完整 env 留白，腾位必须扣真实 env
   *  而不是工具栏实际 padding-bottom，否则 iOS 上会算多（重复留白）。 */
  function _envBottomInset() {
    if (!_safeBottomProbe) {
      _safeBottomProbe = document.createElement('div');
      _safeBottomProbe.setAttribute('aria-hidden', 'true');
      _safeBottomProbe.style.cssText = 'position:fixed;left:-9999px;bottom:0;width:0;height:0;padding-bottom:env(safe-area-inset-bottom,0px);pointer-events:none;visibility:hidden';
      document.body.appendChild(_safeBottomProbe);
    }
    return parseFloat(getComputedStyle(_safeBottomProbe).paddingBottom) || 0;
  }

  /** 当前底部浮层需额外腾出的跨度（自屏幕底沿向上，仅计入可见中的；
   *  已扣除基础 padding 里已含的 env(safe-area-inset-bottom)：工具栏槽高与播放条
   *  定位都含安全区，不扣会重复留白（iOS 上会多出一条空白带）。 */
  function _barsOverlayH() {
    var nav = document.getElementById('sgBottomNav');
    var pb = document.getElementById('sgPlayerBar');
    var navShown = nav ? nav.classList.contains('visible') : false;
    var pbShown = pb ? (pb.style.display !== 'none' && pb.classList.contains('visible')) : false;
    if (!navShown && !pbShown) return 0;
    var vh = window.innerHeight;
    var span = 0;
    if (navShown && nav) span = vh - nav.getBoundingClientRect().top;
    if (pbShown && pb) {
      var t = vh - pb.getBoundingClientRect().top; // 播放条悬在工具栏槽上方
      if (t > span) span = t;
    }
    var envB = _envBottomInset();
    return Math.max(0, Math.round(span - envB));
  }

  /** #app 高度令 #app/画布/滚动容器等于真实可见视口（--app-h）。
   *  iOS 主屏 PWA（standalone）下 100vh 解析为 large viewport，比 window.innerHeight
   *  高（真机实测 852 vs 793），容器会高出屏幕近 60px 且永久不可见不可滚到。
   *  JS 按实测 window.innerHeight 写 --app-h，避免依赖任何 vh 语义。 */
  var _appH = 0;
  function _applyAppH() {
    var h = window.innerHeight || 0;
    if (!(h > 0) || Math.abs(h - _appH) < 1) return;
    _appH = h;
    document.documentElement.style.setProperty('--app-h', h + 'px');
  }

  /** 底部占位元素（.sg-tail-spacer）：真实 DOM 元素，由 _ensureTailSpacer 维护在
   *  .sg-pdf-inner 末尾。padding-bottom 与 ::after 伪元素在 iOS
   *  -webkit-overflow-scrolling:touch 容器上都不计入真实滚动上限（真机诊断：
   *  scrollH 含 74px 伪元素，但实际只能滚到 内容底−clientH，74px 拉不到），
   *  真实元素一定计入。渲染路径 innerHTML 重置 / appendChild(canvas) 都会把
   *  spacer 挤离末尾，故每次布局同步前重新挂到末尾。 */
  function _ensureTailSpacer(inner) {
    var sp = inner.lastElementChild;
    if (sp && sp.classList && sp.classList.contains('sg-tail-spacer')) return sp;
    sp = inner.querySelector(':scope > .sg-tail-spacer');
    if (!sp) {
      sp = document.createElement('div');
      sp.className = 'sg-tail-spacer';
      sp.setAttribute('aria-hidden', 'true');
    }
    inner.appendChild(sp); // 已存在时等价于移动到末尾
    return sp;
  }

  function _tailGap(inner) {
    var sp = inner.querySelector(':scope > .sg-tail-spacer');
    return sp ? sp.offsetHeight : 0;
  }

  var _TAIL_EXTRA_PROP = '--sg-tail-extra';
  // 必须覆盖「工具栏+播放条双显」时的应有留白（实测 tailBase≈125px，iOS 约 130-140px），
  // 否则双条状态下兜底被上限掐断、永远补不到位；240 再留余量防测量异常
  var _TAIL_EXTRA_MAX = 240;

  /** 到底可达性自检：核对「滚到尽头时内容末尾能否停在底部留白之上」。
   *  只调整底部占位块高度，绝不移动 scrollTop（用户明确否决程序化滚动联动）。
   *  可自我纠正：余量已够时清掉历史补高（渐进渲染中途误补后，内容渲染完测量
   *  恢复正常，残留的补高必须回落，否则底边出现多余空白）。
   *  槽位重新渲染（换歌）时作废上次的补高，避免污染下一首。 */
  function _ensureTailReach(inner) {
    if (!inner || !inner.lastElementChild || !inner.clientHeight) return;
    var spacer = _ensureTailSpacer(inner);
    if (!spacer) return;
    // 占位元素不计入内容：自检测的是最后一个真实内容元素的底沿
    var lastContent = spacer.previousElementSibling || null;
    // 换歌/重渲染后旧补高作废（_slotRenderGen 每次槽位重渲染自增）
    var slot = inner.getAttribute('data-slot') || '';
    var gen = slot ? (_slotRenderGen[slot] || 0) : 0;
    if (inner._tailGen !== gen) {
      inner._tailGen = gen;
      inner.style.removeProperty(_TAIL_EXTRA_PROP);
    }
    if (inner.scrollHeight - inner.clientHeight < 2) { // 内容不满一屏，无需底部余量
      inner.style.removeProperty(_TAIL_EXTRA_PROP);
      return;
    }
    if (!lastContent) return; // 只有 spacer 无内容（骨架态），跳过
    var contentTotal = lastContent.getBoundingClientRect().bottom
      - inner.getBoundingClientRect().top + inner.scrollTop;
    if (!(contentTotal > 0)) return;
    // 应有留白：条显示时 2px+env+bars-pad（内容末尾抬到条上沿）；条隐藏时为 0（贴屏幕最底）
    var barsPad = inner._barsPad || 0;
    var base = barsPad > 0 ? (2 + _envBottomInset() + barsPad) : 0;
    // 容器底沿比可视区更低时（内核把容器算得比屏幕高），这段同样会遮住尾部
    base += Math.max(0, inner.getBoundingClientRect().bottom - (window.innerHeight || 0));
    var slack = inner.scrollHeight - contentTotal;  // 滚到尽头实际能留出的余量
    var miss = base - slack;
    var cur = parseFloat(inner.style.getPropertyValue(_TAIL_EXTRA_PROP)) || 0;
    if (miss <= 1) {                               // 余量已够：清掉历史补高
      if (cur > 0) inner.style.removeProperty(_TAIL_EXTRA_PROP);
      return;
    }
    var next = Math.min(_TAIL_EXTRA_MAX, Math.round(cur + miss));
    if (next <= Math.round(cur)) return;
    inner.style.setProperty(_TAIL_EXTRA_PROP, next + 'px');
  }

  var _TAIL_BASE_PROP = '--sg-tail-base';

  // 只写 --sg-tail-base（底部占位块基础高度）；条状态记在 inner._barsPad
  // （_ensureTailReach / _syncBarsClearance 判变化用），不再经 CSS 变量传递。
  function _applyBarsPad(inner, extra) {
    if (extra > 0) {
      // 条显示：2px + env + bars-pad，把内容末尾抬到条上沿（0.5.34 验证过的行为）
      inner.style.setProperty(_TAIL_BASE_PROP, (2 + _envBottomInset() + extra) + 'px');
    } else {
      // 条隐藏：占位块基础 = 0，内容贴屏幕最底（用户确认条隐藏时不要留白）
      inner.style.removeProperty(_TAIL_BASE_PROP);
    }
    inner._barsPad = extra;
  }

  /** 条显隐后调用：各槽底部腾位对齐当前条高（不动 scrollTop） */
  function _syncBarsClearance() {
    var extra = _barsOverlayH();
    for (var i = 0; i < _SLOT_NAMES.length; i++) {
      var inner = _slotEl(_SLOT_NAMES[i]);
      if (!inner) continue;
      if ((inner._barsPad || 0) !== extra) {
        _applyBarsPad(inner, extra);
        _syncInnerCenter(inner);
      }
      _ensureTailReach(inner); // 腾位变化后重新核对尽头可达性
    }
    // 简谱容器留白固定（CSS），条显隐不改动内边距：上下条直接覆盖在内容上，
    // 避免唤出边栏时整页排版上下跳动。
  }

  function hideBars() {
    clearTimeout(_barHideTimer);
    var b = document.getElementById('sgViewerBar');
    var n = document.getElementById('sgBottomNav');
    var p = document.getElementById('sgPlayerBar');
    if (b) b.classList.remove('visible');
    if (n) n.classList.remove('visible');
    if (p) p.classList.remove('visible');
    _syncBarsClearance();
  }

  function revealBars() {
    var bar = document.getElementById('sgViewerBar');
    var nav = document.getElementById('sgBottomNav');
    var player = document.getElementById('sgPlayerBar');
    if (bar) bar.classList.add('visible');
    if (nav) nav.classList.add('visible');
    if (player && window.SongPlayer && window.SongPlayer.isActive()) player.classList.add('visible');
    clearTimeout(_barHideTimer);
    _barHideTimer = setTimeout(hideBars, 5000);
    _syncBarsClearance();
  }

  // ── 简谱视图（CXJianpu）───────────────────────────────────────────────────
  /** 拉取可用性索引 jianpu/index.json：{ v:2, books: { letter: { all:[stems], white:[stems] } } } */
  function _loadJpIndex() {
    if (_jpIndex) return Promise.resolve(_jpIndex);
    if (_jpIndexLoading) return _jpIndexLoading;
    var load = Promise.resolve().then(function () {
      return fetch((window.CX_ROOT || './') + 'jianpu/index.json');
    }).then(function (r) { return r.ok ? r.json() : null; });
    _jpIndexLoading = _withTimeout(load, 3000, '加载简谱索引').then(function (d) {
      if (d && d.books) {
        _jpIndex = d.books;
        _reapplyVersionAfterJpIndex();
        _scheduleJpPrefetch();
      }
    }).catch(function () {}).then(function () {
      _jpIndexLoading = null;
      return _jpIndex;
    });
    return _jpIndexLoading;
  }

  /** 当前歌曲的简谱数据 URL（数据与 songs 索引同一发布通道；null=无对应分类） */
  function _jpUrlOf(song) {
    if (!song || !song.path) return null;
    var m = song.path.match(/^\.\.\/resource\/([^/]+)\//);
    var letter = m ? (_CAT_LETTERS[m[1]] || '') : '';
    if (!letter) return null;
    var stem = song.path.split('/').pop().replace(/\.pdf$/i, '');
    return (window.CX_ROOT || './') + 'jianpu/' + letter + '/' + stem + '.json';
  }

  /** 拉取并缓存单曲简谱：按书合集 jianpu/<letter>.json 一次加载后按 stem 切片；
   *  同书多曲共享在飞 Promise；只缓存成功读到的整书，离线首拉失败后可再试。 */
  function _jpParseKey(url) {
    var m = /(?:^|\/)jianpu\/([A-Za-z0-9_-]+)\/([^\/]+)\.json$/.exec(String(url || ''));
    if (!m) return null;
    var stem = m[2];
    try { stem = decodeURIComponent(stem); } catch (e) {}
    return { letter: m[1], stem: stem };
  }
  /** 从已加载整书包取单曲：undefined=整包未加载；null=该曲无简谱 */
  function _jpFromBook(letter, stem) {
    var bk = _jpBookData[letter];
    if (!bk || !bk.songs) return undefined;
    _jpRememberBook(letter);
    return Object.prototype.hasOwnProperty.call(bk.songs, stem) ? (bk.songs[stem] || null) : null;
  }
  /** 缓存查找（含整书包切片）：undefined=尚未加载，null=缺失 */
  function _jpLookup(url) {
    var k = _jpParseKey(url);
    return k ? _jpFromBook(k.letter, k.stem) : _jpDataCache[url];
  }
  /** 记住已加载整书包并限制常驻数量；被淘汰的书下次取曲时从缓存重取重解 */
  function _jpRememberBook(letter) {
    var i = _jpBookOrder.indexOf(letter);
    if (i !== -1) _jpBookOrder.splice(i, 1);
    _jpBookOrder.push(letter);
    while (_jpBookOrder.length > _JP_BOOK_KEEP) {
      var old = _jpBookOrder.shift();
      try { delete _jpBookData[old]; } catch (e) { _jpBookData[old] = undefined; }
    }
  }
  function _fetchJpJson(url) {
    // 弱网下整书下载或响应体读取可能停滞。超时也应释放共享请求，并允许手动重试。
    var load = fetch(url).then(function (r) {
      if (!r.ok) throw new Error('简谱加载失败：' + r.status);
      return r.json();
    });
    return _withTimeout(load, 30000, '加载简谱');
  }
  function _fetchJpData(url) {
    var cached = _jpLookup(url);
    if (cached !== undefined) return Promise.resolve(cached);
    if (_jpInFlight[url]) return _jpInFlight[url];
    var key = _jpParseKey(url);
    var req;
    if (key) {
      var bookP = _jpBookInFlight[key.letter];
      if (!bookP) {
        var root = (window.CX_ROOT || './') + 'jianpu/' + key.letter + '.json';
        bookP = _fetchJpJson(root).then(function (d) {
          if (!d || !d.songs || typeof d.songs !== 'object' || Array.isArray(d.songs)) {
            throw new Error('简谱数据不完整');
          }
          _jpBookData[key.letter] = d;
          _jpRememberBook(key.letter);
          return d;
        });
        _jpBookInFlight[key.letter] = bookP;
        // 成功后由整书缓存接管；网络异常不得把整本书永久记成空包。
        var finishBook = function () { delete _jpBookInFlight[key.letter]; };
        bookP.then(finishBook, finishBook);
      }
      req = bookP.then(function (bk) {
        return Object.prototype.hasOwnProperty.call(bk.songs, key.stem) ? (bk.songs[key.stem] || null) : null;
      });
    } else {
      // 未按书打包的旧路径：直接取单曲 JSON（兼容旧缓存/旧部署）
      req = _fetchJpJson(url).then(function (data) {
        _jpDataCache[url] = data || null;
        return _jpDataCache[url];
      });
    }
    _jpInFlight[url] = req;
    var clear = function () { try { delete _jpInFlight[url]; } catch (e) { _jpInFlight[url] = null; } };
    req.then(clear, clear);
    return req;
  }

  /** 静默预热某曲简谱数据（仅当索引判定有简谱、尚未缓存且非离线时） */
  function _prefetchJpSong(song) {
    if (!song || !window.CXJianpu) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (!_jpAvailable(song)) return;
    var url = _jpUrlOf(song);
    if (!url) return;
    if (_jpLookup(url) !== undefined) return;
    if (_jpInFlight[url]) return;
    _fetchJpData(url).catch(function () {});
  }

  /** 防抖预热当前曲与左右相邻曲简谱：浏览/切歌后稍等片刻再拉取，
   *  快速连滑只预热最终停留曲；切换简版或简版内滑动时数据已就绪，免等待加载。 */
  function _scheduleJpPrefetch() {
    if (!_userActivated && !isJianpuMode) return; // 冷启动恢复未交互前不发起额外请求
    if (_jpPrefetchTimer) { clearTimeout(_jpPrefetchTimer); _jpPrefetchTimer = 0; }
    _jpPrefetchTimer = setTimeout(function () {
      _jpPrefetchTimer = 0;
      if (!currentSong) return;
      _prefetchJpSong(currentSong);
      if (_catSongList && _catSongIdx >= 0) {
        _prefetchJpSong(_catSongList[_catSongIdx - 1]);
        _prefetchJpSong(_catSongList[_catSongIdx + 1]);
      }
    }, 220);
  }

  /** 取该曲在 index.json 中的书目条目 {all:[], white:[]}（无则 null） */
  function _jpEntryOf(song) {
    if (!song || !song.path) return null;
    if (!_jpIndex) {
      // 尚未加载成功（首次仍在加载/上次离线失败）：顺带重试拉取，成功后下次判定即可用
      _loadJpIndex();
      return null;
    }
    var m = song.path.match(/^\.\.\/resource\/([^/]+)\//);
    var letter = m ? (_CAT_LETTERS[m[1]] || '') : '';
    if (!letter) return null;
    var stem = song.path.split('/').pop().replace(/\.pdf$/i, '');
    var ent = _jpIndex[letter];
    if (!ent) return null;
    if (ent.all) return ent.all.indexOf(stem) >= 0 ? ent : null; // v2: {all,white}
    if (ent.indexOf && ent.indexOf(stem) >= 0) return { all: ent, white: [] }; // 旧数组兼容
    return null;
  }

  /** 该曲是否有任一版本简谱数据（同步判定，基于 index.json） */
  function _jpAvailable(song) {
    return !!_jpEntryOf(song);
  }

  /** 该曲是否有白版（吉他手）简谱数据 */
  function _jpWhiteAvailable(song) {
    var ent = _jpEntryOf(song);
    if (!ent || !ent.white) return false;
    var stem = song.path.split('/').pop().replace(/\.pdf$/i, '');
    return ent.white.indexOf(stem) >= 0;
  }

  /** 该曲是否有蓝版（投影）简谱数据 */
  function _jpBlueAvailable(song) {
    var ent = _jpEntryOf(song);
    if (!ent) return false;
    var stem = song.path.split('/').pop().replace(/\.pdf$/i, '');
    if (!ent.blue) return true; // 旧索引无 blue 列表：有数据即视为有蓝版
    return ent.blue.indexOf(stem) >= 0;
  }

  /** 当前曲简谱和弦来源状态（数据已缓存时判定；未加载返回 null） */
  function _jpChordStateNow() {
    var url = _jpUrlOf(currentSong);
    var data = url ? _jpLookup(url) : null;
    if (!data || !window.CXJianpu || !window.CXJianpu.resolveChordSource) return null;
    try { return window.CXJianpu.resolveChordSource(data, _chordSrc); } catch (e) { return null; }
  }

  /** 当前曲简谱是否可显示和弦（原谱或脚本生成） */
  function _jpHasChordsNow() {
    var st = _jpChordStateNow();
    return !!(st && st.src !== 'none');
  }

  // ── 版本选择（蓝版 / 白版 / 简版）─────────────────────────────────────
  /** 版本显示名：蓝版（投影 PDF）、白版（吉他手 PDF）、简版（简谱） */
  function _versionLabel(v) {
    return v === 'white' ? '白版' : (v === 'jianpu' ? '简版' : '蓝版');
  }

  /** 当前实际显示的版本 */
  function _currentVersion() {
    if (isJianpuMode) return 'jianpu';
    if (isWhiteMode) return 'white';
    return 'blue';
  }

  /** 记住用户的版本偏好（换歌/冷启动沿用；同时维护旧键 sg_jianpu_view 兼容） */
  function _saveVersionPref(v) {
    if (v !== 'blue' && v !== 'white' && v !== 'jianpu') v = 'blue';
    _versionPref = v;
    if (v === 'blue' || v === 'white') _lastPdfPref = v;
    try {
      localStorage.setItem(_VERSION_KEY, v);
      localStorage.setItem('sg_jianpu_view', v === 'jianpu' ? '1' : '0');
    } catch (e) {}
  }

  /**
   * 纯白版曲（只有白版 PDF，无蓝版槽文件）：songs JSON 里主 path 直接指向白版,
   * 并带 whiteOnly:true 标记。旧数据/重建对象缺标记时按路径兜底识别
   *（白版槽路径含 white，如 xuanjiwhite/w/、tehuiwhite/w/、gradwhite/w/、white/split/）。
   * 这类曲目必须显示为「白版」，不能当成蓝版；蓝版选项不可用。
   */
  function _isWhiteOnlySong(song) {
    if (!song) return false;
    if (song.whiteOnly === true) return true;
    var p = song.path || '';
    return /white/i.test(p) && (!song.whitePdf || song.whitePdf === p);
  }

  /** 当前歌曲是否有该版本内容可显示（不修改偏好；白版可用性未知时按可用处理，由异步检查纠偏） */
  function _versionAvailable(song, v) {
    if (!song) return false;
    var whiteOnly = _isWhiteOnlySong(song);
    // 纯白版曲无蓝版槽 PDF，蓝版不可用
    if (v === 'blue') return !whiteOnly && !!song.path;
    if (v === 'white') {
      if (whiteOnly) return true; // 主 path 即白版 PDF
      return !!song.whitePdf && _whiteBtnAvailCache[song.whitePdf] !== false;
    }
    if (v === 'jianpu') return !!(window.CXJianpu && _jpAvailable(song));
    return false;
  }

  /** 按全局版本偏好设定当前曲的实际显示版本；本曲无偏好版本时回退有内容的版本（不改写偏好） */
  function _applyPreferredVersion(song, whiteAvail) {
    var pref = _versionPref;
    if (pref === 'jianpu' && _versionAvailable(song, 'jianpu')) {
      isJianpuMode = true; isWhiteMode = false; return 'jianpu';
    }
    // 纯白版曲：无论全局偏好是蓝版/白版（或简版不可用），唯一 PDF 即白版，显示为「白版」
    if (_isWhiteOnlySong(song)) {
      isJianpuMode = false; isWhiteMode = true; return 'white';
    }
    if (pref === 'white' && song && song.whitePdf) {
      var ok = (typeof whiteAvail === 'boolean') ? whiteAvail : _versionAvailable(song, 'white');
      if (ok) { isJianpuMode = false; isWhiteMode = true; return 'white'; }
    }
    isJianpuMode = false;
    isWhiteMode = false;
    return 'blue';
  }

  /** 刷新左上角版本按钮文案（当前版本名；显隐由 _updateWhiteBtn 决定） */
  function _syncVersionBtn() {
    var wBtn = document.getElementById('sgBtnWhite');
    if (!wBtn) return;
    var cur = _currentVersion();
    wBtn.textContent = _versionLabel(cur);
    wBtn.classList.toggle('active', cur !== 'blue');
  }

  /** 用户主动切换版本（写记忆并立即切换；简版需本曲有数据） */
  function _chooseVersion(v) {
    if (v !== 'blue' && v !== 'white' && v !== 'jianpu') return false;
    var song = currentSong;
    if (v === 'jianpu' && !(window.CXJianpu && _jpAvailable(song))) return false;
    _saveVersionPref(v);
    _applyPreferredVersion(song); // 本曲无该版本时按有内容的版本回退显示（偏好保留）
    if (isJianpuMode) resetPdfZoom();
    _syncVersionBtn();
    _updateWhiteBtn(song);
    _centerCarousel();
    revealBars();
    return true;
  }

  /** 简谱索引加载完成：偏好简版且有内容时切入简版，否则刷新版本按钮（简版可用性刚就绪） */
  function _reapplyVersionAfterJpIndex() {
    if (!currentSong) return;
    if (_versionPref === 'jianpu' && !isJianpuMode && _versionAvailable(currentSong, 'jianpu')) {
      isJianpuMode = true;
      isWhiteMode = false;
      _syncVersionBtn();
      _centerCarousel();
      _updateWhiteBtn(currentSong);
      revealBars();
      return;
    }
    _updateWhiteBtn(currentSong);
  }

  /** 简谱数据不可用/渲染失败时回退 PDF（不改写全局偏好，下次有简版的歌继续用简版） */
  function _fallbackFromJianpu() {
    if (!isJianpuMode) return;
    isJianpuMode = false;
    if (_isWhiteOnlySong(currentSong)) isWhiteMode = true;
    else if (_versionPref === 'white' && currentSong && _versionAvailable(currentSong, 'white')) isWhiteMode = true;
    else isWhiteMode = false;
    _syncVersionBtn();
    _centerCarousel();
    _updateWhiteBtn(currentSong);
    revealBars();
  }

  // ── 简单指法：按曲手动覆盖（全局默认自动） ─────────────────────────────────
  /** 该曲（按简谱 URL）已存的手动指法：'C' | 'G' | ''（无覆盖=自动） */
  function _jpCapoOverrideOfUrl(url) {
    var k = url ? _jpParseKey(url) : null;
    if (!k) return '';
    var v = _capoOverrides[k.letter + '/' + k.stem];
    return (v === 'C' || v === 'G') ? v : '';
  }

  /** 写入/清除某曲的手动指法（shape 非 C/G 即清除）；只影响当前曲 */
  function _saveCapoOverrideOfUrl(url, shape) {
    var k = url ? _jpParseKey(url) : null;
    if (!k) return false;
    var id = k.letter + '/' + k.stem;
    if (shape === 'C' || shape === 'G') _capoOverrides[id] = shape;
    else delete _capoOverrides[id];
    try { localStorage.setItem(_CAPO_OVR_KEY, JSON.stringify(_capoOverrides)); } catch (e) {}
    return true;
  }

  /** 当前曲「简单指法」手动选项状态（面板用）
   *  {loaded, minor, opts:{C:{ok,capo},G:{ok,capo}}, shape: 生效手动指法 '', stored: 已存指法 ''} */
  function _jpCapoOptionsNow() {
    var res = { loaded: false, minor: false, opts: { C: { ok: false, capo: -1 }, G: { ok: false, capo: -1 } }, shape: '', stored: '' };
    if (!(window.CXJianpu && window.CXJianpu.buildCapoCtx)) return res;
    var url = _jpUrlOf(currentSong);
    var data = url ? _jpLookup(url) : null;
    if (!data) return res;
    res.loaded = true;
    res.stored = _jpCapoOverrideOfUrl(url);
    var ed = data.editions ? (data.editions.blue || data.editions.white) : data;
    var meta = data.meta || (ed && ed.meta) || {};
    res.minor = meta.mode === '小调';
    var src = 'print';
    try {
      var cs = window.CXJianpu.resolveChordSource(data, _chordSrc);
      src = cs ? cs.src : 'print';
    } catch (e) { src = 'print'; }
    var eff = ed && ed.systems;
    try {
      if (window.CXJianpu.effectiveSystemsFor) eff = window.CXJianpu.effectiveSystemsFor(ed, data, src);
    } catch (e) { eff = (ed && ed.systems) || null; }
    var edForCtx = { systems: eff || [] };
    ['C', 'G'].forEach(function (sh) {
      var c = null;
      try { c = window.CXJianpu.buildCapoCtx(edForCtx, meta, { shape: sh }); } catch (e) { c = null; }
      if (c && !c.fallback && c.manual && c.shape === sh) {
        res.opts[sh].ok = true;
        res.opts[sh].capo = c.capo;
      }
    });
    if (res.stored && res.opts[res.stored].ok) res.shape = res.stored;
    return res;
  }

  /** 手动指法选项文案："C 调指法 · 变调夹 3 品" / "G 调指法 · 无需变调夹" */
  function _jpCapoOptionLabel(sh, capo) {
    return sh + ' 调指法 · ' + (capo ? ('变调夹 ' + capo + ' 品') : '无需变调夹');
  }

  /** 「指法设置」说明文案（面板内动态刷新） */
  function _jpCapoNoteText(st) {
    if (!st || !st.loaded) return '简谱数据加载后可用';
    if (!_jpHasChordsNow()) return '本曲没有可显示的和弦';
    var optsOk = (st.opts.C && st.opts.C.ok) || (st.opts.G && st.opts.G.ok);
    if (!optsOk) return '本曲调性未知或无法换算，手动指法不可用（自动将回退为简化和弦）';
    var parts = [];
    ['C', 'G'].forEach(function (sh) {
      var o = st.opts[sh];
      if (o && o.ok) parts.push(_jpCapoOptionLabel(sh, o.capo));
      else parts.push(sh + ' 调需超过 7 品，不可用');
    });
    var head = st.minor ? '小调按关系大调换算，自动时使用简化和弦。' : '';
    return head + parts.join('；') + '。';
  }

  /** 「指法设置」区块 HTML（选中「简单指法」档时展开；默认自动） */
  function _jpCapoBoxHtml() {
    var st = _jpCapoOptionsNow();
    var defs = [['auto', '自动'], ['C', 'C 调指法'], ['G', 'G 调指法']];
    var seg = defs.map(function (it) {
      var sh = it[0];
      var on = (sh === 'auto') ? !st.shape : (st.shape === sh);
      var dis = (sh !== 'auto') && !(st.opts[sh] && st.opts[sh].ok);
      return '<button type="button" class="jp-seg-item' + (on ? ' on' : '') + '" data-jp-capo="' + sh + '"' +
        (dis ? ' disabled' : '') + ' aria-pressed="' + (on ? 'true' : 'false') + '">' + it[1] + '</button>';
    }).join('');
    return '<div class="sg-more-section" id="sgJpCapoBox"' + (_chordMode === 'capo' ? '' : ' style="display:none"') + '>' +
      '<div class="sg-more-section-title">指法设置<span class="jp-set-scope">仅记住本曲的选择</span></div>' +
      '<div class="jp-seg" id="sgJpCapoSeg" role="group" aria-label="本曲指法">' + seg + '</div>' +
      '<div class="jp-set-note" id="sgJpCapoNote">' + _jpCapoNoteText(st) + '</div>' +
    '</div>';
  }

  /** 刷新「指法设置」区块显隐、选中态与说明（切档/切指法不关面板） */
  function _syncCapoBox(root) {
    var box = root && root.querySelector('#sgJpCapoBox');
    if (!box) return;
    box.style.display = (_chordMode === 'capo') ? '' : 'none';
    var st = _jpCapoOptionsNow();
    var btns = box.querySelectorAll('[data-jp-capo]');
    for (var i = 0; i < btns.length; i++) {
      var sh = btns[i].getAttribute('data-jp-capo');
      var on = (sh === 'auto') ? !st.shape : (st.shape === sh);
      btns[i].classList.toggle('on', on);
      btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
      if (sh !== 'auto') btns[i].disabled = !(st.opts[sh] && st.opts[sh].ok);
    }
    var note = box.querySelector('#sgJpCapoNote');
    if (note) note.textContent = _jpCapoNoteText(st);
  }

  /** 切换当前曲的简单指法设置：auto（清除按曲覆盖）/ C / G；只影响这一首 */
  function _chooseCapoShape(shape) {
    if (shape !== 'auto' && shape !== 'C' && shape !== 'G') return false;
    var url = _jpUrlOf(currentSong);
    if (!url) return false;
    var st = _jpCapoOptionsNow();
    if (shape !== 'auto' && !(st.opts[shape] && st.opts[shape].ok)) return false;
    if (shape === 'auto') {
      if (!st.stored) return true;
      _saveCapoOverrideOfUrl(url, '');
    } else {
      if (st.stored === shape) return true;
      _saveCapoOverrideOfUrl(url, shape);
    }
    if (isJianpuMode) _rerenderJianpuKeepScroll();
    return true;
  }

  // ── 简谱和弦档位（完整 / 简化 / 简单指法 / 隐藏）与来源（自动/原谱/生成） ──
  /** 记住和弦档位偏好（全局，换歌/冷启动沿用） */
  function _saveChordMode(m) {
    if (m !== 'full' && m !== 'easy' && m !== 'capo' && m !== 'off') m = 'full';
    _chordMode = m;
    try { localStorage.setItem(_CHORD_MODE_KEY, m); } catch (e) {}
  }

  /** 切换和弦档位：立即重渲染简谱视图并保持滚动位置 */
  function _chooseChordMode(m) {
    if (m !== 'full' && m !== 'easy' && m !== 'capo' && m !== 'off') return false;
    if (m === _chordMode) return true;
    _saveChordMode(m);
    if (isJianpuMode) _rerenderJianpuKeepScroll();
    return true;
  }

  /** 记住当前曲谱的滚动位置后重渲染简谱视图（换和弦档位 / 字号 / 行距时保持阅读位置） */
  function _rerenderJianpuKeepScroll(layoutOnly) {
    if (!isJianpuMode || !currentSong) {
      if (layoutOnly) _applyJpReadingPrefs();
      return;
    }
    // 字号和行距改变后像素位置会变化，优先保持当前正在读的谱行。
    var slot = _jpSlotEl('center');
    var anchors = '.jp-row, .jp-vts-hd, .jp-vts.open .jp-vt';
    var rows = slot && slot.querySelectorAll(anchors);
    var top = slot && slot.getBoundingClientRect().top;
    var i = 0, offset;
    while (rows && i < rows.length && rows[i].getBoundingClientRect().bottom < top) i++;
    if (rows && rows[i] && slot.scrollTop > 0) offset = rows[i].getBoundingClientRect().top - top;
    if (layoutOnly) {
      // 先读旧谱行，再改排版。复用现有谱面，不能把手动展开的歌词卡重置为折叠。
      _applyJpReadingPrefs();
      _SLOT_NAMES.forEach(function (name) {
        var holder = _jpSlots[name];
        if (holder && holder.handle) holder.handle.refresh();
      });
    } else {
      // 换和弦要重建音符；恢复原来的歌词展开状态后，才能按原来的段落找回阅读位置。
      var lyrics = slot && slot.querySelector('.jp-vts-hd');
      _renderJianpuView();
      var handle = _jpSlots.center && _jpSlots.center.handle;
      if (lyrics && handle && handle.setLyricsOpen) handle.setLyricsOpen(lyrics.getAttribute('aria-expanded') === 'true');
    }
    if (offset != null) {
      var row = layoutOnly ? rows[i] : slot.querySelectorAll(anchors)[i];
      if (row) slot.scrollTop += row.getBoundingClientRect().top - top - offset;
    }
    _jpSyncReadingAids(slot);
  }

  // ── 简谱阅读偏好（字号三档 / 行距两档）────────────────────
  var _JP_FONT_ITEMS = [[16, '小'], [18, '标准'], [20, '大']];
  var _JP_DENSITY_ITEMS = [['comfort', '舒适'], ['compact', '紧凑']];
  var _CHORD_MODE_ITEMS = [
    { m: 'full', label: '完整和弦' },
    { m: 'easy', label: '简化和弦' },
    { m: 'capo', label: '简单指法' },
    { m: 'off', label: '隐藏和弦' }
  ];
  var _CHORD_SRC_ITEMS = [
    { k: 'auto', label: '自动' },
    { k: 'print', label: '原谱' },
    { k: 'gen', label: '生成' }
  ];
  var _CHORD_SUSPECT_TEXT = {
    lowDiatonic: '调外和弦偏多', weakMelody: '与旋律不匹配',
    sparse: '和弦过少', noisyToken: '含可疑记号'
  };
  var _CHORD_TAG_TEXT = { scan: '扫描页识别', vector: '矢量页识别', text: '文字层提取' };

  /** 和弦来源分段控件（简谱显示面板 / 更多面板共用）；属性独立于 data-chord-mode */
  function _jpChordSrcSegHtml() {
    return _CHORD_SRC_ITEMS.map(function (it) {
      var on = _chordSrc === it.k;
      return '<button type="button" class="jp-seg-item' + (on ? ' on' : '') + '" data-chord-src-pref="' + it.k + '"' +
        ' aria-pressed="' + (on ? 'true' : 'false') + '">' + it.label + '</button>';
    }).join('');
  }

  function _chordSrcReasonText(list) {
    return (list || []).map(function (r) { return _CHORD_SUSPECT_TEXT[r] || r; }).join('、');
  }

  /** 和弦来源说明文案（面板内动态更新） */
  function _jpChordNoteText(st) {
    if (st === undefined) st = _jpChordStateNow();
    if (!st) return '简谱数据加载后显示和弦来源说明';
    var gm = st.genMeta || {};
    var bits = [];
    if (st.src === 'none') {
      bits.push('当前曲目没有可显示的和弦');
    } else if (st.src === 'gen') {
      if (st.hasPrint && st.suspect && st.suspect.length) {
        bits.push('原谱和弦疑似有误（' + _chordSrcReasonText(st.suspect) + '），已用脚本生成和弦保底；可切回原谱核对');
      } else if (!st.hasPrint) {
        bits.push('本曲原谱未印和弦，已用脚本按调性与旋律生成保底（仅供参考）');
      } else {
        bits.push('正在显示脚本生成和弦（依据调性与旋律推算，仅供参考）');
      }
      if (gm.keySrc === 'default') {
        bits.push(gm.mode === '小调' ? '本曲调性未知，生成和弦按 1=C（A 小调）记写' : '本曲调性未知，生成和弦按 1=C 记写');
      }
    } else {
      if (st.hasPrint && st.suspect && st.suspect.length) {
        bits.push('正在显示原谱和弦（疑似有误：' + _chordSrcReasonText(st.suspect) + '），建议切到生成和弦');
      }
      var tagNames = (st.tags || []).filter(function (t) { return _CHORD_TAG_TEXT[t]; })
        .map(function (t) { return _CHORD_TAG_TEXT[t]; });
      if (tagNames.length) {
        bits.push('原谱和弦来自' + tagNames.join('/') + '，可能有误差。');
      }
    }
    if (st.src !== 'gen' && (st.tags || []).indexOf('partial') >= 0) {
      bits.push('部分谱行原谱未印和弦，可切「生成」获得全覆盖');
    }
    if (!bits.length) {
      bits.push('使用原谱标注的和弦。');
    }
    if (_chordSrc === 'auto' && st.src !== 'none') bits.push('自动：无原谱或疑似有误时用脚本生成。');
    return bits.join(' ');
  }

  /** 记住和弦来源偏好 */
  function _saveChordSrc(k) {
    if (k !== 'auto' && k !== 'print' && k !== 'gen') k = 'auto';
    _chordSrc = k;
    try { localStorage.setItem(_CHORD_SRC_KEY, k); } catch (e) {}
  }

  /** 切换和弦来源：立即重渲染简谱并保留滚动位置 */
  function _chooseChordSrc(k) {
    if (k !== 'auto' && k !== 'print' && k !== 'gen') return false;
    if (k === _chordSrc) return true;
    _saveChordSrc(k);
    if (isJianpuMode) _rerenderJianpuKeepScroll();
    return true;
  }

  /** 面板内刷新来源分段与动态说明（不关闭面板） */
  function _refreshChordSrcUi(root) {
    if (!root) return;
    var st = _jpChordStateNow();
    var notes = root.querySelectorAll('#sgJpChordSrcNote');
    var noteText = _jpChordNoteText(st);
    for (var ni = 0; ni < notes.length; ni++) notes[ni].textContent = noteText;
    var segs = root.querySelectorAll('#sgJpChordSrcSeg');
    for (var i = 0; i < segs.length; i++) {
      var kids = segs[i].children;
      for (var j = 0; j < kids.length; j++) {
        var on = kids[j].getAttribute('data-chord-src-pref') === _chordSrc;
        kids[j].classList.toggle('on', on);
        kids[j].setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    }
  }

  /** 和弦档位分段控件（简谱显示面板 / 更多面板共用）；disabled 时整组置灰 */
  function _jpChordSegHtml(disabled) {
    return _CHORD_MODE_ITEMS.map(function (it) {
      var on = _chordMode === it.m;
      return '<button type="button" class="jp-seg-item' + (on ? ' on' : '') + '" data-chord-mode="' + it.m + '"' +
        (disabled ? ' disabled' : '') + ' aria-pressed="' + (on ? 'true' : 'false') + '">' + it.label + '</button>';
    }).join('');
  }

  /** 面板的选中态和 aria-pressed 即时反馈设置，不叠加会遮住下一排按钮的浮层。 */
  function _setJpReadingPref(kind, val) {
    if (kind === 'font') {
      val = parseInt(val, 10);
      if (val !== 16 && val !== 18 && val !== 20) return false;
      if (val === _jpFontSize) return true;
      _jpFontSize = val;
      try { localStorage.setItem(_JP_FONT_KEY, String(val)); } catch (e) {}
      _rerenderJianpuKeepScroll(true);
      return true;
    }
    if (kind === 'density') {
      if (val !== 'comfort' && val !== 'compact') return false;
      if (val === _jpDensity) return true;
      _jpDensity = val;
      try { localStorage.setItem(_JP_DENSITY_KEY, val); } catch (e) {}
      _rerenderJianpuKeepScroll(true);
      return true;
    }
    return false;
  }

  function _syncSegOn(rootEl, sel) {
    var box = rootEl && rootEl.querySelector(sel);
    if (!box) return;
    Array.prototype.forEach.call(box.children, function (b) {
      var on;
      if (sel === '#sgJpFontSeg') on = parseInt(b.getAttribute('data-jp-font'), 10) === _jpFontSize;
      else if (sel === '#sgJpDensitySeg') on = b.getAttribute('data-jp-density') === _jpDensity;
      else if (sel === '#sgJpChordSrcSeg') on = b.getAttribute('data-chord-src-pref') === _chordSrc;
      else on = b.getAttribute('data-chord-mode') === _chordMode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  /** 「简谱显示」面板：和弦来源 + 和弦档位 + 谱面字号三档 + 行距（舒适 / 紧凑）。
   *  和弦设置的唯一归属地；入口：页头和弦档位胶囊 / 「更多」面板的「简谱显示」入口。
   *  来源于档位点击均不关面板，就地刷新选中态。 */
  function _openJianpuSettingsSheet() {
    var chordOk = _jpHasChordsNow();
    var fontHtml = _JP_FONT_ITEMS.map(function (it) {
      var on = _jpFontSize === it[0];
      return '<button type="button" class="jp-seg-item' + (on ? ' on' : '') + '" data-jp-font="' + it[0] + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + it[1] + '</button>';
    }).join('');
    var densityHtml = _JP_DENSITY_ITEMS.map(function (it) {
      var on = _jpDensity === it[0];
      return '<button type="button" class="jp-seg-item' + (on ? ' on' : '') + '" data-jp-density="' + it[0] + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + it[1] + '</button>';
    }).join('');
    var html = '<div class="sg-more-sheet jp-settings-sheet" role="dialog" aria-modal="true" aria-label="简谱显示">' +
      '<div class="sg-more-header">' +
        '<span class="sg-more-header-title">简谱显示</span>' +
        '<button class="sg-more-close" id="sgJpSetClose" aria-label="关闭">×</button>' +
      '</div>' +
      '<div class="sg-more-section jp-reading-options">' +
        '<div class="sg-more-section-title">谱面字号</div>' +
        '<div class="jp-seg" id="sgJpFontSeg" role="group" aria-label="谱面字号">' + fontHtml + '</div>' +
        '<div class="sg-more-section-title">行距</div>' +
        '<div class="jp-seg" id="sgJpDensitySeg" role="group" aria-label="行距">' + densityHtml + '</div>' +
        '<div class="jp-set-note">长谱行会自动缩小，保持整行显示。</div>' +
      '</div>' +
      '<div class="sg-more-section">' +
        '<div class="sg-more-section-title">和弦显示</div>' +
        '<div class="jp-seg" id="sgJpChordSeg" role="group" aria-label="和弦显示">' + _jpChordSegHtml(!chordOk) + '</div>' +
        (chordOk ? '<div class="jp-set-note">简化只保留三和弦，简单指法会推荐变调夹品数。</div>' : '') +
      '</div>' +
      _jpCapoBoxHtml() +
      '<div class="sg-more-section">' +
        '<div class="sg-more-section-title">和弦来源</div>' +
        '<div class="jp-seg" id="sgJpChordSrcSeg" role="group" aria-label="和弦来源">' + _jpChordSrcSegHtml() + '</div>' +
        '<div class="jp-set-note" id="sgJpChordSrcNote" aria-live="polite">' + _jpChordNoteText() + '</div>' +
      '</div>' +
    '</div>';
    var dlg = window.CX && window.CX.openDialog && window.CX.openDialog({
      id: 'sgJpSettingsMask',
      className: 'cx-dialog-mask sg-fp-bottom-mask',
      html: html
    });
    if (!dlg) return;
    dlg.mask.addEventListener('click', function (e) {
      var t = e.target;
      if (t.closest('#sgJpSetClose')) { dlg.close(); return; }
      var cs = t.closest('[data-chord-src-pref]');
      if (cs && !cs.disabled) { _chooseChordSrc(cs.getAttribute('data-chord-src-pref')); _refreshChordSrcUi(dlg.mask); _syncCapoBox(dlg.mask); return; }
      var cm = t.closest('[data-chord-mode]');
      if (cm && !cm.disabled) { _chooseChordMode(cm.getAttribute('data-chord-mode')); _syncSegOn(dlg.mask, '#sgJpChordSeg'); _syncCapoBox(dlg.mask); return; }
      var cp = t.closest('[data-jp-capo]');
      if (cp && !cp.disabled) { _chooseCapoShape(cp.getAttribute('data-jp-capo')); _syncCapoBox(dlg.mask); return; }
      var fb = t.closest('[data-jp-font]');
      if (fb) { _setJpReadingPref('font', fb.getAttribute('data-jp-font')); _syncSegOn(dlg.mask, '#sgJpFontSeg'); return; }
      var db = t.closest('[data-jp-density]');
      if (db) { _setJpReadingPref('density', db.getAttribute('data-jp-density')); _syncSegOn(dlg.mask, '#sgJpDensitySeg'); return; }
    });
  }

  /** 打开左上角版本切换面板（蓝版 / 白版 / 简版；本曲无内容的版本置灰） */
  function _openVersionSheet() {
    var song = currentSong;
    if (!song) return;
    _prefetchJpSong(song); // 打开切换面板即预热本曲简谱，点选「简版」时数据已就绪
    var cur = _currentVersion();
    var items = [
      { v: 'blue',   label: '蓝版' },
      { v: 'white',  label: '白版' },
      { v: 'jianpu', label: '简版' }
    ];
    var html = '<div class="sg-more-sheet">' +
      '<div class="sg-more-header">' +
        '<span class="sg-more-header-title">切换版本</span>' +
        '<button class="sg-more-close" id="sgVersionClose" aria-label="关闭">×</button>' +
      '</div>' +
      '<div class="sg-more-section">' +
        '<div class="sg-more-grid" style="grid-template-columns:repeat(3,minmax(0,1fr))">';
    items.forEach(function (it) {
      var avail = _versionAvailable(song, it.v);
      var isCur = cur === it.v;
      html += '<button class="sg-more-item" data-ver="' + it.v + '"' +
        (avail ? '' : ' disabled') + ' aria-pressed="' + isCur + '">' +
        '<span class="sg-more-item-label">' +
          it.label + (isCur ? ' ✓' : '') +
        '</span>' +
        '</button>';
    });
    html += '</div>';
    if (cur !== _versionPref) {
      // 偏好版本本曲无内容，已回退到有内容的版本（偏好本身保留）
      html += '<div style="margin-top:10px;font-size:11px;color:var(--text-muted);text-align:center;line-height:1.5">' +
        '当前曲目无' + escHtml(_versionLabel(_versionPref)) + '，已显示' + escHtml(_versionLabel(cur)) + '</div>';
    }
    html += '</div></div>';
    var dlg = window.CX && window.CX.openDialog && window.CX.openDialog({
      id: 'sgVersionMask',
      className: 'cx-dialog-mask sg-fp-bottom-mask',
      html: html
    });
    if (!dlg) return;
    dlg.mask.addEventListener('click', function (e) {
      if (e.target.closest('#sgVersionClose')) { dlg.close(); return; }
      var btn = e.target.closest('[data-ver]');
      if (!btn || btn.disabled) return;
      var v = btn.getAttribute('data-ver');
      dlg.close();
      if (v === _currentVersion()) return;
      _chooseVersion(v);
    });
  }

  // 简谱随应用安装，不应因为蓝版 PDF 没下载就挡住点歌和冷启动恢复。
  function _canOpenSong(song) {
    function checkPdf() {
      return window.SongResources.resolvePdf(song.path).then(function (url) {
        // 本地 PDF 缺失时等正在加载的索引就绪，避免首次点歌的对话框少了「看简谱」。
        if (!url && _jpIndexLoading) return _jpIndexLoading.then(function () { return null; });
        return url;
      });
    }
    if (_versionPref !== 'jianpu' || !window.CXJianpu) return checkPdf();
    return _loadJpIndex().then(function (books) {
      return books && _versionPref === 'jianpu' && _jpAvailable(song) ? true : checkPdf();
    });
  }

  function openPdf(songOrPath, label) {
    var song = (typeof songOrPath === 'string') ? { path: songOrPath, whitePdf: null } : songOrPath;
    if (label && !song.label) song.label = label;
    var token = ++_openSongToken;
    _restoreCancelled = true;

    // 坑A修复（冻结层帧序）：在点击处理器的同步上下文先建冻结层——此刻承载列表的
    // 弹层（目录/搜索/更多菜单）还盖在画布上方，快照照常可做。若等资源解析异步回调
    // 后才建层，弹层已瞬时消失，中间有几帧「旧页裸奔 → 蒙层突然盖上」的跳变。
    // 目标歌已双命中时 _centerCarousel 的 needFreeze=false 不建层，此预建层由
    // _renderToSlot 页缓存命中路径揭除（或超时兜底），无副作用。
    if (window.SongResources && window.SongResources.resolvePdf) {
      if (_versionPref !== 'jianpu') _createFreezeLayer();
      _canOpenSong(song).then(function (available) {
        if (token !== _openSongToken) return;
        if (!available) {
          // 拦截不跳转：预建的冻结层立即揭除，弹层保持原状由用户继续操作
          _removeFreezeLayer(true);
          var _bm = song.path.match(/^\.\.\/resource\/([^/]+)\//);
          var _letter = _bm ? (_CAT_LETTERS[_bm[1]] || '') : '';
          if (_letter && window.SongResources.promptDownload) {
            var useScore = _versionAvailable(song, 'jianpu') ? function () {
              if (token !== _openSongToken) return;
              _saveVersionPref('jianpu');
              _doOpenPdf(song, label);
            } : null;
            window.SongResources.promptDownload(_letter, 'pdf', useScore);
          } else {
            window.SongResources.showDialog();
          }
          return;
        }
        _doOpenPdf(song, label);
      }, function () {
        if (token !== _openSongToken) return;
        _removeFreezeLayer(true);
        _doOpenPdf(song, label); // resolvePdf 异常按纯网络模式放行，与无模块时行为一致
      });
      return;
    }
    // SongResources 不可用（纯网络模式），直接进入
    _doOpenPdf(song, label);
  }

  function _doOpenPdf(song, label, restoring) {
    // mp3Path 兜底：足迹跳转、冷启动恢复点等入口构造的对象可能缺 mp3Path
    //（选辑类 PDF 与 MP3 分槽存放，换扩展名推导必错），从分类缓存反查补齐
    if (song && !song.mp3Path) {
      var fsHit = findSongInCache(song.path);
      if (fsHit && fsHit.song && fsHit.song.mp3Path) song.mp3Path = fsHit.song.mp3Path;
    }
    currentSong = song;
    _applyPreferredVersion(song); // 按全局版本偏好选版本；本曲无该版本时回退有内容的版本
    // 若歌曲携带了 catName 且该分类已缓存（搜索跳转时分类必已全量加载），
    // 重建扁平列表，保证左右滑动在跨分类跳转后依然可用
    if (song.catName && catCache[song.catName]) {
      _buildCatSongList(catCache[song.catName]);
    }
    _catSongIdx = -1;
    for (var i = 0; i < _catSongList.length; i++) {
      if (_catSongList[i].path === song.path) { _catSongIdx = i; break; }
    }
    var titleEl = document.getElementById('sgViewerTitle');
    if (titleEl) titleEl.textContent = label || '';
    _syncVersionBtn();
    // 启动恢复和默认打开 D001 都不算新的阅读，避免刷新后覆盖其他设备的进度。
    if (!restoring) _saveLastSong(song, label || '');
    closeTocOverlay();
    pushHistory(currentSong, label || '');
    updateNavButtons();
    _updateWhiteBtn(song);
    revealBars();
    _centerCarousel(); // 三槽重建：以当前歌为中心渲染三槽；openPdf 已预建冻结层，此处 needFreeze 判定幂等
    if (window.SongPlayer) {
      window.SongPlayer.load(currentSong, false, navigateSong, _catSongList);
    }
  }


  // ── 歌曲详情底部面板 ────────────────────────────────────────────────────
  function openSongDetail() {
    if (!currentSong) return;
    var snap = currentSong; // 防止异步期间 currentSong 变化
    loadSharedData().then(function() {
      var catName   = snap.catName   || '';
      var label     = (document.getElementById('sgViewerTitle') || {}).textContent || '';
      var author    = snap.author    || '';
      var authorBio = resolveAuthorBio(author);
      var lyrics    = snap.lyrics    || '';
      var thought   = snap.thought   || '';
      var background = snap.background || '';
      var scripture  = snap.scripture  || '';
      var scriptureTexts = resolveScriptureTexts(scripture) || scripture;

      // 格式化：在段落编号（一、二、（副）等）前加空行
      function fmtText(text) {
        if (!text) return text;
        return text.replace(/\r\n/g, '\n')
          .replace(/\n(?=[一二三四五六七八九十百]+[、．.])/g, '\n\n')
          .replace(/\n(?=[\(（])/g, '\n\n')
          .trim();
      }
      function secHtml(id, title, content) {
        if (!content) return '';
        return '<div class="sg-detail-section">' +
          '<button class="sg-detail-sec-hd" aria-expanded="false" aria-controls="' + id + '" data-target="' + id + '">' +
            '<span>' + title + '</span><span class="sg-detail-chevron">' + _toolIcon('M6 9l6 6 6-6') + '</span>' +
          '</button>' +
          '<div class="sg-detail-sec-bd" id="' + id + '">' +
            '<pre class="sg-detail-lyrics">' + escHtml(fmtText(content)) + '</pre>' +
          '</div>' +
        '</div>';
      }
      var authorContent = author + (authorBio ? '\n\n' + authorBio : '');
      var dlg = window.CX && window.CX.openDialog && window.CX.openDialog({
        id: 'sgDetailSheet',
        className: 'cx-dialog-mask sg-detail-mask',
      html:
        '<div class="sg-detail-panel">' +
          '<div class="sg-more-header">' +
            '<span class="sg-more-header-title">歌曲详情</span>' +
            '<button class="sg-more-close" aria-label="关闭">×</button>' +
          '</div>' +
          '<div class="sg-detail-body">' +
            '<div class="sg-detail-meta">' +
              (catName ? '<div class="sg-detail-row"><span class="sg-detail-lbl">分类</span><span class="sg-detail-val">' + escHtml(catName) + '</span></div>' : '') +
              '<div class="sg-detail-row"><span class="sg-detail-lbl">曲目</span><span class="sg-detail-val">' + escHtml(label) + '</span></div>' +
            '</div>' +
            secHtml('sgDetailAuthor',    '作者',   authorContent) +
            secHtml('sgDetailLyrics',    '歌词',   lyrics) +
            secHtml('sgDetailThought',   '思路',   thought) +
            secHtml('sgDetailBg',        '背景',   background) +
            secHtml('sgDetailScripture', '相关经节', scriptureTexts || scripture) +
          '</div>' +
        '</div>'
    });
      if (!dlg) return;
      dlg.mask.addEventListener('click', function (e) {
        if (e.target.closest('.sg-more-close')) { dlg.close(); return; }
        var hd = e.target.closest('.sg-detail-sec-hd');
        if (!hd) return;
        var bd = document.getElementById(hd.getAttribute('data-target'));
        if (!bd) return;
        var isOpen = bd.classList.toggle('open');
        hd.setAttribute('aria-expanded', String(isOpen));
        var chv = hd.querySelector('.sg-detail-chevron');
        if (chv) chv.style.transform = isOpen ? 'rotate(180deg)' : '';
      });
    }); // loadSharedData
  }

  // ── 足迹 ────────────────────────────────────────────────────────────────
  var _FOOTPRINT_KEY = 'sg_footprints';
  var _FOOTPRINT_MAX = 200;

  function _addFootprint() {
    if (!currentSong) return false;
    try {
      var list = JSON.parse(localStorage.getItem(_FOOTPRINT_KEY) || '[]');
      list.push({
        path: currentSong.path,
        label: currentSong.label || '',
        catName: currentSong.catName || '',
        addedAt: Date.now()
      });
      if (list.length > _FOOTPRINT_MAX) list = list.slice(list.length - _FOOTPRINT_MAX);
      localStorage.setItem(_FOOTPRINT_KEY, JSON.stringify(list));
      return true;
    } catch(e) { return false; }
  }

  function _getFootprints() {
    try {
      var list = JSON.parse(localStorage.getItem(_FOOTPRINT_KEY) || '[]');
      return list.slice().reverse(); // 最新在前
    } catch(e) { return []; }
  }

  function _deleteFootprintsByIdx(idxArray) {
    // idxArray: 显示列表中的索引（已倒序），转换为存储索引后删除
    try {
      var list = JSON.parse(localStorage.getItem(_FOOTPRINT_KEY) || '[]');
      var n = list.length;
      var delSet = {};
      idxArray.forEach(function(di) { delSet[n - 1 - di] = true; });
      var keep = list.filter(function(_, si) { return !delSet[si]; });
      localStorage.setItem(_FOOTPRINT_KEY, JSON.stringify(keep));
    } catch(e) {}
  }

  function _formatFpTime(ms) {
    var d = new Date(ms);
    var now = new Date();
    var hh = ('0' + d.getHours()).slice(-2);
    var mm = ('0' + d.getMinutes()).slice(-2);
    var time = hh + ':' + mm;
    var nowDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var tDay  = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    if (tDay === nowDay) return time;
    if (nowDay - tDay === 86400000) return '昨天 ' + time;
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + time;
  }

  function _showFpToast(msg) {
    var t = document.createElement('div');
    t.className = 'sg-fp-toast';
    t.setAttribute('role', 'status');
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function() { t.classList.add('show'); }, 10);
    setTimeout(function() {
      t.classList.remove('show');
      setTimeout(function() { if (t.parentNode) t.parentNode.removeChild(t); }, 300);
    }, 1800);
  }

  // ── MP3 路径辅助 ─────────────────────────────────────────────────────────
  function _getSongMp3Path(song) {
    if (!song) return null;
    // 优先使用 song 自带的 mp3Path（唱诗人选辑等分类由扫描脚本直接生成）
    if (song.mp3Path) return song.mp3Path;
    if (!song.path) return null;
    var m = song.path.match(/^(\.\.\/resource\/)([^/]+)\/(.+)\.pdf$/);
    if (!m) return null;
    var letter = _CAT_LETTERS[m[2]];
    if (!letter) return null;
    return m[1] + 'MP3/' + letter + '/' + m[3] + '.mp3';
  }

  // ── 分享核心逻辑 ─────────────────────────────────────────────────────────
  function _shareSongFile(url, filename, mime) {
    if (!url) { _showFpToast('资源暂不可用'); return; }
    if (url.indexOf('blob:') === 0) {
      _shareBlobUrl(url, filename, mime);
    } else {
      _shareNetworkUrl(url, filename);
    }
  }

  function _shareBlobUrl(blobUrl, filename, mime) {
    fetch(blobUrl).then(function(r) { return r.arrayBuffer(); }).then(function(buf) {
      var isNative = window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform();
      var Filesystem = isNative && window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem;
      var Share     = isNative && window.Capacitor.Plugins && window.Capacitor.Plugins.Share;
      if (isNative && Filesystem && Share) {
        // Capacitor 路径：写临时文件 → Share → 异步清理
        var bytes = new Uint8Array(buf);
        var b64 = '';
        var chunk = 8192;
        for (var i = 0; i < bytes.length; i += chunk) {
          b64 += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        }
        b64 = btoa(b64);
        var tmpPath = 'sg_share/' + filename;
        Filesystem.writeFile({ path: tmpPath, data: b64, directory: 'CACHE', recursive: true }).then(function(res) {
          var uri = res && (res.uri || res.url);
          if (!uri) { _showFpToast('分享失败'); return; }
          return Share.share({ url: uri, title: filename, dialogTitle: '分享' }).finally(function() {
            Filesystem.deleteFile({ path: tmpPath, directory: 'CACHE' }).catch(function() {});
          });
        }).catch(function() { _showFpToast('分享失败'); });
      } else if (typeof navigator.share === 'function' && navigator.canShare) {
        // Web Share API Level 2（文件）
        var file = new File([buf], filename, { type: mime });
        if (navigator.canShare({ files: [file] })) {
          navigator.share({ files: [file], title: filename }).catch(function(e) {
            if (e && e.name !== 'AbortError') _shareBlobFallback(buf, filename, mime);
          });
          return;
        }
        _shareBlobFallback(buf, filename, mime);
      } else {
        _shareBlobFallback(buf, filename, mime);
      }
    }).catch(function() { _showFpToast('获取资源失败'); });
  }

  function _shareBlobFallback(buf, filename, mime) {
    // 降级：触发浏览器下载
    var blob = new Blob([buf], { type: mime });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function() {
      URL.revokeObjectURL(a.href);
      if (a.parentNode) a.parentNode.removeChild(a);
    }, 2000);
  }

  function _shareNetworkUrl(url, title) {
    var isNative = window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform();
    var Share = isNative && window.Capacitor.Plugins && window.Capacitor.Plugins.Share;
    if (isNative && Share) {
      Share.share({ url: url, title: title, dialogTitle: '分享' }).catch(function() {});
    } else if (typeof navigator.share === 'function') {
      navigator.share({ url: url, title: title }).catch(function(e) {
        if (e && e.name !== 'AbortError') window.open(url, '_blank');
      });
    } else {
      window.open(url, '_blank');
    }
  }

  // ── 「更多」菜单 ─────────────────────────────────────────────────────────
  function openMoreMenu() {
    var hasSong = !!currentSong;
    var songLabel = hasSong ? (currentSong.label || currentSong.path) : '';
    var dis = hasSong ? '' : ' disabled';
    var dlg = window.CX && window.CX.openDialog && window.CX.openDialog({
      id: 'sgMoreMenuMask',
      className: 'cx-dialog-mask sg-fp-bottom-mask',
      html: [
        '<div class="sg-more-sheet">',
          '<div class="sg-more-header">',
            '<span class="sg-more-header-title">更多功能</span>',
            '<button class="sg-more-close" id="sgMoreClose" aria-label="关闭">×</button>',
          '</div>',
          '<div class="sg-more-section">',
            '<div class="sg-more-section-title">标记</div>',
            '<div class="sg-more-grid">',
              '<button class="sg-more-item" id="sgMoreFpAdd"' + dis + '>',
                _toolIcon('M5 4q0-1 1-1h12q1 0 1 1v17l-7-5-7 5zM9 9h6M12 6v6'),
                '<span class="sg-more-item-label">添加标记</span>',
              '</button>',
              '<button class="sg-more-item" id="sgMoreFpView">',
                _toolIcon('M5 4q0-1 1-1h12q1 0 1 1v17l-7-5-7 5zM9 8h6M9 12h4'),
                '<span class="sg-more-item-label">标记记录</span>',
              '</button>',
            '</div>',
          '</div>',
          (isJianpuMode ?
            '<div class="sg-more-section">' +
              '<div class="sg-more-section-title">简谱显示</div>' +
              '<div class="sg-more-grid" style="grid-template-columns:1fr">' +
                '<button class="sg-more-item" id="sgMoreJpDisplay">' +
                  _toolIcon('M3 6h6m4 0h8M3 18h11m4 0h3M9 6a2 2 0 1 0 4 0a2 2 0 1 0-4 0M14 18a2 2 0 1 0 4 0a2 2 0 1 0-4 0') +
                  '<span class="sg-more-item-label">字号、行距与和弦</span>' +
                '</button>' +
              '</div>' +
            '</div>'
          : ''),
          '<div class="sg-more-section">',
            '<div class="sg-more-section-title">分享</div>',
            '<div class="sg-more-grid">',
              '<button class="sg-more-item" id="sgMoreSharePdf"' + dis + '>',
                _toolIcon('M5 3h9l5 5v13H5zM14 3v6h5M9 13h6M9 17h4'),
                '<span class="sg-more-item-label">PDF 乐谱</span>',
              '</button>',
              '<button class="sg-more-item" id="sgMoreShareMp3"' + dis + '>',
                _toolIcon('M9 17V6l11-3v12M9 17a3 2.5 0 1 0-6 0a3 2.5 0 1 0 6 0M20 15a3 2.5 0 1 0-6 0a3 2.5 0 1 0 6 0'),
                '<span class="sg-more-item-label">MP3 音频</span>',
              '</button>',
            '</div>',
          '</div>',
        '</div>'
      ].join('')
    });
    if (!dlg) return;
    document.getElementById('sgMoreClose').addEventListener('click', function() { dlg.close(); });
    var _jpDisplayBtn = document.getElementById('sgMoreJpDisplay');
    if (_jpDisplayBtn) {
      _jpDisplayBtn.addEventListener('click', function() {
        dlg.close();
        setTimeout(_openJianpuSettingsSheet, 60); // 等「更多」面板关闭动画/返回栈收尾后再开新面板
      });
    }
    document.getElementById('sgMoreFpAdd').addEventListener('click', function() {
      if (_addFootprint()) { dlg.close(); _showFpToast('已添加标记'); }
    });
    document.getElementById('sgMoreFpView').addEventListener('click', function() {
      dlg.close();
      setTimeout(openFootprintList, 80);
    });
    document.getElementById('sgMoreSharePdf').addEventListener('click', function() {
      if (!currentSong || !window.SongResources) return;
      var snap = currentSong;
      var pdfFilename = (songLabel + '.pdf').replace(/[/\\:*?"<>|]/g, '_');
      dlg.close();
      // 实时 resolve：优先本地 IDB 资源，降级网络 URL，没有则提示
      window.SongResources.resolvePdf(snap.path).then(function(url) {
        _shareSongFile(url, pdfFilename, 'application/pdf');
      });
    });
    document.getElementById('sgMoreShareMp3').addEventListener('click', function() {
      if (!currentSong || !window.SongResources) return;
      var mp3Path = _getSongMp3Path(currentSong);
      if (!mp3Path) { dlg.close(); _showFpToast('该分类暂无音频资源'); return; }
      var mp3Filename = (songLabel + '.mp3').replace(/[/\\:*?"<>|]/g, '_');
      dlg.close();
      // 实时 resolve：优先本地 IDB 资源，降级网络 URL，没有则提示
      window.SongResources.resolveAudio(mp3Path).then(function(url) {
        _shareSongFile(url, mp3Filename, 'audio/mpeg');
      });
    });
  }

  // 阅读工具共用线条图标，避免系统字体将符号替换为彩色表情。
  function _toolIcon(path) {
    return '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="' + path + '"/></svg>';
  }

  function openFootprintList() {
    var previous = document.querySelectorAll('.sg-fp-toast');
    for (var i = 0; i < previous.length; i++) previous[i].remove();
    var selectMode = false;
    var selected = {}; // 显示索引 → true

    function getLatestFps() {
      return _getFootprints();
    }

    function renderList() {
      var fps = getLatestFps();
      var listEl = document.getElementById('sgFpList');
      if (!listEl) return;
      var selBtn = document.getElementById('sgFpSelectBtn');
      if (!fps.length) {
        selectMode = false;
        selected = {};
        listEl.innerHTML = '<div class="sg-fp-empty"><strong>还没有标记</strong>阅读时点「更多 → 添加标记」，就能在这里找到诗歌。</div>';
        if (selBtn) selBtn.style.visibility = 'hidden';
        return;
      }
      if (selBtn) selBtn.style.visibility = '';
      var html = '';
      fps.forEach(function(fp, i) {
        var chk = selectMode
          ? '<span class="sg-fp-chk">' + (selected[i] ? '\u2611' : '\u2610') + '</span>'
          : '';
        var del = selectMode
          ? ''
          : '<button class="sg-fp-del" data-idx="' + i + '">删除</button>';
        html += '<div class="sg-fp-item' + (selectMode && selected[i] ? ' selected' : '') +
          '" data-idx="' + i + '">' +
          chk +
          '<button class="sg-fp-info"' + (selectMode ? ' aria-pressed="' + !!selected[i] + '"' : '') + '>' +
            '<span class="sg-fp-time">' + _formatFpTime(fp.addedAt) + '</span>' +
            '<span class="sg-fp-title">' + escHtml(fp.label || fp.path) + '</span>' +
          '</button>' +
          del +
        '</div>';
      });
      listEl.innerHTML = html;
    }

    function updateActionBar() {
      var bar = document.getElementById('sgFpActBar');
      if (!bar) return;
      if (!selectMode) { bar.style.display = 'none'; return; }
      bar.style.display = 'flex';
      var n = Object.keys(selected).length;
      var delBtn = document.getElementById('sgFpDelSelBtn');
      if (delBtn) { delBtn.disabled = !n; delBtn.textContent = n ? '删除 ' + n + ' 条' : '删除'; }
      var fps = getLatestFps();
      var allBtn = document.getElementById('sgFpAllBtn');
      if (allBtn) allBtn.textContent = (Object.keys(selected).length === fps.length && fps.length > 0) ? '取消全选' : '全选';
    }

    var dlg = window.CX.openDialog({
      id: 'sgFootprintListMask',
      className: 'cx-dialog-mask sg-fp-bottom-mask',
      html: [
        '<div class="sg-fp-panel">',
          '<div class="sg-more-header">',
            '<div class="sg-more-header-title">标记记录</div>',
            '<button class="sg-fp-hd-btn" id="sgFpSelectBtn">选择</button>',
            '<button class="sg-more-close" id="sgFpClose" aria-label="关闭">×</button>',
          '</div>',
          '<div class="sg-fp-list" id="sgFpList"></div>',
          '<div class="sg-fp-act-bar" id="sgFpActBar" style="display:none">',
            '<button class="sg-fp-act-btn" id="sgFpAllBtn">全选</button>',
            '<button class="sg-fp-act-btn danger" id="sgFpDelSelBtn">删除</button>',
            '<button class="sg-fp-act-btn" id="sgFpCancelSelBtn">取消</button>',
          '</div>',
        '</div>'
      ].join('')
    });
    if (!dlg) return;

    renderList();

    document.getElementById('sgFpClose').addEventListener('click', dlg.close);

    document.getElementById('sgFpSelectBtn').addEventListener('click', function() {
      selectMode = !selectMode;
      selected = {};
      this.textContent = selectMode ? '完成' : '选择';
      renderList();
      updateActionBar();
    });

    document.getElementById('sgFpList').addEventListener('click', function(e) {
      var delBtn = e.target.closest('.sg-fp-del');
      if (delBtn) {
        var idx = parseInt(delBtn.getAttribute('data-idx'), 10);
        _deleteFootprintsByIdx([idx]);
        renderList();
        updateActionBar();
        return;
      }
      var item = e.target.closest('.sg-fp-item');
      if (!item) return;
      var idx = parseInt(item.getAttribute('data-idx'), 10);
      if (selectMode) {
        if (selected[idx]) { delete selected[idx]; } else { selected[idx] = true; }
        renderList();
        var activeItem = dlg.mask.querySelector('.sg-fp-item[data-idx="' + idx + '"] .sg-fp-info');
        if (activeItem) activeItem.focus({ preventScroll: true });
        updateActionBar();
        return;
      }
      // 非选择模式：跳转到对应诗歌
      var fps = getLatestFps();
      var fp = fps[idx];
      if (fp) {
        dlg.close();
        openPdf({ path: fp.path, label: fp.label, catName: fp.catName, whitePdf: null, whitePage: 0 }, fp.label);
      }
    });

    document.getElementById('sgFpAllBtn').addEventListener('click', function() {
      var fps = getLatestFps();
      if (Object.keys(selected).length === fps.length && fps.length > 0) {
        selected = {};
      } else {
        fps.forEach(function(_, i) { selected[i] = true; });
      }
      renderList();
      updateActionBar();
    });

    document.getElementById('sgFpDelSelBtn').addEventListener('click', function() {
      var keys = Object.keys(selected).map(Number);
      if (!keys.length) return;
      _deleteFootprintsByIdx(keys);
      selected = {};
      renderList();
      updateActionBar();
    });

    document.getElementById('sgFpCancelSelBtn').addEventListener('click', function() {
      selectMode = false;
      selected = {};
      var selBtn = document.getElementById('sgFpSelectBtn');
      if (selBtn) selBtn.textContent = '选择';
      renderList();
      updateActionBar();
    });
  }

  // ── 启动恢复：上次阅读记录 / D001 ──────────────────────────────────────
  var _LAST_SONG_KEY = 'sg_last_song';
  var _HISTORY_KEY   = 'sg_nav_history'; // 持久化浏览历史

  function _saveHistoryToStorage() {
    try {
      var lite = _songHistory.map(function(e) {
        var s = e.song;
        return {
          song: { path: s.path, label: s.label || '', catName: s.catName || '',
                  whitePdf: s.whitePdf || null, whitePage: s.whitePage || 0 },
          label: e.label || ''
        };
      });
      localStorage.setItem(_HISTORY_KEY, JSON.stringify({ entries: lite, idx: _historyIdx }));
    } catch(e) {}
  }

  function _loadHistoryFromStorage() {
    try {
      var str = localStorage.getItem(_HISTORY_KEY);
      if (!str) return;
      var data = JSON.parse(str);
      if (!data || !Array.isArray(data.entries) || !data.entries.length) return;
      _songHistory = data.entries.map(function(e) {
        return { song: e.song, label: e.label || '', catList: [], catIdx: -1 };
      });
      _historyIdx = typeof data.idx === 'number'
        ? Math.min(Math.max(data.idx, 0), _songHistory.length - 1)
        : _songHistory.length - 1;
    } catch(e) {}
  }

  // 仅建 _catSongList 列表，不操作 DOM（供冷启动恢复时使用）
  function _buildCatSongList(cat) {
    if (!cat || !cat.songs) return;
    var sorted = sortSongs(cat.songs);
    _catSongList = [];
    sorted.forEach(function (song) {
      var fNo = songFullNo(cat.name, song);
      var t = song.title || '';
      _catSongList.push({
        path: song.path, whitePdf: song.whitePdf || null, whitePage: song.whitePage || 0,
        label: fNo + (t ? ' ' + t : ''),
        lyrics: song.lyrics || '', author: song.author || '',
        thought: song.thought || '', background: song.background || '',
        scripture: song.scripture || '', mp3Path: song.mp3Path || null, catName: cat.name
      });
    });
  }

  function _saveLastSong(song, label) {
    if (!song || !song.path) return;
    try {
      localStorage.setItem(_LAST_SONG_KEY, JSON.stringify({
        path: song.path, label: label || '', updatedAt: Date.now(),
        whitePdf: song.whitePdf || null, whitePage: song.whitePage || 0,
        catName: song.catName || '', lyrics: song.lyrics || '',
        author: song.author || '', thought: song.thought || '',
        background: song.background || '', scripture: song.scripture || '',
        mp3Path: song.mp3Path || null
      }));
    } catch (e) {}
  }

  function _tryRestoreLastSong() {
    if (_restoreCancelled) { _revealApp(); return; }
    // 先恢复持久化的历史记录（在打开上次歌曲之前，确保历史数组已填充）
    _loadHistoryFromStorage();
    if (!window.SongResources || !window.SongResources.resolvePdf) {
      _showDownloadTip(); _revealApp(); // 网络模式（无本地资源模块），显示下载提示
      return;
    }
    var lastStr;
    try { lastStr = localStorage.getItem(_LAST_SONG_KEY); } catch (e) {}
    if (lastStr) {
      try {
        var last = JSON.parse(lastStr);
        if (last && last.path) {
          // 先加载分类数据建立 _catSongList（保证左右滑动可用）
          var catMeta = last.catName && songsData && songsData.categories
            ? (songsData.categories.filter ? songsData.categories.filter(function(c){return c.name===last.catName;})[0] : null)
            : null;
          var catP = catMeta ? _withTimeout(loadCat(catMeta), 4000, '加载分类') : Promise.resolve(null);
          // catch 分离：loadCat 失败不中断链（分类加载失败只影响左右滑动，不影响歌曲恢复）
          catP.catch(function () { return null; }).then(function (cat) {
            if (_restoreCancelled) return null;
            if (cat) {
              _buildCatSongList(cat);
              // 同步只传阅读位置，谱面、歌词和音频等信息从本机目录补齐。
              last = _catSongList.find(function (song) { return song.path === last.path; }) || last;
            }
            return _withTimeout(_canOpenSong(last), 4000, '检查上次阅读的乐谱');
          }).then(function (url) {
            if (_restoreCancelled) { _revealApp(); return; } // 用户已手动操作，放弃恢复
            if (url) { _doOpenPdf(last, last.label || '', true); }
            else { _tryOpenD001(); }
          }).catch(function () { _tryOpenD001(); });
          return;
        }
      } catch (e) {}
    }
    _tryOpenD001();
  }

  function _tryOpenD001() {
    if (_restoreCancelled) { _revealApp(); return; }
    if (!window.SongResources || !window.SongResources.resolvePdf || !songsData) { _showDownloadTip(); _revealApp(); return; }
    var dbCat = songsData.categories && songsData.categories.find
      ? songsData.categories.find(function (c) { return c.name === '大本'; })
      : null;
    if (!dbCat) { _showDownloadTip(); _revealApp(); return; }
    _withTimeout(loadCat(dbCat), 4000, '加载大本分类').then(function (cat) {
      if (_restoreCancelled) { _revealApp(); return; } // 用户已手动操作，放弃默认 D001 恢复
      if (!cat || !cat.songs) { _showDownloadTip(); _revealApp(); return; }
      _buildCatSongList(cat); // 建立 _catSongList 使左右滑动可用
      var song = null;
      for (var i = 0; i < cat.songs.length; i++) {
        if (cat.songs[i].no === 1 && !cat.songs[i].variant) { song = cat.songs[i]; break; }
      }
      if (!song) { _showDownloadTip(); _revealApp(); return; }
      var label = songFullNo('大本', song) + (song.title ? ' ' + song.title : '');
      var songObj = {
        path: song.path, label: label,
        whitePdf: song.whitePdf || null, whitePage: song.whitePage || 0,
        catName: '大本', lyrics: song.lyrics || '', author: song.author || '',
        thought: song.thought || '', background: song.background || '', scripture: song.scripture || ''
      };
      _withTimeout(_canOpenSong(song), 4000, '检查D001乐谱').then(function (url) {
        if (_restoreCancelled) { _revealApp(); return; } // 用户已手动操作，放弃默认 D001 恢复
        if (url) { _doOpenPdf(songObj, label, true); }
        else { _showDownloadTip(); _revealApp(); } // 没有下载资源，显示下载提示
      }).catch(function () { if (!_restoreCancelled) { _showDownloadTip(); _revealApp(); } });
    }).catch(function () { _showDownloadTip(); _revealApp(); });
  }

  function pushHistory(song, label) {
    // 若与当前历史头部是同一首歌，只刷新上下文，不重复压栈（避免 [A,B,B] 导致返回无效）
    if (_historyIdx >= 0 && _songHistory[_historyIdx] &&
        _songHistory[_historyIdx].song.path === song.path) {
      _songHistory[_historyIdx].label    = label || '';
      _songHistory[_historyIdx].catList  = _catSongList.slice();
      _songHistory[_historyIdx].catIdx   = _catSongIdx;
      _saveHistoryToStorage();
      return;
    }
    // 裁剪当前位置之后的前进历史
    if (_historyIdx < _songHistory.length - 1) {
      _songHistory.splice(_historyIdx + 1);
    }
    _songHistory.push({
      song: song,
      label: label || '',
      catList: _catSongList.slice(),
      catIdx: _catSongIdx
    });
    if (_songHistory.length > 20) _songHistory.shift();
    _historyIdx = _songHistory.length - 1;
    _saveHistoryToStorage();
  }

  function navigateHistory(delta) {
    var newIdx = _historyIdx + delta;
    if (newIdx < 0 || newIdx >= _songHistory.length) return;
    _historyIdx = newIdx;
    var entry = _songHistory[_historyIdx];
    _catSongList = entry.catList;
    _catSongIdx = entry.catIdx;
    currentSong = entry.song;
    _applyPreferredVersion(currentSong);
    var titleEl = document.getElementById('sgViewerTitle');
    if (titleEl) titleEl.textContent = entry.label || '';
    _syncVersionBtn();
    _updateWhiteBtn(currentSong);
    updateNavButtons();
    resetPdfZoom();
    _saveLastSong(currentSong, entry.label || ''); // 同步更新冷启动恢复点
    _saveHistoryToStorage();
    if (window.SongPlayer) window.SongPlayer.updateSong(currentSong, _catSongList);
    _centerCarousel();
  }

  // ── 左右导航切换诗歌 ─────────────────────────────────────────────────────
  function navigateSong(delta) {
    if (_catSongList.length === 0) {
      if (window.SongPlayer && window.SongPlayer.cancelAutoPlay) window.SongPlayer.cancelAutoPlay();
      return;
    }
    var idx = _catSongIdx + delta;
    if (idx < 0 || idx >= _catSongList.length) {
      if (window.SongPlayer && window.SongPlayer.cancelAutoPlay) window.SongPlayer.cancelAutoPlay();
      return;
    }
    var s = _catSongList[idx];
    _catSongIdx = idx;
    currentSong = s;
    _applyPreferredVersion(s); // 换歌同样沿用全局版本设置；本曲无该版本时回退有内容的版本
    var titleEl = document.getElementById('sgViewerTitle');
    if (titleEl) titleEl.textContent = s.label || '';
    _syncVersionBtn();
    _updateWhiteBtn(s);
    updateNavButtons();
    resetPdfZoom();
    _saveLastSong(s, s.label || '');
    pushHistory(currentSong, s.label || '');
    if (window.SongPlayer) window.SongPlayer.updateSong(s, _catSongList);
    _centerCarousel(); // 程序化切歌：直接重建三槽（同步无动画）
  }

  /**
   * 异步检查本曲可切换的版本（白版/简版）并决定左上角版本按钮显隐：
   * 仅蓝版一个版本时隐藏；白版或简版任一可用即显示。
   * 若当前处白版模式但本曲白版无内容，自动回退到有内容的版本（蓝版，不改写偏好）。
   */
  function _updateWhiteBtn(song) {
    var wBtn = document.getElementById('sgBtnWhite');
    if (!wBtn) return;
    _syncVersionBtn();
    if (!song) { wBtn.style.visibility = 'hidden'; return; }
    var whitePath = song.whitePdf;
    var songPath  = song.path;

    function _isCurrent() { return !!(currentSong && currentSong.path === songPath); }
    function _jpAvailNow() { return !!(window.CXJianpu && _jpAvailable(song)); }
    function _setVisibility(show) {
      var btn = document.getElementById('sgBtnWhite');
      if (!btn || !_isCurrent()) return;
      btn.style.visibility = show ? 'visible' : 'hidden';
      _syncVersionBtn();
    }
    function _onResult(avail, cache) {
      // cache=true 时写入缓存（true/false 均写），离线模式 false 不缓存（下载后需重新检查）
      if (cache) _whiteBtnAvailCache[whitePath] = avail;
      else if (avail) _whiteBtnAvailCache[whitePath] = true;
      if (!avail && _isCurrent() && isWhiteMode) {
        // 偏好白版但本曲白版无内容：回退到有内容的版本显示（偏好保留，下次有白版的歌继续用白版）
        isWhiteMode = false;
        isJianpuMode = false;
        _syncVersionBtn();
        _setVisibility(_jpAvailNow());
        _centerCarousel();
        revealBars();
        return;
      }
      _setVisibility(avail || _jpAvailNow());
    }

    if (!whitePath) {
      // 纯白版曲即使没有简版也显示版本按钮：用于标明当前为「白版」并在面板内说明
      // 蓝版不可用（只有白版 PDF 的曲目不能当作蓝版）
      _setVisibility(_isWhiteOnlySong(song) || _jpAvailNow());
      return;
    }
    // 命中缓存：直接同步决定，无需任何 I/O
    if (whitePath in _whiteBtnAvailCache) {
      _onResult(_whiteBtnAvailCache[whitePath], false);
      return;
    }

    if (window.SongResources && window.SongResources.resolvePdf) {
      // 离线资源管理模式：有可用内容（本地 IDB 或在线兜底 URL）才显示
      // false 不写缓存，确保下载资源后下次切歌能重新检测到
      window.SongResources.resolvePdf(whitePath).then(function (localUrl) {
        if (localUrl) {
          _onResult(true, false);
          _preloadWhitePdf(whitePath, localUrl);
        } else {
          _onResult(false, false);
        }
      });
    } else {
      // 纯网络模式：HEAD 检查可达性，结果（true/false）均缓存，会话内只检查一次
      fetch(whitePath, { method: 'HEAD', cache: 'no-store' })
        .then(function (resp) { _onResult(resp.ok, true); })
        .catch(function () { _onResult(false, true); });
    }
  }

  /**
   * 后台预加载白版 PDF 并离屏预渲染目标页到 _pdfPageCache。
   * 调用时机：_updateWhiteBtn 确认资源可用后，静默执行，不干扰当前渲染。
   */
  function _preloadWhitePdf(whitePdf, localUrl) {
    // 白版已切割为单页 PDF，始终预渲染第1页，pageKey = 路径
    if (_pdfDocCache[whitePdf] && _pdfPageCache[whitePdf]) return; // 已缓存，跳过
    if (_pdfPageCache[whitePdf]) return; // 页缓存已就绪（doc 已被 LRU 淘汰也无妨），跳过
    loadPdfJs().then(function (lib) {
      var resolveP = localUrl
        ? Promise.resolve(localUrl)
        : (window.SongResources && window.SongResources.resolvePdf
            ? window.SongResources.resolvePdf(whitePdf)
            : Promise.resolve(whitePdf));
      resolveP.then(function (src) {
        if (!src) return;
        var ownTask = null; // 自建 loadingTask（仅当复用 LRU doc 时为 null）
        var getDoc;
        // 自建路径不进 LRU（否则白版 doc 挤掉相邻歌 doc 并连带删页缓存，
        // 导致拖拽预填查空——既有缺陷）；渲染完成后用后即焚
        if (_pdfDocCache[whitePdf]) {
          getDoc = Promise.resolve(_pdfDocCache[whitePdf]); // 复用 LRU 中的 doc：归 LRU 管理，不 burn
        } else {
          var loadingTask = lib.getDocument(_pdfDocParams(src));
          ownTask = loadingTask;
          getDoc = loadingTask.promise;
        }
        getDoc.then(function (pdf) {
          if (_pdfPageCache[whitePdf]) return; // 已渲染，跳过
          if (whitePdf === _activePdfPath) return; // 主渲染器正在用此文档，跳过
          var vw = window.innerWidth, dpr = window.devicePixelRatio || 1;
          pdf.getPage(1).then(function (page) { // 白版单页 PDF，始终取第1页
            if (_pdfPageCache[whitePdf]) return;
            if (whitePdf === _activePdfPath) return; // 二次检查
            var vp = page.getViewport({ scale: vw / page.getViewport({ scale: 1 }).width * dpr });
            var canvas = document.createElement('canvas');
            canvas.className = 'sg-pdf-page';
            canvas.width = vp.width; canvas.height = vp.height;
            /* Removed explicit width to use CSS */
            /* Removed explicit height to use CSS */
            var renderTask = page.render({ canvasContext: canvas.getContext('2d'), viewport: vp });
            _activePreloadTasks.push(renderTask);
            renderTask.promise.then(function () {
              var ti = _activePreloadTasks.indexOf(renderTask);
              if (ti !== -1) _activePreloadTasks.splice(ti, 1);
              _pdfPageCache[whitePdf] = { canvas: canvas, vp: vp, dpr: dpr };
              if (ownTask) ownTask.destroy().catch(function () {}); // 用后即焚（自建 task 才销毁）
            }).catch(function () {
              var ti = _activePreloadTasks.indexOf(renderTask);
              if (ti !== -1) _activePreloadTasks.splice(ti, 1);
              if (ownTask) ownTask.destroy().catch(function () {});
            });
          }).catch(function () {
            if (ownTask) ownTask.destroy().catch(function () {});
          });
        }).catch(function () {
          if (ownTask) ownTask.destroy().catch(function () {});
        });
      }).catch(function () {});
    }).catch(function () {});
  }

  function updateNavButtons() {
    var prevBtn = document.getElementById('sgBtnPrev');
    var nextBtn = document.getElementById('sgBtnNext');
    if (prevBtn) prevBtn.disabled = (_catSongList.length === 0 || _catSongIdx <= 0);
    if (nextBtn) nextBtn.disabled = (_catSongList.length === 0 || _catSongIdx >= _catSongList.length - 1);
  }

  // ── PDF 捏合缩放 ──────────────────────────────────────────────────────
  // 三槽模型：缩放必须作用到当前活动槽（center），而非 DOM 中第一个 inner（left）。
  // wrap 参数兼容旧调用（btnWrap 等），实际目标槽位始终取 center。
  // 实现模型：直接改 canvas 的 CSS 宽度（位图不变，布局随宽度原生长大）。
  // 旧"width 缩为 w/zoom + transform scale(zoom)"两相抵消——页面视觉尺寸不变，
  // 只有 margin/居中位移造成"内容下移"的假象，且容器自身 margin 不计入
  // scrollHeight，滚动/焦点补偿全部失效。
  function applyPdfZoom(wrap, zoom, focalX, focalY) {
    var oldZoom = _pdfZoom;
    _pdfZoom = zoom;
    var inner = _slotEl('center');
    if (!inner) return;
    var canvases = inner.querySelectorAll('.sg-pdf-page');
    if (zoom <= 1.01) {
      inner.style.transform = '';
      inner.style.transformOrigin = '';
      inner.style.overflowX = '';
      for (var i = 0; i < canvases.length; i++) canvases[i].style.width = '';
      _syncInnerCenter(inner);
      return;
    }
    // 基准宽度 = 容器宽 + 2px（与 .sg-pdf-page 的 calc(100%+2px) 子像素修正对齐）
    var baseW = (wrap && wrap.clientWidth ? wrap.clientWidth : inner.clientWidth) + 2;
    for (var j = 0; j < canvases.length; j++) {
      canvases[j].style.width = Math.round(baseW * zoom) + 'px';
    }
    // 放大后内容必然溢出：清掉居中补偿即可，不做测量（捏合逐帧调用，避免强制 reflow）
    if (inner.style.paddingTop) inner.style.paddingTop = '';
    inner.style.overflowX = 'auto';
    // 焦点缩放（精确解）：内容布局高 ∝ 宽度 ∝ zoom，缩放围绕内容顶 y=0 线性放大。
    // 手指下的布局点 p=(fy+st) 缩放后仍在手指下：st_new = p×zoom/oldZoom - fy。
    // 逐帧累积闭式解 st = fy×(zoom/pinchStartZoom - 1)，边界由浏览器 clamp 天然兜底。
    if (focalX != null && focalY != null) {
      inner.scrollTop = (focalY + inner.scrollTop) * zoom / oldZoom - focalY;
      inner.scrollLeft = (focalX + inner.scrollLeft) * zoom / oldZoom - focalX;
    }
  }

  function resetPdfZoom() {
    var wrap = document.getElementById('sgCanvasWrap');
    applyPdfZoom(wrap || null, 1.0);
  }

  // ── 三页常驻跟手翻页（carousel drag）────────────────────────────────────
  // 轨道平移模型：三槽已常驻，横向拖动只平移 .sg-carousel-track，
  // 松手按位移/速度决定 commit（切歌）或 rollback（回弹）。
  // 相比旧"新建 inner"模型，无任何新建/清理动画，绝对无白闪。
  var _drag = null;

  function _beginDrag(el, startX, startY, numTouches) {
    var wrap = el;
    // 三槽常驻模型：直接用 track 平移；无拖拽层 inner 需要新建
    if (!_trackEl) _trackEl = document.getElementById('sgCarouselTrack');
    if (!_trackEl) return false;
    // 已有拖拽未收尾（理论不可达，防御性清理）
    if (_drag) { _drag.cancel(true); _drag = null; }

    var startOffset = _trackOffset; // 0=center

    _drag = {
      el: el,
      dir: 0,
      startX: startX,
      startY: startY,
      lastX: startX,
      lastT: Date.now(),
      vx: 0,
      dx: 0,
      committed: false,
      done: false,
      canCommit: function () { return true; },
      // move 阶段：平移轨道（阻尼边界由 _shiftCarousel 处理）
      update: function (dx) {
        if (this.done) return;
        this.dx = dx;
        var dir = dx < 0 ? -1 : 1;
        this.dir = dir;
        _shiftCarousel(dx, false); // 直接设置 transform（无动画，跟手）
      },
      // touchend：提交或回弹
      finish: function () {
        var self = this;
        if (this.done) return;
        this.done = true;
        var wrapW = wrap.clientWidth;
        var w = this.dx;
        var vel = this.vx;
        var goNext = this.dir < 0; // 左移=下一首
        var commit = (goNext ? -w : w) > wrapW * 0.5 || (goNext ? -vel : vel) > 0.5;
        if (commit && !this.canCommit(goNext)) commit = false;
        var delta = goNext ? 1 : -1;
        if (commit) {
          // 提交：动画平移到目标位，动画结束后轮换槽位
          _settleShift(delta, function () {
            self.committed = true;
            _drag = null;
            if (self.onCommit) self.onCommit(delta);
          });
        } else {
          // 回弹
          _settleShift(0, function () {
            _drag = null;
            if (self.onRollback) self.onRollback();
          });
        }
      },
      // 直接放弃（touchcancel）
      cancel: function (skipAnim) {
        var self = this;
        if (this.done) return;
        this.done = true;
        if (skipAnim) {
          _setTrackX(0, false);
          _drag = null;
          if (this.onRollback) this.onRollback();
        } else {
          // 回弹：复用 _settleShift(0) 统一走 _settleTimer，避免裸定时器与新结算冲突
          _settleShift(0, function () { _drag = null; if (self.onRollback) self.onRollback(); });
        }
      }
    };

    return true;
  }

  /** 提交切歌后的 UI 状态更新（幂等）：读取 center 槽已确定的目标索引。
   *  槽位轮换与 _catSongIdx 更新已在 _settleShift 完成，这里只同步 UI 与外部状态。 */
  function _commitCarousel() {
    var newIdx = _slotSongIdx.center;
    if (newIdx < 0 || newIdx >= _catSongList.length) return;
    if (_catSongIdx !== newIdx) _catSongIdx = newIdx;
    var s = _catSongList[newIdx];
    currentSong = s;
    _applyPreferredVersion(s); // 滑动切歌同样沿用全局版本设置（偏好版本无内容时回退）
    var titleEl = document.getElementById('sgViewerTitle');
    if (titleEl) titleEl.textContent = s.label || '';
    _syncVersionBtn();
    _updateWhiteBtn(s);
    updateNavButtons();
    resetPdfZoom();
    _saveLastSong(s, s.label || '');
    pushHistory(currentSong, s.label || '');
    if (window.SongPlayer) window.SongPlayer.updateSong(s, _catSongList);
    if (isJianpuMode) _renderJianpuView(); // 简谱模式下（防御路径）直接重渲染当前曲
  }

  function setupSwipe(el) {
    if (!el) return;
    var sx = 0, sy = 0, dx = 0, trackH = false, decided = false, numTouches = 1, stale = false;
    var pinching = false, pinchStartDist = 0, pinchStartZoom = 1.0;
    // 双指平移 JS 滚动：双指 touchstart 已 preventDefault（原生滚动被禁），
    // 放大状态下查看内容的双指平移由此手动滚动接管
    var panScrolling = false, panLastX = 0, panLastY = 0;

    function touchDist(e) {
      var ax = e.touches[1].clientX - e.touches[0].clientX;
      var ay = e.touches[1].clientY - e.touches[0].clientY;
      return Math.sqrt(ax * ax + ay * ay);
    }

    el.addEventListener('touchstart', function (e) {
      if (isJianpuMode) return; // 简谱视图由 setupJpSwipe 独立处理，PDF 轮播手势完全不接管
      // 冻结层揭层：用户开始触摸即恢复交互（加载中被点击/滑动时不再遮挡）
      if (_freezeLayer) _removeFreezeLayer(true);
      if (_drag) {
        // 单指翻页拖拽进行中又落下第二指（捏合/双指平移）：取消拖拽立即归位，转入双指手势。
        // 若不取消，后续 touchmove 被 stale 拦截且 touchend 直接作废，_drag 悬挂导致 track 卡在偏移位。
        if (e.touches.length >= 2) {
          _drag.cancel(true); _drag = null;
        } else {
          stale = true; return; // 动画/拖拽进行中：忽略新触摸，整段手势作废
        }
      }
      numTouches = e.touches.length;
      pinching = false; panScrolling = false;
      if (numTouches >= 2) {
        // 简谱视图不做双指缩放（无 PDF 画布）：不 preventDefault、不置 pinch 状态，
        // 交还原生滚动；否则 applyPdfZoom 会把 _pdfZoom 抬到 >1，锁死边滑切歌
        if (isJianpuMode) { dx = 0; trackH = false; decided = false; return; }
        // 双指手势从一开始就接管：preventDefault 阻止浏览器启动原生 pan-y 滚动。
        // 关键：原生滚动一旦 latch 建立，后续 preventDefault 无效且页面收到
        // touchcancel，JS 手势整体作废——真机"捏合只下移不放大"的根因。
        if (e.cancelable) e.preventDefault();
        pinchStartDist = touchDist(e);
        pinchStartZoom = _pdfZoom;
        sx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        sy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      } else {
        sx = e.touches[0].clientX; sy = e.touches[0].clientY;
      }
      dx = 0; trackH = false; decided = false;
    }, { passive: false });

    el.addEventListener('touchmove', function (e) {
      if (isJianpuMode) return; // 简谱视图不接管（由 setupJpSwipe 处理）
      if (stale) return;
      if (_drag) {
        // 跟手翻页进行中：更新位移（单指场景）
        if (e.touches.length === 1 && e.cancelable) e.preventDefault();
        if (e.touches.length === 1) {
          var dxc = e.touches[0].clientX;
          var now = Date.now();
          if (now - _drag.lastT > 0) {
            _drag.vx = 0.8 * _drag.vx + 0.2 * ((dxc - _drag.lastX) / (now - _drag.lastT)); // px/ms EMA
            _drag.lastX = dxc;
            _drag.lastT = now;
          }
          _drag.update(dxc - _drag.startX);
        }
        return;
      }
      if (e.touches.length >= 2) {
        if (isJianpuMode) return; // 简谱视图不接管双指（同 touchstart 说明）
        // 未判定阶段抢先 preventDefault：双指 move 第一帧就必须拦下原生滚动
        // （touchstart 单指落下时未阻止，第二指在 move 中补上）。放大态同样拦截：
        // 捏合/双指平移均由 JS 接管，不放行原生滚动避免 latch 后 touchcancel 作废。
        if (!pinching && !decided && e.cancelable) e.preventDefault();
        var ratio = touchDist(e) / (pinchStartDist || 1);
        // 捏合判定与平移判定解耦：间距轻微变化（>6% 且 >8px）即进入捏合。
        // 不能加 !(decided && trackH) 守卫——两指先后落地时，第二次 touchstart 重置的
        // 双指中心与首次 touchmove 的实际中心有漂移（手指交错落点），会先被平移判定
        // 误标 trackH，导致后续捏合被永久拦截（真实设备上捏合几乎总是先后落指）。
        // 阈值不能过严：真机自然捏合起始间距变化仅 10~30px（1.05~1.2 倍），
        // 旧阈值 40%/40px 在判定通过前原生滚动已 latch（CDP 大幅捏合测不出该差异）。
        var distDelta = Math.abs(touchDist(e) - pinchStartDist);
        if (!pinching && Math.abs(ratio - 1) > 0.06 && distDelta > 8) {
          pinching = true; trackH = false; decided = true;
        }
        if (pinching) {
          if (e.cancelable) e.preventDefault();
          var z = Math.min(4, Math.max(1, pinchStartZoom * ratio));
          // 双指中心（相对于 center 槽的坐标）作为缩放焦点
          var pcx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
          var pcy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
          var inner = _slotEl('center');
          var rect = inner ? inner.getBoundingClientRect() : null;
          var fx = rect ? pcx - rect.left : null;
          var fy = rect ? pcy - rect.top : null;
          applyPdfZoom(el, z, fx, fy);
          return;
        }
        // 双指平移（非 pinch）：放大状态下 JS 手动滚动 center 槽查看内容
        //（双指 touchstart 已禁原生滚动）；未放大时仅累计 dx 供历史滑动判定
        var cx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        var cy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        dx = cx - sx;
        if (!decided && _pdfZoom > 1.01 && !pinching) {
          // 放大后双指平移判定：中心位移 >8px 即启动 JS 滚动（与捏合互斥：
          // 捏合优先判定，间距变化超标时走不到这里）
          if (Math.abs(dx) > 8 || Math.abs(cy - sy) > 8) {
            decided = true; trackH = false;
            panScrolling = true;
            panLastX = cx; panLastY = cy;
          }
        }
        if (!decided && _pdfZoom <= 1.01) {
          var adx = Math.abs(dx), ady = Math.abs(cy - sy);
          // 提高双指平移判定阈值（8→16px），降低误判概率
          if (adx > 16 || ady > 16) { decided = true; trackH = adx > ady * 1.2; }
        }
        if (panScrolling && !pinching && e.cancelable) {
          // e.cancelable=false 说明原生滚动已接管，跳过 JS 滚动防双重平移
          var pInner = _slotEl('center');
          if (pInner) {
            pInner.scrollLeft -= cx - panLastX;
            pInner.scrollTop -= cy - panLastY;
          }
          panLastX = cx; panLastY = cy;
        }
      } else {
        var cx = e.touches[0].clientX, cy = e.touches[0].clientY;
        dx = cx - sx;
        // 放大状态下不判定 trackH：不 preventDefault，交还原生滚动（center 槽 overflow-x:auto）
        if (!decided && _pdfZoom <= 1.01) {
          var adx = Math.abs(dx), ady = Math.abs(cy - sy);
          if (adx > 8 || ady > 8) { decided = true; trackH = adx > ady * 1.2; }
        }
        // 已判定为水平滑动且未放大：进入跟手翻页（单指，右滑=上一首）
        if (decided && trackH && numTouches === 1 && _pdfZoom <= 1.01 && !_drag && !isJianpuMode) {
          if (_beginDrag(el, sx, sy, 1)) {
            // 越界方向不允许启动跟手拖拽：列表已到头时手势保持原瞬时翻页行为
            _drag.canCommit = function (goNext) {
              var idx = _catSongIdx + (goNext ? 1 : -1);
              return idx >= 0 && idx < _catSongList.length;
            };
            _drag.onCommit = function () {
              // 三槽：直接轮换（no dragInner）
              _commitCarousel();
            };
            _drag.onRollback = function () {
              // 回弹无需导航：UI 状态未变
            };
            _drag.update(e.touches[0].clientX - sx);
          }
        }
      }
      if ((trackH || _drag) && e.cancelable) e.preventDefault();
    }, { passive: false });

    el.addEventListener('touchcancel', function (e) {
      if (isJianpuMode) return;
      if (stale) { stale = false; return; }
      if (_drag) {
        if (e.touches.length > 0) return; // 多指场景等全部离屏
        _drag.cancel(true); // 立即回弹，防来电/手势中断悬挂拖拽层
        return;
      }
      // 防御：浏览器接管手势时 touchcancel 后可能不再有 touchend，
      // 不重置会导致 pinch/判定状态悬挂，吞掉下次手势
      pinching = false; panScrolling = false; trackH = false; decided = false;
    });

    el.addEventListener('touchend', function (e) {
      if (isJianpuMode) return;
      if (stale) { stale = false; return; }
      if (_drag) {
        if (e.touches.length > 0) return; // 多指场景等全部离屏
        var d = _drag;
        d.finish();
        return;
      }
      if (pinching) { pinching = false; return; }
      panScrolling = false;
      // 还有手指未抬起时不触发，等待全部手指离屏后统一判断
      if (e.touches.length > 0) return;
      if (trackH && Math.abs(dx) >= 60 && _pdfZoom <= 1.01) {
        if (numTouches >= 2) {
          dx < 0 ? navigateHistory(1) : navigateHistory(-1);
        } else {
          dx < 0 ? navigateSong(1) : navigateSong(-1);
        }
      }
      trackH = false; decided = false;
    });

    // ── 触控板双指横滑（桌面端）────────────────────────────────────────────
    // 浏览器的滑动历史导航在 App 内被滚动布局禁用（html overflow:hidden +
    // 各滚动容器 overscroll-behavior:contain），双指横滑产生的 wheel 事件
    // 被页面吞掉后无任何反应。按移动端双指触摸滑动同一语义接入 App 内浏览
    // 历史：向右滚（deltaX>0，自然滚动下手指左滑）=前进，向左滚=回退。
    var wheelAccum = 0, wheelResetTimer = null, wheelLocked = false;
    el.addEventListener('wheel', function (e) {
      if (isJianpuMode) return; // 简谱视图不接管横滑
      if (_pdfZoom > 1.01) return; // 放大态：横向滚轮用于平移查看内容，交还原生滚动
      var adx = Math.abs(e.deltaX || 0), ady = Math.abs(e.deltaY || 0);
      if (adx === 0 || adx <= ady * 1.2) return; // 纵向/纵向为主：交还原生滚动
      if (e.cancelable) e.preventDefault();
      clearTimeout(wheelResetTimer);
      wheelResetTimer = setTimeout(function () { wheelAccum = 0; wheelLocked = false; }, 240);
      if (wheelLocked) return; // 一次连续横滑只触发一次，停顿 240ms 后重新武装
      wheelAccum += e.deltaX;
      if (Math.abs(wheelAccum) >= 60) {
        var step = wheelAccum > 0 ? 1 : -1;
        wheelAccum = 0; wheelLocked = true;
        navigateHistory(step);
      }
    }, { passive: false });

    // 双击重置缩放
    var lastTap = 0;
    el.addEventListener('click', function () {
      var now = Date.now();
      if (now - lastTap < 300 && _pdfZoom > 1.01) applyPdfZoom(el, 1.0);
      lastTap = now;
    });
  }

  // 骨架占位 HTML（A4 空白纸页，视觉比 spinner 更自然）
  var _SKEL_HTML = '<div class="sg-pdf-skeleton"><div class="sg-skel-page"></div></div>';

  // 预加载相邻歌曲 PDF（静默，不影响当前渲染）
  // token 参数：调用时的 _renderToken 快照，任一异步边界检测到 token 变化则放弃，
  // 防止旧预加载链在新渲染启动后继续向 Worker 投递 getDocument/render 造成字体竞争乱码。
  /** 空闲预热相邻歌第 n 页到 _pdfPageCache（key=path:N，_destroyDocCache 前缀清理已覆盖）。
   * 失败/失效即 cb(false) 中止调用链，保证缓存页前缀连续（_prefill 秒填顺序安全）。 */
  function _preheatPage(pdf, path, n, token, cb) {
    if (token !== _renderToken) { cb(false); return; }
    var key = path + ':' + n;
    if (_pdfPageCache[key]) { cb(true); return; } // 幂等：已预热直接继续
    pdf.getPage(n).then(function (page) {
      if (token !== _renderToken || _pdfPageCache[key]) { cb(false); return; }
      var vw = window.innerWidth, dpr = window.devicePixelRatio || 1;
      var vp = page.getViewport({ scale: vw / page.getViewport({ scale: 1 }).width * dpr });
      var canvas = document.createElement('canvas');
      canvas.className = 'sg-pdf-page';
      canvas.width = vp.width; canvas.height = vp.height;
      var rt = page.render({ canvasContext: canvas.getContext('2d'), viewport: vp });
      _activePreloadTasks.push(rt); // 主渲染开始时统一 cancel，防字体竞争
      rt.promise.then(function () {
        var ti = _activePreloadTasks.indexOf(rt);
        if (ti !== -1) _activePreloadTasks.splice(ti, 1);
        if (token !== _renderToken || _pdfPageCache[key]) { cb(false); return; }
        _pdfPageCache[key] = { canvas: canvas, vp: vp, dpr: dpr };
        cb(true);
      }).catch(function () {
        var ti = _activePreloadTasks.indexOf(rt);
        if (ti !== -1) _activePreloadTasks.splice(ti, 1);
        cb(false);
      });
    }).catch(function () { cb(false); });
  }

  /** 空闲分片链式预热 path 第 from..to 页：每页之间 requestIdleCallback 让出主线程，
   * 不与用户交互争帧；重复调用幂等（已预热页直接跳过）。 */
  function _preheatChain(pdf, path, n, total, token) {
    if (n > total) return;
    var ric = window.requestIdleCallback || function (cb) { setTimeout(cb, 120); };
    ric(function () {
      if (token !== _renderToken) return;
      _preheatPage(pdf, path, n, token, function (ok) {
        if (!ok) return; // 失败/失效即停，保证缓存前缀连续
        _preheatChain(pdf, path, n + 1, total, token);
      });
    });
  }

  function _preloadAdjacentPdfs(token) {
    [-1, 1].forEach(function (d) {
      var idx = _catSongIdx + d;
      if (idx < 0 || idx >= _catSongList.length) return;
      var s = _catSongList[idx];
      var p = _songPdfOf(s);
      // 蓝版多页和白版单页 PDF 统一以路径为 key，预渲染第1页
      var pageKey = p;
      // 已有 doc 且已预渲染目标页：若多页预热未完成则续跑预热链（幂等），否则跳过
      if (_pdfDocCache[p] && _pdfPageCache[pageKey]) {
        if (_pdfDocCache[p].numPages > 1) {
          var _phLast = Math.min(_MAX_PREHEAT_PAGES, _pdfDocCache[p].numPages);
          if (!_pdfPageCache[p + ':' + _phLast]) _preheatChain(_pdfDocCache[p], p, 2, _phLast, token);
        }
        return;
      }
      var resolveP = (window.SongResources && window.SongResources.resolvePdf)
        ? window.SongResources.resolvePdf(p)
        : Promise.resolve(null);
      resolveP.then(function (localUrl) {
        // token 守卫：主渲染已切换则放弃，不再向 Worker 投递任何任务
        if (token !== _renderToken) return;
        var src = localUrl || p;
        if (!src) return;
        loadPdfJs().then(function (lib) {
          // token 守卫
          if (token !== _renderToken) return;
          if (_pdfDocCache[p] && _pdfPageCache[pageKey]) return;
          if (p === _activePdfPath) return; // 主渲染器正在用此路径，跳过
          // doc 就绪后的第 1 页离屏渲染（含多页预热链启动），与拖拽兜底共用
          var renderFirst = function (pdf) {
            if (!pdf) return;
            // token 守卫
            if (token !== _renderToken) return;
            if (_pdfPageCache[pageKey]) {
              // 第1页已预热（缓存残留）：仅需补齐多页预热
              if (pdf.numPages > 1) {
                var _pl = Math.min(_MAX_PREHEAT_PAGES, pdf.numPages);
                if (!_pdfPageCache[p + ':' + _pl]) _preheatChain(pdf, p, 2, _pl, token);
              }
              return;
            }
            if (p === _activePdfPath) return;
            // 离屏预渲染目标页（第1页）
            var vw = window.innerWidth, dpr = window.devicePixelRatio || 1;
            pdf.getPage(1).then(function (page) {
              // token 守卫
              if (token !== _renderToken) return;
              if (_pdfPageCache[pageKey]) return;
              if (p === _activePdfPath) return;
              var vp = page.getViewport({ scale: vw / page.getViewport({ scale: 1 }).width * dpr });
              var canvas = document.createElement('canvas');
              canvas.className = 'sg-pdf-page';
              canvas.width = vp.width; canvas.height = vp.height;
              /* Removed explicit width to use CSS */
              /* Removed explicit height to use CSS */
              var renderTask2 = page.render({ canvasContext: canvas.getContext('2d'), viewport: vp });
              _activePreloadTasks.push(renderTask2);
              renderTask2.promise.then(function () {
                var ti = _activePreloadTasks.indexOf(renderTask2);
                if (ti !== -1) _activePreloadTasks.splice(ti, 1);
                // token 守卫：写入缓存前再确认一次
                if (token !== _renderToken) return;
                _pdfPageCache[pageKey] = { canvas: canvas, vp: vp, dpr: dpr };
                // 第1页就绪后空闲分片预热后续页（上限 _MAX_PREHEAT_PAGES），拖拽预览免白帧
                if (pdf.numPages > 1) {
                  _preheatChain(pdf, p, 2, Math.min(_MAX_PREHEAT_PAGES, pdf.numPages), token);
                }
                // 第1页已就绪，安排空闲自愈：若相邻歌仍有未预渲染页，空闲时继续补（幂等）
                _schedulePrefetchRetry(token);
              }).catch(function () {
                var ti = _activePreloadTasks.indexOf(renderTask2);
                if (ti !== -1) _activePreloadTasks.splice(ti, 1);
              });
            });
          };
          // 去重：已有在飞加载（拖拽兜底 _ensurePdfDoc 或先前自身发起）→ 挂等待，绝不重复 getDocument
          if (_prefetchInFlight[p]) {
            (_prefetchWaiters[p] = _prefetchWaiters[p] || []).push(function (pdf) {
              if (pdf) renderFirst(pdf);
            });
            return;
          }
          var getDoc;
          if (_pdfDocCache[p]) {
            getDoc = Promise.resolve(_pdfDocCache[p]);
          } else {
            var preLoadTask = lib.getDocument(_pdfDocParams(src));
            _activePreloadLoadingTasks.push(preLoadTask);
            _prefetchInFlight[p] = preLoadTask; // 登记去重表，与 _ensurePdfDoc 协同
            getDoc = preLoadTask.promise.then(function (pdf) {
              // 从追踪列表移除
              var ti = _activePreloadLoadingTasks.indexOf(preLoadTask);
              if (ti !== -1) _activePreloadLoadingTasks.splice(ti, 1);
              delete _prefetchInFlight[p]; // 清理在飞表
              var ws = _prefetchWaiters[p]; delete _prefetchWaiters[p];
              // token 或路径失效：立即销毁，不入缓存（防止僵尸文档积累）
              if (token !== _renderToken || p === _activePdfPath) {
                pdf.destroy().catch(function () {});
                if (ws) ws.forEach(function (w) { try { w(null); } catch (e) {} });
                return null;
              }
              _setDocCache(p, pdf);
              if (ws) ws.forEach(function (w) { try { w(pdf); } catch (e) {} });
              return pdf;
            }, function (err) {
              // loadingTask 被 destroy() 或 Worker terminated 时触发
              // 必须用 onReject（不是 .catch）来保证比后续 .catch 更早处理
              var ti = _activePreloadLoadingTasks.indexOf(preLoadTask);
              if (ti !== -1) _activePreloadLoadingTasks.splice(ti, 1);
              delete _prefetchInFlight[p];
              var ws = _prefetchWaiters[p]; delete _prefetchWaiters[p];
              if (ws) ws.forEach(function (w) { try { w(null); } catch (e) {} });
              return null; // 吞掉错误，返回 null 让后续 getDoc.then 跳过
            }).catch(function () {
              // 二次兜底：确保 Worker terminated 等内部 rejection 不泄漏
              return null;
            });
          }
          getDoc.then(function (pdf) {
            renderFirst(pdf);
          }).catch(function () {});
        });
      }).catch(function () {});
    });
  }

  /**
   * 空闲自愈：当前页渲染完后，若相邻歌（上/下一首）仍未被完整预渲染
   * （含多页歌的后续页），则在主线程空闲时反复补跑 _preloadAdjacentPdfs（幂等）
   * 直到全量就绪或切换歌。用 _prefetchRetryScheduled 锁保证同一 token 下不堆积空闲回调。
   */
  function _schedulePrefetchRetry(token) {
    if (_prefetchRetryScheduled) return; // 已有安排，避免重复回调堆积
    _prefetchRetryScheduled = true;
    var ric = window.requestIdleCallback || function (cb) { setTimeout(cb, 300); };
    ric(function () {
      _prefetchRetryScheduled = false; // 复位：允许下次调度
      if (token !== _renderToken) return; // 已切歌/重渲染，放弃
      // 仅当相邻歌尚未全量预热完成时才继续补跑，否则收工
      var needsRetry = false;
      [-1, 1].forEach(function (d) {
        var idx = _catSongIdx + d;
        if (idx < 0 || idx >= _catSongList.length) return;
        var s = _catSongList[idx];
        var p = _songPdfOf(s);
        if (!_pdfPageCache[p]) { needsRetry = true; return; } // 首页未就绪
        var doc = _pdfDocCache[p];
        if (doc && doc.numPages > 1) {
          var last = Math.min(_MAX_PREHEAT_PAGES, doc.numPages);
          if (!_pdfPageCache[p + ':' + last]) needsRetry = true; // 尾页未就绪，继续补
        }
      });
      if (needsRetry) _preloadAdjacentPdfs(token);
    });
  }

  /**
   * 保证指定路径的 PDF doc 可用，供拖拽兜底与相邻歌预加载共用。
   * - 命中缓存 → 同步回调
   * - 已在飞（_prefetchInFlight / _activePreloadLoadingTasks 领取处有 task）→ 挂 _prefetchWaiters 等待，绝不重复 getDocument
   * - 都没有 → 自建 loadingTask 立即加载，完成后入 _pdfDocCache 并通知 waiters
   * 失败（含被 destroy）：从在飞表移除并按失败通知，等待者可自行决定重试或放弃。
   */
  function _ensurePdfDoc(p, cb) {
    if (_pdfDocCache[p]) { cb(_pdfDocCache[p]); return; }
    if (_prefetchInFlight[p]) {
      (_prefetchWaiters[p] = _prefetchWaiters[p] || []).push(cb);
      return;
    }
    var resolveP = (window.SongResources && window.SongResources.resolvePdf)
      ? window.SongResources.resolvePdf(p)
      : Promise.resolve(null);
    resolveP.then(function (localUrl) {
      var src = localUrl || p;
      if (!src) { cb(null); return; }
      loadPdfJs().then(function (lib) {
        if (_pdfDocCache[p]) { cb(_pdfDocCache[p]); return; } // 竞态兜底：等待期间主渲染已完成
        var task = lib.getDocument(_pdfDocParams(src));
        _prefetchInFlight[p] = task;
        task.promise.then(function (pdf) {
          delete _prefetchInFlight[p];
          _setDocCache(p, pdf);
          var ws = _prefetchWaiters[p]; delete _prefetchWaiters[p];
          cb(pdf);
          if (ws) ws.forEach(function (w) { try { w(pdf); } catch (e) {} });
        }, function () {
          delete _prefetchInFlight[p];
          var ws = _prefetchWaiters[p]; delete _prefetchWaiters[p];
          cb(null);
          if (ws) ws.forEach(function (w) { try { w(null); } catch (e) {} });
        });
      }).catch(function () { cb(null); });
    }).catch(function () { cb(null); });
  }

  /**
   * 执行 pdf.js page.render()。
   * 始终 resolve：true = 渲染成功，false = 渲染失败（调用方不应追加空白 canvas）。
   * 不再重试：飞行 loadingTask 已在 _cancelActivePreloadTasks 中 destroy，竞争已消除。
   */
  function _renderPageTask(page, canvas, vp, token) {
    return page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise
      .then(function () { return true; })
      .catch(function (e) {
        if (token !== _renderToken) return false; // token 已变，静默放弃
        var isCancelled = e && (
          e.name === 'RenderingCancelledException' ||
          (e.message && e.message.toLowerCase().indexOf('cancel') !== -1)
        );
        if (!isCancelled) console.error('[PDF renderPage]', e);
        return false;
      });
  }

  /**
   * 向 _pdfDocCache 写入文档，维护 LRU 顺序；超出 _MAX_DOC_CACHE 时 destroy 最旧的。
   * 防止多文档共享 PDF.js Worker 时字体缓存相互覆盖导致乱码。
   */
  function _setDocCache(path, pdf) {
    var idx = _docCacheOrder.indexOf(path);
    if (idx !== -1) _docCacheOrder.splice(idx, 1);
    _docCacheOrder.push(path);
    _pdfDocCache[path] = pdf;
    // 超出上限：优先 evict 工作集（当前+前后相邻歌）之外的最旧条目，
    // 保证相邻歌 doc 不被无关文档挤掉（拖拽预填依赖）；
    // 全部属于工作集时（槽位恰为 3）退回最旧
    while (_docCacheOrder.length > _MAX_DOC_CACHE) {
      var ws = {};
      ws[_activePdfPath] = 1;
      var _wsKey = function (s) { return _songPdfOf(s); };
      var _wsPrev = _catSongList[_catSongIdx - 1];
      var _wsCur = _catSongList[_catSongIdx];
      var _wsNext = _catSongList[_catSongIdx + 1];
      if (_wsPrev) ws[_wsKey(_wsPrev)] = 1;
      if (_wsCur) ws[_wsKey(_wsCur)] = 1;
      if (_wsNext) ws[_wsKey(_wsNext)] = 1;
      var evictIdx = -1;
      for (var _ei = 0; _ei < _docCacheOrder.length; _ei++) {
        if (!ws[_docCacheOrder[_ei]]) { evictIdx = _ei; break; }
      }
      if (evictIdx === -1) evictIdx = 0;
      var oldest = _docCacheOrder[evictIdx];
      if (oldest === _activePdfPath) break; // 正在渲染，不可 evict
      _docCacheOrder.splice(evictIdx, 1);
      _destroyDocCache(oldest, true); // skipOrderUpdate=true，已手动 splice
    }
  }

  /**
   * 销毁并移除指定路径的 PDF 文档缓存（含关联页缓存）。
   * @param {boolean} [skipOrderUpdate] 内部用，跳过 LRU 顺序更新
   */
  function _destroyDocCache(path, skipOrderUpdate) {
    var doc = _pdfDocCache[path];
    if (doc) {
      // 入队延迟销毁：由 renderPdf 开头的 _flushPendingDestroys() 统一执行。
      // 确保 Worker 先收到 Terminate 消息、再收到新文档的 Open 消息（Issue #16777）。
      _pendingDestroyDocs.push(doc);
      delete _pdfDocCache[path];
    }
    // 清理关联页缓存
    var prefix = path + ':';
    Object.keys(_pdfPageCache).forEach(function (k) {
      if (k === path || k.indexOf(prefix) === 0) delete _pdfPageCache[k];
    });
    if (!skipOrderUpdate) {
      var i = _docCacheOrder.indexOf(path);
      if (i !== -1) _docCacheOrder.splice(i, 1);
    }
  }

  /** 取消所有正在进行的预加载 render 任务（主渲染开始前调用，防字体竞争乱码）。 */
  function _cancelActivePreloadTasks() {
    var tasks = _activePreloadTasks.splice(0);
    tasks.forEach(function (t) { try { t.cancel(); } catch (e) {} });
    // 同时取消飞行中的预加载 loading tasks（防遗弃文档在 Worker 中持续解析字体）
    var loadingTasks = _activePreloadLoadingTasks.splice(0);
    loadingTasks.forEach(function (t) {
      // destroy() 会向 Worker 发 Terminate，若 Worker 正在 setup 文档则抛
      // 'Worker was terminated'。必须 .catch() 吞掉，否则 rejection 泄漏到控制台。
      t.destroy().catch(function () {}).catch(function () {});
    });
  }

  /**
   * 执行积累的延迟 destroy（在 renderPdf 开头、getDocument 之前调用）。
   * 原理：JS 单线程保证此函数中的 destroy() 先于后续 getDocument() 向 Worker 发送消息，
   * Worker 消息队列先处理 Terminate、再处理 Open，避免 Issue #16777 的竞争挂起。
   */
  function _flushPendingDestroys() {
    var docs = _pendingDestroyDocs.splice(0);
    docs.forEach(function (doc) { try { doc.destroy(); } catch (e) {} });
  }

  var _pdfJsLoadPromise = null; // 单例 Promise，防止并发调用重复插入 script 标签

  function loadPdfJs() {
    // 已加载完成：直接同步返回，消除不必要的异步窗口
    if (pdfjsLib) return Promise.resolve(pdfjsLib);
    // 加载中：复用同一个 Promise，防止并发调用各自插入 script
    if (_pdfJsLoadPromise) return _pdfJsLoadPromise;
    var base = new URL('./vendor/pdfjs/', document.baseURI).href;
    _pdfJsLoadPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = base + 'pdf.min.js';
      s.onload = function () {
        pdfjsLib = window['pdfjs-dist/build/pdf'];
        if (!pdfjsLib) {
          _pdfJsLoadPromise = null;
          reject(new Error('pdfjsLib not found on window'));
          return;
        }
        pdfjsLib.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.js';
        resolve(pdfjsLib);
      };
      s.onerror = function () {
        _pdfJsLoadPromise = null;
        reject(new Error('PDF.js 脚本加载失败'));
      };
      document.head.appendChild(s);
    });
    return _pdfJsLoadPromise;
  }

  /** 构造 getDocument 参数，统一加上 useSystemFonts:false 消除字体警告，
   *  cMapUrl 指向本地 bcmap 文件以正确渲染 CID 字体（中文 PDF 必须）。 */
  function _pdfDocParams(src) {
    var cMapUrl = new URL('./vendor/pdfjs/cmaps/', document.baseURI).href;
    return { url: src, useSystemFonts: false, cMapUrl: cMapUrl, cMapPacked: true };
  }

  // ── 内容不足一屏时的垂直居中（块级布局 + padding-top 补偿）──────────────
  // 旧方案用 .sg-pdf-inner 的 ::before/::after margin:auto 居中，Safari 等内核在
  // 滚动容器内容溢出时可能把 auto margin 分配成负值，把多页内容总高压低，滚到
  // 尽头最后一页底部仍差一截（iOS 主屏 PWA 反馈）。改为块级排列后，滚动范围等于
  // 真实内容高度，居中只在“内容不满一屏”时用 padding-top 补，溢出时归零。
  function _syncInnerCenter(inner) {
    if (!inner || inner.nodeType !== 1) return;
    _ensureTailSpacer(inner); // 渲染路径（innerHTML 重置/appendChild canvas）会把 spacer 挤离末尾
    var gap = _tailGap(inner); // 底部占位元素高度
    // 内容溢出（scrollHeight 不会被 clamp 到 clientHeight）时无需居中，直接清补偿；
    // 这样渐进渲染多页时每页只读一次 scrollHeight，避免逐页遍历子元素强制 reflow。
    if (inner.scrollHeight - gap > inner.clientHeight + 1) {
      if (inner.style.paddingTop) inner.style.paddingTop = '';
      _ensureTailReach(inner);
      return;
    }
    // 内容不足一屏：累计子元素高度，按整屏高度居中（不扣底部腾位）。
    // 居中只由内容高决定，所以底部条显/隐不会带动短歌上下位移（spacer 是留白不是内容，不计入）。
    var kids = inner.children;
    var h = 0;
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i];
      if (k.classList && k.classList.contains('sg-tail-spacer')) continue; // 留白不计入内容高
      var r = k.getBoundingClientRect();
      if (r.height > 0) h += r.height;
    }
    var extra = inner.clientHeight - h;
    inner.style.paddingTop = extra > 2 ? Math.round(extra / 2) + 'px' : '';
    _ensureTailReach(inner);
  }

// cachedPage1: _pdfPageCache 条目（{canvas,vp,dpr}），已被 doRender 提前 append
  // waitForFill: true 时等累积高度 >= 屏幕再触发 _onFirstCanvas（防底部白边）
  // onPage1Done: 第1页渲染完成后的回调（用于触发预加载，比固定 setTimeout 更精确）
  // startPage: 起始页码（默认1）。drag 复用层已带 K 页预填时传 K+1，从断点续渲
  // slot: 可选槽位名（carousel 模式）。逐页渲染前校验该槽代数未变，防旧歌飞链污染已轮换槽。
  function renderAllPages(pdf, wrap, token, cachedPage1, waitForFill, onPage1Done, startPage, onDone, slot) {
    var firstN = startPage || 1;
    var vw = wrap ? wrap.clientWidth : window.innerWidth;
    var dpr = window.devicePixelRatio || 1;
    // 已累积的 CSS 像素高度（cachedPage1 已 append，从其高度起算）
    var accCssH = cachedPage1 ? (cachedPage1.canvas.height / (cachedPage1.dpr || dpr)) : 0;
    // 槽位局部守卫：渲染启动时记下代数，逐页追加前校验（slot 未传则退化为仅 token 守卫）
    var gen = slot ? _slotRenderGen[slot] : 0;
    function slotStale() {
      return slot ? gen !== _slotRenderGen[slot] : false;
    }
    if (firstN > 1 && wrap) {
      // drag 复用：已有预填页高度计入累积（供 waitForFill 判定）
      var _exPages = wrap.querySelectorAll('.sg-pdf-page');
      for (var _ep = 0; _ep < _exPages.length; _ep++) accCssH += _exPages[_ep].height / dpr;
    }
    function _tryFireReady(isLast) {
      if (!wrap || !wrap._onFirstCanvas) return;
      // waitForFill：等积累高度填满屏幕；否则（目录/淡入路径）立即触发
      if (!waitForFill || accCssH >= window.innerHeight || isLast) {
        var cb = wrap._onFirstCanvas; wrap._onFirstCanvas = null; cb();
      }
    }
    // 每页就绪通知：驱动冻结层揭层时机（钩子由 _renderToSlot 设置在槽 inner 上）
    function _notifyProgress(n) {
      if (!wrap || !wrap._onPageRendered) return;
      try { wrap._onPageRendered(n, pdf.numPages, accCssH); } catch (e) {}
    }
    var chain = Promise.resolve();
    for (var i = firstN; i <= pdf.numPages; i++) {
      (function (n) {
        chain = chain.then(function () {
          if (token !== _renderToken) return; // 已取代，停止渲染后续页
          if (slotStale()) return; // 该槽已被重新分配：停止渲染，不追加任何页
          return pdf.getPage(n).then(function (page) {
            if (token !== _renderToken) return;
            if (slotStale()) return;
            var baseScale = vw / page.getViewport({ scale: 1 }).width;
            var vp = page.getViewport({ scale: baseScale * dpr });
            var canvas = document.createElement('canvas');
            canvas.className = 'sg-pdf-page';
            canvas.width = vp.width;
            canvas.height = vp.height;
            /* Removed explicit width to use CSS */
            /* Removed explicit height to use CSS */
            if (n === 1 && cachedPage1) {
              // 第1页已用预渲染 canvas 占位，渲染完后无感替换（精确尺寸）
              return _renderPageTask(page, canvas, vp, token).then(function (ok) {
                if (!ok || token !== _renderToken) {
                  // 替换失败，保留缓存 canvas（内容仍正确），仍需触发就绪回调
                  _tryFireReady(n === pdf.numPages);
                  // 即使替换失败，page1 事件已完成（缓存 canvas 仍可见），通知预加载可以开始
                  if (onPage1Done) onPage1Done();
                  // 缓存 canvas 内容正确，仍视为该页已就绪（参与冻结层揭层判定）
                  if (token === _renderToken) _notifyProgress(n);
                  return;
                }
                if (wrap && cachedPage1.canvas.parentNode === wrap) {
                  wrap.replaceChild(canvas, cachedPage1.canvas);
                  _syncInnerCenter(wrap);
                }
                // page1 重渲染完；accCssH 已含 page1 高度，检查是否已可触发
                _tryFireReady(n === pdf.numPages);
                // 第1页渲染完毕，通知预加载开始（字体已被 Worker 加载，不再竞争）
                if (onPage1Done) onPage1Done();
                _notifyProgress(n);
              });
            }
            // 渲染完成后再插入 DOM，彻底杜绝空白 canvas 被用户看到
            return _renderPageTask(page, canvas, vp, token).then(function (ok) {
              if (!ok || token !== _renderToken) {
                // 渲染失败，跳过此页，但最后一页仍需触发就绪（避免动画卡死）
                if (n === pdf.numPages) _tryFireReady(true);
                // page1 失败也要触发，防止预加载永远不启动
                if (n === 1 && onPage1Done) onPage1Done();
                if (n === 1) _revealApp(); // page1 渲染失败也需隐藏 splash，避免只依赖 5 秒兜底
                return;
              }
              if (wrap) { wrap.appendChild(canvas); _syncInnerCenter(wrap); }
              accCssH += vp.height / dpr;
              if (n === 1) {
                _revealApp();
                // 第1页渲染完毕，通知预加载开始
                if (onPage1Done) onPage1Done();
              }
              _tryFireReady(n === pdf.numPages);
              _notifyProgress(n);
            });
          });
        });
      })(i);
    }
    // chain 不再需要全局 catch 来打 log（_renderPageTask 内部已处理）
    chain.catch(function (e) { if (token === _renderToken) console.error('[PDF render chain]', e); })
      .then(function () {
        // 全部页落盘后按最终内容高度重算居中（渐进 append 期间可能已判定溢出）
        _syncInnerCenter(wrap);
        if (onDone) onDone();
      }); // 全部页渲染完成（或中止）后的回调
  }

  // ══════════════════════════════════════════════════════════════════════
  //  三页常驻轮播（carousel）：左/中/右 三个 .sg-pdf-inner 常驻 DOM，
  //  横向拖动只平移 .sg-carousel-track，每页各自独立纵向滚动。
  //  目标：消除拖动启动瞬间的"旁边页面才正式渲染"白闪 —— 三槽全部常驻
  //  预渲染，手势只做 translateX，松开后瞬时把远离视口的槽位轮换为新歌。
  // ══════════════════════════════════════════════════════════════════════

  /** 读取指定槽位对应的 inner 元素（无则 null） */
  function _slotEl(slot) {
    if (!_trackEl) _trackEl = document.getElementById('sgCarouselTrack');
    return _trackEl ? _trackEl.querySelector('.sg-pdf-inner[data-slot="' + slot + '"]') : null;
  }

/** 槽位渲染到指定 inner。复用 renderAllPages 引擎，目标固定为槽 inner。
   *  守卫：整组轮播共享 token（_renderToken）之外，每槽自增代数 _slotRenderGen[slot]。
   *  渲染开始时记 gen = ++_slotRenderGen[slot]；异步回调若 gen 已变（该槽被重新分配）则放弃，
   *  且不再触碰该槽 DOM（防旧歌飞链污染已轮换的槽）。 */
  function _renderToSlot(inner, pdfPath, slot, token, resume) {
    // resume=true 且槽内已有真实页（快速连滑自愈场景）：保留已有 canvas 从断点续渲，
    // 不清空也不换骨架 —— 避免把已渲染的真实内容推倒重建造成闪屏。
    // 否则（全量重建/空槽）先放骨架，渲染完成后再替换。
    var resumeFrom = resume ? inner.querySelectorAll('.sg-pdf-page').length : 0;
    if (resumeFrom === 0) {
      inner.innerHTML = _SKEL_HTML; // 先放骨架，渲染完成后再替换
      _syncInnerCenter(inner);
    }
    var gen = ++_slotRenderGen[slot]; // 本槽渲染代数：任何重新渲染都会自增
    // 异步守卫：token 变化（新轮播开始）或该槽已被重新分配（代数变化）或槽路径已变则放弃
    function stale() {
      return token !== _renderToken || gen !== _slotRenderGen[slot] || _slotSongPath[slot] !== pdfPath;
    }
    // 冻结层揭层时机：由目标歌的逐页渲染进展驱动（renderAllPages 每页就绪回调）。
    // 条件 = 全部页渲染完成，或已渲染内容高度覆盖 2.5 屏（长歌不必等满，避免旧页停太久）。
    // 旧逻辑在第 1 页就揭层，此时第 2 页起尚未 append：下方大片空白，且后续页逐张长高时
    // margin:auto 居中会带动整页上下位移，观感很陡。仅 center 槽拥有冻结层。
    inner._onPageRendered = (slot === 'center') ? function (n, total, accCssH) {
      if (stale()) return;
      _freezeTouch();
      var vh = window.innerHeight || 1;
      if (n >= total || accCssH >= vh * 2.5) _removeFreezeLayer();
    } : null;
    // 复用 _ensurePdfDoc 获取 doc（不重复 getDocument，与预加载/拖拽共享在飞去重）
    _ensurePdfDoc(pdfPath, function (pdf) {
      if (!pdf) {
        if (stale()) return; // 放弃且不动 DOM：新渲染已接管该槽
        // 偏好白版但白版 PDF 加载失败（无内容/损坏）：标记该曲白版不可用并回退蓝版（不改写偏好）。
        // 按槽位对应歌曲判定，左右相邻槽同样生效（保证滑到该曲时已是有内容的版本）。
        var slotIdx = _slotSongIdx[slot];
        var slotSong = (slotIdx >= 0 && slotIdx < _catSongList.length) ? _catSongList[slotIdx] : null;
        if (pdfPath && slotSong && slotSong.whitePdf === pdfPath && slotSong.path && slotSong.path !== pdfPath) {
          _whiteBtnAvailCache[pdfPath] = false;
          if (slot === 'center' && currentSong && currentSong.path === slotSong.path) {
            if (isWhiteMode) { isWhiteMode = false; isJianpuMode = false; }
            _syncVersionBtn();
            _updateWhiteBtn(currentSong);
          }
          _slotSongPath[slot] = slotSong.path;
          _renderToSlot(inner, slotSong.path, slot, token);
          return;
        }
        // 坑B修复：文档获取失败（资源损坏/加载异常）不能只靠超时兜底揭层——
        // 立即揭层并在槽内显示错误提示；stale 时放弃（新渲染已接管该槽，由新渲染负责）
        if (!stale()) {
          if (slot === 'center') _removeFreezeLayer(true);
          _showSlotLoadError(inner);
          if (slot === 'center') _revealApp(); // 文档加载失败也立即揭掉启动闪屏，避免白屏等 5s 兜底
          _slotRenderDone[slot] = 0;
        }
        return;
      }
      if (stale()) { return; } // 放弃且不动 DOM：新渲染已接管该槽
      // 续渲路径：doc 就绪后 inner 已有部分真实页（快速连滑自愈）→ 从已有页数+1 续渲缺失页。
      // 复用 renderAllPages 的 startPage 断点续渲能力，保留已渲染 canvas。
      var existing = resume ? inner.querySelectorAll('.sg-pdf-page').length : 0;
      if (existing > 0) {
        // 防御：续渲模式通常无骨架残留（resumeFrom>0 未放骨架），若有则清掉避免与 canvas 共存
        var _skEl = inner.querySelector('.sg-pdf-skeleton');
        if (_skEl && _skEl.parentNode) _skEl.parentNode.removeChild(_skEl);
        renderAllPages(pdf, inner, token, null, false, function () {
          // 续渲无第1页事件，仅兜底触发相邻预加载/空闲自愈（幂等）
          if (!stale()) {
            _preloadAdjacentPdfs(token);
            _schedulePrefetchRetry(token);
          }
        }, existing + 1, function () {
          // 续渲完成：DOM 实测完整度标记。
          // 滚动恢复：_settleShift 第6步的同步恢复可能因内容不足被钳制为 0，
          // 续渲 append 抬高内容后需再次恢复（与全量路径 onDone 语义一致）。
          if (!stale()) {
            var _ok = inner.querySelectorAll('.sg-pdf-page').length >= pdf.numPages;
            _slotRenderDone[slot] = _ok ? gen : 0;
            if (_songScrollTop[pdfPath] != null) {
              inner.scrollTop = _songScrollTop[pdfPath];
            }
            // 渲染链结束兜底揭层：有页渲染失败时不会有可达成的进展条件
            if (slot === 'center') _removeFreezeLayer();
          }
        }, slot);
        return;
      }
      inner.innerHTML = ''; // 清除骨架，准备渲染真实内容
      var cached = _pdfPageCache[pdfPath] || null;
      var estH = cached ? (cached.canvas.height / (cached.dpr || 1)) * pdf.numPages : 0;
      var needFill = cached && estH >= window.innerHeight; // 等积累高度填屏再触发
      // 复用 renderAllPages：非动画路径（waitForFill=false 立即触发；true 时等填充）
      // 第 1 页从缓存贴入后立即渲染后续页
      if (cached) {
        inner.appendChild(cached.canvas);
        _syncInnerCenter(inner);
        _revealApp();
        // 页缓存命中：内容已可见。冻结层不在此刻揭除——其余页可能还没渲染，
        // 统一等 inner._onPageRendered 的进展判定（全部完成/覆盖 2.5 屏）再揭。
      }
      renderAllPages(pdf, inner, token, cached, needFill, function () {
        // 第1页就绪：触发相邻预加载 + 空闲自愈（复用现有调度）
        // （冻结层揭层已交给 inner._onPageRendered 进展判定，此处不再立即揭层）
        if (!stale()) {
          _preloadAdjacentPdfs(token);
          _schedulePrefetchRetry(token);
        }
      }, 1, function () {
        // 全部页渲染完成（或中止）后：恢复该槽滚动位置。
        // 关键：此前 _centerCarousel 在渲染启动时同步设置 scrollTop，会被 renderAllPages
        // 异步 append canvas 覆盖（canvas 渐进填充导致 scrollTop 回落），故必须等渲染链结束后恢复。
        // 渲染被取代（stale）时不触碰 DOM：新渲染已接管该槽，滚动恢复由新渲染的 onDone 负责。
        if (!stale()) {
          // DOM 实测完整度：以实际 append 的页数达标为准（doc 加载失败/页缺失时不误标完整）
          var _ok = inner.querySelectorAll('.sg-pdf-page').length >= pdf.numPages;
          _slotRenderDone[slot] = _ok ? gen : 0;
          if (_songScrollTop[pdfPath] != null) {
            inner.scrollTop = _songScrollTop[pdfPath];
          }
          // 渲染链结束兜底揭层：个别页渲染失败时进展判定可能永远不满足
          if (slot === 'center') _removeFreezeLayer();
        } else {
          // 渲染被取代（stale）时不触碰 DOM：新渲染已接管该槽，滚动恢复由新渲染的 onDone 负责。
        }
      }, slot);
    });
  }

  // ── 简谱视图渲染（CXJianpu，静态打包数据；三槽轮播同 PDF）──────────────
  var _jpSlots = { left: null, center: null, right: null }; // {handle,url}
  var _jpSlotIdx = { left: -1, center: -1, right: -1 };
  var _jpCommitting = false;   // 滑动提交中：阻止 _centerCarousel 重建（走槽位轮换）
  var _jpDrag = null;          // 简谱拖拽状态
  var _jpScrollTop = {};       // url → 上次阅读滚动位置（同 PDF 的 _songScrollTop，切回时恢复）

  function _jpSlotEl(name) {
    return document.querySelector('#sgJianpuWrap .jp-slot[data-slot="' + name + '"]');
  }
  function _jpTrackEl() { return document.getElementById('sgJpTrack'); }
  /** 简版容器内部结构：进度轨 + 三槽轨道（离开简版时被清空，重入需重建） */
  function _jpWrapInnerHtml() {
    return '<div class="jp-progress" id="sgJpProgress" aria-hidden="true"><i id="sgJpProgressBar"></i></div>' +
      '<div class="jp-track" id="sgJpTrack">' +
        '<div class="jp-slot" data-slot="left" inert></div>' +
        '<div class="jp-slot" data-slot="center"></div>' +
        '<div class="jp-slot" data-slot="right" inert></div>' +
      '</div>';
  }
  function _ensureJpTrack() {
    var wrap = document.getElementById('sgJianpuWrap'); if (!wrap) return;
    if (document.getElementById('sgJpTrack')) return;
    wrap.innerHTML = _jpWrapInnerHtml();
  }

  /** 简版加载骨架：3 行谱面占位（标题条 + 数字条 + 歌词条），避免白屏 */
  function _jpSkeletonHtml() {
    function sys(w1, w2, wl) {
      return '<div class="jp-skel-sys">' +
        '<div class="jp-skel-line" style="width:' + w1 + '%"></div>' +
        '<div class="jp-skel-line" style="width:' + w2 + '%"></div>' +
        '<div class="jp-skel-lyric" style="width:' + wl + '%"></div>' +
      '</div>';
    }
    return '<div class="jp-skel" aria-hidden="true">' +
      '<div class="jp-skel-title"></div><div class="jp-skel-meta"></div>' +
      sys(94, 98, 62) + sys(96, 92, 54) + sys(90, 95, 68) +
    '</div>';
  }

  // ── 简版阅读辅助：进度轨 / 回顶 ─────────────────────────────────────────
  /** 按 center 槽滚动位置更新右侧进度轨与回顶按钮 */
  function _jpSyncReadingAids(slot) {
    var topBtn = document.getElementById('sgJpTopBtn');
    if (topBtn) topBtn.classList.toggle('show', !!(isJianpuMode && slot && slot.scrollTop > 420));
    if (!isJianpuMode || !slot) return;
    var max = slot.scrollHeight - slot.clientHeight;
    var bar = document.getElementById('sgJpProgressBar');
    if (bar) {
      var pct = max > 0 ? (slot.scrollTop / max) * 100 : 0;
      bar.style.height = Math.min(100, Math.max(0, pct)) + '%';
    }
    var prog = document.getElementById('sgJpProgress');
    if (prog) prog.style.display = max > 0 ? '' : 'none'; // 一屏以内的短曲不显示进度轨
  }
  /** 每个槽首次渲染前绑定滚动监听（槽元素轮换不换元素，监听不丢）；槽→中心时再刷新阅读辅助 */
  function _jpBindSlotScroll(slot) {
    if (!slot || slot._jpScrollBound) return;
    slot._jpScrollBound = true;
    slot.addEventListener('scroll', function () {
      if (slot.getAttribute('data-slot') === 'center') _jpSyncReadingAids(slot);
    }, { passive: true });
  }
  /** 渲染后绑定页头「和弦档位胶囊」→ 打开「简谱显示」面板（和弦 / 字号 / 行距） */
  function _bindJpScoreExtras(h) {
    if (!h || !h.el) return;
    var chip = h.el.querySelector('.jp-chord-note');
    if (chip) {
      chip.addEventListener('click', function (e) {
        e.stopPropagation();
        _openJianpuSettingsSheet();
      });
    }
  }
  function _jpBaseX() { var w = document.getElementById('sgJianpuWrap'); return -(w ? w.clientWidth : 1); }
  function _jpDestroySlot(name) {
    var holder = _jpSlots[name];
    if (holder && holder.handle) {
      var slot = _jpSlotEl(name);
      if (slot && holder.url) _jpScrollTop[holder.url] = slot.scrollTop;
      try { holder.handle.destroy(); } catch (e) {}
    }
    _jpSlots[name] = null;
  }
  function _jpSetTrackX(px, animate) {
    var track = _jpTrackEl(); if (!track) return;
    track.style.transition = animate ? '' : 'none';
    track.style.transform = 'translateX(' + px + 'px)';
    if (!animate) { void track.offsetWidth; track.style.transition = ''; }
  }

  /** 渲染单个简谱槽位（数据未就绪时先占位加载，异步补齐；槽位轮换后按元素当前身份落位） */
  function _jpRenderSlot(name, song) {
    var slot = _jpSlotEl(name); if (!slot || !song) return null;
    _jpBindSlotScroll(slot);
    _jpDestroySlot(name);
    slot.innerHTML = '';
    if (!(window.CXJianpu && _jpAvailable(song))) return null;
    var url = _jpUrlOf(song);
    var holder = _jpSlots[name] = { handle: null, url: url };
    function sync() {
      if (_jpSlots.center === holder) _jpSyncReadingAids(slot);
    }
    function topInset() {
      var bar = document.getElementById('sgViewerBar');
      return bar && bar.classList.contains('visible') ? bar.offsetHeight : 0;
    }
    function mount(data) {
      // 轮换后槽名会改变；即使同曲在等待期间重新挂载，也只有最新的句柄能写入。
      if (!isJianpuMode || _jpSlots[slot.getAttribute('data-slot')] !== holder) return null;
      slot.innerHTML = '';
      if (data) {
        try {
          holder.handle = window.CXJianpu.render(slot, data, {
            chordMode: _chordMode, chordSource: _chordSrc, capoShape: _jpCapoOverrideOfUrl(url),
            onLayout: sync, getTopInset: topInset
          });
        } catch (e) { holder.handle = null; }
      }
      if (holder.handle) {
        _bindJpScoreExtras(holder.handle);
        slot.scrollTop = _jpScrollTop[url] || 0;
      } else {
        slot.innerHTML = '<div class="jp-load-error" role="status"><p>简谱暂时无法显示</p>' +
          '<button type="button" class="jp-retry">重新加载</button><button type="button">查看原谱</button></div>';
        slot.querySelector('.jp-load-error').addEventListener('click', function (e) {
          e.stopPropagation();
          if (_jpSlots.center !== holder || e.target.tagName !== 'BUTTON') return;
          if (!e.target.classList.contains('jp-retry')) { _fallbackFromJianpu(); return; }
          var key = _jpParseKey(url);
          delete _jpDataCache[url];
          if (key) delete _jpBookData[key.letter];
          // 同书的左右邻曲也可能同时失败；重建三槽，共享一次新的整书请求。
          _renderJianpuView();
        });
      }
      sync();
      return holder.handle;
    }
    var data = url ? _jpLookup(url) : null;
    if (data !== undefined) return mount(data);
    slot.innerHTML = _jpSkeletonHtml();
    _fetchJpData(url).then(mount, function () { mount(null); });
    return null;
  }

  /** 按 _catSongIdx 同步左/中/右三槽（已有同曲句柄则复用，避免重复渲染） */
  function _syncJpSlots() {
    var idx = _catSongIdx;
    if (idx < 0 || !_catSongList[idx] || _catSongList[idx].path !== currentSong.path) {
      _jpRenderSlot('center', currentSong);
      return;
    }
    var names = ['left', 'center', 'right'];
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      var off = name === 'left' ? -1 : (name === 'right' ? 1 : 0);
      var want = idx + off;
      if (want < 0 || want >= _catSongList.length) {
        _jpSlotIdx[name] = want;
        if (_jpSlots[name]) { _jpDestroySlot(name); var el = _jpSlotEl(name); if (el) el.innerHTML = ''; }
        continue;
      }
      var song = _catSongList[want];
      if (_jpSlots[name] && _jpSlots[name].url === _jpUrlOf(song)) { _jpSlotIdx[name] = want; continue; }
      _jpRenderSlot(name, song);
      _jpSlotIdx[name] = want;
    }
  }

  /** 离开简谱视图回到 PDF：先恢复轨道（作为背景），再整层淡出，结束后隐藏/清空。 */
  function _teardownJianpuDom() {
    _jpRenderToken++;
    _jpCommitting = false; _jpDrag = null;
    _jpSyncReadingAids(null);
    _jpDestroySlot('left'); _jpDestroySlot('center'); _jpDestroySlot('right');
    _jpSlots = { left: null, center: null, right: null };
    if (_trackEl) _trackEl.style.display = '';
    var jpWrap = document.getElementById('sgJianpuWrap');
    if (!jpWrap || jpWrap.style.display === 'none') return;
    jpWrap.classList.add('sg-jp-hidden');
    if (_jpLeaveTimer) clearTimeout(_jpLeaveTimer);
    _jpLeaveTimer = setTimeout(function () {
      _jpLeaveTimer = null;
      jpWrap.style.display = 'none';
      jpWrap.innerHTML = '';
    }, 200);
  }

  /** 拖动开始时补齐左右槽（数据已预热则立即可见） */
  function _ensureJpSideSlots() {
    if (!_catSongList.length) return;
    var idx = _catSongIdx;
    if (idx - 1 >= 0 && !_jpSlots.left) _jpRenderSlot('left', _catSongList[idx - 1]);
    if (idx + 1 < _catSongList.length && !_jpSlots.right) _jpRenderSlot('right', _catSongList[idx + 1]);
  }

  /** 简谱三槽轮播提交（与 PDF `_settleShift` 完全同构）：
   *  先动画平移到目标槽（下一首 -2W / 上一首 0），结束后旋转槽位 DOM 并瞬时归中，
   *  再更新歌曲状态（标题/历史/播放器）；句柄随槽元素移动，只重渲染新露出的一侧。 */
  function _jpCommit(delta) {
    var idx = _catSongIdx + delta;
    var base = _jpBaseX();
    if (idx < 0 || idx >= _catSongList.length) { _jpSetTrackX(base, true); return; }
    var w = document.getElementById('sgJianpuWrap');
    w = w ? w.clientWidth : 0;
    if (!w) { _jpSetTrackX(base, true); return; }
    _jpCommitting = true;
    var at = _jpRenderToken;
    _jpSetTrackX(delta > 0 ? base - w : base + w, true); // 与 PDF 一致：动画落到目标槽
    setTimeout(function () {
      if (!isJianpuMode || at !== _jpRenderToken) return; // 动画期间离开简版：放弃提交
      _jpRotateSlots(delta, idx);
      _jpSetTrackX(_jpBaseX(), false); // 旋转后瞬时归中（同一帧，无闪跳）
      navigateSong(delta); // 更新状态；_centerCarousel 见 _jpCommitting 直接跳过
      _jpSyncReadingAids(_jpSlotEl('center'));
      _jpCommitting = false;
      _scheduleJpPrefetch();
    }, 260); // 与 PDF _settleShift 一致：240ms 过渡 + 20ms 余量
  }

  /** 旋转槽位 DOM 与句柄映射：
   *  delta>0：[L,C,R] → [C,R,L]（原右槽滑入居中）；delta<0：[L,C,R] → [R,L,C]（原左槽滑入居中） */
  function _jpRotateSlots(delta, newIdx) {
    var track = _jpTrackEl(); if (!track) return;
    var l = _jpSlotEl('left'), c = _jpSlotEl('center'), r = _jpSlotEl('right');
    if (!l || !c || !r) return;
    if (delta > 0) {
      var oldL = _jpSlots.left, oldC = _jpSlots.center, oldR = _jpSlots.right;
      var prevCenter = _jpSlotIdx.center, prevRight = _jpSlotIdx.right;
      if (oldL && oldL.handle) _jpScrollTop[oldL.url] = l.scrollTop; // 回收前记下阅读位置
      track.appendChild(l); // 新顺序 [C, R, L]
      c.setAttribute('data-slot', 'left');
      r.setAttribute('data-slot', 'center');
      l.setAttribute('data-slot', 'right');
      _jpSlots = { left: oldC, center: oldR, right: null };
      _jpSlotIdx = { left: prevCenter, center: prevRight, right: newIdx + 1 };
      if (oldL && oldL.handle) { try { oldL.handle.destroy(); } catch (e) {} }
      l.innerHTML = '';
      if (newIdx + 1 < _catSongList.length) _jpRenderSlot('right', _catSongList[newIdx + 1]);
    } else {
      var ol = _jpSlots.left, oc = _jpSlots.center, orr = _jpSlots.right;
      var prevL = _jpSlotIdx.left, prevC2 = _jpSlotIdx.center;
      if (orr && orr.handle) _jpScrollTop[orr.url] = r.scrollTop; // 回收前记下阅读位置
      track.insertBefore(r, track.firstChild); // 新顺序 [R, L, C]
      r.setAttribute('data-slot', 'left');
      l.setAttribute('data-slot', 'center');
      c.setAttribute('data-slot', 'right');
      _jpSlots = { left: null, center: ol, right: oc };
      _jpSlotIdx = { left: newIdx - 1, center: prevL, right: prevC2 };
      if (orr && orr.handle) { try { orr.handle.destroy(); } catch (e) {} }
      r.innerHTML = '';
      if (newIdx - 1 >= 0) _jpRenderSlot('left', _catSongList[newIdx - 1]);
    }
    c.setAttribute('inert', '');
    _jpSlotEl('center').removeAttribute('inert');
  }

  /** 简版视图横向滑动切歌：拖动时左右两槽可见（同 PDF），松手吸附或回弹。
   *  手势状态机：未判定 → 横向接管 / 纵向放行（交给原生滚动）；拖动 → 提交 / 回弹。 */
  function setupJpSwipe(el) {
    if (!el) return;
    var sx = 0, sy = 0, tracking = false, decided = false;
    function rollback() {
      tracking = false; decided = false;
      if (_jpDrag) { _jpDrag = null; _jpSetTrackX(_jpBaseX(), true); }
    }
    el.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) { rollback(); return; }
      if (_jpCommitting || _jpDrag) { tracking = false; return; }
      if (e.target.closest && e.target.closest('button, select')) { tracking = false; return; }
      sx = e.touches[0].clientX; sy = e.touches[0].clientY;
      decided = false; tracking = true;
    }, { passive: true });
    el.addEventListener('touchmove', function (e) {
      if (!tracking) return;
      if (e.touches.length !== 1) { rollback(); return; }
      var cx = e.touches[0].clientX, cy = e.touches[0].clientY;
      var dx = cx - sx, dy = cy - sy;
      if (!decided) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return; // 未超过点击抖动阈值
        if (Math.abs(dx) <= Math.abs(dy) * 1.2) {
          tracking = false; return; // 纵向主导：放行原生滚动，本次手势不再接管
        }
        decided = true;
        _ensureJpSideSlots();
        _jpDrag = { startX: sx, base: _jpBaseX(), dx: 0, lastX: cx, lastT: Date.now(), vx: 0 };
      }
      if (e.cancelable) e.preventDefault();
      if (_jpDrag) {
        var now = Date.now();
        if (now - _jpDrag.lastT > 0) {
          _jpDrag.vx = 0.8 * _jpDrag.vx + 0.2 * ((cx - _jpDrag.lastX) / (now - _jpDrag.lastT));
          _jpDrag.lastX = cx; _jpDrag.lastT = now;
        }
        _jpDrag.dx = dx;
        // 边界阻尼 0.35（同 PDF _shiftCarousel）：列表首尾方向拖不动、只做轻微回弹提示
        var eff = dx;
        if (dx < 0 && _catSongIdx >= _catSongList.length - 1) eff = dx * 0.35;
        if (dx > 0 && _catSongIdx <= 0) eff = dx * 0.35;
        _jpSetTrackX(_jpDrag.base + eff, false);
      }
    }, { passive: false });
    el.addEventListener('touchend', function (e) {
      if (!tracking) return;
      tracking = false;
      var ct = e.changedTouches && e.changedTouches[0];
      if (!decided || !_jpDrag) { rollback(); return; }
      if (ct) { // 用最终触点位置（部分浏览器最后一次 move 坐标有滞后）
        var fdx = ct.clientX - sx;
        var fnow = Date.now();
        if (fnow - _jpDrag.lastT > 0) {
          _jpDrag.vx = 0.8 * _jpDrag.vx + 0.2 * ((ct.clientX - _jpDrag.lastX) / (fnow - _jpDrag.lastT));
        }
        _jpDrag.dx = fdx;
      }
      var w = el.clientWidth || 1;
      var goNext = _jpDrag.dx < 0; // 左移=下一首（同 PDF）
      var targetIdx = _catSongIdx + (goNext ? 1 : -1);
      var targetOk = targetIdx >= 0 && targetIdx < _catSongList.length &&
        window.CXJianpu && _jpAvailable(_catSongList[targetIdx]);
      // 提交判定同 PDF：位移超过半屏或同方向速度 > 0.5px/ms
      var directedDist = goNext ? -_jpDrag.dx : _jpDrag.dx;
      var directedVel = goNext ? -_jpDrag.vx : _jpDrag.vx;
      var commit = targetOk && (directedDist > w * 0.5 || directedVel > 0.5);
      var delta = goNext ? 1 : -1;
      _jpDrag = null; decided = false;
      if (commit) { _jpCommit(delta); return; }
      _jpSetTrackX(_jpBaseX(), true);
    });
    el.addEventListener('touchcancel', rollback);
  }

  /** 当前曲无简谱时回退 PDF；加载失败保留重试和查看原谱两个入口。 */
  function _renderJianpuView() {
    var wrap = document.getElementById('sgJianpuWrap');
    if (!wrap || !currentSong) return;
    _removeFreezeLayer(true);
    _renderToken++;   // 共用 PDF 的竞态令牌：切回 PDF 后挂起回调自动过期
    _jpRenderToken++;
    var entering = wrap.style.display === 'none'; // 从 PDF/其他视图切入：整层淡入
    if (_jpLeaveTimer) { clearTimeout(_jpLeaveTimer); _jpLeaveTimer = null; } // 快速切回：取消进行中的淡出隐藏
    _jpCommitting = false; _jpDrag = null;
    _jpDestroySlot('left'); _jpDestroySlot('center'); _jpDestroySlot('right');
    _jpSlots = { left: null, center: null, right: null };
    if (_trackEl) _trackEl.style.display = 'none';
    wrap.style.display = 'block';
    wrap.classList.remove('sg-jp-hidden'); // 快速切回时旧淡出可能尚未结束
    _ensureJpTrack();
    _jpSetTrackX(_jpBaseX(), false); // 复位轨道（防止上次未完成的偏移残留）
    if (entering) wrap.classList.add('sg-jp-hidden'); // 起始透明，挂载后下一帧淡入
    _syncBarsClearance(); // 底部留白对齐当前条高（工具栏/播放条）
    if (!(window.CXJianpu && _jpAvailable(currentSong))) { _fallbackFromJianpu(); return; }
    _updateWhiteBtn(currentSong); // 简版视图下版本按钮仍显示（可切换回蓝版/白版）
    _syncJpSlots();
    _revealApp(); // 简谱首帧就绪即揭掉启动经文闪屏（不等 5s 兜底）
    _scheduleJpPrefetch(); // 预热当前/相邻曲，下一首切换无需等加载
    _jpSyncReadingAids(_jpSlotEl('center'));
    if (entering) {
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { wrap.classList.remove('sg-jp-hidden'); });
      });
    }
  }

  /** 以 currentSong 为中心重建三槽（目录点选 / 历史 / 冷启动恢复 / 白版切换）。
   *  同一 token 渲染三槽，避免连续 renderPdf 自增 token 互相取消。 */
  function _centerCarousel() {
    if (isJianpuMode) { if (_jpCommitting) return; _renderJianpuView(); return; } // 简谱视图分派（滑动提交中不重建）
    _teardownJianpuDom(); // 回 PDF：销毁简谱句柄/隐藏容器/恢复轨道
    _scheduleJpPrefetch(); // 预热当前/相邻曲简谱数据，稍后切简版无需等待网络
    var wrap = document.getElementById('sgCanvasWrap');
    if (!wrap || !_trackEl) return;
    // 清理遗留的 settle 结算定时器与拖拽层：新导航立即生效，防旧结算覆盖（I6）
    if (_settleTimer) { clearTimeout(_settleTimer); _settleTimer = null; }
    if (_drag) { _drag.done = true; _drag = null; }
    // 重置轨道位置与各槽状态（slot 歌曲以 _catSongIdx 为锚：left=idx-1 center=idx right=idx+1）
    _setTrackX(0, false);
    _activeSlot = 'center';
    var curIdx = _catSongIdx;
    _slotSongIdx = { left: curIdx - 1, center: curIdx, right: curIdx + 1 };
    _slotSongPath = { left: null, center: null, right: null };
    // 渲染三槽（单一 token，一次推进）
    var token = ++_renderToken;
    _cancelActivePreloadTasks();
    _flushPendingDestroys();
    _schedulePrefetchRetry(token);
    var curPath = _songPdfOf(currentSong);
    _activePdfPath = curPath;
    // 双缓冲切换：新歌未双命中（页缓存+文档缓存）时冻结旧页快照，
    // 避免骨架屏白窗；已双命中则瞬时替换无需冻结。
    var needFreeze = !(curPath && _pdfPageCache[curPath] && _pdfDocCache[curPath]);
    var frozen = needFreeze ? _createFreezeLayer() : false;
    _slotSongPath.center = curPath;
    _renderToSlot(_slotEl('center'), curPath, 'center', token);
    if (curIdx - 1 >= 0) {
      var lp = _songPdfOf(_catSongList[curIdx - 1]);
      _slotSongPath.left = lp;
      _renderToSlot(_slotEl('left'), lp, 'left', token);
    } else {
      var lEl = _slotEl('left'); if (lEl) { lEl.innerHTML = _SKEL_HTML; _syncInnerCenter(lEl); }
    }
    if (curIdx + 1 < _catSongList.length) {
      var rp = _songPdfOf(_catSongList[curIdx + 1]);
      _slotSongPath.right = rp;
      _renderToSlot(_slotEl('right'), rp, 'right', token);
    } else {
      var rEl = _slotEl('right'); if (rEl) { rEl.innerHTML = _SKEL_HTML; _syncInnerCenter(rEl); }
    }
    // 恢复当前歌滚动位置（center 槽）——渲染完成后由 _renderToSlot 的 onDone 回调恢复
    // （此处不再同步设置：渲染链会异步 append canvas 覆盖 scrollTop，旧逻辑恢复失效）
  }

/** 轨道归位：x 为相对 center 槽的位移（px）。
   *  三槽 DOM 顺序 left/center/right 各占满一屏宽 W，center 天然位于 [W,2W]，
   *  视口显示 [0,W]，故实际 transform = translateX(x - W)：
   *  x=0 显示 center，x=-W 显示 right（下一首），x=+W 显示 left（上一首）。 */
  function _setTrackX(x, animate) {
    if (!_trackEl) return;
    var w = _trackEl.parentElement ? _trackEl.parentElement.clientWidth : window.innerWidth;
    _trackEl.style.transition = animate ? 'transform 240ms cubic-bezier(.25,.46,.45,.94)' : 'none';
    _trackEl.style.transform = 'translateX(' + (x - w) + 'px)';
    _trackOffset = x;
  }

  /** 取歌曲当前生效 PDF 路径（PDF 模式下按全局版本偏好：偏好白版且本曲有内容时取 whitePdf，否则蓝版 path） */
  function _songPdfOf(s) {
    if (!s) return null;
    if (_versionPref === 'white' && s.whitePdf && _whiteBtnAvailCache[s.whitePdf] !== false) return s.whitePdf;
    return s.path;
  }

  /** 左右平移（手势跟手 / 程序化）：x 为相对中心（center 槽）的绝对位移，负=左移显示右槽 */
  function _shiftCarousel(x, animate) {
    if (!_trackEl) return;
    // 边界阻尼：到达列表首尾后位移衰减（越界回弹交给手势层）
    var canGoLeft = _catSongIdx > 0, canGoRight = _catSongIdx < _catSongList.length - 1;
    var off = x;
    // 左移（x<0）时视口将露出右槽（下一首）：需 canGoRight；右移（x>0）露左槽（上一首）：需 canGoLeft
    if (!canGoRight && off < 0) off = off * 0.35;
    if (!canGoLeft && off > 0) off = off * 0.35;
    _setTrackX(off, animate);
  }

  /** 同步搬运槽内容：把 from 槽的 canvas 全部移动到 to 槽（DOM 移动，无闪烁）。
   *  同时迁移槽位状态（_slotSongIdx/_slotSongPath），并把歌曲滚动位置记入 path 级记忆。
   *  返回 from 槽内容是否完整：以 DOM 实测为准（已有 canvas 页数 >= 该 PDF 总页数才算完整），
   *  不依赖 done/gen 标记——连滑时标记与 DOM 状态易脱钩（渲染中标记未迁移），实测免疫一切标记竞态。
   *  另：作废 from 槽进行中渲染（gen++），防其继续向原槽 append 污染已轮换的槽；
   *  完整度标记随 DOM 迁移到 to 槽（内容在哪标记在哪）。 */
  function _moveSlotContent(from, to) {
    var fEl = _slotEl(from), tEl = _slotEl(to);
    if (!fEl || !tEl) return true; // 槽缺失视为完整（无操作）
    var fromPath = _slotSongPath[from];
    // DOM 实测完整度：当前 canvas 页数达到 doc 总页数（doc 未知时只要有页即视为完整可搬运）
    var doc = fromPath ? _pdfDocCache[fromPath] : null;
    var curPages = fEl.querySelectorAll('.sg-pdf-page').length;
    var complete = doc ? (curPages >= doc.numPages) : (curPages > 0);
    _slotRenderGen[from]++; // 作废 from 槽进行中渲染：内容已搬走，其继续 append 会污染原槽
    _slotRenderDone[from] = 0;
    // 记录 from 槽当前滚动位置（轮换前最后状态），写入 path 级记忆（无条件覆盖：每次切走保存最新位置）
    if (fromPath) _songScrollTop[fromPath] = fEl.scrollTop;
    tEl.innerHTML = '';
    var pages = fEl.querySelectorAll('.sg-pdf-page');
    for (var i = 0; i < pages.length; i++) tEl.appendChild(pages[i]);
    fEl.innerHTML = '';
    _syncInnerCenter(tEl);
    _syncInnerCenter(fEl);
    // 同步状态（滚动位置随槽迁移）
    _slotSongIdx[to] = _slotSongIdx[from];
    _slotSongPath[to] = _slotSongPath[from];
    _slotSongIdx[from] = -1;
    _slotSongPath[from] = null;
    // 完整度标记随 DOM 迁移：to 槽现在拥有这些页，标记对齐当前 gen（内容完整）或复位（不完整，等待自愈）
    _slotRenderDone[to] = complete ? _slotRenderGen[to] : 0;
    return complete;
  }

  /** 松手/程序化结算：按提交方向切换歌曲。
   *  commitDir: 1=下一首（track 左移，旧 R 槽进入视口） -1=上一首（track 右移，旧 L 槽进入视口）
   *  0=回弹（不切歌）。
   *  提交后同步搬运 canvas 到 center（瞬时无闪），远端槽重渲染新相邻歌。
   *  注意：_catSongIdx 在搬运完成后立即更新（重渲染前），保证远端重渲染的预加载锚定新歌；
   *  _commitCarousel 在 onDone 回调中执行 UI 状态更新（从 _slotSongIdx.center 读取目标，幂等）。 */
  function _settleShift(commitDir, onDone) {
    if (!_trackEl) { if (onDone) onDone(); return; }
    var w = _trackEl.parentElement ? _trackEl.parentElement.clientWidth : window.innerWidth;
    if (!w) { if (onDone) onDone(); return; }
    if (_settleTimer) { clearTimeout(_settleTimer); _settleTimer = null; } // 防御：上一次结算未收尾（理论上 _centerCarousel 已清）
    if (commitDir === 0) {
      // 回弹：轨道归位，槽位与内容均不变
      _setTrackX(0, true);
      _settleTimer = setTimeout(function () {
        _settleTimer = null;
        _setTrackX(0, false); if (onDone) onDone();
      }, 260);
      return;
    }
    // 1) 动画平移到目标位置（视口此刻显示 旧R（下一首）/旧L（上一首））
    _setTrackX(commitDir > 0 ? -w : w, true);
    _settleTimer = setTimeout(function () {
      _settleTimer = null;
      // 2) 同步内容搬运（纯 DOM 移动，全程无白闪）：
      //    顺序必须从视口外→内：先搬旧 center 到远端，再把进入视口的槽搬到 center
      if (commitDir > 0) {
        // 下一首：C(旧) → L，R(旧) → C
        _moveSlotContent('center', 'left');
        var cComplete = _moveSlotContent('right', 'center');
        if (!cComplete) {
          // 快速连滑竞态：right 渲染未完成即被搬入中心（内容为空/部分），立即重渲染中心自愈。
          // resume=true：center 已有部分真实页时保留续渲缺失页，避免推倒重建闪屏
          _renderCarouselAsync('center', _slotSongPath.center, true);
        }
      } else {
        // 上一首：C(旧) → R，L(旧) → C
        _moveSlotContent('center', 'right');
        var cComplete2 = _moveSlotContent('left', 'center');
        if (!cComplete2) {
          // 快速连滑竞态：left 渲染未完成即被搬入中心，立即重渲染中心自愈。
          // resume=true：center 已有部分真实页时保留续渲缺失页，避免推倒重建闪屏
          _renderCarouselAsync('center', _slotSongPath.center, true);
        }
      }
      // 3) 视口归中，立即显示新歌（无闪烁）
      _setTrackX(0, false);
      // 4) 更新 _catSongIdx 与活动槽（重渲染前完成，预加载/守卫锚定新歌）
      _activeSlot = 'center';
      var newC = _catSongIdx + commitDir;
      _catSongIdx = newC;
      _slotSongIdx.center = newC;
      // 5) 远端槽（远离视口方向）重渲染新相邻歌；中心/近端槽已由 _moveSlotContent 正确映射
      if (commitDir > 0) {
        // 下一首：L=旧C（已搬运），C=新C（已搬运），R 需重渲染 newC+1
        var ri = newC + 1;
        if (ri < _catSongList.length) {
          var rp = _songPdfOf(_catSongList[ri]);
          _slotSongIdx.right = ri; _slotSongPath.right = rp;
          _renderCarouselAsync('right', rp);
        } else {
          _slotSongIdx.right = -1; _slotSongPath.right = null;
          var _rEl = _slotEl('right'); if (_rEl) { _rEl.innerHTML = _SKEL_HTML; _syncInnerCenter(_rEl); }
        }
      } else {
        // 上一首：R=旧C(newC+1)（已搬运），C=newC（已搬运），L 需重渲染 newC-1
        var li2 = newC - 1;
        if (li2 >= 0) {
          var lp2 = _songPdfOf(_catSongList[li2]);
          _slotSongIdx.left = li2; _slotSongPath.left = lp2;
          _renderCarouselAsync('left', lp2);
        } else {
          _slotSongIdx.left = -1; _slotSongPath.left = null;
          var _lEl = _slotEl('left'); if (_lEl) { _lEl.innerHTML = _SKEL_HTML; _syncInnerCenter(_lEl); }
        }
      }
      // 6) 恢复各槽纵向滚动位置（center 恢复用户上次滚动位置，近端槽也恢复）
      _restoreSlotScroll('center');
      if (commitDir > 0) _restoreSlotScroll('left');
      else _restoreSlotScroll('right');
      // 7) 终极防线：结算末尾 DOM 实测 center 是否仍无内容（0 页但有歌）——覆盖所有未被预见的竞态，
      //    只要 center 空了就立即重渲染自愈，保证用户永远看到页面而不是白屏
      var _cElFinal = _slotEl('center');
      if (_cElFinal && _slotSongPath.center && _cElFinal.querySelectorAll('.sg-pdf-page').length === 0) {
        // center 已彻底清空（0 页）：resume 无意义（无已有页可续），全量重建自愈
        _renderCarouselAsync('center', _slotSongPath.center, false);
      }
      if (onDone) onDone();
    }, 260);
  }

  /** 远端槽重渲染：复用当前 _renderToken（与 center 渲染同代），避免自增 token 取消 center 尚未完成的渲染。
   *  resume=true 时保留槽内已有真实页续渲缺失页（自愈场景，防推倒重建闪屏）。 */
  function _renderCarouselAsync(slot, pdfPath, resume) {
    var el = _slotEl(slot);
    if (!el) return;
    _slotSongPath[slot] = pdfPath;
    _renderToSlot(el, pdfPath, slot, _renderToken, resume);
  }

  /** 恢复指定槽位的纵向滚动位置（该槽被切换到新歌后调用）。 */
  function _restoreSlotScroll(slot) {
    var path = _slotSongPath[slot];
    var el = _slotEl(slot);
    if (path && el && _songScrollTop[path] != null) el.scrollTop = _songScrollTop[path];
    else if (el) el.scrollTop = 0;
  }

  // ── 搜索视图（内嵌于 tocOverlay）─────────────────────────────────────
  var _searchResultsEl = null, _searchInputEl = null;
  var SEARCH_HISTORY_KEY = 'sg_search_history';
  var SEARCH_HISTORY_MAX = 20;

  // ── 简繁归一化（搜索忽略简繁体）────────────────────────────────────────
  // 繁→简单字映射表：取自 OpenCC TSCharacters.txt，仅含歌词/标题实际用到的字。
  // 搜索时把用户输入与歌词标题都归一化为简体后再匹配，即可简繁互搜。
  var _TS_MAP = {
    '么':'幺',
    '像':'象',
    '於':'于',
    '坏':'坯',
    '俱':'具',
    '彷':'仿',
    '拚':'拼',
    '詩':'诗',
    '臺':'台',
    '灣':'湾',
    '書':'书',
    '網':'网',
    '記':'记',
    '節':'节',
    '調':'调',
    '謹':'谨',
    '華':'华',
    '誡':'诫',
    '為':'为',
    '領':'领',
    '進':'进',
    '從':'从',
    '來':'来',
    '麥':'麦',
    '樹':'树',
    '無':'无',
    '欖':'榄',
    '頭':'头',
    '鐵':'铁',
    '內':'内',
    '銅':'铜',
    '喫':'吃',
    '飽':'饱',
    '頌':'颂',
    '讚':'赞',
    '將':'将',
    '賜':'赐',
    '給':'给',
    '時':'时',
    '間':'间',
    '訓':'训',
    '練':'练',
    '畢':'毕',
    '業':'业',
    '會':'会',
    '捨':'舍',
    '榮':'荣',
    '離':'离',
    '開':'开',
    '聖':'圣',
    '獨':'独',
    '壇':'坛',
    '繩':'绳',
    '愛':'爱',
    '牽':'牵',
    '緊':'紧',
    '奪':'夺',
    '虛':'虚',
    '偽':'伪',
    '隨':'随',
    '盡':'尽',
    '燒':'烧',
    '棄':'弃',
    '擴':'扩',
    '體':'体',
    '發':'发',
    '見':'见',
    '證':'证',
    '達':'达',
    '極':'极',
    '轉':'转',
    '裏':'里',
    '滌':'涤',
    '靈':'灵',
    '話':'话',
    '養':'养',
    '淨':'净',
    '復':'复',
    '與':'与',
    '聯':'联',
    '結':'结',
    '併':'并',
    '啟':'启',
    '識':'识',
    '願':'愿',
    '實':'实',
    '滿':'满',
    '氣':'气',
    '團':'团',
    '動':'动',
    '歸':'归',
    '兩':'两',
    '雛':'雏',
    '們':'们',
    '萬':'万',
    '經':'经',
    '綸':'纶',
    '奧':'奥',
    '祕':'秘',
    '誰':'谁',
    '闊':'阔',
    '長':'长',
    '眾':'众',
    '歡':'欢',
    '稱':'称',
    '創':'创',
    '悅':'悦',
    '揀':'拣',
    '選':'选',
    '邊':'边',
    '銀':'银',
    '難':'难',
    '絕':'绝',
    '顯':'显',
    '戰':'战',
    '塵':'尘',
    '憐':'怜',
    '顧':'顾',
    '嘗':'尝',
    '淪':'沦',
    '齊':'齐',
    '終':'终',
    '興':'兴',
    '響':'响',
    '應':'应',
    '揚':'扬',
    '聲':'声',
    '騰':'腾',
    '寶':'宝',
    '穌':'稣',
    '脫':'脱',
    '虜':'虏',
    '藉':'借',
    '聽':'听',
    '傾':'倾',
    '豐':'丰',
    '銘':'铭',
    '測':'测',
    '羨':'羡',
    '臉':'脸',
    '戀':'恋',
    '觀':'观',
    '別':'别',
    '騖':'骛',
    '堅':'坚',
    '強':'强',
    '報':'报',
    '轄':'辖',
    '純':'纯',
    '糧':'粮',
    '雜':'杂',
    '甦':'苏',
    '憊':'惫',
    '佔':'占',
    '備':'备',
    '湧':'涌',
    '遠':'远',
    '導':'导',
    '認':'认',
    '則':'则',
    '規':'规',
    '當':'当',
    '談':'谈',
    '這':'这',
    '變':'变',
    '個':'个',
    '註':'注',
    '辭':'辞',
    '輯':'辑',
    '頁':'页',
    '討':'讨',
    '複':'复',
    '製':'制',
    '獻':'献',
    '勝':'胜',
    '敵':'敌',
    '雖':'虽',
    '過':'过',
    '淚':'泪',
    '躊':'踌',
    '細':'细',
    '鷹':'鹰',
    '憑':'凭',
    '帶':'带',
    '務':'务',
    '對':'对',
    '說':'说',
    '擁':'拥',
    '營':'营',
    '賞':'赏',
    '屬':'属',
    '讓':'让',
    '費':'费',
    '樂':'乐',
    '專':'专',
    '築':'筑',
    '鍛':'锻',
    '鍊':'炼',
    '歲':'岁',
    '償':'偿',
    '輕':'轻',
    '問':'问',
    '夢':'梦',
    '許':'许',
    '論':'论',
    '夥':'伙',
    '約':'约',
    '寫':'写',
    '國':'国',
    '東':'东',
    '園':'园',
    '區':'区',
    '贖':'赎',
    '懷':'怀',
    '負':'负',
    '諸':'诸',
    '豈':'岂',
    '圍':'围',
    '護':'护',
    '憂':'忧',
    '懼':'惧',
    '撫':'抚',
    '蔭':'荫',
    '憫':'悯',
    '寵':'宠',
    '衛':'卫',
    '誠':'诚',
    '懇':'恳',
    '攔':'拦',
    '親':'亲',
    '禱':'祷',
    '順':'顺',
    '潤':'润',
    '處':'处',
    '貧':'贫',
    '環':'环',
    '濤':'涛',
    '卻':'却',
    '驅':'驱',
    '詛':'诅',
    '舊':'旧',
    '佈':'布',
    '覆':'复',
    '繸':'䍁',
    '捱':'挨',
    '掛':'挂',
    '麽':'么'
  };
  // 归一化单字：繁体→简体（含「覆→复」等 OpenCC 习惯映射）
  function _normChar(c) {
    return _TS_MAP[c] || c;
  }
  // 归一化整段文本：繁→简。返回归一化后的字符串。
  // 兼容 lyrics 为数组或字符串。
  function _normText(s) {
    if (!s) return '';
    var out = '';
    for (var i = 0; i < s.length; i++) out += _normChar(s[i]);
    return out;
  }
  // 提取某首歌的搜索文本（歌词+标题，归一化），带缓存避免每次搜索重复转换
  var _normCache = {};   // song.path → 归一化后的 歌词+标题
  function _songNormText(song) {
    var key = song.path;
    if (_normCache[key]) return _normCache[key];
    var lyrics = song.lyrics || song.firstVerse || '';
    if (typeof lyrics === 'string') lyrics = lyrics.split('\n');
    var raw = (lyrics.join('\n') || '') + '\n' + (song.title || '');
    var norm = _normText(raw);
    if (Object.keys(_normCache).length > 3000) _normCache = {};  // 防膨胀
    _normCache[key] = norm;
    return norm;
  }
  // 从原始文本中按归一化后的位置定位高亮片段（query 为归一化后的关键词）
  function _getNormSnippet(rawText, normText, normQuery) {
    var nIdx = normText.indexOf(normQuery);
    if (nIdx === -1) return '';
    // 找到归一化片段对应的原文区间：直接取原文中与归一化片段相同长度的区间
    var raw = rawText || '';
    // 将归一化索引近似映射回原文（繁简一一对应，长度一致；全角/多字符情况忽略）
    var start = Math.max(0, nIdx - 20);
    var end = Math.min(raw.length, nIdx + normQuery.length + 140);
    var seg = raw.slice(start, end);
    return (start > 0 ? '…' : '') + escHtml(seg.slice(0, nIdx - start)) +
      '<mark>' + escHtml(seg.slice(nIdx - start, nIdx - start + normQuery.length)) + '</mark>' +
      escHtml(seg.slice(nIdx - start + normQuery.length)) + (end < raw.length ? '…' : '');
  }

  function _getSearchHistory() {
    try {
      var raw = localStorage.getItem(SEARCH_HISTORY_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (e) { return []; }
  }

  function _saveSearchHistory(q) {
    if (!q || q.length < 1) return;
    var list = _getSearchHistory();
    // 去重：移除已有相同项
    var idx = list.indexOf(q);
    if (idx !== -1) list.splice(idx, 1);
    list.unshift(q);
    if (list.length > SEARCH_HISTORY_MAX) list.length = SEARCH_HISTORY_MAX;
    try { localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(list)); } catch (e) { /* ignore */ }
  }

  function _removeSearchHistory(q) {
    var list = _getSearchHistory();
    var idx = list.indexOf(q);
    if (idx !== -1) {
      list.splice(idx, 1);
      try { localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(list)); } catch (e) { /* ignore */ }
    }
  }

  function _clearSearchHistory() {
    try { localStorage.removeItem(SEARCH_HISTORY_KEY); } catch (e) { /* ignore */ }
  }

  function _renderSearchHistory() {
    if (!_searchResultsEl) return;
    var list = _getSearchHistory();
    if (!list.length) {
      _searchResultsEl.innerHTML = '<div class="sg-search-hint">试试按以下方式搜索</div><div class="sg-search-examples">' +
        '<button data-example="001">序号 <b>001</b></button><button data-example="荣耀">歌词 <b>荣耀</b></button><button data-example="5553">简谱 <b>5553</b></button></div>';
      return;
    }
    var html = '<div class="sg-search-history-header"><span>搜索历史</span><button class="sg-search-history-clear" data-action="clear-history">清空</button></div>';
    list.forEach(function (q) {
      html +=
        '<div class="sg-search-history-item" data-history="' + escAttr(q) + '">' +
          '<span class="sg-search-history-icon">' + _toolIcon('M21 12a9 9 0 1 1-18 0a9 9 0 1 1 18 0M12 7v5l4 2') + '</span>' +
          '<button class="sg-search-history-text">' + escHtml(q) + '</button>' +
          '<button class="sg-search-history-del" data-action="del-history" data-query="' + escAttr(q) + '" aria-label="删除">×</button>' +
        '</div>';
    });
    _searchResultsEl.innerHTML = html;
  }

  function initSearchOverlay() {
    // DOM 已在 index.html 静态写好，直接绑定事件
    _searchResultsEl = document.getElementById('sgSearchViewResults');
    _searchInputEl   = document.getElementById('sgSearchViewInput');
    if (!_searchResultsEl || !_searchInputEl) return;

    document.getElementById('sgSearchViewBack').addEventListener('click', closeSearchOverlay);
    document.getElementById('tocOverlay').addEventListener('keydown', function (e) {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.sg-song-card,.sg-search-result-item')) {
        e.preventDefault();
        e.target.click();
      }
    });
    _searchInputEl.addEventListener('input', function () { onSearchInput(_searchInputEl.value.trim()); });
    // iOS Safari 原生清除按钮（×）可能只触发 search 事件，补一个监听兜底
    _searchInputEl.addEventListener('search', function () { onSearchInput(_searchInputEl.value.trim()); });
    _searchInputEl.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSearchOverlay(); });
    // 软键盘弹出时确保搜索结果不被遮住（visualViewport 在键盘弹出时高度缩小）
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', function () {
        if (!_searchResultsEl) return;
        var kbHeight = Math.max(0, window.innerHeight - window.visualViewport.height - (window.visualViewport.offsetTop || 0));
        _searchResultsEl.style.paddingBottom = kbHeight > 50 ? kbHeight + 'px' : '';
      });
    }
    // iOS PWA：软键盘展开时，WebKit 会把对 div 结果项/历史项的第一次点按当作
    // 「收起键盘」手势吞掉（不派发 click），用户必须先点一下收起键盘、再点一下
    // 才能选中（真 button 如返回/清空/删除不受影响）。修复：touchend 时对无位移
    // 的 tap 调 preventDefault，阻止系统吞掉这次点按，主动 blur 收起键盘并手动
    // 派发 click 走下方统一的委托逻辑——一次点按即选中。
    var _tapStartX = 0, _tapStartY = 0, _tapMulti = false;
    _searchResultsEl.addEventListener('touchstart', function (e) {
      _tapMulti = e.touches.length !== 1; // 多指不视为 tap
      if (!_tapMulti) {
        _tapStartX = e.touches[0].clientX;
        _tapStartY = e.touches[0].clientY;
      }
    }, { passive: true });
    _searchResultsEl.addEventListener('touchend', function (e) {
      if (_tapMulti || e.changedTouches.length !== 1) return;
      var t = e.changedTouches[0];
      // 位移超过 10px 视为滚动/滑动手势，不处理（touchend 不拦滚动）
      if (Math.abs(t.clientX - _tapStartX) > 10 || Math.abs(t.clientY - _tapStartY) > 10) return;
      if (!(e.target instanceof Element)) return;
      if (e.target.closest('button')) return; // 删除/清空等真按钮不拦截，交还原生行为
      var item = e.target.closest('.sg-search-result-item, .sg-search-history-item');
      if (!item) return;
      e.preventDefault();                       // 阻止 iOS 把这次点按吞成收键盘手势
      if (_searchInputEl) _searchInputEl.blur(); // 主动收起软键盘（touchend 仍在用户手势上下文）
      item.click();                             // 手动派发，preventDefault 已阻止合成 click，无双触发
    }, { passive: false });
    _searchResultsEl.addEventListener('click', function (e) {
      var example = e.target.closest('[data-example]');
      if (example) {
        _searchInputEl.value = example.getAttribute('data-example');
        onSearchInput(_searchInputEl.value);
        return;
      }
      // 清空历史按钮
      var clearBtn = e.target.closest('[data-action="clear-history"]');
      if (clearBtn) { _clearSearchHistory(); _renderSearchHistory(); return; }
      // 单条删除按钮
      var delBtn = e.target.closest('[data-action="del-history"]');
      if (delBtn) { _removeSearchHistory(delBtn.getAttribute('data-query')); _renderSearchHistory(); return; }
      // 历史项点击 → 重新搜索
      var histItem = e.target.closest('.sg-search-history-item');
      if (histItem) {
        var q = histItem.getAttribute('data-history');
        if (_searchInputEl) _searchInputEl.value = q;
        onSearchInput(q);
        return;
      }
      // 搜索结果项点击 → 保存搜索词到历史
      var item = e.target.closest('.sg-search-result-item');
      if (!item) return;
      if (_searchInputEl) _saveSearchHistory(_searchInputEl.value.trim());
      closeSearchOverlay();
      var path = item.getAttribute('data-path');
      var found = findSongInCache(path);
      var fs = found ? found.song : {};
      openPdf(
        { path: path, whitePdf: item.getAttribute('data-white-pdf') || null, whitePage: parseInt(item.getAttribute('data-white-page'), 10) || 0,
          lyrics: fs.lyrics || '',
          author: fs.author || '', authorBio: fs.authorBio || '', thought: fs.thought || '',
          background: fs.background || '', scripture: fs.scripture || '', scriptureTexts: fs.scriptureTexts || '',
          mp3Path: fs.mp3Path || null, catName: found ? found.catName : '' },
        item.getAttribute('data-label')
      );
    });
  }

  function openSearchOverlay() {
    _restoreCancelled = true; // 用户手动搜索，取消静默恢复
    var toc = document.getElementById('tocOverlay');
    if (!toc) return;
    // 已在搜索视图时只聚焦输入框，避免重复入栈
    if (toc.classList.contains('search-open')) {
      if (_searchInputEl) _searchInputEl.focus();
      return;
    }
    // 确保 tocOverlay 已打开
    if (!toc.classList.contains('open')) openTocOverlay();
    // 若当前在 catView 层，先退出（不压 backStack，直接切换视图）
    toc.classList.remove('cat-open');
    toc.classList.add('search-open');
    // 显示搜索历史（输入为空时）
    if (_searchInputEl && !_searchInputEl.value.trim()) _renderSearchHistory();
    // iOS PWA 要求 focus() 必须在用户手势的同步上下文中调用，否则键盘不弹出
    // display 切换是同步的，无须延迟
    if (_searchInputEl) {
      _searchInputEl.focus();
      // 某些 iOS 版本在 display 刚切换的同一帧内 focus 不生效，下一帧补一次（仅在未聚焦时）
      setTimeout(function () {
        if (_searchInputEl && document.activeElement !== _searchInputEl && toc.classList.contains('search-open')) {
          _searchInputEl.focus();
        }
      }, 50);
    }
    if (window.CX && window.CX.backStack) window.CX.backStack.push(closeSearchOverlay);
  }

  function closeSearchOverlay() {
    var toc = document.getElementById('tocOverlay');
    if (!toc || !toc.classList.contains('search-open')) return;
    toc.classList.remove('search-open');
    if (_searchResultsEl) _searchResultsEl.style.paddingBottom = '';
    clearTimeout(_searchTimer);
    _searchToken++;
    _clearSearchView();
    if (window.CX && window.CX.backStack) window.CX.backStack.pop();
  }

  var _searchTimer = null;
  var _searchToken = 0;
  function onSearchInput(q) {
    clearTimeout(_searchTimer);
    var token = ++_searchToken;
    _searchResultsEl.scrollTop = 0;
    if (!q) { _renderSearchHistory(); return; }
    // 先用已缓存的分类立即出结果，避免等待全量加载时界面空白
    var cached = searchSongs(q);
    if (songsData && songsData.categories.every(function (cat) { return catCache[cat.name]; })) {
      renderSearchResults(cached, q);
      return;
    }
    if (cached.length) {
      renderSearchResults(cached, q);
    } else if (_searchResultsEl) {
      _searchResultsEl.innerHTML = '<div class="sg-search-hint">搜索中…</div>';
    }
    _searchTimer = setTimeout(function () {
      // 若有未加载的分类，先全量加载再搜（loadAllCats 内部已对每个分类加超时）
      loadAllCats().then(function () {
        if (token !== _searchToken) return; // 已有新的输入，丢弃过期结果
        renderSearchResults(searchSongs(q), q);
      }).catch(function () {
        if (token !== _searchToken) return;
        renderSearchResults(searchSongs(q), q);
      });
    }, 200);
  }

  function searchSongs(q) {
    var noMatch = parseInt(q, 10);
    var isNum = /^\d+$/.test(q);
    var isJianpu = /^[1-7]{3,}$/.test(q);
    // 归一化搜索词：繁体→简体，使简繁互搜
    var nq = _normText(q);
    var numResults = [], jianpuResults = [], textResults = [];
    // 按目录中诗歌本的顺序遍历，与目录排序保持一致
    var catOrder = (songsData && songsData.categories)
      ? songsData.categories.map(function (c) { return c.name; })
      : Object.keys(catCache);
    catOrder.forEach(function (catName) {
      var cat = catCache[catName];
      if (!cat) return;
      cat.songs.forEach(function (song) {
        if (isNum && song.no === noMatch) {
          // 序号精确匹配：附带前80字歌词作为预览
          numResults.push({ cat: cat, song: song, snippet: escHtml((song.firstVerse || '').slice(0, 80)) });
        } else if (isJianpu && song.jianpu && song.jianpu.indexOf(q) !== -1) {
          // 简谱匹配：同时显示简谱高亮片段和歌词片段
          jianpuResults.push({
            cat: cat, song: song,
            jianpuSnippet: getSnippet(song.jianpu, q),
            snippet: escHtml((song.firstVerse || '').slice(0, 60))
          });
        } else if ((!isNum || /^0\d/.test(q)) && !isJianpu && q.length >= 1) {
          // 在完整歌词+歌名中搜索（lyrics 包含所有歌词，不仅是第一节）
          // 归一化后匹配，实现简繁不敏感
          var lyrics = song.lyrics || song.firstVerse || '';
          if (typeof lyrics === 'string') lyrics = lyrics.split('\n');
          var rawLyrics = lyrics.join('\n');
          var normText = _songNormText(song);
          if (normText.indexOf(nq) !== -1) {
            // 优先从匹配位置提取片段，若关键词只在标题中则显示首节前几句
            var snippet = _getNormSnippet(rawLyrics + '\n' + (song.title || ''), normText, nq) ||
              escHtml((song.firstVerse || '').slice(0, 40));
            textResults.push({ cat: cat, song: song, snippet: snippet });
          }
        }
      });
    });
    // 序号优先，其次简谱，最后歌词
    return numResults.concat(jianpuResults).concat(textResults);
  }

  function getSnippet(rawText, query) {
    var idx = rawText.indexOf(query);
    if (idx === -1) return '';
    var start = Math.max(0, idx - 20), end = Math.min(rawText.length, idx + query.length + 140);
    return (start > 0 ? '…' : '') + escHtml(rawText.slice(start, idx)) +
      '<mark>' + escHtml(query) + '</mark>' + escHtml(rawText.slice(idx + query.length, end)) + (end < rawText.length ? '…' : '');
  }

  function renderSearchResults(results, query) {
    if (!_searchResultsEl) return;
    if (!results.length) {
      _searchResultsEl.innerHTML = '<div class="sg-search-hint" role="status">没有找到「' + escHtml(query) + '」相关诗歌<br>试试更短的歌词或诗歌序号。</div>';
      return;
    }
    _searchResultsEl.innerHTML = '<div class="sg-search-count" role="status">找到 ' + results.length + ' 首</div>';
    // 分批插入，保留已浏览的结果和滚动位置。
    var shown = 0;
    var more = document.createElement('button');
    more.className = 'sg-search-more';
    _searchResultsEl.appendChild(more);
    function appendPage() {
      var page = results.slice(shown, shown + 60);
      var anchor = more.previousElementSibling;
      var hadFocus = document.activeElement === more;
      more.insertAdjacentHTML('beforebegin', page.map(resultHtml).join(''));
      shown += page.length;
      if (hadFocus) anchor.nextElementSibling.focus({ preventScroll: true });
      if (shown === results.length) more.remove();
      else more.textContent = '查看更多（剩余 ' + (results.length - shown) + ' 首）';
    }
    more.addEventListener('click', appendPage);
    appendPage();
    function resultHtml(r) {
      var fullNo = songFullNo(r.cat.name, r.song);
      var title = r.song.title || '';
      var label = fullNo + (title ? ' ' + title : '');
      return '<div class="sg-search-result-item" role="button" tabindex="0"' +
          ' data-path="' + escAttr(r.song.path) + '"' +
          ' data-label="' + escAttr(label) + '"' +
          ' data-white-pdf="' + escAttr(r.song.whitePdf || '') + '"' +
          ' data-white-page="' + (r.song.whitePage || '') + '">' +
          '<div class="sg-search-result-head">' +
            '<span class="sg-search-no">' + escHtml(fullNo) + '</span>' +
            (title ? '<span class="sg-search-title">' + escHtml(title) + '</span>' : '') +
            '<span class="sg-song-arrow">›</span>' +
          '</div>' +
          (r.jianpuSnippet ? '<div class="sg-search-jianpu">♩ ' + r.jianpuSnippet + '</div>' : '') +
          (r.snippet ? '<div class="sg-search-snippet">' + r.snippet + '</div>' : '') +
        '</div>';
    }
  }

  // ── 全局导航 ────────────────────────────────────────────────────────────
  function registerGlobalNav() {
    window._cxShowHome = function () { showMain('homeView'); };
    window._cxShowApp = function () { showMain('app'); };
    if (window.CXNavStack) window.CXNavStack.initHomePage();
  }

  // ── PWA 恢复防白屏 ────────────────────────────────────────────────────
  function initPwaResilience() {
    function _rerenderCurrent() {
      if (!currentSong || !_appShown) return;
      if (isJianpuMode) {
        // 简谱由自身的 ResizeObserver 适配宽度；恢复前台不销毁当前阅读位置和歌词展开状态。
        if (!_jpCommitting && !_jpDrag) _jpSetTrackX(_jpBaseX(), false);
        _jpSyncReadingAids(_jpSlotEl('center'));
        return;
      }
      var path = _songPdfOf(currentSong) || currentSong.path;
      // 强制重新解码（canvas 内容丢失 = 需要完整重绘）
      _destroyDocCache(path); // 同时清理关联页缓存
      _centerCarousel(); // 统一走三槽轮播（含 resize 后重渲染）
    }

    // 暴露给 Capacitor appStateChange 总调度（index.html），切回前台时恢复 PDF 渲染
    window.CX = window.CX || {};
    // 按需恢复：先检查 canvas 像素是否被系统回收，仅在丢失时才重渲染（与 visibilitychange 策略一致），
    // 避免每次回前台都强制 _destroyDocCache + renderPdf 造成 PDF 重解码卡顿
    window.CX.resumeViewer = function () {
      if (!currentSong || !_appShown) return;
      var wrap = document.getElementById('sgCanvasWrap');
      var canvas = wrap && wrap.querySelector('canvas.sg-pdf-page');
      if (!canvas) { _rerenderCurrent(); return; }
      try {
        var d = canvas.getContext('2d').getImageData(0, 0, 1, 1).data;
        if (d[3] === 0) _rerenderCurrent(); // alpha=0 说明 canvas 内容已被丢弃
      } catch (e) { _rerenderCurrent(); }
    };

    // iOS Safari / Android Chrome：后台时 canvas 像素可能被系统回收
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible' || !currentSong || !_appShown) return;
      var wrap = document.getElementById('sgCanvasWrap');
      var canvas = wrap && wrap.querySelector('canvas.sg-pdf-page');
      if (!canvas) { _rerenderCurrent(); return; }
      try {
        var d = canvas.getContext('2d').getImageData(0, 0, 1, 1).data;
        if (d[3] === 0) _rerenderCurrent(); // alpha=0 说明 canvas 内容已被丢弃
      } catch (e) { _rerenderCurrent(); }
    });

    // iOS Safari PWA 使用 bfcache，pageshow(persisted) 恢复时 canvas 可能为空
    window.addEventListener('pageshow', function (e) {
      if (e.persisted && currentSong && _appShown) _rerenderCurrent();
    });

    // 横竖屏切换（或窗口大小改变）时 PDF 需重新渲染以适应新宽度
    // 防抖 300ms，且仅在 innerWidth 实际变化时触发（避免软键盘弹出误触）
    var _lastWidth = window.innerWidth;
    var _resizeTimer = null;
    window.addEventListener('resize', function () {
      clearTimeout(_resizeTimer);
      _resizeTimer = setTimeout(function () {
        _applyAppH(); // 视口高度变化（横竖屏/系统条变化）时刷新容器高度
        var newWidth = window.innerWidth;
        if (newWidth === _lastWidth) {
          // 宽度未变但高度变了（iOS 主屏 PWA 安全区/工具栏、横竖屏回弹）：
          // 重算居中，并刷新底部腾位（横竖屏安全区变化会改变工具栏实际高度）
          _syncBarsClearance();
          _syncInnerCenter(_slotEl('center'));
          _syncInnerCenter(_slotEl('left'));
          _syncInnerCenter(_slotEl('right'));
          return;
        }
        _lastWidth = newWidth;
        _syncBarsClearance(); // 横竖屏安全区变化会改变工具栏实际高度，腾位需跟着刷新
        if (currentSong && _appShown) {
          _destroyDocCache(currentSong.path);
          if (currentSong.whitePdf) _destroyDocCache(currentSong.whitePdf);
          _pdfPageCache = {};
          _rerenderCurrent();
        }
      }, 300);
    });
  }

  function initLogoGestures() {
    var logo = document.getElementById('mainLogo');
    if (!logo) return;
    var lpt = null, isLp = false;
    function startLp() { isLp = false; lpt = setTimeout(function () { isLp = true; if (window.CX && window.CX.clearData) window.CX.clearData(); }, 2000); }
    function endLp(e) { if (lpt) clearTimeout(lpt); if (isLp) { e.preventDefault(); e.stopPropagation(); } }
    function cancelLp() { if (lpt) clearTimeout(lpt); isLp = false; }
    logo.addEventListener('touchstart', startLp); logo.addEventListener('touchend', endLp); logo.addEventListener('touchmove', cancelLp);
    logo.addEventListener('mousedown', startLp); logo.addEventListener('mouseup', endLp); logo.addEventListener('mouseleave', cancelLp);
  }

  function escHtml(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
  function escAttr(s) { return String(s).replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }

  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', init); } else { init(); }

  // 全局兜底：5 秒内若 splash 仍未移除（任何异常导致 _revealApp 未执行），强制隐藏
  setTimeout(function () { _revealApp(); }, 5000);

  window.SongApp = { openPdf: openPdf, searchSongs: searchSongs, syncBarsClearance: _syncBarsClearance };
})();
