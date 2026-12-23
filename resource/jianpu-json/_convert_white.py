# -*- coding: utf-8 -*-
"""
sg 白版 PDF → 结构化简谱 JSON（正式版）
- 字符级统一码表（quoteright=小节线, ;/:=增时线, L/l=附点, x=单减时线, b=双减时线,
  z=低音点, r=高音点, v=低音+减时线组合, /=终止线）—— b 代(命名)与 x 代(GID)字体通吃
- 前缀队列/后缀附加解析架构（白版为"修饰符+数字"记谱，区别于蓝版"单字形"记谱）
- 吉他和弦提取（TimesNewRoman 主行+上标, 谱行上方逐小节）
- 逐字歌词对位（MingLiU 繁体, 第一段行）+ 多段歌词重组
- 跨系统小节合并校验 / 拍号反推（与蓝版 convert2.py 同构 QC）
码表依据：b-101 与蓝版逐音符 16/16 小节线位对齐 + b-026/b-338 高清渲染视觉三重验证
"""
import sys, io, os, json, re, glob, statistics, collections
sys.path.insert(0, r'.temp\pylibs')
import pymupdf
from fontTools.ttLib import TTFont

# 和弦 token 语法：根音 + 性质/数字/升降/括号双和弦 + 可选转位低音
CHORD_TOKEN_RE = re.compile(
    r'\(?[A-G][#b]?(?:(?:maj|min|dim|aug|sus|add|m|M|°|ø|\+)|[#b]?\d+|\d*/\d+|\([^)]*\))*\)?'
    r'(?:/[A-G][#b]?)?')

# ---------- 白版 JianPu 字符码表 ----------
DIGIT = {'a': 1, 's': 2, 'd': 3, 'f': 4, 'g': 5, 'h': 6, 'j': 7, 'k': 0}
DUR = {0: 1.0, 1: 0.5, 2: 0.25, 3: 0.125}
# 前缀（作用于后一音符）
PRE_U = {'x': 1, 'b': 2}                 # 减时线（单/双）
PRE_O = {'z': -1, 'r': +1}               # 低音/高音点
PRE_UO = {'v': (1, -1)}                  # 低音点+单减时线组合字形
PRE_UO2 = {'m': (2, -1)}                # 低音点+双减时线组合字形（十六分伴随）
PRE_ACC = {'q': '#', 'e': 'n'}           # 升号/还原号(待验证)
PRE_FERM = {'i'}                         # fermata 等(待验证)
# 后缀（作用于前一音符）
POST_DOT = {'L', 'l'}
POST_HOLD = {';', ':'}
# 小节线/结构（comma/period 等反复类记号降级为 marks，避免假拆分）
BAR = {"'": 'bar', '\u2019': 'bar', '\u2018': 'bar', '/': 'end',
       '\u201d': 'bar', '\u201c': 'bar'}
STRUCT_MARK = {',': 'rstart?', '.': 'rend?', '\\': 'end?', '?': 'end?'}
# 弧线/连接/其它
ARC = set('tyu)"')                     # 延音线弧段(t=左,y=中,u=右,)=短弧,"=弧中变体)
TRIP = 'o'                               # 三连音 3
SKIP = set('c ')                         # 连接线段/空格（m 已提升为低音十六分伴随）
GRAVE = '`'                              # 房子记号前缀
NUMS = set('1234567890')                 # 数字(房子记号号数/D.C.)
# 字形名后备表（字符解码失败时使用）
GN = {'quoteright': 'bar', 'uni0091': 'bar', 'uni0092': 'bar',
      'semicolon': 'hold', 'colon': 'hold',
      'L': 'dot', 'l': 'dot',
      'slash': 'end', 'quotedblleft': 'end', 'comma': 'rstart',
      'period': 'rend', 'backslash': 'end', 'question': 'end',
      'space': 'skip', 'parenright': 'arc', 'grave': 'grave'}

CJK = re.compile(r'[\u4e00-\u9fff\u3000-\u303f\uff01-\uff5e]')
PUNCT = re.compile(r'^[，。、；：！？…—‘’“”（）·\u3000-\u303f\uff01-\uff5e,;:!?.\-…]$')
VERSE_MARK = re.compile(r'^[一二三四五六七八九十]+[)）]$')

