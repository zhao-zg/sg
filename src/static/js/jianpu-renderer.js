/* ============================================================
   jianpu-renderer.js — 简谱渲染器（零依赖 ES5）
   window.CXJianpu.render(container, data, opts) → handle
     data = pack-jianpu.py 产出的 v4 单版本 JSON：
           {v:4, book, no, meta, systems, verseTexts?, choruses?, repeatPages?}
           （蓝版逐节展开为基底 + 白版和弦（音符序列对齐映射）/多节词/出处/标题合入；
             歌词/文本已打包期统一转为简体；meta.title 歌名来自歌曲索引全量补全；
             verseTexts[]{verse?,page?,text,chorus?}，choruses[]=去重后的副歌文本，
             vt.chorus 为 choruses 下标：同曲多联可共用一段副歌，也可各用不同副歌）
           兼容 v3 {editions:{blue,white}} 与 v2 单谱面
     opts.edition（仅兼容 v3 数据用）'blue'（默认）| 'white' | 'auto'
   数据契约（见 tools/pack-jianpu.py）：
     meta{key,mode,time,timeInferred,title,ref}
     systems[]{verse,repeatOf,openEnd,notes,bars,syls,slurs,marks,chords}
       notes[]{n,o,u,d,dot,hold,r,acc,trip,mk:[ferm|endN]}   n:0-7，o:±八度，u:减时线，hold:增时线
       bars[]{at,t:bar|end|rstart|rend}   at = 该索引音符之后画线（0 = 行首线）
       syls[]{c,i}  slurs[]{f,t,dir:up|down}  chords[{c,i}]（白版）
       marks[]{g,i}（蓝版三连音 g='three'；其余结构残迹不渲染）
   渲染策略：按识别排版直出——一个系统（识别出的一行）渲染为一行 .jp-line，不再自行
   重排分行；openEnd 连段仍组成同段落（跨行弧线/三连音覆盖层用段内 SVG，按 offsetLeft/Top 计算几何）。
   ============================================================ */
