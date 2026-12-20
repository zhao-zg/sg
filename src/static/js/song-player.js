/**
 * song-player.js — 诗歌音频播放模块
 * 暴露 window.SongPlayer
 * 支持：单曲循环 / 顺序 / 随机
 * 后台播放：通过 MediaSession API 提供锁屏控件（Capacitor Android WebView 天然支持后台音频）
 */
(function (win) {
  'use strict';

  // ── 分类字母映射 ────────────────────────────────────────────────────────
  var CAT_LETTER = {
    '大本': 'd',
    '补充本': 'b',
    '新歌颂咏': 'x',
    '青年诗歌': 'q',
    '儿童诗歌': 'e',
    '唱诗人': 'c',
    '特会标语诗歌': 'tehui',
    '毕业诗歌': 'biye'
  };

  // ── 状态变量 ─────────────────────────────────────────────────────────────
  var _audio = new Audio();
  _audio.preload = 'auto';
  // crossOrigin 必须在设置任何 src 之前声明：远程兜底播放跨域 MP3 时，
  // 无该属性的 <audio> 被 createMediaElementSource 接管后会输出静音（CORS 污染保护）。
  // 资源站三个域名均已配置 Access-Control-Allow-Origin: *；
  // blob: URL（离线包）与同源 URL 不受影响。
  _audio.crossOrigin = 'anonymous';

  var _mode = 'once'; // 'once' | 'seq' | 'loop' | 'random'
  try {
    var saved = localStorage.getItem('sg_play_mode');
    if (saved === 'seq' || saved === 'loop' || saved === 'random' || saved === 'once') _mode = saved;
  } catch (e) {}

  var _onNavigate = null;   // function(delta) — 由外部注入，用于切歌
  var _currentSong = null;  // 当前歌曲对象
  var _currentMp3Rel = null; // 当前 MP3 相对路径（用于提示下载）
  var _catSongListRef = null; // 外部 _catSongList 引用，用于随机播放
  var _playerShown = false;   // 用户已点击播放，播放条已激活
  var _autoPlayNext = false;  // 顺序/ended 后等下一首 canplay 自动播放
  var _loadId = 0;            // 加载序号，用于丢弃过期的异步回调
  var _pitchAllowed = false;  // 当前歌曲是否允许变调（按分类是否有 gqbz 伴奏包判定）
  var _pitchCheckSeq = 0;    // 变调判定竞态序号：切歌时丢弃过期的异步判定

  // ── 播放模式：伴奏 / 欣赏 ─────────────────────────────────────────────────
  // 伴奏模式：显示变调控制，可升降调找音准
  // 欣赏模式：隐藏变调控制，纯净播放
  // 仅在有 gqbz 伴奏包的分类（d/b/c）显示切换按钮；无伴奏分类始终欣赏模式
  var _playMode = 'listen'; // 'accompany' | 'listen'，默认欣赏模式
  try {
    var savedMode = localStorage.getItem('sg_play_mode_toggle');
    if (savedMode === 'accompany') _playMode = 'accompany';
  } catch (e) {}

  // ── 变调（升/降调）────────────────────────────────────────────────────────
  var _semitones = 0;         // 当前半音偏移（-6 ~ +6）
  var _pitchController = null; // HymnalAudioTranspose controller
  try {
    var savedPitch = localStorage.getItem('sg_pitch_semitones');
    if (savedPitch !== null) _semitones = parseInt(savedPitch, 10) || 0;
  } catch (e) {}

  // ── DOM 引用（懒加载）────────────────────────────────────────────────────
  function _barEl()   { return document.getElementById('sgPlayerBar'); }
  function _playEl()  { return document.getElementById('sgPlayerPlay'); }
  function _modeEl()  { return document.getElementById('sgPlayerMode'); }
  function _titleEl() { return document.getElementById('sgPlayerTitle'); }
  function _prevEl()  { return document.getElementById('sgPlayerPrev'); }
  function _nextEl()  { return document.getElementById('sgPlayerNext'); }
  function _seekEl()  { return document.getElementById('sgPlayerSeek'); }
  function _curEl()   { return document.getElementById('sgPlayerCurTime'); }
  function _durEl()   { return document.getElementById('sgPlayerDuration'); }
  function _pitchUpEl()   { return document.getElementById('sgPlayerPitchUp'); }
  function _pitchDownEl() { return document.getElementById('sgPlayerPitchDown'); }
  function _pitchDispEl()  { return document.getElementById('sgPlayerPitchDisplay'); }
  function _modeToggleEl() { return document.getElementById('sgPlayerModeToggle'); }

  // 拖拽进度期间暂停 timeupdate 更新
  var _seeking = false;

  function _fmtTime(s) {
    if (!isFinite(s) || s < 0) return '0:00';
    var m = Math.floor(s / 60), sec = Math.floor(s % 60);
    return m + ':' + (sec < 10 ? '0' : '') + sec;
  }

  function _resetSeekBar() {
    var seek = _seekEl(); if (seek) { seek.value = 0; }
    var cur  = _curEl();  if (cur)  { cur.textContent = '0:00'; }
    var dur  = _durEl();  if (dur)  { dur.textContent = '-:--'; }
    _updateSeekFill();
  }

  function _updateSeekFill() {
    var seek = _seekEl();
    if (!seek) return;
    var pct = seek.max > 0 ? (seek.value / seek.max * 100) : 0;
    seek.style.background = 'linear-gradient(to right,var(--brand) ' + pct + '%,var(--border) ' + pct + '%)';
  }

  // ── 变调控制 ─────────────────────────────────────────────────────────────
  var PITCH_MIN = -6, PITCH_MAX = 6;

  function _fmtPitch(n) {
    if (n === 0) return '原调';
    return (n > 0 ? '+' : '') + n;
  }

  function _updatePitchDisplay() {
    var disp = _pitchDispEl();
    if (disp) disp.textContent = _fmtPitch(_semitones);
  }

  // 变调控显隐：按当前分类是否有 gqbz 伴奏包（type=mp3 且 id 以 -gqbz 结尾）判定。
  // 大本(d)/补充本(b)/唱诗人(c) 提供钢琴伴奏包故显示；其余分类（新歌颂咏 x、青年 q、儿童 e）
  // 无伴奏包，属人声演唱版，变调无意义故隐藏。
  // 隐藏时仍不重置半音数：变调是播放器级状态，切回有伴奏分类仍生效。
  // 需读 manifest 判断，异步处理并带竞态序号：切歌后丢弃过期的判定结果。
  function _updatePitchRowVisibility(letter) {
    var mySeq = ++_pitchCheckSeq;
    var row = document.getElementById('sgPlayerPitchRow');
    var modeToggle = _modeToggleEl();
    // 判定完成前先隐藏，避免上一首歌的显示残留
    if (row) row.classList.remove('visible');
    if (modeToggle) modeToggle.style.display = 'none';
    function _apply(allowed) {
      if (mySeq !== _pitchCheckSeq) return; // 已切歌，丢弃过期判定
      _pitchAllowed = !!allowed;
      // 无伴奏分类（x/q/e）下用户若停留在伴奏模式：自动回滚为欣赏模式，
      // 避免音频路径指向不存在的 -gqbz 目录。
      var rollbackListen = !allowed && _playMode === 'accompany';
      if (rollbackListen) {
        _playMode = 'listen';
        try { localStorage.setItem('sg_play_mode_toggle', 'listen'); } catch (e) {}
      }
      // 仅伴奏分类显示模式切换按钮
      if (modeToggle) {
        modeToggle.style.display = _pitchAllowed ? '' : 'none';
        _updateModeToggleBtn();
      }
      // 伴奏模式 + 有伴奏包 → 显示变调行；其余隐藏
      var showPitch = _pitchAllowed && _playMode === 'accompany';
      if (row) {
        if (showPitch) row.classList.add('visible');
        else row.classList.remove('visible');
      }
      // 已挂载变调控制器时：无伴奏模式或欣赏模式强制旁路（0 半音直通）；
      // 有伴奏版+伴奏模式则恢复保存的半音数
      if (_pitchController) {
        if (!_pitchAllowed || _playMode === 'listen') _pitchController.setSemitones(0);
        else if (_semitones !== 0) _pitchController.setSemitones(_semitones);
      }
      // 回滚伴奏模式时，若当前正在播放则重新按人声加载续播
      if (rollbackListen && _currentSong) _reloadAudioForMode(true);
    }
    if (!letter || !(win.SongResources && win.SongResources.getManifest)) {
      _apply(false); return;
    }
    // 优先读本地清单缓存（冷启动零网络）；无缓存时才按需联网取一次并落 IDB
    var manifestP = win.SongResources.getCachedManifest
      ? win.SongResources.getCachedManifest().then(function (m) {
          return m || win.SongResources.getManifest();
        })
      : win.SongResources.getManifest();
    manifestP.then(function (manifest) {
      var hasGqbz = (manifest.packs || []).some(function (p) {
        return p.type === 'mp3-gqbz' && p.bookLetter === letter;
      });
      _apply(hasGqbz);
    }).catch(function () { _apply(false); });
  }

  // 懒加载：首次调用时 attach 变调库到 _audio
  function _ensurePitchController() {
    if (_pitchController) return _pitchController;
    if (win.HymnalAudioTranspose && win.HymnalAudioTranspose.attach) {
      _pitchController = win.HymnalAudioTranspose.attach(_audio);
      // 恢复保存的半音数
      if (_semitones !== 0 && _pitchController) {
        _pitchController.setSemitones(_semitones);
      }
    }
    return _pitchController;
  }

  function _setSemitones(n) {
    n = Math.max(PITCH_MIN, Math.min(PITCH_MAX, n));
    _semitones = n;
    try { localStorage.setItem('sg_pitch_semitones', String(n)); } catch (e) {}
    _updatePitchDisplay();
    var ctrl = _ensurePitchController();
    if (ctrl) ctrl.setSemitones(n);
  }

  // 伴奏模式下升降调后从头重播：方便用户重新听变调后的效果
  function _restartPlayback() {
    if (!_audio.src) return;
    _audio.currentTime = 0;
    if (_audio.paused) _audio.play().catch(function () {});
  }

  function _pitchUp() {
    if (!_pitchAllowed || _playMode !== 'accompany') return;
    _setSemitones(_semitones + 1);
    _restartPlayback();
  }

  function _pitchDown() {
    if (!_pitchAllowed || _playMode !== 'accompany') return;
    _setSemitones(_semitones - 1);
    _restartPlayback();
  }

  // ── 播放模式切换（伴奏 / 欣赏）──────────────────────────────────────────
  function _updateModeToggleBtn() {
    var el = _modeToggleEl();
    if (!el) return;
    if (_playMode === 'accompany') {
      el.textContent = '伴奏';
      el.classList.add('active');
      el.title = '伴奏模式：可升降调找音准（点击切欣赏模式）';
    } else {
      el.textContent = '欣赏';
      el.classList.remove('active');
      el.title = '欣赏模式：纯净播放（点击切伴奏模式）';
    }
  }

  function _togglePlayMode() {
    if (!_pitchAllowed) return; // 无伴奏分类不允许切换
    _playMode = (_playMode === 'accompany') ? 'listen' : 'accompany';
    try { localStorage.setItem('sg_play_mode_toggle', _playMode); } catch (e) {}
    _updateModeToggleBtn();
    var row = document.getElementById('sgPlayerPitchRow');
    if (row) {
      if (_playMode === 'accompany' && _pitchAllowed) row.classList.add('visible');
      else row.classList.remove('visible');
    }
    // 切到欣赏模式：旁路变调；切回伴奏模式：恢复半音数
    if (_pitchController) {
      if (_playMode === 'listen') _pitchController.setSemitones(0);
      else if (_semitones !== 0) _pitchController.setSemitones(_semitones);
    }
    // 懒挂载：切到伴奏模式且有非零半音数，确保控制器已挂载
    if (_playMode === 'accompany' && _semitones !== 0 && !_pitchController) {
      _ensurePitchController();
    }
    // 核心：重新按当前模式解析并加载音频源（人声 ↔ 伴奏）
    _reloadAudioForMode(true);
  }

  /**
   * 从 MP3 相对路径提取基础分类字母（剥离 -gqbz 后缀）。
   * 例：resource/MP3/d-gqbz/0/001.mp3 → 'd'
   */
  function _mp3Letter(rel) {
    if (!rel) return null;
    var m = rel.match(/\/MP3\/([^/]+)\//);
    if (!m) return null;
    var l = m[1];
    return l.slice(-5) === '-gqbz' ? l.slice(0, -5) : l;
  }

  // 伴奏（-gqbz）音频已同步上传 CDN 文件目录，resolveAudio 返回的
  // blob:（IDB 离线缓存）与 CDN URL（在线播放）均为有效源。
  // 个别诗歌无伴奏录音（CDN 404）由 _audio error 事件兜底回滚欣赏模式。

  /**
   * 模式切换后按当前 _playMode 重新解析并加载音频源。
   * keepPlaying: 切换前正在播放则续播（保留时间点）；
   * 若目标音频不可用（如伴奏包未下载）：自动回滚到欣赏模式并 toast 提示。
   */
  function _reloadAudioForMode(keepPlaying) {
    if (!_currentSong) return;
    var wantGq = _playMode === 'accompany';
    var mp3   = _pdfToMp3(_currentSong, wantGq);
    if (!mp3) return;
    var mySeq = ++_loadId; // 使旧加载回调过期
    var resolveP = (win.SongResources && win.SongResources.resolveAudio)
      ? win.SongResources.resolveAudio(mp3)
      : Promise.resolve(null);
    resolveP.then(function (localUrl) {
      if (mySeq !== _loadId) return; // 期间又切了歌/模式，丢弃过期结果
      if (!localUrl) {
        if (wantGq) {
          // 本地无缓存且 CDN 不可达：回滚到欣赏模式，保持人声播放
          _playMode = 'listen';
          try { localStorage.setItem('sg_play_mode_toggle', 'listen'); } catch (e) {}
          _updateModeToggleBtn();
          var row = document.getElementById('sgPlayerPitchRow');
          if (row) row.classList.remove('visible');
          if (_pitchController) _pitchController.setSemitones(0);
          _toast('伴奏音频不可用，已切回欣赏模式');
        }
        return;
      }
      var wasPlaying = keepPlaying && !_audio.paused;
      var curTime = _audio.currentTime;
      _setAudioSrc(mp3, localUrl);
      if (keepPlaying && wasPlaying && isFinite(curTime)) {
        _audio.currentTime = curTime;
        _audio.play().catch(function () {});
      }
    });
  }

  // ── MP3 路径派生 ───────────────────────────────────────────────────────── ─────────────────────────────────────────────────────────
  // pdf path: "../resource/大本/0/001.pdf"
  // mp3 path: "../resource/MP3/d/0/001.mp3"（人声）
  // mp3 path: "../resource/MP3/d-gqbz/0/001.mp3"（伴奏，useGqbz=true）
  // 选辑等分类：song.mp3Path 直接给出（MP3 与 PDF 同目录同名）
  function _pdfToMp3(song, useGqbz) {
    if (!song) return null;
    if (typeof song === 'string') song = { path: song };
    if (song.mp3Path) return song.mp3Path;
    var pdfPath = song.path;
    if (!pdfPath) return null;
    var match = pdfPath.match(/^(\.\.\/resource\/)([^/]+)\/(.+)\.pdf$/);
    if (!match) return null;
    var catName = match[2];
    var letter = CAT_LETTER[catName];
    if (letter) {
      var dir = (useGqbz ? letter + '-gqbz' : letter);
      return match[1] + 'MP3/' + dir + '/' + match[3] + '.mp3';
    }
    // 无映射分类（如唱诗人选辑）：song.mp3Path 已直接给出，此兜底仅处理 mp3Path 缺失
    // 的旧数据/异常数据。唱诗人选辑 PDF 已按蓝/白分槽（xuanjiblue/、xuanjiwhite/w/），
    // MP3 仍在分册目录，同目录换扩展名不再成立，仅保留基础兜底防崩溃。
    // 若解析不到音频，后续 resolveAudio 走「本诗歌暂无音频」逻辑，不影响其他分类。
    return match[1] + catName + '/' + match[3] + '.mp3';
  }

  // 轻量 toast（复用 song-app 的 .sg-fp-toast 样式）
  function _toast(msg) {
    var t = document.createElement('div');
    t.className = 'sg-fp-toast';
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () { t.classList.add('show'); }, 10);
    setTimeout(function () {
      t.classList.remove('show');
      setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 300);
    }, 1800);
  }

  // 无本地音频时的处理：区分「整包未下载」与「整包已下载但本歌无对应音频」
  // - 整包未下载              → 提示下载
  // - 整包已下载但本歌无音频（正常：该诗歌本就没有录制）→ 置灰播放键 + 提示「本诗歌暂无音频」，不弹下载
  function _handleNoAudio(letter, shouldPlay) {
    // 清空可能残留的上一段音频 src，避免误播上一首
    try { _audio.pause(); _revokeCurrentAudioUrl(); _audio.removeAttribute('src'); _audio.load(); } catch (e) {}
    var navPlay = document.getElementById('sgBtnPlay');
    var installedP = (win.SongResources && win.SongResources.isPackInstalled)
      ? win.SongResources.isPackInstalled('mp3-' + letter)
      : Promise.resolve(false);
    installedP.then(function (installed) {
      if (installed) {
        if (navPlay) { navPlay.disabled = true; navPlay.style.opacity = '0.4'; }
        if (shouldPlay) _toast('本诗歌暂无音频');
      } else if (shouldPlay && win.SongResources && win.SongResources.promptDownload) {
        win.SongResources.promptDownload(letter, 'mp3');
      }
    });
  }

  // 伴奏音频不可用时的回退：回滚到欣赏模式并尝试加载人声版。
  // 场景：load()/updateSong() 时伴奏模式目标音频解析失败
  //（本地无缓存且 CDN 不可达 / 该分类本无伴奏包）。
  // 人声解析也失败则走既有 _handleNoAudio 提示。
  function _fallbackToListen(song, myLoadId, navPlay, shouldPlay) {
    _playMode = 'listen';
    try { localStorage.setItem('sg_play_mode_toggle', 'listen'); } catch (e) {}
    _updateModeToggleBtn();
    var row = document.getElementById('sgPlayerPitchRow');
    if (row) row.classList.remove('visible');
    if (_pitchController) _pitchController.setSemitones(0);
    if (!win.SongResources || !win.SongResources.resolveAudio) {
      if (navPlay) navPlay.style.display = '';
      if (shouldPlay) _toast('本诗歌暂无音频');
      return;
    }
    var listenMp3 = _pdfToMp3(song, false);
    if (!listenMp3) {
      if (navPlay) navPlay.style.display = '';
      return;
    }
    win.SongResources.resolveAudio(listenMp3).then(function (listenUrl) {
      if (myLoadId !== _loadId) return;
      if (!listenUrl) {
        var letter = _mp3Letter(listenMp3) || '';
        if (letter) _handleNoAudio(letter, shouldPlay);
        return;
      }
      _setAudioSrc(listenMp3, listenUrl);
      if (navPlay) navPlay.style.display = '';
      if (shouldPlay) {
        _showBar();
        _audio.play().catch(function () {});
      }
    });
  }

  // ── 播放模式切换 ─────────────────────────────────────────────────────────
  var _MODES = ['once', 'seq', 'loop', 'random'];
  var _MODE_ICONS  = { once: '单次', seq: '顺序', loop: '单循', random: '随机' };
  var _MODE_LABELS = { once: '单次播放', seq: '顺序播放', loop: '单曲循环', random: '随机播放' };

  function _saveMode() {
    try { localStorage.setItem('sg_play_mode', _mode); } catch (e) {}
  }

  function _updateModeBtn() {
    var el = _modeEl();
    if (el) {
      el.textContent = _MODE_ICONS[_mode];
      el.title = _MODE_LABELS[_mode];
    }
  }

  // ── 播放状态同步 ─────────────────────────────────────────────────────────
  function _updatePlayBtn() {
    var navBtn = document.getElementById('sgBtnPlay');
    if (!navBtn) return;
    var icon = navBtn.querySelector('.sg-bottom-icon');
    var lbl  = navBtn.querySelector('.sg-bottom-label');
    var paused = _audio.paused;
    if (icon) icon.textContent = paused ? '♪' : '⏸';
    if (lbl)  lbl.textContent  = paused ? '播放' : '暫停';
  }

  function _showBar() {
    _playerShown = true;
    var bar = _barEl();
    if (bar) bar.style.display = 'flex';
    // 每次显示都刷新标题（兜底：load 时 DOM 可能还未就绪，或 label 当时为空）
    var t = _titleEl();
    if (t && _currentSong) {
      t.textContent = _currentSong.label || _currentSong.title || '';
    }
    if (window.SongApp && window.SongApp.syncBarsClearance) window.SongApp.syncBarsClearance();
  }

  function _hideBar() {
    var bar = _barEl();
    if (bar) { bar.classList.remove('visible'); bar.style.display = 'none'; }
    _audio.pause();
    _revokeCurrentAudioUrl();
    _audio.removeAttribute('src');
    _audio.load();
    _playerShown = false;
    var navPlay = document.getElementById('sgBtnPlay');
    if (navPlay) navPlay.style.display = 'none';
    if (window.SongApp && window.SongApp.syncBarsClearance) window.SongApp.syncBarsClearance();
  }

  // ── MediaSession ─────────────────────────────────────────────────────────
  function _updateMediaSession(song) {
    if (!('mediaSession' in navigator)) return;
    if (!song) return;
    var catName = song.catName || '';
    var title = (song.label || song.title || '') + (catName ? ' — ' + catName : '');
    navigator.mediaSession.metadata = new MediaMetadata({
      title: title,
      artist: song.author ? song.author.replace(/^Lyric:/, '').replace(/\(.*?\)/, '').trim() : '诗歌',
      album: catName || '诗歌'
    });
    navigator.mediaSession.setActionHandler('play', function () {
      _audio.play().catch(function () {});
      _updatePlayBtn();
    });
    navigator.mediaSession.setActionHandler('pause', function () {
      _audio.pause();
      _updatePlayBtn();
    });
    navigator.mediaSession.setActionHandler('previoustrack', function () {
      if (_onNavigate) _onNavigate(-1);
    });
    navigator.mediaSession.setActionHandler('nexttrack', function () {
      if (_onNavigate) _onNavigate(1);
    });
  }

  // ── Audio 事件 ────────────────────────────────────────────────────────────
  _audio.addEventListener('canplay', function () {
    // 标题已在 load/updateSong 中立即设置，此处只更新导航按钮和播放状态
    var navPlay = document.getElementById('sgBtnPlay');
    if (navPlay) navPlay.style.display = '';
    _updatePlayBtn();
  });

  _audio.addEventListener('error', function () {
    // 伴奏在线地址 404 兑底：个别诗歌本无伴奏录音（resolve 阶段 CDN URL
    // 看似可用、实际不存在），加载报 error 后回滚欣赏模式并恢复人声。
    // 切歌后 _currentMp3Rel 已换为新歌人声路径，不会误触发。
    if (_playMode === 'accompany' && _currentMp3Rel &&
        _currentMp3Rel.indexOf('-gqbz') !== -1 && _currentSong) {
      _playMode = 'listen';
      try { localStorage.setItem('sg_play_mode_toggle', 'listen'); } catch (e) {}
      _updateModeToggleBtn();
      var row = document.getElementById('sgPlayerPitchRow');
      if (row) row.classList.remove('visible');
      if (_pitchController) _pitchController.setSemitones(0);
      _toast('本诗歌暂无伴奏，已切回欣赏模式');
      ++_loadId; // 使进行中的 load/updateSong 回调过期，避免旧解析结果覆盖本次回退
      var myErrSeq = _loadId;
      var gqSong = _currentSong;
      var resume = _playerShown; // 用户处于播放会话中 → 自动续播人声
      var listenMp3 = _pdfToMp3(gqSong, false);
      if (!listenMp3 || !(win.SongResources && win.SongResources.resolveAudio)) return;
      win.SongResources.resolveAudio(listenMp3).then(function (listenUrl) {
        if (myErrSeq !== _loadId) return; // 期间又切了歌，丢弃过期回退
        if (!listenUrl) return;
        _setAudioSrc(listenMp3, listenUrl);
        if (resume) {
          _showBar();
          _audio.play().catch(function () {});
        }
      });
      return;
    }
    // 其余 error：仅暂停，不隐藏导航播放按钮
    // （过期 error 无法判断归属，不能贸然隐藏/切歌）
    _audio.pause();
  });

  // ── 按模式导航（prev/next 按鈕 + ended 共用）─────────────────────────
  function _pickRandom() {
    if (!_catSongListRef || _catSongListRef.length === 0) return null;
    var curPath = _currentSong ? _currentSong.path : '';
    var candidates = _catSongListRef.filter(function (s) { return s.path !== curPath; });
    if (candidates.length === 0) candidates = _catSongListRef;
    return candidates[Math.floor(Math.random() * candidates.length)];
  }

  // autoPlay: 切歌后是否自动播放
  function _navigateByMode(fallbackDelta, autoPlay) {
    // 先设标记，再调 _onNavigate → song-app.navigateSong → updateSong
    // updateSong 内部读取 _autoPlayNext，顺序不能反（Bug 修复）
    if (autoPlay) _autoPlayNext = true;
    if (_mode === 'random') {
      var pick = _pickRandom();
      if (pick) {
        if (win.SongPlayer && win.SongPlayer._navigateTo) {
          win.SongPlayer._navigateTo(pick, autoPlay);
        }
        return;
      }
    }
    // seq / once / loop 均按顺序
    if (_onNavigate) _onNavigate(fallbackDelta);
  }

  _audio.addEventListener('ended', function () {
    if (_mode === 'once') {
      _updatePlayBtn();
    } else if (_mode === 'loop') {
      _audio.currentTime = 0;
      _audio.play().catch(function () {});
    } else {
      // seq 和 random 切歌后自动播放
      _navigateByMode(1, true);
    }
  });

  _audio.addEventListener('play', _updatePlayBtn);
  _audio.addEventListener('pause', _updatePlayBtn);

  // play 事件时解锁 AudioContext（移动端需用户手势内恢复），
  // 并补挂载变调控制器：刷新后从 localStorage 恢复的非零半音数
  // 不会主动触发懒加载挂载，导致「显示 +3 实际播原调」的不一致。
  // 借 play 时机（肯定有声音要播）补挂载，保证 UI 与 DSP 一致。
  _audio.addEventListener('play', function () {
    if (win.HymnalAudioTranspose && win.HymnalAudioTranspose.resume) {
      win.HymnalAudioTranspose.resume();
    }
    // 仅伴奏模式且有非零半音数时补挂载变调控制器
    if (_pitchAllowed && _playMode === 'accompany' && _semitones !== 0 && !_pitchController) _ensurePitchController();
  });

  _audio.addEventListener('timeupdate', function () {
    if (_seeking) return;
    var seek = _seekEl(), cur = _curEl();
    if (seek) seek.value = _audio.currentTime;
    if (cur)  cur.textContent = _fmtTime(_audio.currentTime);
    _updateSeekFill();
  });

  _audio.addEventListener('loadedmetadata', function () {
    var seek = _seekEl(), dur = _durEl();
    if (seek) { seek.max = _audio.duration || 100; seek.value = 0; }
    if (dur)  dur.textContent = _fmtTime(_audio.duration);
    _updateSeekFill();
  });

  _audio.addEventListener('durationchange', function () {
    var seek = _seekEl(), dur = _durEl();
    if (seek) seek.max = _audio.duration || 100;
    if (dur)  dur.textContent = _fmtTime(_audio.duration);
  });

  // ── 公开 API ──────────────────────────────────────────────────────────────

  /**
   * load(song, autoPlay, onNavigate, catSongList)
   * song        — 歌曲对象 {path, label, title, author, catName, ...}
   * autoPlay    — 是否自动播放
   * onNavigate  — function(delta) 上/下首回调（单曲模式时 delta = ±1）
   * catSongList — 当前分类列表引用（随机播放需要）
   */
  // 释放当前音频的 Blob URL（切歌/清空时调用，避免 MP3 Blob 内存累积）
  function _revokeCurrentAudioUrl() {
    try {
      var old = _audio.src;
      if (old && old.indexOf('blob:') === 0 && win.SongResources && win.SongResources.revokeUrl) {
        win.SongResources.revokeUrl(old);
      }
    } catch (e) {}
  }

  function _setAudioSrc(mp3RelPath, srcUrl) {
    var oldUrl = _audio.src || '';
    _currentMp3Rel = mp3RelPath;
    // 重复打开同一首歌时 srcUrl 与当前 src 相同：若仍按「撤销旧 URL → 赋回同一 URL」的顺序执行，
    // 音频元素会去加载一个已被 revoke 的 blob，永久进入 MEDIA_ELEMENT_ERROR: Format error 的静默状态
    // （表现为点什么播都没声音）。此处相同 URL 直接复用，不再重设。
    if (srcUrl && oldUrl === srcUrl) {
      if (!_audio.error && _audio.readyState >= 1) return; // 音频仍完好，保持现状（播放由调用方发起）
      // 已失效（blob 被系统回收）：撤销缓存映射并重新解析出一份新的 blob URL
      var wasPlaying = !_audio.paused;
      var fixId = _loadId;
      _audio.pause();
      if (win.SongResources && win.SongResources.revokeUrl) win.SongResources.revokeUrl(srcUrl);
      var rep = (win.SongResources && win.SongResources.resolveAudio)
        ? win.SongResources.resolveAudio(mp3RelPath)
        : Promise.resolve(null);
      rep.then(function (u) {
        if (!u || u === srcUrl) return; // 解析不出新地址：保持静默，由调用方的无音频分支处理
        if (fixId !== _loadId) return;  // 期间已切歌，丢弃过期结果
        _setAudioSrc(mp3RelPath, u);
        if (wasPlaying) _audio.play().catch(function () {});
      });
      return;
    }
    _audio.pause();
    _audio.src = srcUrl;
    _audio.load();
    // 先赋新 src 再撤销旧 blob：撤销在前会让当前正在使用的 blob 提前失效
    if (oldUrl && oldUrl.indexOf('blob:') === 0 && win.SongResources && win.SongResources.revokeUrl) {
      win.SongResources.revokeUrl(oldUrl);
    }
  }

  // 回前台恢复（由 Capacitor appStateChange 调用）：Blob URL 可能被系统回收，重新解析并续播
  function onResume() {
    try {
      if (!_currentMp3Rel) return;
      var wasPlaying = !_audio.paused;
      // src 仍有效：直接续播；否则重新解析音频
      var srcValid = _audio.src && _audio.readyState >= 2;
      if (srcValid) {
        if (wasPlaying) _audio.play().catch(function () {});
        return;
      }
      var resumeP = (win.SongResources && win.SongResources.resolveAudio)
        ? win.SongResources.resolveAudio(_currentMp3Rel)
        : Promise.resolve(null);
      resumeP.then(function (localUrl) {
        if (!localUrl) { _hideBar(); return; } // 音频不可用：隐藏播放条，与 updateSong 的 !localUrl 分支对齐
        _setAudioSrc(_currentMp3Rel, localUrl);
        if (wasPlaying) {
          var onReady = function () {
            _audio.removeEventListener('canplay', onReady);
            _audio.play().catch(function () {});
          };
          _audio.addEventListener('canplay', onReady);
          // 兜底：5 秒内未 canplay 则清理监听，避免累积残留
          setTimeout(function () { _audio.removeEventListener('canplay', onReady); }, 5000);
        }
      });
    } catch (e) {}
  }

  function load(song, autoPlay, onNavigate, catSongList) {
    _onNavigate = onNavigate || null;
    _catSongListRef = catSongList || null;
    _autoPlayNext = false; // load 是全新打开（非导航切歌），清除可能残留的标记
    var mp3 = _pdfToMp3(song, _playMode === 'accompany');
    if (!mp3) { _hideBar(); return; }
    // 变调控显隐：按当前歌曲分类是否有 gqbz 伴奏包判定（异步）
    _updatePitchRowVisibility(_mp3Letter(mp3));
    _currentSong = song;
    var myLoadId = ++_loadId;
    var t = _titleEl();
    if (t) t.textContent = song.label || song.title || '';
    _playerShown = false;
    var bar = _barEl();
    if (bar) { bar.classList.remove('visible'); bar.style.display = 'none'; }
    if (window.SongApp && window.SongApp.syncBarsClearance) window.SongApp.syncBarsClearance();
    _resetSeekBar();
    _updateMediaSession(song);
    var resolveP = (win.SongResources && win.SongResources.resolveAudio)
      ? win.SongResources.resolveAudio(mp3)
      : Promise.resolve(null);
    resolveP.then(function (localUrl) {
      // 丢弃过期回调：如果期间又切了歌，本次结果不再生效
      if (myLoadId !== _loadId) return;
      var navPlay = document.getElementById('sgBtnPlay');
      if (navPlay) { navPlay.disabled = false; navPlay.style.opacity = ''; }
      if (!localUrl) {
        // 无本地音频且 CDN 不可达：清空上一首残留 src（避免误播）
        try { _audio.pause(); _revokeCurrentAudioUrl(); _audio.removeAttribute('src'); _audio.load(); } catch (e) {}
        if (navPlay) navPlay.style.display = '';
        // 伴奏模式目标（-gqbz 路径）解析失败 → 回滚欣赏模式并加载人声
        if (mp3.indexOf('-gqbz') !== -1) {
          _fallbackToListen(song, myLoadId, navPlay, false);
          return;
        }
        // 其余：按「整包是否已下载」决定提示
        var _letter = _mp3Letter(mp3) || '';
        if (_letter) _handleNoAudio(_letter, false);
        return;
      }
      _setAudioSrc(mp3, localUrl);
      // 主动显示播放按钮，不依赖 canplay（canplay 作为兜底再次确认）
      if (navPlay) navPlay.style.display = '';
      if (autoPlay) {
        _showBar();
        _audio.play().catch(function () {});
      }
    });
  }

  /**
   * updateSong(song, catSongList, autoPlay)
   * 切歌时更新 src。若 wasPlaying 或 autoPlay 则自动播放。
   */
  function updateSong(song, catSongList, autoPlay) {
    if (catSongList) _catSongListRef = catSongList;
    var mp3 = _pdfToMp3(song, _playMode === 'accompany');
    if (!mp3) { _hideBar(); return; }
    // 变调控显隐：按当前歌曲分类是否有 gqbz 伴奏包判定（异步）
    var _lm0 = _mp3Letter(mp3); _updatePitchRowVisibility(_lm0);
    var wasPlaying = !_audio.paused;
    var shouldPlay = wasPlaying || !!autoPlay || _autoPlayNext;
    _autoPlayNext = false;
    _currentSong = song;
    var myLoadId = ++_loadId;
    var t = _titleEl();
    if (t) t.textContent = song.label || song.title || '';
    if (!shouldPlay) {
      _playerShown = false;
      var bar = _barEl();
      if (bar) { bar.classList.remove('visible'); bar.style.display = 'none'; }
      if (window.SongApp && window.SongApp.syncBarsClearance) window.SongApp.syncBarsClearance();
    } else {
      _showBar();
    }
    _resetSeekBar();
    _updateMediaSession(song);
    var resolveP = (win.SongResources && win.SongResources.resolveAudio)
      ? win.SongResources.resolveAudio(mp3)
      : Promise.resolve(null);
    resolveP.then(function (localUrl) {
      // 丢弃过期回调
      if (myLoadId !== _loadId) return;
      var navPlay = document.getElementById('sgBtnPlay');
      if (navPlay) { navPlay.disabled = false; navPlay.style.opacity = ''; }
      if (!localUrl) {
        if (navPlay) navPlay.style.display = '';
        // 伴奏模式目标（-gqbz 路径）解析失败 → 回滚进欣赏模式并加载人声
        if (mp3.indexOf('-gqbz') !== -1) {
          _fallbackToListen(song, myLoadId, navPlay, shouldPlay);
          return;
        }
        var letter = _mp3Letter(mp3);
        if (letter) _handleNoAudio(letter, shouldPlay);
        return;
      }
      _setAudioSrc(mp3, localUrl);
      // 主动显示播放按钮
      if (navPlay) navPlay.style.display = '';
      if (shouldPlay) {
        _audio.addEventListener('canplay', function _once() {
          _audio.removeEventListener('canplay', _once);
          _audio.play().catch(function () {});
        });
      }
    });
  }

  function togglePlay() {
    if (_audio.paused) {
      if (!_audio.src) {
        if (_currentSong) {
          var mp3 = _pdfToMp3(_currentSong, _playMode === 'accompany');
          var letter = _mp3Letter(mp3);
          if (letter) _handleNoAudio(letter, true);
        }
        return;
      }
      _showBar();
      _audio.play().catch(function () {});
    } else {
      _audio.pause();
    }
  }

  function _getCatLetter(song) {
    if (!song || !song.path) return null;
    var m = song.path.match(/\/resource\/([^\/]+)\//); 
    if (!m) return null;
    var CAT_LETTER_MAP = { '大本':'d','补充本':'b','新歌颂咏':'x','青年诗歌':'q','儿童诗歌':'e','唱诗人':'c' };
    return CAT_LETTER_MAP[m[1]] || null;
  }

  function toggleMode() {
    var idx = _MODES.indexOf(_mode);
    _mode = _MODES[(idx + 1) % _MODES.length];
    _saveMode();
    _updateModeBtn();
  }

  /** 由 song-app.js 调用，在 buildViewer 之后初始化按钮事件 */
  function initControls() {
    _updateModeBtn();
    _updatePlayBtn();

    var modeBtn = _modeEl();
    if (modeBtn) modeBtn.addEventListener('click', toggleMode);

    var prevBtn = _prevEl();
    if (prevBtn) prevBtn.addEventListener('click', function () {
      _navigateByMode(-1, false);
    });

    var nextBtn = _nextEl();
    if (nextBtn) nextBtn.addEventListener('click', function () {
      _navigateByMode(1, false);
    });

    // 进度条 seek
    var seekEl = _seekEl();
    if (seekEl) {
      seekEl.addEventListener('touchstart', function () { _seeking = true; }, { passive: true });
      seekEl.addEventListener('mousedown',  function () { _seeking = true; });
      seekEl.addEventListener('input', function () {
        var cur = _curEl();
        if (cur) cur.textContent = _fmtTime(parseFloat(seekEl.value));
        _updateSeekFill();
      });
      seekEl.addEventListener('change', function () {
        _audio.currentTime = parseFloat(seekEl.value);
        _seeking = false;
        _updateSeekFill();
      });
      seekEl.addEventListener('touchend', function () {
        _audio.currentTime = parseFloat(seekEl.value);
        _seeking = false;
        _updateSeekFill();
      });
      // touchcancel：系统中断触摸时恢复进度条，防止 _seeking 卡死
      seekEl.addEventListener('touchcancel', function () {
        _seeking = false;
        var seek = _seekEl();
        if (seek && isFinite(_audio.currentTime)) seek.value = _audio.currentTime;
        var cur = _curEl();
        if (cur) cur.textContent = _fmtTime(_audio.currentTime);
        _updateSeekFill();
      });
    }

    // 升降调按钮
    var pitchUpBtn = _pitchUpEl();
    if (pitchUpBtn) pitchUpBtn.addEventListener('click', _pitchUp);
    var pitchDownBtn = _pitchDownEl();
    if (pitchDownBtn) pitchDownBtn.addEventListener('click', _pitchDown);
    _updatePitchDisplay();

    // 伴奏/欣赏模式切换
    var modeToggleBtn = _modeToggleEl();
    if (modeToggleBtn) modeToggleBtn.addEventListener('click', _togglePlayMode);
    _updateModeToggleBtn();
  }

  // ── 内部：随机导航到指定 song（song-app 注入）──────────────────────────
  function _navigateTo(song) {
    // 由外部覆盖：song-app.js 在初始化时设置此函数
  }

  win.SongPlayer = {
    load: load,
    updateSong: updateSong,
    togglePlay: togglePlay,
    toggleMode: toggleMode,
    initControls: initControls,
    isActive: function () { return _playerShown; },
    onResume: onResume,
    cancelAutoPlay: function () { _autoPlayNext = false; },
    _navigateTo: _navigateTo,   // 由 song-app 覆盖
    registerCat: function (name, letter) { CAT_LETTER[name] = letter; },
    setSemitones: _setSemitones,
    getSemitones: function () { return _semitones; },
    togglePlayMode: _togglePlayMode,
    getPlayMode: function () { return _playMode; },
  };

})(window);