def canon_key(k):
    """调号规范化：'Bb'/'E♭' → 'bB'；'bE'/'降E' → 'bE'（降号前缀+大写字母）"""
    if not k:
        return k
    s = str(k).strip().replace('\u266d', 'b').replace('\u266f', '#')
    m = re.match(r'^([A-Ga-g])([#b])?$', s)
    if m:
        return (m.group(2) or '') + m.group(1).upper()
    m = re.match(r'^([#b])?([A-Ga-g])$', s)
    if m:
        return (m.group(1) or '') + m.group(2).upper()
    return s

BOOKMAP = {'b': '补充本', 'x': '新歌颂咏', 'd': '大本', 'c': '唱诗人',
           'e': '儿童诗歌', 'q': '青年诗歌'}

_fontorder = {}
def glyph_order(doc, xrefname):
    key = id(doc)
    if key not in _fontorder:
        _fontorder[key] = {}
    if xrefname in _fontorder[key]:
        return _fontorder[key][xrefname]
    order = None
    base = xrefname.split('+')[-1]
    for pno in range(doc.page_count):
        for ft in doc[pno].get_fonts():
            if base in (ft[3] or ''):
                try:
                    b, fext, t2, buf = doc.extract_font(ft[0])
                    if buf:
                        order = TTFont(io.BytesIO(buf)).getGlyphOrder()
                except Exception:
                    pass
                break
        if order:
            break
    _fontorder[key][xrefname] = order
    return order

def resolve(ch, gn):
    """(语义, 值) —— 字符优先, 字形名后备"""
    if ch in DIGIT: return ('n', DIGIT[ch])
    if ch in PRE_U: return ('u', PRE_U[ch])
    if ch in PRE_O: return ('o', PRE_O[ch])
    if ch in PRE_UO: return ('uo', PRE_UO[ch])
    if ch in PRE_UO2: return ('uo', PRE_UO2[ch])
    if ch in PRE_ACC: return ('acc', PRE_ACC[ch])
    if ch in PRE_FERM: return ('ferm', None)
    if ch in POST_DOT: return ('dot', None)
    if ch in POST_HOLD: return ('hold', None)
    if ch in BAR: return ('bar', BAR[ch])
    if ch in STRUCT_MARK: return ('struct', ch)
    if ch in ARC: return ('arc', ch)
    if ch == TRIP: return ('trip', None)
    if ch in SKIP: return ('skip', None)
    if ch == GRAVE: return ('grave', None)
    if ch in NUMS: return ('num', ch)
    # 字形名后备
    g = GN.get(gn)
    if g == 'bar': return ('bar', 'bar')
    if g == 'hold': return ('hold', None)
    if g == 'dot': return ('dot', None)
    if g == 'end': return ('bar', 'end')
    if g == 'rstart': return ('bar', 'rstart')
    if g == 'rend': return ('bar', 'rend')
    if g == 'skip': return ('skip', None)
    if g == 'arc': return ('arc', ')')
    if g == 'grave': return ('grave', None)
    return (None, None)

