/* ============================================================
   jianpu-renderer.js — 简谱渲染器（零依赖 ES5）
   window.CXJianpu.render(container, data, opts) → handle
     data = pack-jianpu.py 产出的 v4 单版本 JSON：
           {v:4, book, no, meta, systems, verseTexts?, repeatPages?}
           （蓝版逐节展开为基底 + 白版和弦（音符序列对齐映射）/多节词/出处/标题合入；
             歌词/文本已打包期统一转为简体；meta.title 歌名来自歌曲索引全量补全）
           兼容 v3 {editions:{blue,white}} 与 v2 单谱面
     opts.edition（仅兼容 v3 数据用）'blue'（默认）| 'white' | 'auto'
   数据契约（见 tools/pack-jianpu.py）：
     meta{key,mode,time,timeInferred,title,ref}
     systems[]{verse,repeatOf,openEnd,notes,bars,syls,slurs,marks,chords}
       notes[]{n,o,u,d,dot,hold,r,acc,trip,mk:[ferm|endN]}   n:0-7，o:±八度，u:减时线，hold:增时线
       bars[]{at,t:bar|end|rstart|rend}   at = 该索引音符之后画线（0 = 行首线）
       syls[]{c,i}  slurs[]{f,t,dir:up|down}  chords[{c,i}]（白版）
       marks[]{g,i}（蓝版三连音 g='three'；其余结构残迹不渲染）
   渲染策略：DOM+CSS 流式重排——系统=段落（openEnd 连段），小节=不折行组，
   弧线/三连音括号用段内 SVG 覆盖层（布局后按 offsetLeft/Top 计算几何）。
   ============================================================ */
(function () {
  'use strict';

  var win = window;
  var SVG_NS = 'http://www.w3.org/2000/svg';

  // ── 常量 ──────────────────────────────────────────────────────────────────

  var ACC_GLYPH = { '#': '\u266F', 'b': '\u266D', 'n': '\u266E' };  // ♯ ♭ ♮
  var CN_NUM = ['', '\u4E00', '\u4E8C', '\u4E09', '\u56DB', '\u4E94',
                '\u516D', '\u4E03', '\u516B', '\u4E5D', '\u5341',
                '\u5341\u4E00', '\u5341\u4E8C', '\u5341\u4E09', '\u5341\u56DB',
                '\u5341\u4E94', '\u5341\u516D', '\u5341\u4E03', '\u5341\u516B',
                '\u5341\u4E5D', '\u4E8C\u5341'];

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

  /** 八度点列（o>0 高音点在上，o<0 低音点在下） */
  function makeOctDots(count) {
    var s = el('span', 'jp-oct');
    for (var i = 0; i < count; i++) s.appendChild(el('i', null, '\u00B7'));
    return s;
  }

  /** 音符格：.jp-n 列 = [上方标注(绝对定位)] 高音点 行=acc+数字+附点+增时线 低音点 减时线 歌词字 */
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
    if (note && note.acc) dig.appendChild(el('span', 'jp-acc', ACC_GLYPH[note.acc] || note.acc));
    dig.appendChild(el('span', 'jp-num', rest ? '0' : String(n)));
    if (note && note.dot) dig.appendChild(el('span', 'jp-dot', repeatStr('.', note.dot)));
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

    if (o < 0 && !rest) {
      var lo = makeOctDots(-o);
      lo.className = 'jp-oct-lo';
      wrap.appendChild(lo);
    }

    // 减时线（紧贴低音点/数字之下）
    var u = (note && note.u) || 0;
    for (var ui = 0; ui < u && ui < 3; ui++) wrap.appendChild(el('span', 'jp-und'));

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
    if (split.leading) para.el.appendChild(makeBar(split.leading[0].t));

    var sysNotes = [];  // 本系统内的音符元素（供 syl 越界保护）
    for (var m = 0; m < split.measures.length; m++) {
      var meas = split.measures[m];
      var mEl = el('span', 'jp-m');
      for (var i = meas.from; i <= meas.to; i++) {
        var built = makeNote(notes[i], sylChars[i], chordMap[i]);
        mEl.appendChild(built.wrap);
        para.noteEls.push(built);
        sysNotes.push(built);
      }
      para.el.appendChild(mEl);
      if (meas.bars) {
        for (var b = 0; b < meas.bars.length; b++) para.el.appendChild(makeBar(meas.bars[b].t));
      }
    }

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

    // 头部：1=♭E　大调　4/4（降/升号格式化；缺失 mode 则不显示）
    var meta = data.meta || ed.meta || {};
    var headParts = [];
    if (meta.key) {
      var kd = String(meta.key).replace(/^b/, '\u266D').replace(/^#/, '\u266F');
      headParts.push('1=' + kd);
    }
    if (meta.mode) headParts.push(String(meta.mode).replace('\u8abf', '\u8c03'));
    if (meta.time && meta.time.length === 2) headParts.push(meta.time[0] + '/' + meta.time[1]);
    // 歌名（v4 meta.title，来自歌曲索引全量补全；有则置顶显示）
    if (meta.title) root.appendChild(el('div', 'jp-title', String(meta.title).replace('\u8abf', '\u8c03')));
    if (headParts.length) root.appendChild(el('div', 'jp-head', headParts.join('\u3000\u3000')));

    // 段落（openEnd 连段：上一系统 openEnd 时本系统接续同段）
    var paras = [];
    var prevOpen = false;
    for (var si = 0; si < ed.systems.length; si++) {
      var sys = ed.systems[si];
      if (!sys || !sys.notes || !sys.notes.length) continue;
      var para;
      if (!paras.length || !prevOpen) {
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
      prevOpen = !!sys.openEnd;
    }

    // 多节歌词文本（白版常见；蓝版通常为空）
    var vts = ed.verseTexts || [];
    if (vts.length) {
      var vtWrap = el('div', 'jp-vts');
      for (var vi = 0; vi < vts.length; vi++) {
        var vt = vts[vi];
        var label = vt.verse ? (CN_NUM[vt.verse] || vt.verse) :
                    (vt.page !== undefined ? '\u9875' + vt.page : '');
        var p = el('p', 'jp-vt');
        if (label) p.appendChild(el('b', null, label));
        p.appendChild(document.createTextNode(vt.text || ''));
        vtWrap.appendChild(p);
      }
      root.appendChild(vtWrap);
    }

    container.appendChild(root);

    // ── 生命周期 ──
    var destroyed = false;
    var rafPending = false;
    var ro = null;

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
    function onResize() { scheduleDraw(); }

    if (win.ResizeObserver) {
      ro = new win.ResizeObserver(onResize);
      ro.observe(root);
    } else {
      win.addEventListener('resize', onResize);
    }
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
