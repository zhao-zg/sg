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
     opts.chordMode 和弦档位：'full'（默认，原谱）| 'easy'（简化三和弦）|
                    'capo'（自动转 C/G 好按指法 + 变调夹提示）| 'off'（隐藏和弦）
     opts.capoShape 仅 capo 档：'C' | 'G' 手动指定指法调（按曲覆盖，超 7 品忽略回退自动；缺省自动）
     谱行排列固定为原谱整行：一个系统一行，放不下时收紧间距并整行等比缩小字号。
    数据契约（见 tools/pack-jianpu.py）：
     meta{key,mode,time,timeInferred,title,ref}
     systems[]{verse,repeatOf,openEnd,notes,bars,syls,slurs,marks,chords}
       notes[]{n,o,u,d,dot,hold,r,acc,trip,mk:[ferm|endN]}   n:0-7，o:±八度，u:减时线，hold:增时线
       bars[]{at,t:bar|end|rstart|rend}   at = 该索引音符之后画线（0 = 行首线）
       syls[]{c,i}  slurs[]{f,t,dir:up|down}  chords[{c,i}]（白版）
       marks[]{g,i}（蓝版三连音 g='three'，i = 三连音中间音符索引；其余结构残迹不渲染）
   渲染策略：按识别排版直出——一个系统（识别出的一行）渲染为一行 .jp-line；
   原谱整行、不折行，放不下时收紧间距并整行等比缩小字号。
   openEnd 连段仍组成同段落（跨行弧线/三连音覆盖层用段内 SVG，按 offsetLeft/Top 计算几何）。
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

  /** 同一个音只显示首个和弦。 */
  function chordsByNote(list) {
    var m = {};
    (list || []).forEach(function (x) {
      if (x.i !== undefined && m[x.i] === undefined) m[x.i] = x.c;
    });
    return m;
  }

  /** 三连音组（音符索引闭区间 [a,b]，每组 3 个音符）：
   *  蓝版 marks g='three' 的 i 是「中间音符」索引（源自原谱三连音「3」标记，
   *  局部坐标最准），优先采用；白版连续 trip:1 音符段作为补充，按 3 个一组
   *  切分，与 marks 重叠的组跳过（避免同一组重复画括号或错位）。 */
  function tripGroups(sys) {
    var notes = (sys && sys.notes) || [];
    var spans = [];
    function overlaps(a, b) {
      for (var k = 0; k < spans.length; k++) {
        if (a <= spans[k][1] && b >= spans[k][0]) return true;
      }
      return false;
    }
    function add(a, b) {
      if (a < 0) a = 0;
      if (b > notes.length - 1) b = notes.length - 1;
      if (b - a < 2 || overlaps(a, b)) return;
      spans.push([a, b]);
    }
    // 蓝版 marks：中心索引±1
    var marks = (sys && sys.marks) || [];
    for (var mi = 0; mi < marks.length; mi++) {
      var mk = marks[mi];
      if (!mk || mk.g !== 'three') continue;
      var c = mk.i | 0;
      if (c >= 1 && c < notes.length - 1) add(c - 1, c + 1);
    }
    // 白版 trip:1 连续段：完整 3 个一组
    var runStart = -1;
    for (var ti = 0; ti <= notes.length; ti++) {
      var isTrip = ti < notes.length && notes[ti] && notes[ti].trip;
      if (isTrip && runStart < 0) runStart = ti;
      if (!isTrip && runStart >= 0) {
        for (var rs = runStart; rs + 2 < ti; rs += 3) add(rs, rs + 2);
        runStart = -1;
      }
    }
    return spans;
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

  // ── 和弦档位转换（原谱 / 简化 / 简单指法 / 隐藏）─────────────────────────
  // 纯函数实现，便于单测；只影响和弦文本，不改动谱面音符与简谱调号。
  // 简单指法：先判定每首曲子和弦实际书写调（部分白版已预先转成 C/G 指法），
  // 再统一转成 C/G 开放调指法并给出变调夹品数；顺带修复文本版白谱丢失的降号。

  var CHORD_MODES = { full: 1, easy: 1, capo: 1, off: 1 };
  // 半音拼写表（转调后的指法和弦名；C/G 开放调通用）
  var PITCH_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  var NOTE_SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  var MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
  // 大调各音级默认和弦性质（0 I 大、2 ii 小、4 iii 小、5 IV 大、7 V 大、9 vi 小、11 vii 减）
  var DEGREE_QUALITY = { 0: 'M', 2: 'm', 4: 'm', 5: 'M', 7: 'M', 9: 'm', 11: 'dim' };
  // 常见非调内借用和弦音级（相对主音半音）：bVII、II、VI、III、bVI
  var BORROW_DEGREES = [10, 2, 9, 4, 8];
  // 含降号的调号（bD/bE/F/bF/bA/bB）：文本版白谱里独立排版的 ♭ 常被漏抓，可按调内音修复
  var FLAT_KEY_PCS = { 1: 1, 3: 1, 5: 1, 6: 1, 8: 1, 10: 1 };

  /** 调号 → 主音半音（C=0…B=11），支持 'bE' / 'Eb' / '♭E' / '#C' / 'C#'；非法返回 -1 */
  function keyPcOf(raw) {
    var s = String(raw == null ? '' : raw).trim();
    s = s.replace(/\u266d/g, 'b').replace(/\u266f/g, '#');
    var m = /^([#b]?)([A-Ga-g])$/.exec(s);
    var acc = '', note = '';
    if (m) { acc = m[1]; note = m[2]; }
    else {
      m = /^([A-Ga-g])([#b]?)$/.exec(s);
      if (!m) return -1;
      note = m[1]; acc = m[2];
    }
    var semi = NOTE_SEMI[note.toUpperCase()];
    if (acc === '#') semi += 1;
    else if (acc === 'b') semi -= 1;
    return ((semi % 12) + 12) % 12;
  }

  /** 大调音阶集合表（调内半音 → 1），避免依赖 ES6 Set */
  function scaleSet(kPc) {
    var s = {};
    for (var i = 0; i < MAJOR_SCALE.length; i++) s[(kPc + MAJOR_SCALE[i]) % 12] = 1;
    return s;
  }

  function inNumList(list, v) {
    for (var i = 0; i < list.length; i++) if (list[i] === v) return true;
    return false;
  }

  /** 修复降号丢失：仅自然根音、非调内、降半音后落在调内时（E→Eb、B→Bb、A→Ab…） */
  function repairFlatRoot(p, kPc) {
    if (!p || /[#b]/.test(p.root)) return p;
    if (!FLAT_KEY_PCS[kPc]) return p;
    var scale = scaleSet(kPc);
    if (scale[p.pc]) return p;
    var lower = (p.pc + 11) % 12;
    if (!scale[lower]) return p;
    return { root: p.root + 'b', pc: lower, minor: p.minor };
  }

  /** 解析单个和弦记号 → {root:'C#', minor:false}；噪声（4/4、7、m、Fine、>…）返回 null */
  function parseChordToken(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    var pOpen = s.indexOf('(');
    if (pOpen >= 0) {
      s = s.slice(0, pOpen).trim();   // 括号补充取主体（A(7)→A、Fm(Em)→Fm；纯括号视为噪声）
      if (!s) return null;
    }
    var sl = s.indexOf('/');
    if (sl > 0) s = s.slice(0, sl).trim();  // 斜杠低音取斜杠前（F/A→F）
    var m = /^([A-G])([#b]?)(.*)$/.exec(s);
    if (!m) return null;
    var rest = m[3];
    var nx = rest.search(/[A-G]/);
    if (nx >= 0) rest = rest.slice(0, nx); // 串联多和弦（AmD7/CG7C）只取第一个
    // 严格性质白名单：非法残留（如 Fine 的 "ine"）判为噪声
    if (!/^(?:m(?:aj|in)?|M)?(?:dim|aug|sus[0-9]{0,2}|add[0-9]+|[0-9]{1,2}(?:[b#][0-9]+)?|[b#][0-9]+|\+)*$/.test(rest)) return null;
    var minor = rest.charAt(0) === 'm' && rest.charAt(1) !== 'a'; // m/m7/min…（maj 除外）
    if (/^dim/.test(rest)) minor = true; // 减三和弦归到最近的小三和弦
    var root = m[1] + m[2];
    var semi = NOTE_SEMI[m[1]] + (m[2] === '#' ? 1 : (m[2] === 'b' ? -1 : 0));
    return { root: root, pc: ((semi % 12) + 12) % 12, minor: minor };
  }

  /** 评估候选书写调：c = 变调夹品数（书写和弦音高 + c = 实际音高）；返回匹配得分 */
  function evalCapoCandidate(occ, soundingPc, c) {
    var kcPc = ((soundingPc - c) % 12 + 12) % 12;
    var kfitTotal = 0, exact = 0, rootIn = 0, borrow = 0, non = 0, mt = 0, mm = 0;
    for (var i = 0; i < occ.length; i++) {
      var p = parseChordToken(occ[i].raw);
      if (!p) continue;
      p = repairFlatRoot(p, kcPc);
      kfitTotal++;
      var rel = ((p.pc - kcPc) % 12 + 12) % 12;
      var want = DEGREE_QUALITY[rel];
      if ((want === 'M' && !p.minor) || (want === 'm' && p.minor)) { exact++; rootIn++; }
      else if (want) { rootIn++; }
      else if (!p.minor && inNumList(BORROW_DEGREES, rel)) { borrow++; }
      else { non++; }
      // 旋律音匹配：和弦实际根音 + 和弦三度/五度是否包含该处简谱旋律音
      if (occ[i].mel != null) {
        mt++;
        var actualPc = (p.pc + c) % 12;
        var t1 = actualPc, t2 = (actualPc + (p.minor ? 3 : 4)) % 12, t3 = (actualPc + 7) % 12;
        if (occ[i].mel === t1 || occ[i].mel === t2 || occ[i].mel === t3) mm++;
      }
    }
    var kfit = kfitTotal ? (exact + borrow * 0.45 + (rootIn - exact) * 0.3 - non * 0.1) / kfitTotal : 0;
    var mfit = mt ? mm / mt : 0;
    return { c: c, kcPc: kcPc, total: 0.55 * mfit + 0.45 * kfit };
  }

  /** 手动指法允许的最大变调夹品数（超过时面板置灰，渲染器忽略该覆盖回退自动） */
  var MANUAL_MAX_CAPO = 7;

  /** 收集整曲可解析和弦事件（含旋律音半音，供自动评分）；无可解析和弦返回空数组 */
  function collectChordOcc(ed, keyPc) {
    var occ = [];
    var systems = (ed && ed.systems) || [];
    for (var si = 0; si < systems.length; si++) {
      var sys = systems[si];
      var notes = sys.notes || [];
      var chords = sys.chords || [];
      for (var ci = 0; ci < chords.length; ci++) {
        var raw = chords[ci] && chords[ci].c;
        if (!parseChordToken(raw)) continue;
        var note = notes[chords[ci].i];
        var mel = null;
        if (note && typeof note.n === 'number' && note.n >= 1 && note.n <= 7) {
          var off = MAJOR_SCALE[note.n - 1] + (note.acc === '#' ? 1 : (note.acc === 'b' ? -1 : 0));
          mel = ((keyPc + off) % 12 + 12) % 12;
        }
        occ.push({ raw: raw, mel: mel });
      }
    }
    return occ;
  }

  /** 分析整曲和弦 → 简单指法上下文（capo 档渲染期调用；纯函数，便于单测）
   *  override（可选）：{shape:'C'|'G'} 按曲手动指定指法调；不合法 / 超 7 品时忽略并回退自动。
   *  小调以关系大调为换算基准（1 = 关系大调主音），与白版谱面记谱口径一致；
   *  书写调识别（原调书写 / 白版预转 C/G 指法）与大小调共用同一套评分。
   *  返回 {mode:'capo', fallback:true} 或 {mode:'capo', fallback:false, capo, shape, kcPc, delta, manual?} */
  function buildCapoCtx(ed, metaInput, override) {
    var meta = metaInput || {};
    var S = keyPcOf(meta.key);
    if (S < 0) return { mode: 'capo', fallback: true };
    var mode = meta.mode || '大调';
    if (mode !== '大调' && mode !== '小调') return { mode: 'capo', fallback: true };
    var isMinor = mode === '小调';
    var baseS = isMinor ? (S + 3) % 12 : S; // 小调主音 + 3 半音 = 关系大调主音
    var wantShape = override && (override.shape === 'C' || override.shape === 'G') ? override.shape : '';
    var manualShapePc = wantShape === 'C' ? 0 : (wantShape === 'G' ? 7 : -1);
    var occ = collectChordOcc(ed, baseS);
    if (!occ.length) return { mode: 'capo', fallback: true };
    // 候选：0（和弦按原调书写）+ 白版预先转成 C/G 指法的书写调（对应 capo 1–6）
    var cands = [evalCapoCandidate(occ, baseS, 0)];
    for (var k = 0; k < 2; k++) {
      var c = ((baseS - (k === 0 ? 0 : 7)) % 12 + 12) % 12;
      if (c >= 1 && c <= 6) cands.push(evalCapoCandidate(occ, baseS, c));
    }
    cands.sort(function (a, b) { return b.total - a.total || a.c - b.c; });
    var best = cands[0];
    var c0 = cands[0];
    for (var ci2 = 0; ci2 < cands.length; ci2++) {
      if (cands[ci2].c === 0) { c0 = cands[ci2]; break; }
    }
    // 只有明显优于「原调书写」时才认定为预先转调；低置信度回退仅简化，避免转错
    var chosen = 0;
    if (best.c !== 0 && best.total - c0.total >= 0.10 && best.total >= 0.38) chosen = best.c;
    // 和弦书写调主音：预先转调时为 C(0)/G(7)，否则为换算基准调
    var kcWritten = chosen > 0 ? ((baseS - chosen) % 12 + 12) % 12 : baseS;
    if (manualShapePc >= 0) {
      var capoOvr = ((baseS - manualShapePc) % 12 + 12) % 12;
      if (capoOvr <= MANUAL_MAX_CAPO) {
        // 相对和弦书写调（kcWritten）转成目标指法：delta = 目标指法主音 − 书写调主音
        return { mode: 'capo', fallback: false, manual: true, capo: capoOvr,
                 shape: manualShapePc === 0 ? 'C' : 'G', kcPc: kcWritten,
                 delta: manualShapePc - kcWritten };
      }
    }
    if (isMinor) return { mode: 'capo', fallback: true }; // 小调自动仍不转调，仅简化
    if (chosen > 0) {
      return { mode: 'capo', fallback: false, capo: chosen, shape: kcWritten === 0 ? 'C' : 'G',
               kcPc: kcWritten, delta: 0 };
    }
    // 原调书写：统一转成 C/G 开放调指法（实际调 0–6 用 C 调、7–11 用 G 调，capo 0–6 品）
    var capo = baseS <= 6 ? baseS : baseS - 7;
    var shapePc = baseS <= 6 ? 0 : 7;
    return { mode: 'capo', fallback: false, capo: capo, shape: shapePc === 0 ? 'C' : 'G', kcPc: baseS, delta: shapePc - baseS };
  }


  /** 和弦文本按档位转换：full 原样；easy 三和弦；capo 转调/修复后三和弦；off/噪声返回 '' */
  function transformChord(raw, mode, ctx) {
    if (mode === 'off') return '';
    if (!mode || mode === 'full' || !CHORD_MODES[mode]) return raw;
    var p = parseChordToken(raw);
    if (!p) return '';
    if (mode === 'capo' && ctx && !ctx.fallback) {
      p = repairFlatRoot(p, ctx.kcPc);
      if (ctx.delta) {
        var idx = ((p.pc + ctx.delta) % 12 + 12) % 12;
        return PITCH_NAMES[idx] + (p.minor ? 'm' : '');
      }
    }
    return p.root + (p.minor ? 'm' : '');
  }

  /** 和弦档位胶囊文案（有和弦时始终显示；app 点击胶囊打开「简谱显示」面板）
   *  info：{src:'print'|'gen', hasPrint, hasGen, tags:[], suspect:[]}（可选） */
  function chordNoteText(mode, ctx, info) {
    var isGen = !!(info && info.src === 'gen');
    if (!mode || mode === 'full') {
      if (isGen) {
        return (info && info.hasPrint && info.suspect && info.suspect.length) ?
          '生成和弦 · 原谱有疑' : '生成和弦';
      }
      if (info && info.hasPrint && info.suspect && info.suspect.length) return '原谱和弦 · 疑似有误';
      if (info && info.tags) {
        if (info.tags.indexOf('scan') >= 0) return '原谱和弦 · 扫描页识别';
        if (info.tags.indexOf('vector') >= 0) return '原谱和弦 · 矢量页识别';
      }
      return '原谱和弦';
    }
    if (mode === 'easy') return isGen ? '生成·简化和弦' : '简化和弦';
    if (mode === 'off') return '已隐藏和弦';
    if (mode === 'capo') {
      if (!ctx || ctx.fallback) return isGen ? '生成·简化和弦' : '简化和弦';
      var t;
      if (ctx.manual) {
        t = ctx.capo ? ('手动 · 变调夹' + ctx.capo + '品 · ' + ctx.shape + '调指法')
                     : ('手动 · ' + ctx.shape + '调指法 · 无需变调夹');
      } else {
        t = ctx.capo ? ('变调夹' + ctx.capo + '品 · ' + ctx.shape + '调指法') : '简单指法 · 无需变调夹';
      }
      return isGen ? ('生成·' + t) : t;
    }
    return '';
  }

  // ── 脚本生成和弦（chordGen）与来源选择 ────────────────────────────────────
  // chordGen：{v:1, key, mode, keySrc, modeSrc, conf, s:[ "i:Chord,i:Chord", ... ]}
  // chordInfo：{src:[...], tags:['scan'|'vector'|'text'|'partial'], suspect:[...], stats:{}}

  /** 解析 chordGen 单行事件串 → [{c,i}]；容错去重升序，非法项过滤 */
  function parseGenChords(str) {
    var out = [];
    var seen = {};
    var parts = String(str == null ? '' : str).split(',');
    for (var k = 0; k < parts.length; k++) {
      var part = parts[k].trim();
      if (!part) continue;
      var colon = part.indexOf(':');
      if (colon <= 0) continue;
      var ai = part.slice(0, colon).trim();
      if (!/^\d+$/.test(ai)) continue;
      var i = parseInt(ai, 10);
      var ch = part.slice(colon + 1).trim();
      if (!ch || !parseChordToken(ch)) continue;
      if (seen[i]) continue;
      seen[i] = 1;
      out.push({ c: ch, i: i });
    }
    out.sort(function (a, b) { return a.i - b.i; });
    return out;
  }

  /** 生成和弦存在性：chordGen.s 至少含一条合法事件 */
  function hasGenChords(data) {
    if (!data || !data.chordGen || !data.chordGen.s || !data.chordGen.s.length) return false;
    for (var i = 0; i < data.chordGen.s.length; i++) {
      if (parseGenChords(data.chordGen.s[i]).length) return true;
    }
    return false;
  }

  /** 原谱和弦存在性（v3 editions / v4 systems） */
  function printedHasChords(data) {
    if (!data) return false;
    if (data.editions) {
      return printedHasChords(data.editions.blue) || printedHasChords(data.editions.white);
    }
    var syss = data.systems || [];
    for (var i = 0; i < syss.length; i++) {
      if (syss[i] && syss[i].chords && syss[i].chords.length) return true;
    }
    return false;
  }

  /** 和弦来源决策：pref='auto'|'print'|'gen' → 生效来源 + 标识/疑似原因
   *  自动：有可靠原谱（无 suspect）用原谱；无原谱或原谱疑似有误时用生成保底；
   *  强制原谱/生成缺失对应数据时回退另一来源；老 v3/v2 无新字段按原行为。 */
  function resolveChordSource(data, pref) {
    pref = (pref === 'print' || pref === 'gen') ? pref : 'auto';
    if (!data) {
      return { pref: pref, src: 'none', reason: 'no-data', hasPrint: false, hasGen: false, tags: [], suspect: [], info: null, genMeta: null };
    }
    var hasPrint = printedHasChords(data);
    var hasGen = hasGenChords(data);
    var info = data.chordInfo || {};
    var tags = (info.tags || []).slice();
    var suspect = (info.suspect || []).slice();
    var src = 'none';
    var reason = '';
    if (pref === 'auto') {
      if (hasPrint && !suspect.length) { src = 'print'; reason = 'print-ok'; }
      else if (hasPrint && suspect.length) {
        if (hasGen) { src = 'gen'; reason = 'suspect-fallback'; }
        else { src = 'print'; reason = 'suspect-no-gen'; }
      } else if (hasGen) { src = 'gen'; reason = 'no-print-fallback'; }
      else { src = 'none'; reason = 'no-chords'; }
    } else if (pref === 'print') {
      if (hasPrint) { src = 'print'; reason = suspect.length ? 'forced-print-suspect' : 'forced-print'; }
      else if (hasGen) { src = 'gen'; reason = 'fallback-no-print'; }
      else { src = 'none'; reason = 'no-print-no-gen'; }
    } else {
      if (hasGen) { src = 'gen'; reason = (hasPrint && suspect.length) ? 'forced-gen-suspect' : 'forced-gen'; }
      else if (hasPrint) { src = 'print'; reason = 'fallback-no-gen'; }
      else { src = 'none'; reason = 'no-gen-no-print'; }
    }
    return {
      pref: pref, src: src, reason: reason, hasPrint: hasPrint, hasGen: hasGen,
      tags: tags, suspect: suspect, info: data.chordInfo || null,
      genMeta: data.chordGen || null
    };
  }

  /** 按生效来源构造有效系统数组（gen 时以 chordGen.s 替换各行 chords；不改动原数据） */
  function effectiveSystemsFor(ed, data, src) {
    var syss = (ed && ed.systems) || [];
    if (src !== 'gen' || !data || !data.chordGen || !data.chordGen.s) return syss;
    var gs = data.chordGen.s;
    var out = [];
    for (var i = 0; i < syss.length; i++) {
      var orig = syss[i] || {};
      var copy = {};
      for (var k in orig) {
        if (Object.prototype.hasOwnProperty.call(orig, k)) copy[k] = orig[k];
      }
      copy.chords = parseGenChords(gs[i]);
      out.push(copy);
    }
    return out;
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

  /** 音符格基准宽（em，未乘 --jp-k）：1 拍 = 1.45em，不足一拍按比例变窄（下限 0.62em）；
   *  长音封顶：2 拍 2.2em → 4 拍 2.6em，再长不再加宽（时值由增时线表达）。 */
  function beatWidthEm(d) {
    if (!(d > 0)) return 1.45;
    if (d <= 1) return Math.max(0.62, 1.45 * d);
    if (d <= 2) return 1.45 + 0.75 * (d - 1);
    if (d <= 4) return 2.2 + 0.2 * (d - 2);
    return 2.6;
  }
  function emStr(v) { return String(Math.round(v * 1000) / 1000); }

  /** 音符格：.jp-n 列 = [上方标注(绝对定位)] [高音点(绝对定位)]
   *  .jp-body 固定高度 = 行=acc+数字+附点+增时线 → 减时线 → 低音点
   *  （以带低音点+减时线的标准预留固定高度，保证歌词都落在同一水平线）→ .jp-syl */
  function makeNote(note, sylChars, chord) {
    var wrap = el('span', 'jp-n');
    var n = (note && typeof note.n === 'number') ? note.n : 0;
    var o = (note && note.o) || 0;
    var rest = n === 0;
    // 同一音符下可能挤了多个歌词字（多节歌词合并/对位偏移）：格子按字数加宽，
    // 上方和弦/高音点锚定格心（即数字正上方），避免字重叠
    var baseN = 1 + ((note && note.hold) ? note.hold : 0);
    var dRaw = (note && typeof note.d === 'number' && note.d > 0) ? note.d : 0;
    var dBeats = dRaw > 0 ? dRaw : baseN;
    var wEm = beatWidthEm(dBeats);
    wrap.style.setProperty('--jp-w', emStr(wEm));
    if (note && note.hold) {
      wrap.className += ' jp-n-hold';
      wrap.style.setProperty('--jp-seg', emStr(wEm / dBeats));
    }
    var sylN = sylChars ? sylChars.length : 0;
    if (sylN > 0) wrap.style.setProperty('--jp-sn', String(sylN));
    var wide = sylN > baseN;
    if (wide) wrap.className += ' jp-n-wide';

    // 上方标注（和弦 / 停留号 / 房子号）——只占横向空间，不增加行高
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

  // 旧版把副歌标记混在歌词里。「全副军装」等正文则必须保留原字和音位。
  function chorusMarker(text, i) {
    return text.charAt(i) === '副' && text.charAt(i + 1) !== '本' &&
      !(text.charAt(i - 1) === '全' && /[军軍武]/.test(text.charAt(i + 1)));
  }

  function systemLyrics(sys) {
    var list = sys.syls || [], chars = {}, chorus = !!sys.chorus;
    var raw = list.map(function (s) { return s && s.c || ''; }).join('');
    var pos = 0;
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (!s || !s.c) continue;
      var marker = s.c === '副' && chorusMarker(raw, pos);
      pos += s.c.length;
      if (marker) { chorus = true; continue; }
      if (s.i >= 0 && s.i < sys.notes.length) chars[s.i] = (chars[s.i] || '') + s.c;
    }
    // 按实际音位顺序比对歌词卡，和谱面里一音多字的拼接方式一致。
    var text = '';
    for (var n = 0; n < sys.notes.length; n++) text += chars[n] || '';
    return { chars: chars, chorus: chorus, text: text };
  }

  /** 把一个系统追加进段落（含小节切分 / 覆盖层规格收集）；label=左侧联号/副字标签 */
  function appendSystem(para, sys, chordCtx, label, sylChars) {
    var notes = sys.notes || [];
    var base = para.noteEls.length;
    chordCtx = chordCtx || { mode: 'full', capo: 0 };

    // 和弦按档位转换（空串 = 不渲染；噪声在简化/指法档隐藏）
    var rawChordMap = chordsByNote(sys.chords);
    var chordMap = {};
    for (var ck in rawChordMap) {
      if (!Object.prototype.hasOwnProperty.call(rawChordMap, ck)) continue;
      var chordText = transformChord(rawChordMap[ck], chordCtx.mode, chordCtx);
      if (chordText) chordMap[ck] = chordText;
    }

    var split = splitMeasures(sys);
    // 按识别排版：一个系统 = 原谱识别出的一行，不再自行重排分行
    var lineEl = el('span', 'jp-line');
    if (split.leading) lineEl.appendChild(makeBar(split.leading[0].t));

    var hasAbv = false; // 本系统是否有上方标注（和弦/停留号/房子号）
    var hasChord = false; // 本系统是否实际渲染了和弦（供段落留出和弦带）
    for (var m = 0; m < split.measures.length; m++) {
      var meas = split.measures[m];
      var mEl = el('span', 'jp-m');
      var mBeats = 0;
      for (var ib = meas.from; ib <= meas.to; ib++) mBeats += (notes[ib] && notes[ib].d) || 0;
      mEl._beats = mBeats;
      for (var i = meas.from; i <= meas.to; i++) {
        var built = makeNote(notes[i], sylChars[i], chordMap[i]);
        if (chordMap[i]) hasChord = true;
        if (chordMap[i] || (notes[i] && notes[i].mk && notes[i].mk.length)) hasAbv = true;
        built.wrap._beats = (notes[i] && notes[i].d) || 0;
        mEl.appendChild(built.wrap);
        para.noteEls.push(built);
      }
      lineEl.appendChild(mEl);
      if (meas.bars) {
        for (var b = 0; b < meas.bars.length; b++) lineEl.appendChild(makeBar(meas.bars[b].t));
      }
    }
    // 行结构：左侧标签格（联号/副字，垂直对齐缩进）+ 谱面行
    var rowEl = el('span', 'jp-row');
    var labelEl = el('span', 'jp-line-label');
    if (label) {
      // 联号数字与副字都放进固定标签列：药丸化由 CSS 完成（联号数字放大、副字保持原字号）
      if (label === '\u526F') labelEl.appendChild(el('span', 'jp-label-fu', label));
      else labelEl.appendChild(el('span', 'jp-line-label-num', label));
    }
    rowEl.appendChild(labelEl);
    rowEl.appendChild(lineEl);
    para.el.appendChild(rowEl);
    if (label) para.hasLabel = true;

    // ── 覆盖层规格（索引 = 段内全局，跨系统累加 base）──
    // 延音/连线弧
    (sys.slurs || []).forEach(function (sl) {
      var f = base + (sl.f | 0), t = base + (sl.t | 0);
      if (f !== t && f >= base && t >= base &&
          f < para.noteEls.length && t < para.noteEls.length) {
        para.overlays.push({ type: 'slur', a: f, b: t, dir: sl.dir });
      }
    });
    // 三连音：优先蓝版 marks（i=中间音符），白版 trip:1 段补充且与 marks 去重
    var tripSpans = tripGroups(sys);
    for (var tg = 0; tg < tripSpans.length; tg++) {
      var ta = base + tripSpans[tg][0], tb = base + tripSpans[tg][1];
      if (ta >= base && tb < para.noteEls.length) {
        para.overlays.push({ type: 'trip', a: ta, b: tb });
      }
    }
    if (tripSpans.length) {
      var pCls = ' ' + para.el.className + ' ';
      if (pCls.indexOf(' jp-has-trip ') < 0) para.el.className += ' jp-has-trip';
      if (hasAbv && pCls.indexOf(' jp-has-trip-abv ') < 0) para.el.className += ' jp-has-trip-abv';
      para.hasTrip = true;
    }
    // 有和弦的段落留出“批注带”（CSS 用 .jp-has-chord 增加段距）
    if (hasChord && (' ' + para.el.className + ' ').indexOf(' jp-has-chord ') < 0) {
      para.el.className += ' jp-has-chord';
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

  /** 向上找最近的 .jp-line 谱行容器（延音弧按视觉行拆分时定位行范围） */
  function closestJpLine(node) {
    var cur = node;
    while (cur) {
      if (cur.className && (' ' + cur.className + ' ').indexOf(' jp-line ') >= 0) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  /** 音符所在视觉行的实际边界（相对 para.el 的 left/right）。
   *  flex-wrap 折行后，同一 .jp-line 可能占多行；按直接子项（.jp-m/.jp-bar）的 offsetTop 分组，
   *  取同一行子项的最小左缘与最大右缘——跨行延音弧的前半段收在第一个音符所在行的行末，
   *  后半段从第二个音符所在行的行首起，而不是一律画到段落容器右缘/左缘（未占满行时会偏）。 */
  function rowBoundsOf(noteDig, paraEl) {
    var lineEl = closestJpLine(noteDig);
    if (!lineEl) return null;
    var direct = noteDig;
    while (direct && direct.parentNode !== lineEl) direct = direct.parentNode;
    if (!direct) return null;
    var top = direct.offsetTop;
    var left = Infinity, right = -Infinity;
    var kids = lineEl.children;
    for (var i = 0; i < kids.length; i++) {
      var c = kids[i];
      if (Math.abs(c.offsetTop - top) > 2) continue;
      var p = posRel(c, paraEl);
      if (p.x < left) left = p.x;
      if (p.x + c.offsetWidth > right) right = p.x + c.offsetWidth;
    }
    if (left === Infinity) return null;
    return { left: left, right: right };
  }

  // 超宽行自己滚动，段落 SVG 不动。给该行单独的裁切窗口，只平移图层，不在滚动时反复测量音符。
  function syncLineOverlay(line) {
    if (line._jpOverlay) line._jpOverlay.setAttribute('x', line._jpLeft - line.scrollLeft);
  }

  function drawOverlay(para) {
    var svg = para.svg;
    if (!svg || !para.overlays.length) return;
    var w = para.el.offsetWidth, h = para.el.offsetHeight;
    if (!w || !h) return;
    svg.setAttribute('width', w);
    svg.setAttribute('height', h);
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    var em = parseFloat(win.getComputedStyle(para.el).fontSize) || 16;
    var els = para.noteEls;
    var lastLine, layer;

    para.overlays.forEach(function (sp) {
      var A = els[sp.a], B = els[sp.b];
      if (!A || !B) return;
      var line = closestJpLine(A.dig);
      if (line !== lastLine) {
        lastLine = line;
        layer = svg;
        if (line && line.classList.contains('jp-line-scroll')) {
          var left = posRel(line, para.el).x;
          var clip = svgEl('svg');
          clip.setAttribute('x', left);
          clip.setAttribute('width', line.clientWidth);
          clip.setAttribute('height', h);
          clip.setAttribute('overflow', 'hidden');
          svg.appendChild(clip);
          layer = svgEl('svg');
          layer.setAttribute('overflow', 'visible');
          clip.appendChild(layer);
          line._jpOverlay = layer;
          line._jpLeft = -left;
          syncLineOverlay(line);
        }
      }
      // 以音符所在行的实际字号计算几何：fitAll 缩行字号后，
      // 上方标注（.jp-abv）随行字号缩放，覆盖层也须同步，避免「3」与和弦挤到一起
      em = parseFloat(win.getComputedStyle(A.dig).fontSize) || em;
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
          layer.appendChild(pth);
        };
        if (sp.dir === 'down') {
          var yA = aBot + 0.14 * em, yB = bBot + 0.14 * em;
          addArc('M' + ax + ',' + yA + ' Q' + (ax + bx) / 2 + ',' +
            (Math.max(aBot, bBot) + 0.62 * em) + ' ' + bx + ',' + yB);
        } else if (Math.abs(bTop - aTop) > 0.55 * em) {
          // 跨行连音线（flex 换行）：按乐谱记法拆两段——前半段到 A 所在视觉行的行末，
          // 后半段从 B 所在视觉行的行首起，避免一条弧斜跨两行文字；
          // 行末/行首取该视觉行实际子项的左右边界（折行未占满整行 / 段落带左侧标签槽时不再偏）
          var yA2 = aTop - 0.24 * em, yB2 = bTop - 0.24 * em;
          var ba = rowBoundsOf(A.dig, para.el), bb = rowBoundsOf(B.dig, para.el);
          var xr = (ba ? ba.right : (para.el.clientWidth || w)) - 0.12 * em;
          if (xr < ax + 0.25 * em) xr = ax + 0.25 * em; // 弧线不允许往回画
          var xl = (bb ? bb.left : 0) + 0.2 * em;
          if (xl > bx - 0.25 * em) xl = Math.max(0, bx - 0.25 * em);
          addArc('M' + ax + ',' + yA2 + ' Q' + (ax + xr) / 2 + ',' + (yA2 - 0.5 * em) +
            ' ' + xr + ',' + yA2);
          addArc('M' + xl + ',' + yB2 + ' Q' + (xl + bx) / 2 + ',' + (yB2 - 0.5 * em) +
            ' ' + bx + ',' + yB2);
        } else {
          var y = Math.min(aTop, bTop) - 0.22 * em;
          addArc('M' + ax + ',' + (aTop - 0.24 * em) + ' Q' + (ax + bx) / 2 + ',' + (y - 0.62 * em) +
            ' ' + bx + ',' + (bTop - 0.24 * em));
        }
      } else { // trip：括线 + 「3」（紧贴音符上方，避开高音点/连线弧；上方和弦行由 CSS 抬升）
        var ly = Math.min(aTop, bTop) - 0.55 * em;
        var lx1 = pa.x, lx2 = pb.x + B.dig.offsetWidth;
        var tick = 0.14 * em;
        var ln = svgEl('path');
        ln.setAttribute('d', 'M' + lx1 + ',' + (ly + tick) + ' L' + lx1 + ',' + ly +
          ' L' + lx2 + ',' + ly + ' L' + lx2 + ',' + (ly + tick));
        ln.setAttribute('fill', 'none');
        ln.setAttribute('stroke', 'var(--text)');
        ln.setAttribute('stroke-width', '1');
        layer.appendChild(ln);
        var t3 = svgEl('text');
        t3.setAttribute('x', (lx1 + lx2) / 2);
        t3.setAttribute('y', ly - 0.08 * em);
        t3.setAttribute('text-anchor', 'middle');
        t3.setAttribute('fill', 'var(--text)');
        t3.setAttribute('style', 'font-size:' + (0.55 * em) + 'px;font-weight:600');
        t3.appendChild(document.createTextNode('3'));
        layer.appendChild(t3);
      }
    });
  }

  /** 只在谱面确实有对应联歌词时折叠附加文字。兼容无联号的旧单遍数据。 */
  function lyricKey(text) {
    return text.replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, '').replace(/祢/g, '你').replace(/祂/g, '他');
  }

  // ── 主渲染 ────────────────────────────────────────────────────────────────

  function render(container, data, opts) {
    opts = opts || {};
    if (!container) return null;
    var ed = pickEdition(data, opts.edition || 'blue');
    if (!ed) return null;

    // 和弦来源（原谱 / 脚本生成 / 自动）：按生效来源构造有效系统副本
    var chordRes = resolveChordSource(data, opts.chordSource || 'auto');
    var activeChordSrc = chordRes.src;
    var effSystems = effectiveSystemsFor(ed, data, activeChordSrc);
    if (effSystems !== ed.systems) {
      var edCopy = {};
      for (var ek in ed) {
        if (Object.prototype.hasOwnProperty.call(ed, ek)) edCopy[ek] = ed[ek];
      }
      edCopy.systems = effSystems;
      ed = edCopy;
    }

    var rootBaseClass = 'jp-score jp-layout-original';
    var root = el('div', rootBaseClass);
    root.setAttribute('data-chord-src', activeChordSrc);
    if (chordRes.tags.length) root.setAttribute('data-chord-tags', chordRes.tags.join(' '));

    var chordMode = (opts.chordMode && CHORD_MODES[opts.chordMode]) ? opts.chordMode : 'full';

    // 头部：序号 + 歌名（序号取索引 no/book，与歌曲列表/原谱一致的曲目编号）
    var meta = data.meta || ed.meta || {};
    var chordCtx = (chordMode === 'capo') ? buildCapoCtx(ed, meta, { shape: opts.capoShape }) : { mode: chordMode };
    var dataHasChords = false;
    for (var hc = 0; hc < ed.systems.length; hc++) {
      if (ed.systems[hc] && ed.systems[hc].chords && ed.systems[hc].chords.length) { dataHasChords = true; break; }
    }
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
    var headEl = null;
    if (headParts.length) {
      // 调名 / 拍号拆成独立分段 + 圆点分隔（原全角空格拼接）
      headEl = el('div', 'jp-head');
      for (var hp = 0; hp < headParts.length; hp++) {
        if (hp) headEl.appendChild(el('span', 'jp-head-sep'));
        headEl.appendChild(el('span', 'jp-head-part', headParts[hp]));
      }
      root.appendChild(headEl);
    }
    // 和弦档位胶囊：有和弦标注时始终显示当前档位（点击由 app 绑定打开「简谱显示」面板）
    if (dataHasChords) {
      var noteText = chordNoteText(chordMode, chordCtx, chordRes);
      if (noteText) {
        if (!headEl) { headEl = el('div', 'jp-head'); root.appendChild(headEl); }
        var noteCls = 'jp-chord-note' + (chordMode === 'capo' && chordCtx && !chordCtx.fallback && chordCtx.capo > 0 ? ' jp-capo' : '') + (activeChordSrc === 'gen' ? ' jp-chord-gen' : '');
        var chip = el('button', noteCls, noteText);
        chip.type = 'button';
        chip.setAttribute('data-jp-chord-chip', '1');
        chip.title = '点击切换和弦档位与显示设置';
        headEl.appendChild(chip);
      }
    }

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
    var verseStarts = [];
    var inline = {};
    var vts = ed.verseTexts || [];
    var choruses = ed.choruses || [];
    var leadingChorus = '';
    for (var si = 0; si < ed.systems.length; si++) {
      var sys = ed.systems[si];
      if (!sys || !sys.notes || !sys.notes.length) continue;
      var newStanza = false;
      if (sys.verse !== undefined && sys.verse !== null && sys.verse !== curVerse) {
        curVerse = sys.verse;
        newStanza = true;
      }
      var para;
      var newPara = false;
      if (!paras.length || !prevOpen || newStanza) {
        para = { el: el('span', 'jp-sys'), noteEls: [], overlays: [], hasLabel: false, verse: curVerse, svg: null };
        paras.push(para);
        root.appendChild(para.el);
        newPara = true;
      } else {
        para = paras[paras.length - 1];
      }
      if (newStanza) {
        para.el.setAttribute('data-verse', curVerse);
        verseStarts.push(para);
      }
      var vk = curVerse == null ? (verseCount ? 0 : 1) : curVerse;
      var lyrics = systemLyrics(sys);
      // 少数曲目每联先唱副歌。保留副标，核对完副歌后再在主歌首行标联号。
      if (newStanza) {
        var card = vts[curVerse - 1];
        leadingChorus = lyrics.chorus && card ? lyricKey(choruses[card.chorus] || '') : '';
      }
      var afterChorus = leadingChorus && lyricKey(inline[vk] || '') === leadingChorus;
      if (afterChorus) leadingChorus = '';
      inline[vk] = (inline[vk] || '') + lyrics.text;
      var lineLabel = '';
      if (lyrics.chorus) lineLabel = '\u526F';
      else if ((newStanza || afterChorus) && verseCount > 1) lineLabel = String(curVerse);
      appendSystem(para, sys, chordCtx, lineLabel, lyrics.chars);
      // 联 / 副起首的新段落：发丝线 + 上留白（仅段落首行，见 CSS .jp-stanza）
      if (newPara && lineLabel) para.el.className += ' jp-stanza';
      // 覆盖层 SVG 按需创建：无延音弧/三连音的段落不生成空 SVG（避免整页大量空节点）
      if (para.overlays.length && !para.svg) {
        para.svg = svgEl('svg');
        para.svg.setAttribute('class', 'jp-ov');
        para.el.insertBefore(para.svg, para.el.firstChild);
      }
      prevOpen = !!sys.openEnd;
    }
    // 含左侧标签的段落统一预留标签槽，保证各行谱面缩进一致、标签垂直对齐；
    // 同一联可能拆成多个段落（换行/非 openEnd 连段），首行显示联号后，该联后续行
    // 虽不重复显示联号，也须沿用同一标签槽，使谱面与歌词缩进跟首行一致。
    var gutterVerseOn = null;
    for (var pi = 0; pi < paras.length; pi++) {
      var pg = paras[pi];
      var hasVerseKey = pg.verse !== undefined && pg.verse !== null;
      var sameVerse = hasVerseKey && pg.verse === gutterVerseOn;
      if (pg.hasLabel) {
        pg.el.className += ' jp-has-gutter';
        if (hasVerseKey) gutterVerseOn = pg.verse;
      } else if (sameVerse) {
        pg.el.className += ' jp-has-gutter';
      } else if (gutterVerseOn !== null) {
        // 换联或离开已标注的联：重置，避免影响下一联（下一联首行会重新决定是否预留）
        gutterVerseOn = null;
      }
    }

    function jumpTo(target) {
      // 仅移动本曲滚动容器，不能用 scrollIntoView 带动三槽轨道或外层页面。
      var delta = target.getBoundingClientRect().top - container.getBoundingClientRect().top;
      var inset = opts.getTopInset ? opts.getTopInset() : 0;
      container.scrollTop = Math.max(0, container.scrollTop + delta - inset - 24);
    }
    function appendHeadControl(control) {
      if (!headEl) {
        headEl = el('div', 'jp-head');
        root.insertBefore(headEl, paras.length ? paras[0].el : null);
      }
      headEl.appendChild(control);
    }
    if (verseCount >= 3) {
      var picker = el('label', 'jp-jump', '共 ' + verseCount + ' 联');
      var select = el('select', 'jp-verse-select');
      select.setAttribute('aria-label', '跳转到指定联');
      select.appendChild(el('option', '', '跳转到…'));
      verseStarts.forEach(function (p) {
        var text = inline[p.verse] || '';
        var card = vts[p.verse - 1];
        var start = card && card.text && text.indexOf(card.text) !== -1 ? card.text : text;
        start = start.slice(0, 8);
        var option = el('option', '', '第 ' + p.verse + ' 联' + (start ? ' · ' + start : ''));
        option.value = String(p.verse);
        select.appendChild(option);
      });
      select.addEventListener('change', function () {
        var chosen = verseStarts[select.selectedIndex - 1];
        if (chosen) jumpTo(chosen.el);
        select.selectedIndex = 0;
      });
      picker.addEventListener('click', function (e) { e.stopPropagation(); });
      picker.appendChild(select);
      appendHeadControl(picker);
    }

    // 多节歌词文本（白版常见；蓝版通常为空）
    // 数据契约：verseTexts[]{verse?,page?,text,chorus?}，choruses[]=去重后的副歌文本；
    // vt.chorus 指向 choruses 下标（同曲多联共用一段副歌 / 不同联用不同副歌）。
    if (vts.length) {
      var vtWrap = el('div', 'jp-vts');
      var vtBody = el('div', 'jp-vts-body');
      var stanzaCount = 0;
      var missingLyrics = false;
      var shownChorus = {};
      var printedVerses = Object.keys(inline).map(function (v) { return lyricKey(inline[v]); });
      var addFu = function (chorusText) {
        // 副 单独一行标签（与序号同样式）
        var fuLabel = el('p', 'jp-vt jp-vt-fu-label');
        fuLabel.appendChild(el('b', 'jp-vt-no', '\u526F'));
        vtBody.appendChild(fuLabel);
        // 副歌歌词缩进 + 左侧竖线（CSS）
        var fuText = el('p', 'jp-vt jp-vt-fu-text');
        fuText.appendChild(el('span', 'jp-vt-text', chorusText));
        vtBody.appendChild(fuText);
      };
      var isNoiseVt = function (t) {
        return !t || /^(?:转?[大小]调|新歌颂咏|[（(）)\s]+)$/.test(t);
      };
      for (var vi = 0; vi < vts.length; vi++) {
        var vt = vts[vi] || {};
        var text = vt.text || '';
        var label = vt.verse ? String(vt.verse) :
                    (vt.page !== undefined ? '\u9875' + vt.page : '');
        var hasChorus = vt.chorus != null && choruses[vt.chorus] != null;
        var fuIdx = text.indexOf('\u526F');
        while (fuIdx >= 0 && !chorusMarker(text, fuIdx)) fuIdx = text.indexOf('副', fuIdx + 1);
        // 数据层清洗的兜底：旧数据里的调号 / 括号 / 空行噪声不渲染
        if (isNoiseVt(text)) {
          if (!hasChorus) continue;
          text = '';
        }
        var fu = hasChorus ? choruses[vt.chorus] : '';
        if (!hasChorus && fuIdx >= 0) {
          fu = text.slice(fuIdx + 1);
          text = text.slice(0, fuIdx);
        }
        if (text) {
          stanzaCount++;
          var printed = lyricKey(inline[vt.verse || stanzaCount] || '');
          var words = lyricKey(text);
          if (!printed || printed.indexOf(words) === -1) missingLyrics = true;
          var p = el('p', 'jp-vt');
          if (label) p.appendChild(el('b', 'jp-vt-no', label));
          p.appendChild(el('span', 'jp-vt-text', text));
          vtBody.appendChild(p);
        }
        // 兼容新旧数据混用：相同副歌只在首次出现时显示，变词副歌保留。
        if (fu && !shownChorus['t' + fu]) {
          shownChorus['t' + fu] = 1;
          addFu(fu);
          var chorusKey = lyricKey(fu);
          if (!printedVerses.some(function (v) { return v.indexOf(chorusKey) !== -1; })) missingLyrics = true;
        }
      }
      if (vtBody.firstChild) {
        var vtHd = el('button', 'jp-vts-hd');
        vtHd.type = 'button';
        vtHd.appendChild(el('span', 'jp-vts-hd-title', '歌词全文'));
        if (stanzaCount) vtHd.appendChild(el('span', 'jp-vts-cnt', stanzaCount + ' 节'));
        vtHd.appendChild(el('span', 'jp-vts-chev', '\u25BE'));
        if (missingLyrics) {
          vtWrap.className += ' open';
          var lyricsBtn = el('button', 'jp-lyrics-jump', '查看歌词 ↓');
          lyricsBtn.type = 'button';
          lyricsBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            vtWrap.classList.add('open');
            vtHd.setAttribute('aria-expanded', 'true');
            syncPageCenter();
            jumpTo(vtWrap);
            if (opts.onLayout) opts.onLayout();
          });
          appendHeadControl(lyricsBtn);
        }
        vtHd.setAttribute('aria-expanded', missingLyrics ? 'true' : 'false');
        vtHd.addEventListener('click', function (e) {
          e.stopPropagation();
          var nowOpen = vtWrap.classList.toggle('open');
          vtHd.setAttribute('aria-expanded', nowOpen ? 'true' : 'false');
          syncPageCenter();
          if (opts.onLayout) opts.onLayout();
        });
        vtWrap.appendChild(vtHd);
        vtWrap.appendChild(vtBody);
        root.appendChild(vtWrap);
      }
    }

    container.appendChild(root);

    // ── 生命周期 ──
    var destroyed = false;
    var rafPending = false;
    var ro = null;
    var lastFitW = -1;
    var basePadTop = null;      // .jp-score 初始 padding-top（未做居中补偿时）
    var basePadBottom = null;   // .jp-score 初始 padding-bottom
    var curPadTop = 0;          // 当前生效 padding-top（基线或居中补偿值，避免反复读样式）

    /** 谱行可用宽度：行宽减去左右留白与左侧标签槽。已加 jp-row-center 的 .jp-line 会收缩到
     *  内容宽度，不能用它自己的 clientWidth 判断是否超宽/是否短行，须统一用此值。 */
    function rowAvailWidth(row, line) {
      var rw = (row && row.clientWidth) || 0;
      if (rw > 0) {
        var cs = win.getComputedStyle(row);
        var pl = parseFloat(cs.paddingLeft) || 0;
        var pr = parseFloat(cs.paddingRight) || 0;
        var lb = row.querySelector ? row.querySelector('.jp-line-label') : null;
        var lw = lb ? (lb.offsetWidth || 0) : 0;
        return Math.max(0, rw - pl - pr - lw);
      }
      return line ? (line.clientWidth || 0) : 0;
    }

    /** 谱行内容实际宽度（首子项左缘到末子项右缘） */
    function lineContentWidth(line) {
      var kids = line && line.children;
      if (!kids || !kids.length) return 0;
      var first = kids[0], last = kids[kids.length - 1];
      if (!first.getBoundingClientRect || !last.getBoundingClientRect) return 0;
      var fr = first.getBoundingClientRect(), lr = last.getBoundingClientRect();
      return lr.right - fr.left;
    }

    /** 原谱整行排列：一个系统固定一行（不折行），超宽时先收紧 --jp-k，
     *  再取全曲最小所需字号统一写到所有行（含未超宽行——保证整曲字号/歌词全局统一，
     *  末行不独自变大变小），仍超宽且低于下限的行改横滑（.jp-line-scroll）。 */
    // 最低缩放字号：优先保证整行完整显示（歌词 1.05em 后行宽略增，12px 下限会让
    // 六拍多小节类谱行直接转横滑、右侧被裁），低于 9.5px 才改为横向滑动
    var MIN_LINE_FS = 9.5;
    function fitOriginal(lines) {
      // 1) 批量读宽度，筛出超宽行（用行的可用宽度，居中收缩后也能正确判定）
      var over = [];
      for (var i = 0; i < lines.length; i++) {
        var ln = lines[i];
        var lw = ln.clientWidth ? (rowAvailWidth(ln.parentNode, ln) || ln.clientWidth) : 0;
        if (lw && ln.scrollWidth > lw + 0.5) over.push({ line: ln, w: lw });
      }
      if (!over.length) return false;
      // 2) 先收紧行内间距（只写）
      for (var a = 0; a < over.length; a++) over[a].line.style.setProperty('--jp-k', '0.66');
      // 3) 全曲统一字号：取各超宽行（收紧后）所需字号的最小值，统一写到所有行——
      //    未超宽的短行同步缩小，整曲字号/歌词全局统一，末行不再独自保持基准大字
      var baseFs = parseFloat(win.getComputedStyle(root).fontSize) || 18;
      var uni = baseFs;
      for (var b = 0; b < over.length; b++) {
        var o = over[b], cw = o.line.scrollWidth;
        if (cw > o.w + 0.5) uni = Math.min(uni, baseFs * (o.w / cw));
      }
      if (uni < baseFs) {
        if (uni < MIN_LINE_FS) uni = MIN_LINE_FS;
        for (var u = 0; u < lines.length; u++) lines[u].style.setProperty('--jp-fs', uni + 'px');
      }
      // 4) 校验最多 2 轮：仍超宽的行要么继续全曲统一收紧，要么低于下限转横滑（保持统一字号）
      for (var pass = 0; pass < 2; pass++) {
        var nextFs = uni;
        for (var r = 0; r < over.length; r++) {
          var n = over[r], cw2 = n.line.scrollWidth;
          if (cw2 > n.w + 0.5) {
            var f2 = uni * (n.w / cw2);
            if (f2 < MIN_LINE_FS) f2 = MIN_LINE_FS;
            // 所有宽度来自同一轮测量，不能每遇到一行就把同一比例再乘一次。
            nextFs = Math.min(nextFs, f2);
          }
        }
        if (nextFs === uni) break;
        uni = nextFs;
        for (var w2 = 0; w2 < lines.length; w2++) lines[w2].style.setProperty('--jp-fs', uni + 'px');
      }
      var scrollLines = over.filter(function (o) { return o.line.scrollWidth > o.w + 0.5; });
      scrollLines.forEach(function (o) { o.line.classList.add('jp-line-scroll'); });
      return true;
    }

    /** 谱行布局：复位上一轮的收紧/缩放/横滑状态后按原谱整行重新适配（收紧间距、整行缩放、超下限转横滑）。
     *  返回是否改动了布局（调用方据此重画延音弧/三连音覆盖层）。 */
    function fitAll(force) {
      var w0 = root.clientWidth;
      if (!w0) return false; // 容器隐藏（如切换视图时）不测量
      if (!force && w0 === lastFitW) return false;
      lastFitW = w0;

      var lines = [];
      for (var i = 0; i < paras.length; i++) {
        var ls = paras[i].el.querySelectorAll('.jp-line');
        for (var j = 0; j < ls.length; j++) lines.push(ls[j]);
      }
      // 1) 批量复位（只写不读）
      for (var r = 0; r < lines.length; r++) {
        var ln = lines[r];
        if (ln.style.getPropertyValue('--jp-k')) ln.style.removeProperty('--jp-k');
        if (ln.style.getPropertyValue('--jp-fs')) ln.style.removeProperty('--jp-fs');
        if (ln.style.fontSize) ln.style.fontSize = '';
        ln.classList.remove('jp-line-scroll');
        ln._jpOverlay = null;
        ln.parentNode.classList.remove('jp-row-center');
      }
      // 2) 原谱整行适配：先收紧间距，再全曲统一缩放，超下限转横滑
      var changed = fitOriginal(lines);
      // 3) 联号/副字药丸与歌词行对齐：按每行生效字号计算左侧标签的 padding-top
      //    （药丸尺寸不变：半高 ≈ .551 × 基准字号；歌词行中心 ≈ 行字号 × 2.94em），
      //    谱行缩放后药丸仍落在歌词同一水平线
      var baseFsL = parseFloat(win.getComputedStyle(root).fontSize) || 18;
      var fsNow = lines.length && parseFloat(win.getComputedStyle(lines[0]).fontSize);
      if (fsNow) root.style.setProperty('--jp-unit', fsNow + 'px');
      for (var L = 0; L < lines.length; L++) {
        var lnL = lines[L], rowL = lnL.parentNode;
        if (!rowL || !rowL.querySelector || !rowL.querySelector('.jp-line-label')) continue;
        if (!fsNow) continue;
        rowL.style.setProperty('--jp-lab-pt', (fsNow * 2.94 - baseFsL * 0.551).toFixed(2) + 'px');
      }
      // 即使新宽度不再需要缩小，也可能刚刚取消了原有横滑和缩放。
      return changed || lines.length > 0;
    }

    /** 内容不足一屏（一页）时整页垂直居中：padding-top 补偿（同 PDF 视图的块级居中方案，
     *  避免 flex auto margin 在旧 Safari 滚动容器上的负边距问题）。
     *  只按内容高度决定是否加 jp-page-center；水平居中由 syncRowCenter 按行处理。 */
    function syncPageCenter() {
      if (destroyed) return;
      var cw = container.clientWidth || 0;
      var ch = container.clientHeight || 0;
      if (!cw || !ch) return;
      if (basePadTop === null) {
        var cs0 = win.getComputedStyle(root);
        basePadTop = parseFloat(cs0.paddingTop) || 0;
        basePadBottom = parseFloat(cs0.paddingBottom) || 0;
        curPadTop = basePadTop;
      }
      var ccs = win.getComputedStyle(container);
      var cpb = parseFloat(ccs.paddingBottom) || 0; // 底部导航预留区不计入可视高度
      var avail = ch - cpb;
      if (avail <= 0) return;
      var contentH = root.offsetHeight - curPadTop - basePadBottom;
      var fits = contentH > 0 && (contentH + basePadTop + basePadBottom <= avail + 1);
      root.classList.toggle('jp-page-center', fits);
      var wantTop = fits ? Math.round((avail - contentH) / 2) : basePadTop;
      if (wantTop < basePadTop) wantTop = basePadTop;
      if (Math.abs(wantTop - curPadTop) > 0.5) {
        if (wantTop === basePadTop) root.style.removeProperty('padding-top');
        else root.style.paddingTop = wantTop + 'px';
        curPadTop = wantTop;
      }
    }

    /** 谱行居中：每个系统独占一行，内容未超宽（含整行缩放后）的非横滑行
     *  一律给 .jp-row 加 jp-row-center——左侧标签槽与谱行作为整体水平居中，不再左对齐留大片空白；
     *  超宽横滑行保持左对齐。
     *  返回是否改动了布局（行位置变化后需重画覆盖层）。 */
    var centeredRows = [];
    function syncRowCenter() {
      if (destroyed) return false;
      var allLines = root.querySelectorAll('.jp-line');
      var want = [];
      for (var i = 0; i < allLines.length; i++) {
        var ln = allLines[i];
        if (!ln.children || !ln.children.length) continue;
        if (ln.classList && ln.classList.contains('jp-line-scroll')) continue;
        var rw = ln.parentNode;
        if (!rw || !rw.className || (' ' + rw.className + ' ').indexOf(' jp-row ') < 0) continue;
        var aw = rowAvailWidth(rw, ln);
        if (!aw) continue;
        var cw = lineContentWidth(ln);
        if (cw > 0 && cw <= aw + 0.5) want.push(rw);
      }
      var changed = false;
      for (var p = 0; p < centeredRows.length; p++) {
        if (want.indexOf(centeredRows[p]) < 0) {
          centeredRows[p].classList.remove('jp-row-center');
          changed = true;
        }
      }
      for (var w = 0; w < want.length; w++) {
        if (!want[w].classList.contains('jp-row-center')) {
          want[w].classList.add('jp-row-center');
          changed = true;
        }
      }
      centeredRows = want;
      return changed;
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
      var changed = fitAll(false);
      if (syncRowCenter()) changed = true; // 谱行居中开关变化会移动行内音符，需重画覆盖层
      syncPageCenter();
      if (changed) scheduleDraw(); // 仅行宽/字号变化时覆盖层几何才变化；高度变化不用重画
      if (opts.onLayout) opts.onLayout();
    }

    function onLineScroll(e) { syncLineOverlay(e.target); }
    root.addEventListener('scroll', onLineScroll, true);
    if (win.ResizeObserver) {
      ro = new win.ResizeObserver(onResize);
      ro.observe(root);
      ro.observe(container); // 容器高度变化（横竖屏/视口调整）也要重算是否整页居中
    } else {
      win.addEventListener('resize', onResize);
    }
    fitAll(true);
    syncRowCenter();
    syncPageCenter();
    scheduleDraw();

    return {
      el: root,
      refresh: function () { fitAll(true); syncRowCenter(); syncPageCenter(); drawAll(); },
      destroy: function () {
        if (destroyed) return;
        destroyed = true;
        root.removeEventListener('scroll', onLineScroll, true);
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

  /** 数据是否含和弦标注（原谱或脚本生成；供调用方决定「和弦」分区是否可用） */
  function hasChords(data) {
    if (!data) return false;
    if (data.editions) return hasChords(data.editions.blue) || hasChords(data.editions.white);
    return printedHasChords(data) || hasGenChords(data);
  }

  // ── 导出 ──────────────────────────────────────────────────────────────────

  win.CXJianpu = {
    render: render,
    hasEdition: hasEdition,
    hasChords: hasChords,
    printedHasChords: printedHasChords,
    hasGenChords: hasGenChords,
    parseGenChords: parseGenChords,
    resolveChordSource: resolveChordSource,
    tripGroups: tripGroups,
    transformChord: transformChord,
    buildCapoCtx: buildCapoCtx,
    effectiveSystemsFor: effectiveSystemsFor
  };
})();