def parse_stream(chars, unknown, flags_local):
    """chars: [(sem,val,ch,gn,x0,x1)] x序 → (notes, bars, arcs_runs, marks)"""
    notes, bars, arcs_runs, marks = [], [], [], []
    last = None
    pend_u, pend_o, pend_acc, pend_marks = 0, 0, None, []
    pend_end = False
    cur_arc = None
    struct_marks = []   # (x, ch)
    trip_centers = []   # 3 记号紧邻的中间音符索引（解析到该记号时 len(notes)）
    seen_centers = set()
    def close_arc():
        nonlocal cur_arc
        if cur_arc:
            arcs_runs.append(tuple(cur_arc)); cur_arc = None
    for sem, val, ch, gn, x0, x1 in chars:
        if sem == 'skip':
            continue
        if sem == 'n':
            close_arc()
            n = {'n': val, 'o': pend_o, 'u': pend_u, 'd': DUR[pend_u],
                 'x': round((x0 + x1) / 2, 1)}
            if val == 0: n['r'] = 1
            if pend_acc: n['acc'] = pend_acc
            if pend_marks: n['mk'] = pend_marks
            if pend_end: n['end'] = pend_end
            notes.append(n); last = n
            pend_u, pend_o, pend_acc, pend_marks, pend_end = 0, 0, None, [], False
            continue
        if sem == 'u': pend_u = max(pend_u, val); continue
        if sem == 'o': pend_o += val; continue
        if sem == 'uo':
            pend_u = max(pend_u, val[0]); pend_o += val[1]
            if ch == 'm': flags_local.add('m_glyph')
            continue
        if sem == 'acc': pend_acc = val; flags_local.add('accidental'); continue
        if sem == 'ferm': pend_marks.append('ferm'); flags_local.add('fermata'); continue
        if sem == 'grave': pend_end = True; continue
        if sem == 'num':
            if pend_end: pend_marks.append('end' + val)
            else: flags_local.add('num_orphan')
            pend_end = False
            continue
        if sem == 'dot':
            if last is not None:
                cnt = last.get('dot', 0) + 1
                if 'd0' not in last:
                    last['d0'] = last['d']
                last['dot'] = cnt
                last['d'] = round(last['d0'] * (2 - 0.5 ** cnt), 4)
            else: flags_local.add('dot_no_note')
            continue
        if sem == 'hold':
            if last is not None:
                last['d'] = round(last['d'] + 1.0, 3); last['hold'] = last.get('hold', 0) + 1
            else: flags_local.add('beat_no_note')
            continue
        if sem == 'bar':
            close_arc()
            bars.append({'at': len(notes), 't': val})
            continue
        if sem == 'struct':
            close_arc()
            struct_marks.append((round((x0 + x1) / 2, 1), ch))
            flags_local.add('struct_mark')
            continue
        if sem == 'arc':
            if cur_arc is None: cur_arc = [x0, x1, 0]
            else:
                cur_arc[1] = max(cur_arc[1], x1); cur_arc[2] += 1
            continue
        if sem == 'trip':
            close_arc()
            # 白版「3」字形位于中间音符之前：此时尚未解析的下一音符即中间音符
            trip_centers.append(len(notes))
            flags_local.add('triplet')
            continue
        unknown[ch if ch.strip() else 'space_like'] = unknown.get(ch, 0) + 1
    close_arc()
    # 三连音：3 记号紧邻中间音符之前，取 center-1..center+1 三个连续音符，时值 ×2/3
    # （旧算法按距离选最近 3 个，音符间距不均或距离并列时会选错/漏音）
    for center in trip_centers:
        if center >= 1 and center + 1 < len(notes) and center not in seen_centers:
            seen_centers.add(center)
            for i in (center - 1, center, center + 1):
                notes[i]['d'] = round(notes[i]['d'] * 2 / 3, 3)
                notes[i]['trip'] = 1
        else:
            flags_local.add('trip_odd')
    return notes, bars, arcs_runs, marks, struct_marks

def band_key(c, dh):
    return round((c[3] + c[5]) / 2 / (dh * 0.55))