(function () {
  'use strict';

  var win = window;
  var SVG_NS = 'http://www.w3.org/2000/svg';

  // ── 常量 ──────────────────────────────────────────────────────────────────

  var ACC_GLYPH = { '#': '\u266F', 'b': '\u266D', 'n': '\u266E' };  // ♯ ♭ ♮

  // ── DOM 工具 ──────────────────────────────────────────────────────────────

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.appendChild(document.createTextNode(text));
    return e;
  }
  function svgEl(tag) {
    return document.createElementNS(SVG_NS, tag);
  }
  function repeatStr(s, n) {
    var out = '';
    for (var i = 0; i < n; i++) out += s;
    return out;
  }

  // ── 数据准备 ──────────────────────────────────────────────────────────────

  /** 数据有效性（v3 双版本或 v2 单谱面）：供调用方决定简谱入口显隐 */
  function validData(data) {
    if (!data) return false;
    if (data.editions) {
      var e = data.editions;
      return !!((e.blue && e.blue.systems && e.blue.systems.length) ||
                (e.white && e.white.systems && e.white.systems.length));
    }
    return !!(data.systems && data.systems.length);
  }

  /** 选择渲染版本：v3 editions 按 opts.edition 取（缺版回退另一版）；v2 单谱面兼容 */
  function pickEdition(data, want) {
    if (!data) return null;
    if (data.editions) {
      var eds = data.editions;
      var ed;
      if (want === 'white') ed = eds.white || eds.blue;
      else if (want === 'blue') ed = eds.blue || eds.white;
      else ed = eds.blue || eds.white;
      if (ed && ed.systems && ed.systems.length) return ed;
      return null;
    }
    if (data.systems && data.systems.length) return data; // v2 旧数据
    return null;
  }

  /** 按音符索引聚合（syls 连字 / chords 首个） */
  function indexBy(list, key, val) {
    var m = {};
    (list || []).forEach(function (x) {
      var k = x[key];
      if (k === undefined) return;
      if (val) { if (m[k] === undefined) m[k] = x[val]; }
      else { (m[k] = m[k] || []).push(x); }
    });
    return m;
  }

  /** 系统按 bars 切小节：返回 {leading:[bar], measures:[{from,to,bars}]} */
  function splitMeasures(sys) {
    var notes = sys.notes || [];
    var byAt = {};
    (sys.bars || []).forEach(function (b) {
      if (typeof b.at !== 'number') return;
      (byAt[b.at] = byAt[b.at] || []).push(b);
    });
    var ats = [];
    for (var k in byAt) ats.push(parseInt(k, 10));
    ats.sort(function (a, b) { return a - b; });

    var leading = byAt[0] || null;
    var measures = [];
    var cur = 0;
    for (var i = 0; i < ats.length; i++) {
      var at = ats[i];
      if (at <= cur) continue;                 // 行首线单独处理
      if (at > notes.length) at = notes.length;
      measures.push({ from: cur, to: at - 1, bars: byAt[ats[i]] });
      cur = at;
      if (cur >= notes.length) break;
    }
    if (cur < notes.length) measures.push({ from: cur, to: notes.length - 1, bars: null });
    return { leading: leading, measures: measures };
  }

  // ── 元素构建 ──────────────────────────────────────────────────────────────

  /** 小节线（含反复号/终止线），返回 DocumentFragment */
  function makeBar(t) {
    var frag = document.createDocumentFragment();
    var dots = el('span', 'jp-rd');
    var bar = el('span', 'jp-bar');
    if (t === 'end') { frag.appendChild(bar); frag.appendChild(el('span', 'jp-bar')); }
    else if (t === 'rstart') { frag.appendChild(bar); frag.appendChild(dots); }
    else if (t === 'rend') { frag.appendChild(dots); frag.appendChild(bar); frag.appendChild(el('span', 'jp-bar')); }
    else { frag.appendChild(bar); }
    return frag;
  }

  /** 八度点列（o>0 高音点在上，o<0 低音点在下；圆点由 CSS 绘制，尺寸随字号缩放） */
  function makeOctDots(count) {
    var s = el('span', 'jp-oct');
    for (var i = 0; i < count; i++) s.appendChild(el('i'));
    return s;
  }

  /** 音符格：.jp-n 列 = [上方标注(绝对定位)] [高音点(绝对定位)]
   *  .jp-body 固定高度 = 行=acc+数字+附点+增时线 → 减时线 → 低音点
   *  （以带低音点+减时线的标准预留固定高度，保证歌词都落在同一水平线）→ .jp-syl */
  function makeNote(note, sylChars, chord) {
    var wrap = el('span', 'jp-n');
    var n = (note && typeof note.n === 'number') ? note.n : 0;
    var o = (note && note.o) || 0;
    var rest = n === 0;

    // 上方标注（和弦 / 停留号 / 房子号）——绝对定位，不参与行高
    var hasAbv = chord || (note && note.mk && note.mk.length);
    if (hasAbv) {
      var abv = el('span', 'jp-abv');
      if (chord) abv.appendChild(el('span', 'jp-ch', chord));
      if (note.mk) {
        for (var mi = 0; mi < note.mk.length; mi++) {
          var g = note.mk[mi];
          if (g === 'ferm') abv.appendChild(el('span', 'jp-ferm'));
          else if (/^end\d+$/.test(g)) abv.appendChild(el('span', 'jp-endl', g.slice(3) + '.'));
        }
      }
      wrap.appendChild(abv);
    }

    if (o > 0 && !rest) {
      var hi = makeOctDots(o);
      hi.className = 'jp-oct-hi';
      wrap.appendChild(hi);
    }

    // 数字行
    var dig = el('span', 'jp-dig');
    if (note && note.hold) dig.className += ' jp-has-hold';
    if (note && note.acc) dig.appendChild(el('span', 'jp-acc', ACC_GLYPH[note.acc] || note.acc));
    dig.appendChild(el('span', 'jp-num', rest ? '0' : String(n)));
    if (note && note.dot) {
      // 附点：与八度点/延长点一致，统一由 CSS 绘制圆点（尺寸统一走 --jp-dot）
      var dotEl = el('span', 'jp-dot');
      for (var di = 0; di < note.dot; di++) dotEl.appendChild(el('i'));
      dig.appendChild(dotEl);
    }
    if (note && note.hold) {
      // 增时线按拍分段：短横用 CSS 画（宽度/间距可控，避免字形过宽粘连）；>8 连增回退紧凑防溢出
      var holdEl = el('span', 'jp-hold');
      var compactHold = note.hold > 8;
      for (var hu = 0; hu < note.hold; hu++) {
        holdEl.appendChild(compactHold ? el('i', 'jp-hold-c', '\u2014') : el('i', 'jp-hold-u'));
      }
      dig.appendChild(holdEl);
    }
    wrap.appendChild(dig);

    // 谱面主体：数字行 + 减时线（在低音点之上）+ 低音点；固定高度让下方歌词保持平行
    var body = el('span', 'jp-body');
    body.appendChild(dig);
    var u = (note && note.u) || 0;
    for (var ui = 0; ui < u && ui < 3; ui++) body.appendChild(el('span', 'jp-und'));

    if (o < 0 && !rest) {
      var lo = makeOctDots(-o);
      lo.className = 'jp-oct-lo';
      body.appendChild(lo);
    }
    wrap.appendChild(body);

    if (sylChars) wrap.appendChild(el('span', 'jp-syl', sylChars));
    return { wrap: wrap, dig: dig };
  }

  // ── 系统 → 段落 ──────────────────────────────────────────────────────────

  /** 把一个系统追加进段落（含小节切分 / 覆盖层规格收集） */
  function appendSystem(para, sys) {
    var notes = sys.notes || [];
    var base = para.noteEls.length;

    var sylMap = indexBy(sys.syls, 'i');
    var chordMap = indexBy(sys.chords, 'i', 'c');

    // 歌词字按索引拼接
    var sylChars = {};
    for (var sk in sylMap) {
      var chars = '';
      for (var sc = 0; sc < sylMap[sk].length; sc++) chars += sylMap[sk][sc].c || '';
      sylChars[sk] = chars;
    }

    var split = splitMeasures(sys);
    // 按识别排版：一个系统 = 原谱识别出的一行，不再自行重排分行
    var lineEl = el('span', 'jp-line');
    if (split.leading) lineEl.appendChild(makeBar(split.leading[0].t));

    var sysNotes = [];  // 本系统内的音符元素（供 syl 越界保护）
    for (var m = 0; m < split.measures.length; m++) {
      var meas = split.measures[m];
      var mEl = el('span', 'jp-m');
      var mBeats = 0;
      for (var ib = meas.from; ib <= meas.to; ib++) mBeats += (notes[ib] && notes[ib].d) || 0;
      mEl._beats = mBeats;
      for (var i = meas.from; i <= meas.to; i++) {
        var built = makeNote(notes[i], sylChars[i], chordMap[i]);
        built.wrap._beats = (notes[i] && notes[i].d) || 0;
        mEl.appendChild(built.wrap);
        para.noteEls.push(built);
        sysNotes.push(built);
      }
      lineEl.appendChild(mEl);
      if (meas.bars) {
        for (var b = 0; b < meas.bars.length; b++) lineEl.appendChild(makeBar(meas.bars[b].t));
      }
    }
    para.el.appendChild(lineEl);

    // ── 覆盖层规格（索引 = 段内全局，跨系统累加 base）──
    // 延音/连线弧
    (sys.slurs || []).forEach(function (sl) {
      var f = base + (sl.f | 0), t = base + (sl.t | 0);
      if (f !== t && f >= base && t >= base &&
          f < para.noteEls.length && t < para.noteEls.length) {
        para.overlays.push({ type: 'slur', a: f, b: t, dir: sl.dir });
      }
    });
    // 三连音：蓝版 marks g='three'（3 音符组）；白版连续 trip:1 音符组
    (sys.marks || []).forEach(function (mk) {
      if (mk.g !== 'three') return;
      var a = base + (mk.i | 0);
      if (a < para.noteEls.length) {
        para.overlays.push({ type: 'trip', a: a, b: Math.min(a + 2, para.noteEls.length - 1) });
      }
    });
    var runStart = -1;
    for (var ti = 0; ti <= notes.length; ti++) {
      var isTrip = ti < notes.length && notes[ti] && notes[ti].trip;
      if (isTrip && runStart < 0) runStart = ti;
      if (!isTrip && runStart >= 0) {
        if (ti - 1 > runStart) {
          para.overlays.push({ type: 'trip',
            a: base + runStart, b: base + ti - 1 });
        }
        runStart = -1;
      }
    }
  }

  // ── 覆盖层绘制（布局后几何计算）──────────────────────────────────────────

  /** 元素相对段落（.jp-sys）的坐标：.jp-n 是 position:relative，
   *  需沿 offsetParent 链逐级累加（.jp-n → .jp-sys） */
  function posRel(el, ancestor) {
    var x = 0, y = 0;
    while (el && el !== ancestor) {
      x += el.offsetLeft;
      y += el.offsetTop;
      el = el.offsetParent;
    }
    return { x: x, y: y };
  }

  function drawOverlay(para) {
    var svg = para.svg;
    var w = para.el.offsetWidth, h = para.el.offsetHeight;
    if (!w || !h) return;
    svg.setAttribute('width', w);
    svg.setAttribute('height', h);
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    var em = parseFloat(win.getComputedStyle(para.el).fontSize) || 16;
    var els = para.noteEls;

    para.overlays.forEach(function (sp) {
      var A = els[sp.a], B = els[sp.b];
      if (!A || !B) return;
      var pa = posRel(A.dig, para.el), pb = posRel(B.dig, para.el);
      var ax = pa.x + A.dig.offsetWidth / 2;
      var bx = pb.x + B.dig.offsetWidth / 2;
      var aTop = pa.y, bTop = pb.y;
      var aBot = aTop + A.dig.offsetHeight, bBot = bTop + B.dig.offsetHeight;

      if (sp.type === 'slur') {
        var addArc = function (dPath) {
          var pth = svgEl('path');
          pth.setAttribute('d', dPath);
          pth.setAttribute('fill', 'none');
          pth.setAttribute('stroke', 'var(--text)');
          pth.setAttribute('stroke-width', '1.2');
          svg.appendChild(pth);
        };
        if (sp.dir === 'down') {
          var yA = aBot + 0.14 * em, yB = bBot + 0.14 * em;
          addArc('M' + ax + ',' + yA + ' Q' + (ax + bx) / 2 + ',' +
            (Math.max(aBot, bBot) + 0.62 * em) + ' ' + bx + ',' + yB);
        } else if (Math.abs(bTop - aTop) > 0.55 * em) {
          // 跨行连音线（flex 换行）：按乐谱记法拆两段——前半段到行末 + 后半段从行首起，
          // 避免一条弧斜跨两行文字
          var yA2 = aTop - 0.24 * em, yB2 = bTop - 0.24 * em;
          var xr = (para.el.clientWidth || w) - 0.2 * em;
          var xl = 0.2 * em;
          addArc('M' + ax + ',' + yA2 + ' Q' + (ax + xr) / 2 + ',' + (yA2 - 0.5 * em) +
            ' ' + xr + ',' + yA2);
          addArc('M' + xl + ',' + yB2 + ' Q' + (xl + bx) / 2 + ',' + (yB2 - 0.5 * em) +
            ' ' + bx + ',' + yB2);
        } else {
          var y = Math.min(aTop, bTop) - 0.22 * em;
          addArc('M' + ax + ',' + (aTop - 0.24 * em) + ' Q' + (ax + bx) / 2 + ',' + (y - 0.62 * em) +
            ' ' + bx + ',' + (bTop - 0.24 * em));
        }
      } else { // trip：括线 + 「3」
        var ly = Math.min(aTop, bTop) - 0.78 * em;
        var lx1 = pa.x, lx2 = pb.x + B.dig.offsetWidth;
        var tick = 0.14 * em;
        var ln = svgEl('path');
        ln.setAttribute('d', 'M' + lx1 + ',' + (ly + tick) + ' L' + lx1 + ',' + ly +
          ' L' + lx2 + ',' + ly + ' L' + lx2 + ',' + (ly + tick));
        ln.setAttribute('fill', 'none');
        ln.setAttribute('stroke', 'var(--text)');
        ln.setAttribute('stroke-width', '1');
        svg.appendChild(ln);
        var t3 = svgEl('text');
        t3.setAttribute('x', (lx1 + lx2) / 2);
        t3.setAttribute('y', ly - 0.12 * em);
        t3.setAttribute('text-anchor', 'middle');
        t3.setAttribute('fill', 'var(--text)');
        t3.setAttribute('style', 'font-size:' + (0.55 * em) + 'px;font-weight:600');
        t3.appendChild(document.createTextNode('3'));
        svg.appendChild(t3);
      }
    });
  }

  // ── 主渲染 ────────────────────────────────────────────────────────────────

  function render(container, data, opts) {
    opts = opts || {};
    if (!container) return null;
    var ed = pickEdition(data, opts.edition || 'blue');
    if (!ed) return null;

    var root = el('div', 'jp-score');

    // 头部：序号 + 歌名（序号取索引 no/book，与歌曲列表/原谱一致的曲目编号）
    var meta = data.meta || ed.meta || {};
    var noText = '';
    var rawNo = (data.no !== undefined && data.no !== null && data.no !== '') ? data.no : ed.no;
    if (rawNo !== undefined && rawNo !== null && rawNo !== '') {
      noText = String(rawNo);
      if (/^-\d+$/.test(noText)) noText = '\u9644' + noText.slice(1);
    }
    if (meta.title || noText) {
      var titleEl = el('div', 'jp-title');
      if (noText) titleEl.appendChild(el('span', 'jp-no', noText));
      if (meta.title) {
        var titleWrap = el('span', 'jp-title-text');
        if (meta.titleRuns && meta.titleRuns.length) {
          for (var tr = 0; tr < meta.titleRuns.length; tr++) {
            var run = meta.titleRuns[tr] || {};
            var seg = el('span', 'jp-title-seg' + (run.b ? ' jp-title-strong' : ''),
                         String(run.t || '').replace('\u8abf', '\u8c03'));
            titleWrap.appendChild(seg);
          }
        } else {
          titleWrap.appendChild(document.createTextNode(String(meta.title).replace('\u8abf', '\u8c03')));
        }
        titleEl.appendChild(titleWrap);
      }
      root.appendChild(titleEl);
    }
    var headParts = [];
    var modeText = meta.mode ? String(meta.mode).replace('\u8abf', '\u8c03') : '';
    var keyRaw = meta.key ? String(meta.key) : '';
    if (keyRaw && modeText && /^[#b]?[A-G]$/.test(keyRaw)) {
      // 页头按原谱写法：降A大调 / 升C小调（而非 1=♭A　大调）
      var kPrefix = keyRaw.charAt(0) === 'b' ? '\u964D' : (keyRaw.charAt(0) === '#' ? '\u5347' : '');
      var kNote = kPrefix ? keyRaw.slice(1) : keyRaw;
      headParts.push(kPrefix + kNote + modeText);
    } else {
      if (meta.key) {
        var kd = keyRaw.replace(/^b/, '\u266D').replace(/^#/, '\u266F');
        headParts.push('1=' + kd);
      }
      if (modeText) headParts.push(modeText);
    }
    if (meta.time && meta.time.length === 2) headParts.push(meta.time[0] + '/' + meta.time[1]);
    if (headParts.length) root.appendChild(el('div', 'jp-head', headParts.join('\u3000\u3000')));

    // 多联（逐节展开）判定：有多个 verse 时每联开头加序号标识
    var verseSet = {};
    var verseCount = 0;
    for (var vs = 0; vs < ed.systems.length; vs++) {
      var vSys = ed.systems[vs];
      if (vSys && vSys.verse !== undefined && vSys.verse !== null && !verseSet[vSys.verse]) {
        verseSet[vSys.verse] = 1;
        verseCount++;
      }
    }

    // 段落（openEnd 连段：上一系统 openEnd 时本系统接续同段；换联强制另起一段）
    var paras = [];
    var prevOpen = false;
    var curVerse = null;
    for (var si = 0; si < ed.systems.length; si++) {
      var sys = ed.systems[si];
      if (!sys || !sys.notes || !sys.notes.length) continue;
      var newStanza = false;
      if (sys.verse !== undefined && sys.verse !== null && sys.verse !== curVerse) {
        curVerse = sys.verse;
        newStanza = true;
      }
      var para;
      if (!paras.length || !prevOpen || newStanza) {
        para = { el: el('span', 'jp-sys'), noteEls: [], overlays: [] };
        para.svg = svgEl('svg');
        para.svg.setAttribute('class', 'jp-ov');
        para.el.appendChild(para.svg);
        paras.push(para);
        root.appendChild(para.el);
      } else {
        para = paras[paras.length - 1];
      }
      appendSystem(para, sys);
      // 多联序号放第一行左边（纯文本，无背景/边框）
      if (newStanza && verseCount > 1) {
        var firstLine = para.el.querySelector('.jp-line');
        if (firstLine) {
          firstLine.insertBefore(el('span', 'jp-stanza-no', String(curVerse) + '.'), firstLine.firstChild);
        }
      }
      prevOpen = !!sys.openEnd;
    }

    // 多节歌词文本（白版常见；蓝版通常为空）
    // 数据契约：verseTexts[]{verse?,page?,text,chorus?}，choruses[]=去重后的副歌文本；
    // vt.chorus 指向 choruses 下标（同曲多联共用一段副歌 / 不同联用不同副歌）。
    var vts = ed.verseTexts || [];
    var choruses = ed.choruses || [];
    if (vts.length) {
      var vtWrap = el('div', 'jp-vts');
      var addFu = function (chorusText) {
        // 副 单独一行标签（与序号同样式）
        var fuLabel = el('p', 'jp-vt jp-vt-fu-label');
        fuLabel.appendChild(el('b', 'jp-vt-no', '\u526F'));
        vtWrap.appendChild(fuLabel);
        // 副歌歌词缩进
        var fuText = el('p', 'jp-vt jp-vt-fu-text');
        fuText.appendChild(document.createTextNode(chorusText));
        vtWrap.appendChild(fuText);
      };
      for (var vi = 0; vi < vts.length; vi++) {
        var vt = vts[vi];
        var label = vt.verse ? String(vt.verse) + '.' :
                    (vt.page !== undefined ? '\u9875' + vt.page : '');
        var text = vt.text || '';
        var p = el('p', 'jp-vt');
        if (label) p.appendChild(el('b', 'jp-vt-no', label));
        // 旧数据兼容：文本内嵌「副」时按副歌拆分
        var fuIdx = text.indexOf('\u526F');
        if (vt.chorus != null && choruses[vt.chorus] != null) {
          p.appendChild(document.createTextNode(text));
          vtWrap.appendChild(p);
          addFu(choruses[vt.chorus]);
        } else if (fuIdx >= 0) {
          if (fuIdx > 0) p.appendChild(document.createTextNode(text.slice(0, fuIdx)));
          vtWrap.appendChild(p);
          addFu(text.slice(fuIdx + 1));
        } else {
          p.appendChild(document.createTextNode(text));
          vtWrap.appendChild(p);
        }
      }
      root.appendChild(vtWrap);
    }

    container.appendChild(root);

    // ── 生命周期 ──
    var destroyed = false;
    var rafPending = false;
    var ro = null;
    var lastFitW = -1;

    /** 识别出的行宽超过容器时等比缩小该行字号（不改变换行；只做版面适配） */
    function lineContentWidth(line) {
      var kids = line.children;
      var gap = parseFloat(win.getComputedStyle(line).columnGap) || 0;
      var w = 0;
      for (var i = 0; i < kids.length; i++) w += kids[i].getBoundingClientRect().width;
      return w + gap * Math.max(0, kids.length - 1);
    }
    function fitAll(force) {
      var w0 = root.clientWidth;
      if (!force && w0 === lastFitW) return;
      lastFitW = w0;
      for (var i = 0; i < paras.length; i++) {
        var pEl = paras[i].el;
        pEl.style.fontSize = '';
        var W = pEl.clientWidth || 360;
        var baseFs = parseFloat(win.getComputedStyle(pEl).fontSize) || 18;
        var lines = pEl.querySelectorAll('.jp-line');
        for (var li = 0; li < lines.length; li++) {
          var line = lines[li];
          line.style.fontSize = '';
          line.style.setProperty('--jp-k', '1');
          if (lineContentWidth(line) <= W + 0.5) continue;
          // 先按 --jp-k 同步收紧行内间距（音符格最小宽/增时线格宽/行内 gap），
          // 仍放不下再等比缩小字号
          line.style.setProperty('--jp-k', '0.66');
          var fs = baseFs;
          for (var pass = 0; pass < 3; pass++) {
            var cw = lineContentWidth(line);
            if (cw <= W + 0.5) break;
            fs = fs * (W / cw);
            line.style.fontSize = fs + 'px';
          }
        }
      }
    }

    function drawAll() {
      for (var i = 0; i < paras.length; i++) drawOverlay(paras[i]);
    }
    function scheduleDraw() {
      if (rafPending || destroyed) return;
      rafPending = true;
      win.requestAnimationFrame(function () {
        rafPending = false;
        if (!destroyed) drawAll();
      });
    }
    function onResize() {
      fitAll(false);
      scheduleDraw();
    }

    if (win.ResizeObserver) {
      ro = new win.ResizeObserver(onResize);
      ro.observe(root);
    } else {
      win.addEventListener('resize', onResize);
    }
    fitAll(true);
    scheduleDraw();

    return {
      el: root,
      refresh: drawAll,
      destroy: function () {
        if (destroyed) return;
        destroyed = true;
        if (ro) { try { ro.disconnect(); } catch (e) {} ro = null; }
        else win.removeEventListener('resize', onResize);
        if (root.parentNode) root.parentNode.removeChild(root);
      }
    };
  }

  /** 数据是否含可渲染谱面（供调用方决定简谱入口显隐） */
  function hasEdition(data) {
    return validData(data);
  }

  // ── 导出 ──────────────────────────────────────────────────────────────────

  win.CXJianpu = {
    render: render,
    hasEdition: hasEdition
  };
})();
