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
  var _pdfPageCache = {};   // cacheKey → {canvas,vp,dpr}，预渲染的首屏 canvas（离屏）
                            // 蓝版 key: pdfPath; 白版单页 key: pdfPath+':'+pageNo
  var _pdfPageCacheOrder = [];  // LRU 插入顺序（上限 _PDF_PAGE_CACHE_MAX 条）
  var _pdfDocCacheOrder  = [];  // LRU 插入顺序（上限 _PDF_DOC_CACHE_MAX 条）
  var _PDF_PAGE_CACHE_MAX = 8;  // 每张离屏 canvas 约 7-10 MB，8 张约 56-80 MB GPU 内存
  var _PDF_DOC_CACHE_MAX  = 20; // PDF 文档对象较小，保留 20 个
  var _preloadPageRenders = {}; // pageKey → 进行中的预加载 RenderTask
                               // 主渲染开始前先取消对应任务，防止并发 page.render() 导致 InvalidStateError
  var _mainRenderActive  = {}; // pdfPath → renderToken，同步标志：主渲染开始时立即设置
                               // 预加载在 pdf.getPage().then 回调中检测此标志，避免并发 page.render()

  /** 写入 _pdfPageCache，超出上限时驱逐最旧条目（防 canvas GPU 内存堆积导致乱码）*/
  function _pdfCacheSet(key, val) {
    var idx = _pdfPageCacheOrder.indexOf(key);
    if (idx !== -1) _pdfPageCacheOrder.splice(idx, 1);
    _pdfPageCacheOrder.push(key);
    _pdfPageCache[key] = val;
    while (_pdfPageCacheOrder.length > _PDF_PAGE_CACHE_MAX) {
      delete _pdfPageCache[_pdfPageCacheOrder.shift()];
    }
  }

  /** 写入 _pdfDocCache，超出上限时驱逐最旧条目 */
  function _pdfDocCacheSet(key, val) {
    if (!_pdfDocCache[key]) {
      _pdfDocCacheOrder.push(key);
      while (_pdfDocCacheOrder.length > _PDF_DOC_CACHE_MAX) {
        delete _pdfDocCache[_pdfDocCacheOrder.shift()];
      }
    }
    _pdfDocCache[key] = val;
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
    '青年诗歌': 'Q', '儿童诗歌': 'E', '唱诗人': 'C', '特会标语': 'T'
  };
  // 分类字母（用于资源包下载提示）
  var _CAT_LETTERS = {
    '大本':'d','补充本':'b','新歌颂咏':'x','青年诗歌':'q','儿童诗歌':'e','唱诗人':'c','white':'white'
  };
  function getCatPrefix(name) { return CAT_PREFIX[name] || name.charAt(0); }

  function getSectionKey(song) {
    if (song.no < 0) return '附';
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
    if (window.CX && window.CX.backStack) {
      window.CX.backStack.push(function () {
        var t = document.getElementById('tocOverlay');
        if (t) { t.classList.remove('open'); t.classList.remove('cat-open'); t.classList.remove('search-open'); }
        _clearSearchView();
      });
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
    if (_searchInputEl) { _searchInputEl.value = ''; _searchInputEl.blur(); }
    if (_searchResultsEl) _searchResultsEl.innerHTML = '<div class="sg-search-hint">输入序号（如 1）或歌词关键词（≥2字）</div>';
  }

  // ── 初始化 ──────────────────────────────────────────────────────────────
  function init() {
    buildCatView();
    buildViewer();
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
    fetch('songs/index.json?t=' + Date.now())
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (data) {
        songsData = data;
        renderHomeCategories();
        var fm = document.getElementById('footerMeta');
        if (fm) fm.textContent = '共 ' + data.total + ' 首 · ' + data.generated;
        _tryRestoreLastSong();
        // 优化：空闲时悄悄预取前3个分类，搜索时无需等待
        _prefetchTopCats();
        // 注入已安装的 combined 包分类（数据驱动，无需硬编码）
        if (window.SongResources && window.SongResources.getDynamicCats) {
          window.SongResources.getDynamicCats().then(function (dynCats) {
            if (!dynCats || !dynCats.length) return;
            var changed = false;
            dynCats.forEach(function (cat) {
              if (!songsData.categories.some(function (c) { return c.id === cat.id; })) {
                cat.group = 'personal';
                songsData.categories.push(cat);
                _CAT_LETTERS[cat.name] = cat.letter;
                changed = true;
              }
            });
            if (changed) {
              renderHomeCategories();
              if (window.SongPlayer && window.SongPlayer.registerCat) {
                dynCats.forEach(function (cat) { window.SongPlayer.registerCat(cat.name, cat.letter); });
              }
            }
          }).catch(function () {});
        }
      })
      .catch(function (e) {
        var grid = document.getElementById('sgCatGrid');
        if (grid) grid.innerHTML =
          '<div class="home-status error"><div class="home-status-icon">❌</div>' +
          '<div>加载失败</div><button onclick="location.reload()" class="home-retry-btn">重试</button></div>';
        console.error('[SongApp]', e);
        _revealApp(); // 加载失败时也需隐藏 splash
      });
  }

  // ── 首页分类卡片 ────────────────────────────────────────────────────────
  // 《个人收集》静态名单
  var _PERSONAL_CATS = ['青年诗歌'];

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
        h += '<div class="sg-cat-card" data-idx="' + item.idx + '">' +
          '<span class="sg-cat-icon">📁</span>' +
          '<span class="sg-cat-name">' + escHtml(item.cat.name) + '</span>' +
          '<span class="sg-cat-count">' + item.cat.total + ' 首</span>' +
          '<span class="sg-cat-arrow">›</span>' +
          '</div>';
      });
      return h;
    }
    grid.innerHTML = renderGroup('《一个出版》', group1) + renderGroup('《个人收集》', group2);
    grid.addEventListener('click', function (e) {
      var card = e.target.closest('.sg-cat-card');
      if (!card) return;
      var idx = parseInt(card.getAttribute('data-idx'), 10);
      openCategory(songsData.categories[idx]);
    });
  }

  // ── 加载单个分类数据 ────────────────────────────────────────────────────
  function loadCat(catMeta) {
    if (catCache[catMeta.name]) return Promise.resolve(catCache[catMeta.name]);
    // 优先从 IDB 读取（combined 包安装后存于此）
    if (window.SongResources && window.SongResources.resolveSongData) {
      return window.SongResources.resolveSongData(catMeta.name).then(function (data) {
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
  function _prefetchTopCats() {
    if (!songsData || !songsData.categories) return;
    var cats = songsData.categories.slice(0, 3);
    var ric = window.requestIdleCallback || function (cb) { setTimeout(cb, 500); };
    ric(function () {
      cats.forEach(function (cat) {
        if (!catCache[cat.name]) loadCat(cat).catch(function () {});
      });
    });
  }

  // 加载全部未加载的分类（搜索时调用）
  function loadAllCats() {
    if (!songsData) return Promise.resolve();
    var pending = songsData.categories.filter(function (c) { return !catCache[c.name]; });
    return Promise.all(pending.map(loadCat));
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
      if (cards) cards.innerHTML = '<div class="sg-loading">加载中…</div>';
      loadCat(catMeta).then(function (cat) {
        currentCat = cat;
        renderCatList(cat);
      }).catch(function (e) {
        var c2 = document.getElementById('sgSongCards');
        if (c2) c2.innerHTML = '<div class="sg-loading error">加载失败</div>';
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
        '<button class="sg-cat-back-btn" id="sgCatBackBtn">← 首页</button>' +
        '<span class="sg-cat-badge" id="sgCatBadge"></span>' +
        '<button class="sg-cat-search-btn" id="sgCatSearchBtn">🔍</button>' +
      '</div>' +
      '<div class="sg-cat-body">' +
        '<div class="sg-section-col" id="sgSectionCol"></div>' +
        '<div class="sg-song-cards" id="sgSongCards"></div>' +
      '</div>';

    document.getElementById('sgCatBackBtn').addEventListener('click', function () {
      closeCatOverlay();
    });
    document.getElementById('sgCatSearchBtn').addEventListener('click', openSearchOverlay);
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
        path: song.path, whitePdf: song.whitePdf || null, whitePage: song.whitePage || 0,
        label: fNo + (t ? ' ' + t : ''),
        lyrics: song.lyrics || '',
        author: song.author || '',
        thought: song.thought || '', background: song.background || '',
        scripture: song.scripture || '',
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
    sectionCol.addEventListener('click', function (e) {
      var btn = e.target.closest('.sg-section-btn');
      if (!btn) return;
      var target = document.getElementById('sg-sec-' + btn.getAttribute('data-key'));
      if (target) {
        songCards.scrollTop += target.getBoundingClientRect().top - songCards.getBoundingClientRect().top;
      }
      sectionCol.querySelectorAll('.sg-section-btn').forEach(function (b) { b.classList.remove('active'); });
      btn.classList.add('active');
    });

    // 右侧卡片
    var cardsHtml = '';
    sections.forEach(function (sec) {
      cardsHtml += '<section class="sg-section" id="sg-sec-' + escAttr(sec.key) + '">';
      sec.songs.forEach(function (song) {
        var fullNo = songFullNo(cat.name, song);
        var title = song.title || '';
        var firstLine = song.firstVerse || '';
        cardsHtml +=
          '<div class="sg-song-card"' +
            ' data-path="' + escAttr(song.path) + '"' +
            ' data-label="' + escAttr(fullNo + (title ? ' ' + title : '')) + '"' +
            ' data-white-pdf="' + escAttr(song.whitePdf || '') + '"' +
            ' data-white-page="' + (song.whitePage || '') + '">' +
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
    songCards.addEventListener('click', function (e) {
      var card = e.target.closest('.sg-song-card');
      if (!card) return;
      closeTocOverlay();
      var path = card.getAttribute('data-path');
      var s = songByPath[path] || {};
      openPdf(
        { path: path, whitePdf: card.getAttribute('data-white-pdf') || null, whitePage: parseInt(card.getAttribute('data-white-page'), 10) || 0,
          lyrics: s.lyrics || '',
          author: s.author || '', thought: s.thought || '',
          background: s.background || '', scripture: s.scripture || '', catName: cat.name },
        card.getAttribute('data-label')
      );
    });

    // 容器内滚动同步左侧激活
    var ticking = false;
    songCards.addEventListener('scroll', function () {
      if (ticking) return; ticking = true;
      requestAnimationFrame(function () {
        ticking = false;
        var sy = songCards.scrollTop;
        var active = sections[0] && sections[0].key;
        sections.forEach(function (sec) {
          var secEl = document.getElementById('sg-sec-' + sec.key);
          if (secEl && secEl.offsetTop <= sy + 90) active = sec.key;
        });
        sectionCol.querySelectorAll('.sg-section-btn').forEach(function (b) {
          b.classList.toggle('active', b.getAttribute('data-key') === active);
        });
      });
    }, { passive: true });
  }

  // ── 查看器骨架 ──────────────────────────────────────────────────────────
  function buildViewer() {
    var app = document.getElementById('app');
    if (!app) return;
    app.innerHTML =
      '<div class="sg-viewer-bar" id="sgViewerBar">' +
        '<button class="sg-white-toggle" id="sgBtnWhite" style="visibility:hidden">白版</button>' +
        '<span class="sg-viewer-title" id="sgViewerTitle"></span>' +
        '<button class="sg-viewer-gear" id="sgBtnGear" title="设置"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 1v6m0 6v6M1 12h6m6 0h6"/><path d="M4.2 4.2l4.3 4.3m5.5 5.5l4.3 4.3M4.2 19.8l4.3-4.3m5.5-5.5l4.3-4.3"/></svg></button>' +
      '</div>' +
      '<div class="sg-canvas-wrap" id="sgCanvasWrap">' +
        '<div class="sg-pdf-inner">' +
          '<div class="sg-loading" id="sgInitTip">' +
            '<div>📖 请从目录选择诗歌</div>' +
            '<button id="sgGetResTip" style="margin-top:14px;padding:8px 18px;background:var(--brand,#007aff);color:#fff;border:none;border-radius:8px;font:inherit;font-size:13px;cursor:pointer;-webkit-tap-highlight-color:transparent">下载/恢复 蓝版PDF资源</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="sg-bottom-nav" id="sgBottomNav">' +
        '<button class="sg-bottom-btn" id="sgBtnToc"><span class="sg-bottom-icon">📑</span><span class="sg-bottom-label">目录</span></button>' +
        '<button class="sg-bottom-btn" id="sgBtnDetail"><span class="sg-bottom-icon">ⓘ</span><span class="sg-bottom-label">详情</span></button>' +
        '<button class="sg-bottom-btn" id="sgBtnPlay" style="display:none"><span class="sg-bottom-icon">♪</span><span class="sg-bottom-label">播放</span></button>' +
      '</div>';

    document.getElementById('sgBtnToc').addEventListener('click', function () {
      openTocOverlay();
    });
    document.getElementById('sgBtnWhite').addEventListener('click', toggleWhiteMode);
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
    setupSwipe(document.getElementById('sgCanvasWrap'));
    var resTip = document.getElementById('sgGetResTip');
    if (resTip) resTip.addEventListener('click', function () {
      if (window.SongResources && window.SongResources.showDialog) window.SongResources.showDialog();
    });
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
          var titleEl = document.getElementById('sgViewerTitle');
          if (titleEl) titleEl.textContent = song.label || '';
          updateNavButtons();
          resetPdfZoom();
          pushHistory(currentSong, song.label || '');
          if (window.SongPlayer) window.SongPlayer.updateSong(song, _catSongList, autoPlay);
          renderPdf(song.path, null, 'left');
        } else {
          openPdf(song, song.label || song.title || '');
        }
      };
    }
  }

  function hideBars() {
    clearTimeout(_barHideTimer);
    var b = document.getElementById('sgViewerBar');
    var n = document.getElementById('sgBottomNav');
    var p = document.getElementById('sgPlayerBar');
    if (b) b.classList.remove('visible');
    if (n) n.classList.remove('visible');
    if (p) p.classList.remove('visible');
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
  }

  function openPdf(songOrPath, label) {
    var song = (typeof songOrPath === 'string') ? { path: songOrPath, whitePdf: null, whitePage: 0 } : songOrPath;
    if (label && !song.label) song.label = label;

    // ── 先检查本地资源是否可用，无资源则弹框拦截，不进入阅读页 ──────────
    if (window.SongResources && window.SongResources.resolvePdf) {
      window.SongResources.resolvePdf(song.path).then(function (localUrl) {
        if (!localUrl) {
          var _bm = song.path.match(/^\.\.\/resource\/([^/]+)\//);
          var _letter = _bm ? (_CAT_LETTERS[_bm[1]] || '') : '';
          if (_letter && window.SongResources.promptDownload) {
            window.SongResources.promptDownload(_letter, 'pdf');
          } else {
            window.SongResources.showDialog();
          }
          return; // 拦截，不进入阅读页
        }
        _doOpenPdf(song, label);
      });
      return;
    }
    // SongResources 不可用（纯网络模式），直接进入
    _doOpenPdf(song, label);
  }

  function _doOpenPdf(song, label) {
    currentSong = song; isWhiteMode = false;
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
    var wBtn = document.getElementById('sgBtnWhite');
    if (wBtn) {
      wBtn.style.visibility = 'hidden'; // 由 _updateWhiteBtn 异步决定
      wBtn.textContent = '白版';
      wBtn.classList.remove('active');
    }
    _saveLastSong(song, label || '');
    closeTocOverlay();
    pushHistory(currentSong, label || '');
    updateNavButtons();
    _updateWhiteBtn(song);
    revealBars();
    renderPdf(song.path, null);
    if (window.SongPlayer) {
      window.SongPlayer.load(currentSong, false, navigateSong, _catSongList);
    }
  }

  function toggleWhiteMode() {
    if (!currentSong) return;
    var wBtn = document.getElementById('sgBtnWhite');
    if (isWhiteMode) {
      isWhiteMode = false;
      if (wBtn) { wBtn.textContent = '白版'; wBtn.classList.remove('active'); }
      renderPdf(currentSong.path, null);
    } else {
      if (!currentSong.whitePdf || !currentSong.whitePage) return;
      isWhiteMode = true;
      if (wBtn) { wBtn.textContent = '蓝版'; wBtn.classList.add('active'); }
      renderPdf(currentSong.whitePdf, currentSong.whitePage);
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
          '<button class="sg-detail-sec-hd" data-target="' + id + '">' +
            '<span>' + title + '</span><span class="sg-detail-chevron">▾</span>' +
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
          '<div class="sg-detail-header">' +
            '<span class="sg-detail-header-title">歌曲详情</span>' +
            '<button class="sg-detail-close-btn" id="sgDetailClose">✕</button>' +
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
      document.getElementById('sgDetailClose').addEventListener('click', dlg.close);
      dlg.mask.addEventListener('click', function (e) {
        var hd = e.target.closest('.sg-detail-sec-hd');
        if (!hd) return;
        var bd = document.getElementById(hd.getAttribute('data-target'));
        if (!bd) return;
        var isOpen = bd.classList.toggle('open');
        var chv = hd.querySelector('.sg-detail-chevron');
        if (chv) chv.style.transform = isOpen ? 'rotate(180deg)' : '';
      });
    }); // loadSharedData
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
        scripture: song.scripture || '', catName: cat.name
      });
    });
  }

  function _saveLastSong(song, label) {
    if (!song || !song.path) return;
    try {
      localStorage.setItem(_LAST_SONG_KEY, JSON.stringify({
        path: song.path, label: label || '',
        whitePdf: song.whitePdf || null, whitePage: song.whitePage || 0,
        catName: song.catName || '', lyrics: song.lyrics || '',
        author: song.author || '', thought: song.thought || '',
        background: song.background || '', scripture: song.scripture || ''
      }));
    } catch (e) {}
  }

  function _tryRestoreLastSong() {
    // 先恢复持久化的历史记录（在打开上次歌曲之前，确保历史数组已填充）
    _loadHistoryFromStorage();
    if (!window.SongResources || !window.SongResources.resolvePdf) {
      _revealApp(); // 网络模式（无本地资源模块），直接显示初始提示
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
          var catP = catMeta ? loadCat(catMeta) : Promise.resolve(null);
          catP.then(function (cat) {
            if (cat) _buildCatSongList(cat);
            return window.SongResources.resolvePdf(last.path);
          }).then(function (url) {
            if (url) { _doOpenPdf(last, last.label || ''); }
            else { _tryOpenD001(); }
          }).catch(function () { _tryOpenD001(); });
          return;
        }
      } catch (e) {}
    }
    _tryOpenD001();
  }

  function _tryOpenD001() {
    if (!window.SongResources || !window.SongResources.resolvePdf || !songsData) { _revealApp(); return; }
    var dbCat = songsData.categories && songsData.categories.find
      ? songsData.categories.find(function (c) { return c.name === '大本'; })
      : null;
    if (!dbCat) { _revealApp(); return; }
    loadCat(dbCat).then(function (cat) {
      if (!cat || !cat.songs) { _revealApp(); return; }
      _buildCatSongList(cat); // 建立 _catSongList 使左右滑动可用
      var song = null;
      for (var i = 0; i < cat.songs.length; i++) {
        if (cat.songs[i].no === 1 && !cat.songs[i].variant) { song = cat.songs[i]; break; }
      }
      if (!song) { _revealApp(); return; }
      var label = songFullNo('大本', song) + (song.title ? ' ' + song.title : '');
      var songObj = {
        path: song.path, label: label,
        whitePdf: song.whitePdf || null, whitePage: song.whitePage || 0,
        catName: '大本', lyrics: song.lyrics || '', author: song.author || '',
        thought: song.thought || '', background: song.background || '', scripture: song.scripture || ''
      };
      window.SongResources.resolvePdf(song.path).then(function (url) {
        if (url) { _doOpenPdf(songObj, label); }
        else { _revealApp(); } // 没有下载资源，显示初始提示界面
      }).catch(function () { _revealApp(); });
    }).catch(function () { _revealApp(); });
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
    isWhiteMode = false;
    var titleEl = document.getElementById('sgViewerTitle');
    if (titleEl) titleEl.textContent = entry.label || '';
    var wBtn = document.getElementById('sgBtnWhite');
    if (wBtn) {
      wBtn.style.visibility = 'hidden'; // 由 _updateWhiteBtn 异步决定
      wBtn.textContent = '白版';
      wBtn.classList.remove('active');
    }
    _updateWhiteBtn(currentSong);
    updateNavButtons();
    resetPdfZoom();
    _saveHistoryToStorage();
    if (window.SongPlayer) window.SongPlayer.updateSong(currentSong, _catSongList);
    renderPdf(currentSong.path, null, delta > 0 ? 'left' : 'right');
  }

  // ── 左右导航切换诗歌 ─────────────────────────────────────────────────────
  function navigateSong(delta) {
    if (_catSongList.length === 0) return;
    var idx = _catSongIdx + delta;
    if (idx < 0 || idx >= _catSongList.length) return;
    var s = _catSongList[idx];
    _catSongIdx = idx;
    currentSong = s;
    // 白版模式：若新歌有白版则保持，否则切回蓝版
    if (isWhiteMode && !s.whitePdf) isWhiteMode = false;
    var titleEl = document.getElementById('sgViewerTitle');
    if (titleEl) titleEl.textContent = s.label || '';
    var wBtn = document.getElementById('sgBtnWhite');
    if (wBtn) {
      wBtn.style.visibility = 'hidden'; // 由 _updateWhiteBtn 异步决定
      wBtn.textContent = isWhiteMode ? '蓝版' : '白版';
      wBtn.classList.toggle('active', isWhiteMode);
    }
    _updateWhiteBtn(s);
    updateNavButtons();
    resetPdfZoom();
    _saveLastSong(s, s.label || '');
    pushHistory(currentSong, s.label || '');
    if (window.SongPlayer) window.SongPlayer.updateSong(s, _catSongList);
    var pdfPath   = isWhiteMode && s.whitePdf ? s.whitePdf : s.path;
    var singlePage = isWhiteMode && s.whitePdf ? s.whitePage : null;
    renderPdf(pdfPath, singlePage, delta > 0 ? 'left' : 'right');
  }

  /**
   * 异步检查白版资源是否本地可用，再决定是否显示白版按钮。
   * 若 SongResources 不可用（网络模式），只要有 whitePdf 字段就显示。
   */
  function _updateWhiteBtn(song) {
    var wBtn = document.getElementById('sgBtnWhite');
    if (!wBtn) return;
    if (!song || !song.whitePdf || !song.whitePage) {
      wBtn.style.visibility = 'hidden';
      return;
    }
    // 先隐藏，异步检查后再决定
    wBtn.style.visibility = 'hidden';
    if (window.SongResources && window.SongResources.resolvePdf) {
      window.SongResources.resolvePdf(song.whitePdf).then(function (localUrl) {
        var btn = document.getElementById('sgBtnWhite');
        if (btn && currentSong && currentSong.path === song.path) {
          btn.style.visibility = localUrl ? 'visible' : 'hidden';
        }
        // 确认本地可用后，立即后台预加载白版 PDF doc + 预渲染目标页，
        // 这样用户点"白版"时直接命中缓存，首次切换近乎零等待
        if (localUrl && song.whitePdf && song.whitePage) {
          _preloadWhitePdf(song.whitePdf, song.whitePage, localUrl);
        }
      });
    } else {
      wBtn.style.visibility = 'visible';
      // 网络模式：也尝试预加载（pdfPath 直接作为 src）
      if (song.whitePdf && song.whitePage) {
        _preloadWhitePdf(song.whitePdf, song.whitePage, null);
      }
    }
  }

  /**
   * 后台预加载白版 PDF 并离屏预渲染目标页到 _pdfPageCache。
   * 调用时机：_updateWhiteBtn 确认资源可用后，静默执行，不干扰当前渲染。
   */
  function _preloadWhitePdf(whitePdf, whitePage, localUrl) {
    var pageKey = whitePdf + ':' + whitePage;
    if (_pdfDocCache[whitePdf] && _pdfPageCache[pageKey]) return; // 已缓存，跳过
    loadPdfJs().then(function (lib) {
      var resolveP = localUrl
        ? Promise.resolve(localUrl)
        : (window.SongResources && window.SongResources.resolvePdf
            ? window.SongResources.resolvePdf(whitePdf)
            : Promise.resolve(whitePdf));
      resolveP.then(function (src) {
        if (!src) return;
        var getDoc = _pdfDocCache[whitePdf]
          ? Promise.resolve(_pdfDocCache[whitePdf])
          : lib.getDocument(_pdfDocParams(src)).promise.then(function (pdf) {
              _pdfDocCacheSet(whitePdf, pdf); return pdf;
            });
        getDoc.then(function (pdf) {
          if (_pdfPageCache[pageKey]) return; // 已渲染，跳过
          var vw = window.innerWidth, dpr = window.devicePixelRatio || 1;
          pdf.getPage(whitePage).then(function (page) {
            if (_pdfPageCache[pageKey]) return;
            if (_mainRenderActive[whitePdf] !== undefined) return; // 主渲染运行中，放弃预加载
            var vp = page.getViewport({ scale: vw / page.getViewport({ scale: 1 }).width * dpr });
            var canvas = document.createElement('canvas');
            canvas.className = 'sg-pdf-page';
            canvas.width = vp.width; canvas.height = vp.height;
            canvas.style.width = (vp.width / dpr) + 'px';
            canvas.style.height = (vp.height / dpr) + 'px';
            var _preloadTask = page.render({ canvasContext: canvas.getContext('2d'), viewport: vp });
            _preloadPageRenders[pageKey] = _preloadTask;
            _preloadTask.promise.then(function () {
              delete _preloadPageRenders[pageKey];
              _pdfCacheSet(pageKey, { canvas: canvas, vp: vp, dpr: dpr });
            }).catch(function () { delete _preloadPageRenders[pageKey]; });
          });
        }).catch(function () {});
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
  function applyPdfZoom(wrap, zoom) {
    _pdfZoom = zoom;
    var inner = wrap ? wrap.querySelector('.sg-pdf-inner') : null;
    if (!inner) return;
    if (zoom <= 1.01) {
      inner.style.transform = '';
      inner.style.width = '';
      inner.style.marginBottom = '';
      wrap.style.overflowX = '';
    } else {
      var naturalH = inner.scrollHeight;
      inner.style.transformOrigin = 'top left';
      inner.style.transform = 'scale(' + zoom + ')';
      // 缩小逻辑宽度使视觉宽度 ≈ wrap 宽（避免横向溢出）
      inner.style.width = Math.round(wrap.clientWidth / zoom) + 'px';
      // 用 marginBottom 撑开纵向滚动区
      inner.style.marginBottom = Math.round(naturalH * (zoom - 1)) + 'px';
      wrap.style.overflowX = 'auto';
    }
  }

  function resetPdfZoom() {
    var wrap = document.getElementById('sgCanvasWrap');
    if (wrap) applyPdfZoom(wrap, 1.0);
  }

  function setupSwipe(el) {
    if (!el) return;
    var sx = 0, sy = 0, dx = 0, trackH = false, decided = false, numTouches = 1;
    var pinching = false, pinchStartDist = 0, pinchStartZoom = 1.0;

    function touchDist(e) {
      var ax = e.touches[1].clientX - e.touches[0].clientX;
      var ay = e.touches[1].clientY - e.touches[0].clientY;
      return Math.sqrt(ax * ax + ay * ay);
    }

    el.addEventListener('touchstart', function (e) {
      numTouches = e.touches.length;
      pinching = false;
      if (numTouches >= 2) {
        pinchStartDist = touchDist(e);
        pinchStartZoom = _pdfZoom;
        sx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        sy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      } else {
        sx = e.touches[0].clientX; sy = e.touches[0].clientY;
      }
      dx = 0; trackH = false; decided = false;
    }, { passive: true });

    el.addEventListener('touchmove', function (e) {
      if (e.touches.length >= 2) {
        var ratio = touchDist(e) / (pinchStartDist || 1);
        // 已确认为水平平移时不再进入 pinch；
        // 要求两指间距变化 >25% 且绝对增量 >20px，防止横扫时自然抖动误触缩放
        var distDelta = Math.abs(touchDist(e) - pinchStartDist);
        // 要求间距变化 >40% 且绝对增量 >40px，防止横扫时自然抖动误触缩放
        if (!pinching && !(decided && trackH) && Math.abs(ratio - 1) > 0.40 && distDelta > 40) {
          pinching = true; trackH = false; decided = true;
        }
        if (pinching) {
          if (e.cancelable) e.preventDefault();
          var z = Math.min(4, Math.max(1, pinchStartZoom * ratio));
          applyPdfZoom(el, z);
          return;
        }
        // 双指平移（非 pinch）→ 历史滑动
        var cx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        var cy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        dx = cx - sx;
        if (!decided) {
          var adx = Math.abs(dx), ady = Math.abs(cy - sy);
          // 提高双指平移判定阈值（8→16px），降低误判概率
          if (adx > 16 || ady > 16) { decided = true; trackH = adx > ady * 1.2; }
        }
      } else {
        var cx = e.touches[0].clientX, cy = e.touches[0].clientY;
        dx = cx - sx;
        if (!decided) {
          var adx = Math.abs(dx), ady = Math.abs(cy - sy);
          if (adx > 8 || ady > 8) { decided = true; trackH = adx > ady * 1.2; }
        }
      }
      if (trackH && e.cancelable) e.preventDefault();
    }, { passive: false });

    el.addEventListener('touchend', function (e) {
      if (pinching) { pinching = false; return; }
      // 还有手指未抬起时不触发，等待全部手指离屏后统一判断，避免多次 touchend 重复导航
      if (e.touches.length > 0) return;
      if (trackH && Math.abs(dx) >= 60) {
        if (numTouches >= 2) {
          dx < 0 ? navigateHistory(1) : navigateHistory(-1);
        } else {
          dx < 0 ? navigateSong(1) : navigateSong(-1);
        }
      }
      trackH = false; decided = false;
    });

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

  function renderPdf(pdfPath, singlePage, slideDir) {
    var token = ++_renderToken;
    var wrap = document.getElementById('sgCanvasWrap');

    // ── 清理上轮动画残留（防止快速连续滑动时 inner 堆积、overflow 卡死）──
    // 每次新渲染开始时：取消所有挂起的首帧回调，移除多余 inner，恢复 overflow
    if (wrap) {
      wrap.style.overflow = '';
      var _staleList = wrap.querySelectorAll('.sg-pdf-inner');
      if (_staleList.length > 0) {
        // 优先保留最新的有 canvas 内容的 inner，避免 skeleton 白框闪现
        var _keepIdx = _staleList.length - 1; // 默认保留最后一个
        for (var _si = _staleList.length - 1; _si >= 0; _si--) {
          _staleList[_si]._onFirstCanvas = null; // 取消首帧回调（防止旧 token 触发）
          if (_staleList[_si].querySelector('.sg-pdf-page')) {
            _keepIdx = _si; break; // 找到最新有实际内容的 inner
          }
        }
        for (var _si = 0; _si < _staleList.length; _si++) {
          if (_si !== _keepIdx) {
            _staleList[_si].parentNode.removeChild(_staleList[_si]); // 移除 zombie
          } else {
            _staleList[_si].style.cssText = ''; // 恢复到正常文档流
          }
        }
      }
    }

    var oldInner = wrap ? wrap.querySelector('.sg-pdf-inner') : null;

    var inner = document.createElement('div');
    inner.className = 'sg-pdf-inner';
    inner.innerHTML = _SKEL_HTML;

    // ── 加载 PDF（优先使用缓存）────────────────────────────────────────
    function doRender(pdf) {
      if (token !== _renderToken) return;
      _pdfDocCacheSet(pdfPath, pdf);
      _mainRenderActive[pdfPath] = token; // 同步标志：预加载任务在 pdf.getPage().then 中检测此标志并放弃
      inner.innerHTML = '';
      if (singlePage) {
        // 白版单页模式：查预缓存（key = pdfPath:pageNo）
        var pageKey = pdfPath + ':' + singlePage;
        var cachedW = _pdfPageCache[pageKey] || null;
        inner._pageCacheKey = pageKey;  // 供 renderSinglePage 重渲后更新缓存
        if (slideDir) inner.style.justifyContent = '';
        if (cachedW) {
          inner.appendChild(cachedW.canvas);
          _revealApp();
          if (inner._onFirstCanvas) { var cb = inner._onFirstCanvas; inner._onFirstCanvas = null; cb(); }
        }
        renderSinglePage(pdf, inner, singlePage, token, cachedW, pdfPath);
      } else {
        // 若有离屏预渲染的第1页，立即 append 触发首帧回调（动画零延迟启动）
        var cached1 = _pdfPageCache[pdfPath] || null;
        var page1CssH = cached1 ? (cached1.canvas.height / (cached1.dpr || 1)) : 0;
        var estH = page1CssH * pdf.numPages;
        // 动画模式下：
        //   内容 < 屏幕 → 立即触发，safe center 居中，无白边
        //   内容 >= 屏幕 → 等 renderAllPages 累积高度填满屏幕后触发，防底部白边
        var waitFill = !!(slideDir && cached1 && estH >= window.innerHeight);
        if (slideDir && cached1 && estH < window.innerHeight) inner.style.justifyContent = '';
        if (cached1) {
          inner.appendChild(cached1.canvas);
          _revealApp();
          if (!waitFill) {
            if (inner._onFirstCanvas) { var cb = inner._onFirstCanvas; inner._onFirstCanvas = null; cb(); }
          }
          // waitFill=true 时：_onFirstCanvas 留给 renderAllPages 在积累高度 >= wh 后触发
        }
        renderAllPages(pdf, inner, token, cached1, waitFill, pdfPath);
      }
      _preloadAdjacentPdfs();
    }

    if (slideDir && oldInner && wrap) {
      // ── 双页同步滑动：等首帧就绪后再开始过渡 ─────────────────────────
      var DURATION = 260;
      var startX = slideDir === 'left' ? 100 : -100;
      var wh = wrap.clientHeight || window.innerHeight;

      // 在改变 overflow 之前记录旧页滚动位置与实际高度，用于固定旧页可视区域，避免闪屏
      var savedScrollTop = wrap.scrollTop;
      var oldInnerH = oldInner.offsetHeight;

      wrap.style.overflow = 'hidden';
      wrap.scrollTop = 0;  // 翻页前立即归顶，新页从顶部开始显示

      // 固定两个 inner 的绝对定位（先不设 will-change，避免空白 GPU 纹理导致白帧）
      // oldInner 的 top 设为 -savedScrollTop，使其可视内容正好对齐 wrap 视口顶端，无跳变闪屏
      oldInner.style.cssText =
        'position:absolute;top:' + (-savedScrollTop) + 'px;left:0;right:0;height:' + oldInnerH + 'px;transform:translateX(0)';
      inner.style.cssText =
        'position:absolute;top:0;left:0;right:0;min-height:' + wh + 'px;transform:translateX(' + startX + '%)';
      wrap.appendChild(inner);

      // 首帧渲染完成后才开始滑动过渡
      var capturedOld = oldInner;
      inner._onFirstCanvas = function () {
        if (token !== _renderToken) return;
        // 提前提升合成层（hint），但不立即触发动画
        inner.style.willChange = 'transform';
        capturedOld.style.willChange = 'transform';
        // double-rAF：第一帧让浏览器 Paint（把 canvas 像素上传到 GPU 纹理），
        // 第二帧动画才启动，确保新页 GPU 纹理已有真实像素而非空白。
        requestAnimationFrame(function () {
          if (token !== _renderToken) return;
          requestAnimationFrame(function () {
            if (token !== _renderToken) return;
            var trans = 'transform ' + DURATION + 'ms cubic-bezier(.25,.46,.45,.94)';
            inner.style.transition = trans;
            capturedOld.style.transition = trans;
            inner.style.transform = 'translateX(0)';
            capturedOld.style.transform = 'translateX(' + (-startX) + '%)';
            setTimeout(function () {
              if (capturedOld.parentNode) capturedOld.parentNode.removeChild(capturedOld);
              if (wrap.contains(inner)) {
                inner.style.cssText = '';  // 恢复正常文档流
                wrap.style.overflow = '';
              }
            }, DURATION + 20);
          });
        });
      };

      // 若 pdfDoc 已缓存（来自预加载），首帧几乎即时；否则在渲染完后触发
      if (_pdfDocCache[pdfPath]) {
        doRender(_pdfDocCache[pdfPath]);
      } else {
        var resolveP = (window.SongResources && window.SongResources.resolvePdf)
          ? window.SongResources.resolvePdf(pdfPath)
          : Promise.resolve(null);
        resolveP.then(function (localUrl) {
          if (token !== _renderToken) return;
          var src = localUrl || pdfPath;
          loadPdfJs().then(function (lib) {
            if (token !== _renderToken) return;
            lib.getDocument(_pdfDocParams(src)).promise.then(function (pdf) {
              doRender(pdf);
            }).catch(function (e) {
              if (token !== _renderToken) return;
              inner.innerHTML = '<div class="sg-loading error">PDF 加载失败</div>';
              console.error('[PDF slide load]', e);
            });
          });
        });
      }
      return; // slideDir 路径提前返回
    }

    // ── 非滑动路径（目录点选 / 冷启动）────────────────────────────────
    if (wrap) {
      if (oldInner) {
        // Phase 3：旧内容保持可见，新 inner 叠加，首帧就绪后交叉淡入
        inner.style.cssText = 'position:absolute;inset:0;overflow-y:auto;opacity:0';
        wrap.appendChild(inner);
        inner._onFirstCanvas = function () {
          if (token !== _renderToken) return;
          inner.style.transition = 'opacity .15s';
          inner.style.opacity = '1';
          oldInner.style.transition = 'opacity .15s';
          oldInner.style.opacity = '0';
          setTimeout(function () {
            if (oldInner.parentNode) oldInner.parentNode.removeChild(oldInner);
            if (wrap.contains(inner)) {
              inner.style.cssText = '';  // 恢复正常文档流
              wrap.scrollTop = 0;
            }
          }, 160);
        };
      } else {
        wrap.innerHTML = '';
        wrap.scrollTop = 0;
        wrap.appendChild(inner);
      }
    }

    // 非 slideDir 路径加载逻辑（slideDir 路径已在上面 return）
    if (_pdfDocCache[pdfPath]) {
      doRender(_pdfDocCache[pdfPath]);
    } else {
      // 优先查 IndexedDB 本地资源，有则用 ObjectURL；否则用 pdfPath（网络/相对路径）
      var resolveP = (window.SongResources && window.SongResources.resolvePdf)
        ? window.SongResources.resolvePdf(pdfPath)
        : Promise.resolve(null);
      resolveP.then(function (localUrl) {
        if (!localUrl && window.SongResources) {
          // PDF 未下载到本地，提示去资源管理下载
          var _bm = pdfPath.match(/^\.\.\/resource\/([^/]+)\//);
          var _letter = _bm ? (_CAT_LETTERS[_bm[1]] || '') : '';
          if (_letter && window.SongResources.promptDownload) {
            window.SongResources.promptDownload(_letter, 'pdf');
          } else if (window.SongResources.showDialog) {
            window.SongResources.showDialog();
          }
          return;
        }
        var srcToLoad = localUrl || pdfPath;
        loadPdfJs().then(function (lib) {
          if (token !== _renderToken) return;
          lib.getDocument(_pdfDocParams(srcToLoad)).promise.then(function (pdf) {
            doRender(pdf);
          }).catch(function (err) {
            if (token !== _renderToken) return;
            inner.innerHTML = '<div class="sg-loading error">PDF 加载失败<br><small>' + escHtml((err && err.message) || '') + '</small></div>';
          });
        }).catch(function (err) {
          if (token !== _renderToken) return;
          inner.innerHTML = '<div class="sg-loading error">PDF.js 加载失败<br><small>' + escHtml((err && err.message) || '') + '</small></div>';
        });
      });
    }
  }

  // 预加载相邻歌曲 PDF（静默，不影响当前渲染）
  function _preloadAdjacentPdfs() {
    [-1, 1].forEach(function (d) {
      var idx = _catSongIdx + d;
      if (idx < 0 || idx >= _catSongList.length) return;
      var s = _catSongList[idx];
      var p = isWhiteMode && s.whitePdf ? s.whitePdf : s.path;
      // 白版 key 包含页码，区分同文件不同页；蓝版 key 即文件路径
      var pageNo = isWhiteMode && s.whitePdf && s.whitePage ? s.whitePage : 1;
      var pageKey = isWhiteMode && s.whitePdf ? (p + ':' + pageNo) : p;
      // 已有 doc 且已预渲染目标页，跳过
      if (_pdfDocCache[p] && _pdfPageCache[pageKey]) return;
      var resolveP = (window.SongResources && window.SongResources.resolvePdf)
        ? window.SongResources.resolvePdf(p)
        : Promise.resolve(null);
      resolveP.then(function (localUrl) {
        var src = localUrl || p;
        if (!src) return;
        loadPdfJs().then(function (lib) {
          if (_pdfDocCache[p] && _pdfPageCache[pageKey]) return;
          var getDoc = _pdfDocCache[p]
            ? Promise.resolve(_pdfDocCache[p])
            : lib.getDocument(_pdfDocParams(src)).promise.then(function (pdf) {
                _pdfDocCacheSet(p, pdf); return pdf;
              });
          getDoc.then(function (pdf) {
            if (_pdfPageCache[pageKey]) return;
            // 离屏预渲染目标页（蓝版第1页，白版对应白版页）
            var vw = window.innerWidth, dpr = window.devicePixelRatio || 1;
            pdf.getPage(pageNo).then(function (page) {
              if (_pdfPageCache[pageKey]) return;
              if (_mainRenderActive[p] !== undefined) return; // 主渲染运行中，放弃预加载避免并发 page.render()
              var vp = page.getViewport({ scale: vw / page.getViewport({ scale: 1 }).width * dpr });
              var canvas = document.createElement('canvas');
              canvas.className = 'sg-pdf-page';
              canvas.width = vp.width; canvas.height = vp.height;
              canvas.style.width = (vp.width / dpr) + 'px';
              canvas.style.height = (vp.height / dpr) + 'px';
              var _adjTask = page.render({ canvasContext: canvas.getContext('2d'), viewport: vp });
              _preloadPageRenders[pageKey] = _adjTask;
              _adjTask.promise.then(function () {
                delete _preloadPageRenders[pageKey];
                _pdfCacheSet(pageKey, { canvas: canvas, vp: vp, dpr: dpr });
              }).catch(function () { delete _preloadPageRenders[pageKey]; });
            });
          }).catch(function () {});
        });
      }).catch(function () {});
    });
  }

  function renderSinglePage(pdf, wrap, pageNo, token, cachedPage, pdfPath) {
    var vw = wrap ? wrap.clientWidth : window.innerWidth;
    var dpr = window.devicePixelRatio || 1;
    var pageKey = (wrap && wrap._pageCacheKey) || null;
    // 拦截进行中的预加载渲染，防止并发 page.render() 导致 InvalidStateError
    var _spCancelP = (function () {
      if (cachedPage || !pageKey) return Promise.resolve();
      var pt = _preloadPageRenders[pageKey];
      if (!pt) return Promise.resolve();
      delete _preloadPageRenders[pageKey];
      try { pt.cancel(); } catch (e) {}
      return pt.promise.then(function () {}, function () {});
    }());
    _spCancelP.then(function () {
      pdf.getPage(pageNo).then(function (page) {
        if (token !== _renderToken) return;
        var baseScale = vw / page.getViewport({ scale: 1 }).width;
        var vp = page.getViewport({ scale: baseScale * dpr });
        var canvas = document.createElement('canvas');
        canvas.className = 'sg-pdf-page';
        canvas.width = vp.width;
        canvas.height = vp.height;
        canvas.style.width  = (vp.width  / dpr) + 'px';
        canvas.style.height = (vp.height / dpr) + 'px';
        if (cachedPage) {
          page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise.then(function () {
            if (token !== _renderToken) return;
            if (wrap && cachedPage.canvas.parentNode === wrap) {
              wrap.replaceChild(canvas, cachedPage.canvas);
            }
            if (pageKey) _pdfCacheSet(pageKey, { canvas: canvas, vp: vp, dpr: dpr });
            if (pdfPath && _mainRenderActive[pdfPath] === token) delete _mainRenderActive[pdfPath];
          });
        } else {
          if (wrap) wrap.appendChild(canvas);
          page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise.then(function () {
            if (token !== _renderToken) return;
            if (pdfPath && _mainRenderActive[pdfPath] === token) delete _mainRenderActive[pdfPath];
            _revealApp();
            if (wrap && wrap._onFirstCanvas) { var cb = wrap._onFirstCanvas; wrap._onFirstCanvas = null; cb(); }
          });
        }
      }).catch(function (e) {
        if (token !== _renderToken) return;
        if (pdfPath && _mainRenderActive[pdfPath] === token) delete _mainRenderActive[pdfPath];
        if (wrap) wrap.innerHTML = '<div class="sg-loading error">页面加载失败</div>';
        console.error('[PDF single page]', e);
      });
    });
  }

  function loadPdfJs() {
    if (pdfjsLib) return Promise.resolve(pdfjsLib);
    var base = new URL('./vendor/pdfjs/', document.baseURI).href;
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = base + 'pdf.min.js';
      s.onload = function () {
        pdfjsLib = window['pdfjs-dist/build/pdf'];
        if (!pdfjsLib) { reject(new Error('pdfjsLib not found on window')); return; }
        pdfjsLib.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.js';
        resolve(pdfjsLib);
      };
      s.onerror = function () { reject(new Error('PDF.js 脚本加载失败')); };
      document.head.appendChild(s);
    });
  }

  /** 构造 getDocument 参数，统一加上 useSystemFonts:false 消除字体警告 */
  function _pdfDocParams(src) {
    return { url: src, useSystemFonts: false };
  }

  // cachedPage1: _pdfPageCache 条目（{canvas,vp,dpr}），已被 doRender 提前 append
  // waitForFill: true 时等累积高度 >= 屏幕再触发 _onFirstCanvas（防底部白边）
  function renderAllPages(pdf, wrap, token, cachedPage1, waitForFill, pdfPath) {
    var vw = wrap ? wrap.clientWidth : window.innerWidth;
    var dpr = window.devicePixelRatio || 1;
    // 已累积的 CSS 像素高度（cachedPage1 已 append，从其高度起算）
    var accCssH = cachedPage1 ? (cachedPage1.canvas.height / (cachedPage1.dpr || dpr)) : 0;
    function _tryFireReady(isLast) {
      if (!wrap || !wrap._onFirstCanvas) return;
      // waitForFill：等积累高度填满屏幕；否则（目录/淡入路径）立即触发
      if (!waitForFill || accCssH >= window.innerHeight || isLast) {
        var cb = wrap._onFirstCanvas; wrap._onFirstCanvas = null; cb();
      }
    }
    var chain = Promise.resolve();
    for (var i = 1; i <= pdf.numPages; i++) {
      (function (n) {
        chain = chain.then(function () {
          if (token !== _renderToken) return; // 已取代，停止渲染后续页
          if (n === 1 && cachedPage1) {
            _tryFireReady(n === pdf.numPages);
            return;
          }
          if (n > 1) {
            // 非 page1 页的普通渲染路径
            return pdf.getPage(n).then(function (page) {
              if (token !== _renderToken) return;
              var baseScale = vw / page.getViewport({ scale: 1 }).width;
              var vp = page.getViewport({ scale: baseScale * dpr });
              var canvas = document.createElement('canvas');
              canvas.className = 'sg-pdf-page';
              canvas.width = vp.width; canvas.height = vp.height;
              canvas.style.width  = (vp.width  / dpr) + 'px';
              canvas.style.height = (vp.height / dpr) + 'px';
              if (wrap) wrap.appendChild(canvas);
              accCssH += vp.height / dpr;
              return page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise.then(function () {
                if (token !== _renderToken) return;
                _tryFireReady(n === pdf.numPages);
              });
            });
          }
          // page1：先取消任何进行中的预加载/旧主渲染，再拿页渲染，再二次取消，最后注册自身
          var _p1CancelP = (function () {
            var pt = pdfPath ? _preloadPageRenders[pdfPath] : null;
            if (!pt) return Promise.resolve();
            delete _preloadPageRenders[pdfPath];
            try { pt.cancel(); } catch (e) {}
            return pt.promise.then(function () {}, function () {});
          }());
          return _p1CancelP.then(function () {
            if (token !== _renderToken) return;
            return pdf.getPage(1).then(function (page) {
              if (token !== _renderToken) return;
              // 二次取消：pdf.getPage() 异步期间可能有新任务注册（另一主渲染或预加载）
              var latePt = pdfPath ? _preloadPageRenders[pdfPath] : null;
              if (latePt) {
                delete _preloadPageRenders[pdfPath];
                try { latePt.cancel(); } catch (e) {}
                return latePt.promise.then(function () {}, function () {}).then(function () {
                  if (token !== _renderToken) return;
                  return _execPage1Render(page);
                });
              }
              return _execPage1Render(page);
              function _execPage1Render(pg) {
                var vp1 = pg.getViewport({ scale: vw / pg.getViewport({ scale: 1 }).width * dpr });
                var c1 = document.createElement('canvas');
                c1.className = 'sg-pdf-page';
                c1.width = vp1.width; c1.height = vp1.height;
                c1.style.width  = (vp1.width  / dpr) + 'px';
                c1.style.height = (vp1.height / dpr) + 'px';
                if (wrap) wrap.appendChild(c1);
                accCssH += vp1.height / dpr;
                var task1 = pg.render({ canvasContext: c1.getContext('2d'), viewport: vp1 });
                // 注册当前任务，供后续主渲染/预加载取消（这是防白屏的关键）
                if (pdfPath) _preloadPageRenders[pdfPath] = task1;
                return task1.promise.then(function () {
                  if (pdfPath && _preloadPageRenders[pdfPath] === task1) delete _preloadPageRenders[pdfPath];
                  if (token !== _renderToken) return;
                  _revealApp();
                  _tryFireReady(1 === pdf.numPages);
                });
              }
            });
          });
        });
      })(i);
    }
    chain.then(function () {
      if (pdfPath && _mainRenderActive[pdfPath] === token) delete _mainRenderActive[pdfPath];
    }).catch(function (e) {
      if (pdfPath && _mainRenderActive[pdfPath] === token) delete _mainRenderActive[pdfPath];
      if (token === _renderToken) console.error('[PDF render]', e);
    });
  }

  // ── 搜索视图（内嵌于 tocOverlay）─────────────────────────────────────
  var _searchResultsEl = null, _searchInputEl = null;

  function initSearchOverlay() {
    // DOM 已在 index.html 静态写好，直接绑定事件
    _searchResultsEl = document.getElementById('sgSearchViewResults');
    _searchInputEl   = document.getElementById('sgSearchViewInput');
    if (!_searchResultsEl || !_searchInputEl) return;

    document.getElementById('sgSearchViewBack').addEventListener('click', closeSearchOverlay);
    _searchInputEl.addEventListener('input', function () { onSearchInput(_searchInputEl.value.trim()); });
    _searchInputEl.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSearchOverlay(); });
    _searchResultsEl.addEventListener('click', function (e) {
      var item = e.target.closest('.sg-search-result-item');
      if (!item) return;
      closeSearchOverlay();
      closeTocOverlay();
      var path = item.getAttribute('data-path');
      var found = findSongInCache(path);
      var fs = found ? found.song : {};
      openPdf(
        { path: path, whitePdf: item.getAttribute('data-white-pdf') || null, whitePage: parseInt(item.getAttribute('data-white-page'), 10) || 0,
          lyrics: fs.lyrics || '',
          author: fs.author || '', authorBio: fs.authorBio || '', thought: fs.thought || '',
          background: fs.background || '', scripture: fs.scripture || '', scriptureTexts: fs.scriptureTexts || '', catName: found ? found.catName : '' },
        item.getAttribute('data-label')
      );
    });
  }

  function openSearchOverlay() {
    var toc = document.getElementById('tocOverlay');
    if (!toc) return;
    // 确保 tocOverlay 已打开
    if (!toc.classList.contains('open')) openTocOverlay();
    // 若当前在 catView 层，先退出（不压 backStack，直接切换视图）
    toc.classList.remove('cat-open');
    toc.classList.add('search-open');
    setTimeout(function () { if (_searchInputEl) _searchInputEl.focus(); }, 80);
    if (window.CX && window.CX.backStack) window.CX.backStack.push(closeSearchOverlay);
  }

  function closeSearchOverlay() {
    var toc = document.getElementById('tocOverlay');
    if (!toc || !toc.classList.contains('search-open')) return;
    toc.classList.remove('search-open');
    _clearSearchView();
    if (window.CX && window.CX.backStack) window.CX.backStack.pop();
  }

  var _searchTimer = null;
  function onSearchInput(q) {
    clearTimeout(_searchTimer);
    if (!q) { _searchResultsEl.innerHTML = '<div class="sg-search-hint">输入序号（如 1）/ 歌词关键词（≥2字）/ 简谱（如 5553）</div>'; return; }
    _searchTimer = setTimeout(function () {
      // 若有未加载的分类，先全量加载再搜
      loadAllCats().then(function () { renderSearchResults(searchSongs(q), q); });
    }, 200);
  }

  function searchSongs(q) {
    var noMatch = parseInt(q, 10);
    var isNum = !isNaN(noMatch) && String(noMatch) === q;
    var isJianpu = /^[1-7]{3,}$/.test(q);
    var numResults = [], jianpuResults = [], textResults = [];
    Object.keys(catCache).forEach(function (catName) {
      var cat = catCache[catName];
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
        } else if (!isNum && !isJianpu && q.length >= 2) {
          var searchIn = (song.firstVerse || '') + ' ' + (song.title || '');
          if (searchIn.indexOf(q) !== -1)
            textResults.push({ cat: cat, song: song, snippet: getSnippet(song.firstVerse || '', q) });
        }
      });
    });
    // 序号优先，其次简谱，最后歌词
    return numResults.concat(jianpuResults).concat(textResults).slice(0, 60);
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
      _searchResultsEl.innerHTML = '<div class="sg-search-hint">没有找到「' + escHtml(query) + '」相关诗歌</div>';
      return;
    }
    var html = '<div class="sg-search-count">找到 ' + results.length + ' 首</div>';
    results.forEach(function (r) {
      var fullNo = songFullNo(r.cat.name, r.song);
      var title = r.song.title || '';
      var label = fullNo + (title ? ' ' + title : '');
      html +=
        '<div class="sg-search-result-item"' +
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
    });
    _searchResultsEl.innerHTML = html;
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
      var path = isWhiteMode && currentSong.whitePdf ? currentSong.whitePdf : currentSong.path;
      var page = isWhiteMode && currentSong.whitePdf ? currentSong.whitePage : null;
      // 强制重新解码（canvas 内容丢失 = 需要完整重绘）
      delete _pdfDocCache[path];
      delete _pdfPageCache[path];
      if (page) delete _pdfPageCache[path + ':' + page];
      renderPdf(path, page); // 无 slideDir = 交叉淡入
    }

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
        var newWidth = window.innerWidth;
        if (newWidth === _lastWidth) return;
        _lastWidth = newWidth;
        if (currentSong && _appShown) {
          delete _pdfDocCache[currentSong.path];
          if (currentSong.whitePdf) delete _pdfDocCache[currentSong.whitePdf];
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

  // 全局兜底：10 秒内若 splash 仍未移除（任何异常导致 _revealApp 未执行），强制隐藏
  setTimeout(function () { _revealApp(); }, 10000);

  window.SongApp = { openPdf: openPdf, searchSongs: searchSongs };
})();