def parse_pdf(path):
    doc = pymupdf.open(path)
    _fontorder.pop(id(doc), None)
    song = {'src': path.replace('\\', '/'), 'pages': doc.page_count,
            'systems': [], 'verseTexts': [], 'meta': {},
            'qc': {'flags': [], 'unknown': {}}}
    header_texts = []
    all_flags = set()
    verse_lines = []   # (page, sys_order, verse_idx, text)
    for pno in range(doc.page_count):
        page = doc[pno]
        tr = page.get_texttrace()
        jp = []
        seq = 0
        for span in tr:
            if 'JianPu' not in span['font']:
                continue
            order = glyph_order(doc, span['font'])
            for (ucs, gid, origin, bbox) in span['chars']:
                gn = order[gid] if order and gid < len(order) else 'GID%d' % gid
                jp.append((chr(ucs), gn, bbox[0], bbox[1], bbox[2], bbox[3], seq))
                seq += 1
        # 非 JianPu 文本
        pd = page.get_text('rawdict')
        tnr_chars = []    # (ch, x0,y0,x1,y1, sz)
        lyric_chars = []  # (ch, x0,y0,x1,y1, sz)
        title_span = None
        jp_span_ys = []
        for blk in pd['blocks']:
            if blk.get('type') != 0: continue
            for line in blk.get('lines', []):
                for span in line.get('spans', []):
                    txt = ''.join(c['c'] for c in span.get('chars', []))
                    if not txt.strip(): continue
                    f = span.get('font') or ''
                    sz = span.get('size', 0)
                    bb = span['bbox']
                    if pno == 0:
                        header_texts.append((txt, sz, bb[1], f))
                    if 'JianPu' in f:
                        if any(c in DIGIT for c in txt):
                            jp_span_ys.append(bb[1])
                        continue
                    if 'Times' in f:
                        for c in span.get('chars', []):
                            b2 = c['bbox']
                            tnr_chars.append((c['c'], b2[0], b2[1], b2[2], b2[3], sz))
                    elif ('Ming' in f or 'SimSun' in f or 'Song' in f):
                        if pno == 0 and sz > 18.5 and bb[1] < 40 and title_span is None:
                            title_span = (txt, bb[1])
                        if VERSE_MARK.match(txt.strip()):
                            continue
                        for c in span.get('chars', []):
                            b2 = c['bbox']
                            lyric_chars.append((c['c'], b2[0], b2[1], b2[2], b2[3], sz))
        if not jp:
            # 纯文本页：歌词续页
            lines = {}
            for ch, x0, y0, x1, y1, sz in lyric_chars:
                if CJK.match(ch):
                    lines.setdefault(round((y0 + y1) / 2 / 12), []).append((x0, ch))
            for k in sorted(lines):
                seqtxt = ''.join(c for _, c in sorted(lines[k])).strip()
                if seqtxt:
                    song['verseTexts'].append({'page': pno + 1, 'text': seqtxt})
            continue
        hts = [c[5] - c[3] for c in jp]
        dh = statistics.median(hts) if hts else 18.0
        bands = {}
        for c in sorted(jp, key=lambda c: (c[2], c[6])):
            bands.setdefault(band_key(c, dh), []).append(c)
        # 歌词行（按 y 分组）
        lyric_lines = {}
        for ch, x0, y0, x1, y1, sz in lyric_chars:
            if CJK.match(ch) and not PUNCT.match(ch):
                lyric_lines.setdefault(round((y0 + y1) / 2 / 10), []).append((x0, x1, ch, sz, y0))
        line_infos = []
        for k in sorted(lyric_lines):
            lst = sorted(lyric_lines[k])
            txt = ''.join(c for _, _, c, _, _ in lst)
            line_infos.append({'ymid': k * 10.0, 'y0': min(c[4] for c in lst),
                               'chars': lst, 'text': txt})
        # 和弦行（TimesNewRoman, sz>=16 主行）
        chord_lines = {}
        for ch, x0, y0, x1, y1, sz in tnr_chars:
            if sz >= 13.5 and ch.strip():
                chord_lines.setdefault(round((y0 + y1) / 2 / 6), []).append((x0, x1, ch, sz, y0))
            elif sz < 13.5 and ch.strip():
                chord_lines.setdefault(('sup', round((y0 + y1) / 2 / 6)), []).append((x0, x1, ch, sz, y0))
        chord_parsed = []   # (y0, [{c, x}])
        sup_keys = [k for k in chord_lines if isinstance(k, tuple)]
        for k in sorted([k for k in chord_lines if not isinstance(k, tuple)]):
            mains = sorted(chord_lines[k])
            cy0 = min(c[4] for c in mains)
            ymid = k * 6.0
            sups = []
            for sk in sup_keys:
                sy = sk[1] * 6.0
                if -8 < sy - ymid < 16:
                    sups.extend(chord_lines[sk])
            allc = sorted([(x0, x1, c, 1) for x0, x1, c, _, _ in mains] +
                           [(x0, x1, c, 0) for x0, x1, c, _, _ in sups])
            _seen_c = set()
            _dedup_c = []
            for it in allc:  # 有些白版 PDF 和弦文字层重复叠放（b/467），按坐标去重
                key = (round(it[0], 1), round(it[1], 1), it[2], it[3])
                if key not in _seen_c:
                    _seen_c.add(key)
                    _dedup_c.append(it)
            allc = _dedup_c
            # 按和弦语法逐 token 识别，不能只按字距拼接：白版相邻两个和弦
            # 字距可小到 4pt（如 FmBm、CG7C、AmD7），旧 >=12pt 会并成错误和弦。
            txt = ''.join(c for x0, x1, c, _m in allc)
            chords = []
            for mt in CHORD_TOKEN_RE.finditer(txt):
                tok = mt.group(0)
                if not tok:
                    continue
                a = allc[mt.start()]
                b = allc[mt.end() - 1]
                chords.append({'c': tok, 'x0': a[0], 'x1': b[1]})
            if any(re.search(r'\d/\d', cd.get('c', '')) for cd in chords):
                continue  # 调号/拍号页头（如 b 4/4），不是和弦
            if chords:
                chord_parsed.append((cy0, chords))
        sys_ys = []
        band_keys = sorted(bands)
        # 同一谱行可能被拆成多个 JianPu 文本 span（长号/连音/多段小节），
        # y0 相同或相邻；去重后再按行索引映射，避免 ry 行号整体后移导致
        # 和弦/歌词锚到上一行（b/308 第 3 行起整行错位）
        jp_span_sorted = []
        for y in sorted(jp_span_ys):
            if not jp_span_sorted or y - jp_span_sorted[-1] > 0.5:
                jp_span_sorted.append(y)
        ry_map = {}
        for i, k in enumerate(band_keys):
            lst = bands[k]
            ymid = statistics.median([(c[3] + c[5]) / 2 for c in lst])
            # 谱行锚点直接由本行字形顶部推回 rawdict 行顶（不再按 band 序号取
            # jp_span_ys：空白/无音符的额外 band 会让后续行整体错位，b/020 等）
            ry = min(c[3] for c in lst) - 22.6
            ry_map[k] = ry
            sys_ys.append((ymid, ry, k, lst))
        # 同一视觉谱行被拆成多个 JianPu span（y 略错开数 pt，如 x/007 一行 16 音符
        # 分成两段）时合并为一个系统，否则后半段会丢和弦
        merged_sys = []
        for item in sys_ys:
            if merged_sys and abs(item[0] - merged_sys[-1][0]) < 10.0:
                prev = merged_sys[-1]
                lst = prev[3] + item[3]
                ymid = statistics.median([(c[3] + c[5]) / 2 for c in lst])
                merged_sys[-1] = (ymid, min(c[3] for c in lst) - 22.6, prev[2], lst)
            else:
                merged_sys.append(item)
        sys_ys = merged_sys
        all_rys = [x[1] for x in sys_ys]
        valid_band_idx = [
            j for j, (_ymid, _ry, _k, lst0) in enumerate(sys_ys)
            if any(resolve(c[0], c[1])[0] == 'n' for c in lst0)]
        valid_set = set(valid_band_idx)
        # 先按「最近的上方和弦行」把每条和弦行挂到唯一一条谱行（主旋律行）：
        # 双声部里低声部紧贴主旋律，也会落在同一条和弦行的感应区间内，所以
        # 必须一条和弦行只归最近的那行，不能每行各自抢同一条。
        # 跳过无音符伪 band（如反复结尾号 1` 31 的 JianPu 行），否则和弦被
        # 挂到随后被丢弃的 band 上（x/044 第 7 行漏 C F C）。
        # q/257 等曲目和弦行与谱行间距约 50pt，阈值放宽到 -60~+10（和弦行
        # 间距远大于此，不会跨系统误挂）。
        matched_ch = {}
        for cy, chords in chord_parsed:
            best_i, best_d = None, None
            for si2, (ymid2, ry2, k2, lst2) in enumerate(sys_ys):
                if si2 not in valid_set:
                    continue
                dd = cy - ry2
                if -60 < dd < 10 and (best_d is None or abs(dd) < best_d):
                    best_d = abs(dd)
                    best_i = si2
            if best_i is not None:
                matched_ch[best_i] = chords
        # 白版双声部排版：主旋律下方紧邻的低声部行没有和弦行（白版只在主旋律
        # 上方印和弦）；低声部保留 notes/bars/slurs，不挂和弦/歌词。
        low_flags = [False] * len(sys_ys)
        for i2, (ymid2, _ry2, _k2, lst2) in enumerate(sys_ys):
            if i2 in matched_ch:
                continue
            # 仅对邻接「有和弦的主旋律行」且行距很近（<90pt）的无和弦行判为低声部
            for j2 in (i2 - 1, i2 + 1):
                if 0 <= j2 < len(sys_ys) and j2 in matched_ch:
                    if 0 < abs(sys_ys[j2][0] - ymid2) < 90:
                        low_flags[i2] = True
                        break
        valid_ry = [all_rys[j] for j in range(len(sys_ys))
                    if not low_flags[j]] if all_rys else []
        for si, (ymid, ry, k, lst) in enumerate(sys_ys):
            is_low = low_flags[si]
            sems = []
            unk = {}
            fl = set()
            for c in sorted(lst, key=lambda c: (c[2], c[6])):
                sem, val = resolve(c[0], c[1])
                sems.append((sem, val, c[0], c[1], c[2], c[4]))
            if not any(s[0] == 'n' for s in sems):
                continue
            notes, bars, arcs_runs, marks, smarks = parse_stream(sems, unk, fl)
            if not notes:
                continue
            all_flags |= fl
            open_end = not bars or bars[-1]['at'] < len(notes)
            sysd = {'page': pno + 1, 'order': len(song['systems']),
                    'dh': round(dh, 1), 'y': round(ymid, 1), 'openEnd': open_end,
                    'notes': notes, 'bars': bars}
            # 弧线 → slurs/marks
            for x0, x1, _ in arcs_runs:
                idxs = [i for i, n in enumerate(notes)
                        if x0 - dh * 0.7 <= n['x'] <= x1 + dh * 0.7]
                if len(idxs) >= 2:
                    sysd.setdefault('slurs', []).append({'f': idxs[0], 't': idxs[-1], 'dir': 'up'})
                elif len(idxs) == 1:
                    sysd.setdefault('marks', []).append({'g': 'arc', 'i': idxs[0]})
                else:
                    fl.add('arc_orphan')
            for g, x in marks:
                best, bd = None, 1e18
                for i, n in enumerate(notes):
                    if abs(n['x'] - x) < bd: bd, best = abs(n['x'] - x), i
                if best is not None:
                    sysd.setdefault('marks', []).append({'g': g, 'i': best})
            for x, ch in smarks:
                best, bd = None, 1e18
                for i, n in enumerate(notes):
                    if abs(n['x'] - x) < bd: bd, best = abs(n['x'] - x), i
                if best is not None:
                    sysd.setdefault('marks', []).append({'g': 'struct' + ch, 'i': best})
            # 和弦（TimesNewRoman 行）：按本行 y 锚点找最近一条上方和弦行。
            # 不同曲目和弦行与谱行间距 8~35pt 不等（b/135 部分行 cy-ry≈-20.3），
            # 放宽到 -45~+10 并取最近一条；和弦行间距远大于此不会误挂。
            if not is_low:
                best_ch = matched_ch.get(si)
                if best_ch is not None:
                    ent = []
                    for cd in best_ch:
                        cx = (cd['x0'] + cd['x1']) / 2
                        best, bd = None, 1e18
                        for i, n in enumerate(notes):
                            if abs(n['x'] - cx) < bd: bd, best = abs(n['x'] - cx), i
                        if best is not None and bd < dh * 4:
                            ent.append({'c': cd['c'], 'i': best})
                    if ent:
                        sysd['chords'] = ent
            # 歌词：本谱行下方 35~160pt 内的行（第一行=第一段），截断到下一主旋律谱行
            below = [] if is_low else [li for li in line_infos if 35 < li['y0'] - ry < 160]
            below.sort(key=lambda li: li['y0'])
            nxt_ry = [y for y in valid_ry if y > ry]
            if nxt_ry:
                below = [li for li in below if li['y0'] < nxt_ry[0] - 6]
            below = below[:6]
            if below:
                syls = []
                for x0, x1, ch, sz, _y0 in below[0]['chars']:
                    if not CJK.match(ch) or PUNCT.match(ch):
                        continue
                    cx = (x0 + x1) / 2
                    best, bd = None, 1e18
                    for i, n in enumerate(notes):
                        d2 = abs(n['x'] - cx)
                        if d2 < bd: bd, best = d2, i
                    if best is not None and bd < dh * 2.2:
                        syls.append({'c': ch, 'i': best})
                syls.sort(key=lambda s: notes[s['i']]['x'])
                seen = set()
                dedup = []
                for s in syls:
                    if (s['c'], s['i']) not in seen:
                        seen.add((s['c'], s['i'])); dedup.append(s)
                sysd['syls'] = dedup
                for vi, li in enumerate(below):
                    t = li['text'].strip()
                    if t and not VERSE_MARK.match(t):
                        verse_lines.append((pno + 1, sysd['order'], vi + 1, t))
            song['systems'].append(sysd)
            for kk, vv in unk.items():
                song['qc']['unknown'][kk] = song['qc']['unknown'].get(kk, 0) + vv
    doc.close()
    # ---------- 多段歌词重组 ----------
    if verse_lines:
        maxv = max(v[2] for v in verse_lines)
        for vi in range(1, maxv + 1):
            segs = [t for pg, so, v, t in sorted(verse_lines) if v == vi]
            if segs:
                song['verseTexts'].append({'verse': vi, 'text': ''.join(segs)})
    # ---------- 标题/调号/拍号 ----------
    for t, sz, y, f in header_texts:
        if ('Ming' in f or 'PMing' in f) and sz > 18.5 and y < 40:
            m = re.match(r'^\s*\d{3,4}\s*(.+?)\s*$', t)
            song['meta']['title'] = m.group(1) if m else t.strip()
            break
    hdr_tnr = sorted((y, t) for t, sz, y, f in header_texts
                     if 'Times' in f and sz >= 12 and y < 62)
    joined = ' '.join(t for _, t in hdr_tnr)
    # 调号/调式（全字体、页头 y<62）：白版页头多印 '降E 大調 4/4' / 'e 小調' / 'Bb 4/4'
    joined_all = ' '.join(t for _, t in sorted((y, t) for t, sz, y, f in header_texts if y < 62))
    mm = re.search(r'(降|升)?\s*([A-Ga-g])\s*([#b\u266f\u266d])?\s*(大|小)[调調]', joined_all)
    if mm:
        acc = mm.group(1) or mm.group(3) or ''
        acc = acc.replace('降', 'b').replace('\u266d', 'b').replace('升', '#').replace('\u266f', '#')
        acc = acc[:1] if acc[:1] in ('b', '#') else ''
        song['meta']['key'] = acc + mm.group(2).upper()
        song['meta']['mode'] = mm.group(4) + '调'
    m = re.search(r'([A-G])\s*([#b\u266f\u266d])?\s+(\d{1,2})\s*/\s*(\d{1,2})', joined)
    if m:
        if 'key' not in song['meta']:
            song['meta']['key'] = m.group(1) + (m.group(2) or '')
        song['meta']['time'] = [int(m.group(3)), int(m.group(4))]
    else:
        m2 = re.search(r'(\d{1,2})\s*/\s*(\d{1,2})', joined)
        if m2:
            song['meta']['time'] = [int(m2.group(1)), int(m2.group(2))]
            m3 = re.search(r'\b([A-G])\s*([#b\u266f\u266d])?\b', joined)
            if m3 and 'key' not in song['meta']:
                song['meta']['key'] = m3.group(1) + (m3.group(2) or '')
    if song['meta'].get('key'):
        song['meta']['key'] = canon_key(song['meta']['key'])
    for t, sz, y, f in header_texts:
        if y < 70 and ('(' in t or '（' in t):
            m = re.search(r'[（(]([^）)]{1,14})[）)]', t)
            if m and CJK.search(m.group(1)):
                song['meta']['ref'] = m.group(1)
                break
    # ---------- 跨系统小节校验（与蓝版同构） ----------
    allnotes, allbars = [], []
    for s in song['systems']:
        off = len(allnotes)
        allnotes.extend(s['notes'])
        for b in s['bars']:
            allbars.append({'at': b['at'] + off, 't': b['t']})
    qc = song['qc']
    if not allnotes:
        qc['flags'].append('no_notes')
        return song
    bounds = [0] + [b['at'] for b in allbars if b['t'] in ('bar', 'end', 'rend', 'rstart')]
    bounds = sorted(set(bounds))
    if bounds[-1] < len(allnotes):
        bounds.append(len(allnotes))
    sums = []
    for i in range(len(bounds) - 1):
        seg = allnotes[bounds[i]:bounds[i + 1]]
        if seg:
            sums.append(round(sum(n['d'] for n in seg), 3))
    time_val = song['meta'].get('time')
    if not time_val and sums:
        cnt = collections.Counter(sums)
        cand, freq = cnt.most_common(1)[0]
        if freq >= max(2, len(sums) * 0.5) and cand in (0.75, 1.0, 1.5, 2.0, 3.0, 4.0, 4.5, 6.0, 8.0):
            if float(cand).is_integer():
                time_val = [int(cand), 4]
            else:
                time_val = [int(round(cand * 2)), 8]
            song['meta']['time'] = time_val
            song['meta']['timeInferred'] = True
    if time_val:
        # 白版惯例：裸数字=分母音符值 → 期望小节时值=分子；兼容少数数字=四分惯例的文件
        cands = [float(time_val[0]), time_val[0] * (4.0 / time_val[1])]
        cands = sorted(set(cands))
        if sums:
            dom = collections.Counter(sums).most_common(1)[0][0]
            beats = min(cands, key=lambda c: abs(c - dom))
        else:
            beats = cands[0]
        if len(cands) > 1 and abs(beats - cands[0]) > 0.01:
            qc['flags'].append('time_alt_conv')
        qc['beats'] = beats
        ok = pickup = finalb = double = bad = 0
        badex = []
        for i in range(len(bounds) - 1):
            seg = allnotes[bounds[i]:bounds[i + 1]]
            if not seg: continue
            s_ = round(sum(n['d'] for n in seg), 3)
            if i == 0 and s_ < beats - 0.01:
                pickup += 1
            elif i == len(bounds) - 2 and s_ <= beats + 0.01 and (bounds[i + 1] == len(allnotes)):
                if abs(s_ - beats) < 0.01: ok += 1
                else: finalb += 1
            elif abs(s_ - beats) < 0.01:
                ok += 1
            elif abs(s_ - 2 * beats) < 0.02:
                double += 1
            else:
                bad += 1
                if len(badex) < 6: badex.append((s_, bounds[i], bounds[i + 1]))
        qc.update(barsOk=ok, barsPickup=pickup, barsFinalShort=finalb,
                  barsDoubleBeats=double, barsBad=bad, badExample=badex)
        if bad: qc['flags'].append('bars_bad')
        if double: qc['flags'].append('bars_double_beat')
    else:
        qc['flags'].append('no_time')
    for fl in sorted(all_flags):
        qc['flags'].append(fl)
    return song

def main():
    root = sys.argv[1]
    outdir = sys.argv[2]
    limit = int(sys.argv[3]) if len(sys.argv) > 3 else 0
    files = sorted(glob.glob(os.path.join(root, '**', '*.pdf'), recursive=True))
    if limit: files = files[:limit]
    os.makedirs(outdir, exist_ok=True)
    print('parsing', len(files), 'pdfs ...')
    agg = collections.Counter()
    summary = []
    t0 = __import__('time').time()
    for i, f in enumerate(files):
        rel = os.path.relpath(f, root)
        try:
            song = parse_pdf(f)
        except Exception as e:
            agg['EXC'] += 1
            summary.append({'src': rel, 'error': str(e)[:120]})
            continue
        parts = rel.replace('\\', '/').split('/')
        stem = os.path.splitext(parts[-1])[0]
        if len(parts) > 1 and len(parts[0]) <= 2:
            letter = parts[0]
            no = stem                       # 目录模式：保留完整 stem（含 -001 附录）
        else:
            letter = stem.split('-')[0]
            no = stem.split('-', 1)[1] if '-' in stem else stem
        book = BOOKMAP.get(letter, letter)
        song['book'] = book; song['no'] = no
        song['edition'] = 'white'
        outp = os.path.join(outdir, book, no + '.json')
        os.makedirs(os.path.dirname(outp), exist_ok=True)
        with open(outp, 'w', encoding='utf-8') as fh:
            json.dump(song, fh, ensure_ascii=False, separators=(',', ':'))
        q = song['qc']
        nsys = len(song['systems'])
        notes = sum(len(s['notes']) for s in song['systems'])
        okn = q.get('barsOk', 0); badn = q.get('barsBad', 0)
        tot = okn + badn
        grade = 'X'
        if nsys == 0: grade = 'NO_SYS'
        elif not q.get('beats'): grade = 'NO_TIME'
        elif badn == 0: grade = 'A'
        elif tot and okn >= tot * 0.85: grade = 'B'
        elif tot and okn >= tot * 0.5: grade = 'C'
        else: grade = 'D'
        agg['grade_' + grade] += 1
        for fl in q['flags']:
            agg['flag:' + fl] += 1
        for g, c in q['unknown'].items():
            agg['unk:' + repr(g)] += c
        summary.append({'src': rel, 'grade': grade, 'systems': nsys, 'notes': notes,
                        'barsOk': okn, 'barsBad': badn, 'beats': q.get('beats'),
                        'flags': q['flags'][:6]})
        if i % 50 == 0:
            el = __import__('time').time() - t0
            print(f'  ...{i}/{len(files)}  {el:.0f}s', flush=True)
    print('==== AGG ====')
    for k, c in agg.most_common(50):
        print(f'  {k}: {c}')
    with open(os.path.join(outdir, '_summary.json'), 'w', encoding='utf-8') as fh:
        json.dump(summary, fh, ensure_ascii=False)
    print('summary ->', os.path.join(outdir, '_summary.json'))

if __name__ == '__main__':
    main()
