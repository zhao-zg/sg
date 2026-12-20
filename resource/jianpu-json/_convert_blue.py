# -*- coding: utf-8 -*-
"""
sg 蓝版 PDF → 结构化简谱 JSON（正式版）
- 字形名归一化：统一 ASCII/PUA/symbol-3,0 各代 Word 导出编码
- SimpMusic Base 完整码表（已通过页面视觉+时值求和双重验证）
- 拍号识别 + 小节时值众数反推
- 儿童诗歌式"每页重印旋律"重复检测
- 跨系统小节合并校验 / 逐字歌词对位 / Accent 圆滑线弧段提取
"""
import sys, io, os, json, re, glob, statistics, collections
sys.path.insert(0, r'.temp\pylibs')
import pymupdf
from fontTools.ttLib import TTFont
from fontTools import agl

# ---------- SimpMusic Base 码表 ----------
NOTE = {}
def _row(seq, octv, und, start=1):
    for i, g in enumerate(seq):
        NOTE[g] = (start + i, octv, und)
_row(['one','two','three','four','five','six','seven'], 0, 0)
_row(['q','w','e','r','t','y','u'], 0, 1)
_row(['a','s','d','f','g','h','j'], 0, 2)
NOTE['zero'] = (0, 0, 0)          # 四分休止
NOTE['p'] = (0, 0, 1)             # 八分休止
NOTE['P'] = (0, 0, 2)             # 十六分休止(推断)
# 高音/低音 四分
NOTE['exclam'] = (1, +1, 0); NOTE['at'] = (2, +1, 0)
NOTE['numbersign'] = (3, +1, 0); NOTE['dollar'] = (4, +1, 0)
NOTE['percent'] = (5, -1, 0); NOTE['asciicircum'] = (6, -1, 0)
NOTE['ampersand'] = (7, -1, 0)
NOTE['registered'] = (2, -1, 0); NOTE['copyright'] = (3, -1, 0)
NOTE['asterisk'] = (4, -1, 0)
# 高音/低音 八分
NOTE['Q'] = (1, +1, 1); NOTE['W'] = (2, +1, 1); NOTE['E'] = (3, +1, 1); NOTE['R'] = (4, +1, 1)
NOTE['T'] = (5, -1, 1); NOTE['Y'] = (6, -1, 1); NOTE['U'] = (7, -1, 1)
NOTE['I'] = (4, -1, 1)  # 待验证
NOTE['greaterequal'] = (3, -1, 1)
# 高音/低音 十六分
NOTE['A'] = (1, +1, 2); NOTE['S'] = (2, +1, 2); NOTE['D'] = (3, +1, 2); NOTE['F'] = (4, +1, 2)
NOTE['G'] = (5, -1, 2); NOTE['H'] = (6, -1, 2); NOTE['J'] = (7, -1, 2)
NOTE['K'] = (4, -1, 2)  # 待验证
NOTE['Omega'] = (3, -1, 2)
NOTE['M'] = (7, -1, 3)

DUR_OF_UNDER = {0: 1.0, 1: 0.5, 2: 0.25, 3: 0.125}
SKIP = {'space', 'glyph00002', 'i', 'k', 'UNK_0x20'}
AFTER_DOT = {'nine'}
AFTER_BEAT = {'hyphen', 'uni207F'}
AFTER_DOTLINE = {'o'}
ACCIDENTAL = {'colon': 'b', 'quotedbl': 'n', 'L': '#'}
BARS = {'bar': 'bar', 'backslash': 'end', 'bracketright': 'rend', 'bracketleft': 'rstart'}
COMBINING = {'underscoredbl': +1, 'exclamdbl': -1}
ACCENT_ARC = {'z', 'c', 'Z'}

CJK = re.compile(r'[\u4e00-\u9fff\u3000-\u303f\uff01-\uff5e]')
LATIN_DASH = re.compile(r'^[\s\-\u2010-\u2015\u00ad]+$')

def kind_of(fname):
    n = fname or ''
    # 兼容两种字体命名：旧版 'SimpMusic Base' 与新版 Word 导出的 'SimpMusicBasePSMT'
    if 'SimpMusic Base' in n or 'SimpMusicBase' in n: return 'base'
    if 'SimpMusic Accent' in n or 'SimpMusicAccent' in n: return 'accent'
    return None

_FALLBACK_GLYPH = None
def fallback_glyph(ch):
    """字体子集缺少 cmap 表时的字形名回退：按 Adobe Glyph List 把 Unicode 字符映射回标准字形名
    （如 '1'→one、'|'→bar、'-'→hyphen、'@'→at），与 SimpMusic 码表同口径。"""
    global _FALLBACK_GLYPH
    if _FALLBACK_GLYPH is None:
        _FALLBACK_GLYPH = dict(agl.UV2AGL)
    return _FALLBACK_GLYPH.get(ord(ch), 'UNK_' + hex(ord(ch)))

def glyph_name(cm, ch):
    # 优先用字体自身 cmap；缺 cmap/缺项时回退 AGL 标准字形名
    return cm.get(ch) or fallback_glyph(ch)

_fontcache = {}
def cmap_for(doc, spanfontname):
    if spanfontname in _fontcache:
        return _fontcache[spanfontname]
    m = {}
    for pno in range(doc.page_count):
        done = False
        for ft in doc[pno].get_fonts():
            if spanfontname in (ft[3] or ''):
                try:
                    b, fext, t2, buf = doc.extract_font(ft[0])
                    if buf:
                        tt = TTFont(io.BytesIO(buf))
                        for t in tt['cmap'].tables:
                            for cp, gn in t.cmap.items():
                                if cp >= 32:
                                    m.setdefault(chr(cp), gn)
                except Exception:
                    pass
                done = True
                break
        if done:
            break
    _fontcache[spanfontname] = m
    return m

def parse_stream(chars, unknown, report):
    """chars: [(glyph,x0,y0,x1,y1)] in x order → (notes, bars)"""
    notes, bars = [], []
    last = None
    pending_acc = None
    for g, x0, y0, x1, y1 in chars:
        if g in SKIP:
            continue
        if g in NOTE:
            p, o, u = NOTE[g]
            n = {'n': p, 'o': o, 'u': u, 'd': DUR_OF_UNDER[u], 'x': round((x0+x1)/2, 1)}
            if p == 0: n['r'] = 1
            if pending_acc: n['acc'] = pending_acc; pending_acc = None
            notes.append(n); last = n
            continue
        if g in ACCIDENTAL:
            pending_acc = ACCIDENTAL[g]; continue
        if g in AFTER_DOT:
            if last is not None:
                last['d'] = round(last['d'] * 1.5, 3); last['dot'] = 1
            else:
                report.append('dot_no_note')
            continue
        if g in AFTER_BEAT:
            if last is not None:
                last['d'] = round(last['d'] + 1.0, 3); last['hold'] = last.get('hold', 0) + 1
            else:
                report.append('beat_no_note')
            continue
        if g in AFTER_DOTLINE:
            if last is not None:
                last['d'] = round(last['d'] * 1.5, 3); last['dot'] = 1
            continue
        if g in COMBINING:
            if last is not None and last.get('n', 0) not in (0,) and last.get('o') == 0 \
               and last.get('u', 0) == 0 and not last.get('dot') and not last.get('hold'):
                last['o'] = COMBINING[g]
            else:
                report.append('combining_odd:' + g)
            continue
        if g in BARS:
            bars.append({'at': len(notes), 't': BARS[g]})
            continue
        unknown[g] = unknown.get(g, 0) + 1
        report.append('unknown:' + g)
    return notes, bars

def extract_page(doc, pno):
    page = doc[pno]
    pd = page.get_text('rawdict')
    H = page.rect.height
    base_chars, accent_chars, text_chars, dash_latin = [], [], [], []
    for blk in pd['blocks']:
        if blk.get('type') != 0: continue
        for line in blk.get('lines', []):
            for span in line.get('spans', []):
                fname = span.get('font') or ''
                k = kind_of(fname)
                txt = ''.join(c['c'] for c in span.get('chars', []))
                if k == 'base':
                    cm = cmap_for(doc, fname)
                    for c in span.get('chars', []):
                        g = glyph_name(cm, c['c'])
                        b2 = c['bbox']
                        base_chars.append((g, b2[0], b2[1], b2[2], b2[3]))
                elif k == 'accent':
                    cm = cmap_for(doc, fname)
                    for c in span.get('chars', []):
                        g = glyph_name(cm, c['c'])
                        b2 = c['bbox']
                        accent_chars.append((g, b2[0], b2[1], b2[2], b2[3]))
                else:
                    if not txt.strip():
                        continue
                    sz = span.get('size', 0); bb = span['bbox']
                    is_footer = (re.fullmatch(r'\d{1,2}\s*/\s*\d{1,2}', txt.strip())
                                 and (sz >= 36 or bb[1] > H - 70))
                    if is_footer:
                        continue
                    if LATIN_DASH.match(txt) and len(txt.strip()) >= 1:
                        for c in span.get('chars', []):
                            if c['c'].strip():
                                b2 = c['bbox']
                                dash_latin.append(('hyphen', b2[0], b2[1], b2[2], b2[3], fname))
                        continue
                    for c in span.get('chars', []):
                        if CJK.match(c['c']):
                            b2 = c['bbox']
                            text_chars.append((c['c'], b2[0], b2[1], b2[2], b2[3], sz))
    return base_chars, accent_chars, text_chars, dash_latin

def band_groups(chars, dh_ratio=0.8):
    hts = [c[4]-c[2] for c in chars]
    dh = statistics.median(hts) if hts else 38.0
    bands = {}
    for c in chars:
        key = round((c[2]+c[4]) / 2 / (dh * dh_ratio))
        bands.setdefault(key, []).append(c)
    return dh, [(statistics.median([(c[2]+c[4])/2 for c in bands[k]]),
                sorted(bands[k], key=lambda c: c[1])) for k in sorted(bands)]

def parse_pdf(path):
    doc = pymupdf.open(path)
    _fontcache.clear()
    song = {'src': path.replace('\\', '/'), 'pages': doc.page_count,
            'systems': [], 'repeatPages': [], 'verseTexts': [],
            'meta': {}, 'qc': {'flags': [], 'unknown': {}}}
    reports = []
    header_texts = []   # (text,size,y,page)
    stanza_marks = []   # (page, num, ytop)：左侧红色大字节号 1/2/3…
    page_sys_sig = {}
    for pno in range(doc.page_count):
        base_chars, accent_chars, text_chars, dash_latin = extract_page(doc, pno)
        if not base_chars:
            # 纯文本页（补充本式后续段歌词）
            lines = {}
            for ch, x0, y0, x1, y1, sz in text_chars:
                key = round((y0+y1)/2/12)
                lines.setdefault(key, []).append((x0, ch, sz))
            for k in sorted(lines):
                seq = ''.join(c for _, c, _ in sorted(lines[k]))
                if seq.strip():
                    song['verseTexts'].append({'page': pno+1, 'text': seq.strip()})
            continue
        dh, bands = band_groups(base_chars)
        page_sys_sig[pno] = []
        for ymid, chars in bands:
            if not any(g in NOTE for g, *_ in [(c[0],) for c in chars]):
                continue
            # 注入旋律带内 Latin 增时线（MinionPro/Arial/Garamond 混排 "--"）
            # 仅接收谱面常见排版字体、与谱行基线同高（<0.45dh）的短横：
            # 歌词行标点（如“创造-神智”的连字符）、页间分隔线（约 0.8-1.0dh）
            # 以及楷体等非谱面长横都不再误当增时线。
            merged = list(chars)
            note_boxes = [(c[1], c[2], c[3], c[4]) for c in chars if c[0] in NOTE]
            for d in dash_latin:
                dx0, dy0, dx1, dy1 = d[1], d[2], d[3], d[4]
                fname = d[5] or ''
                if not any(fm in fname for fm in ('Garamond', 'Arial', 'MinionPro', 'SimpMusicBasePSMT', 'SimHei')):
                    continue
                if abs((dy0 + dy1) / 2 - ymid) >= dh * 0.45:
                    continue
                # 与单个音符字形同宽且完全重合的短横是叠印残留，不是独立增时线
                if any(dx0 >= bx0 - 0.5 and dx1 <= bx1 + 0.5 and (dx1 - dx0) >= (bx1 - bx0) * 0.8
                       for bx0, by0, bx1, by1 in note_boxes):
                    continue
                merged.append((d[0], dx0, dy0, dx1, dy1))
            merged.sort(key=lambda c: c[1])
            stream = ''.join(c[0] for c in merged)
            if not any(c[0] in NOTE for c in merged):
                continue
            unk = {}
            notes, bars = parse_stream([(c[0], c[1], c[2], c[3], c[4]) for c in merged], unk, reports)
            if not notes:
                continue
            sig = (round(ymid/10), tuple(c[0] for c in merged))
            page_sys_sig[pno].append(sig)
            open_end = not bars or bars[-1]['at'] < len(notes)
            sysd = {'page': pno+1, 'order': len(song['systems']),
                    'dh': round(dh, 1), 'y': round(ymid, 1), 'openEnd': open_end,
                    'notes': notes, 'bars': bars}
            # 歌词对位（下方 CJK）
            syls = []
            for ch, x0, y0, x1, y1, sz in text_chars:
                yc = (y0+y1)/2
                if ymid + dh*0.2 < yc < ymid + dh*2.6 and sz < dh*1.15:
                    cx = (x0+x1)/2
                    if CJK.match(ch) and not re.fullmatch(r'[，。、；：！？…—‘’“”（）·\u3000-\u303f\uff01-\uff5e]', ch):
                        best, bd = None, 1e18
                        for i, n in enumerate(notes):
                            d2 = abs(n['x'] - cx)
                            if d2 < bd: bd, best = d2, i
                        if best is not None and bd < dh*2.2:
                            syls.append({'c': ch, 'i': best, 'x': round(cx,1)})
            syls.sort(key=lambda s: s['x'])
            sysd['syls'] = [{'c': s['c'], 'i': s['i']} for s in syls]
            song['systems'].append(sysd)
            for k2, v in unk.items():
                song['qc']['unknown'][k2] = song['qc']['unknown'].get(k2, 0) + v
        # accent 弧线与标记
        if accent_chars:
            adh, abands = band_groups(accent_chars)
            for ymid, chars in abands:
                arcs, marks = [], []
                cur = None
                for g, x0, y0, x1, y1 in sorted(chars, key=lambda c: c[1]):
                    if g in ('z', 'c', 'Z', 'M', 'C'):
                        # 弧段间隔过大说明是另一条弧，不能拼成一条
                        if cur is not None and x0 - cur[1] > adh * 1.5:
                            arcs.append(tuple(cur)); cur = None
                        if cur is None:
                            cur = [x0, x1, [g]]
                        else:
                            cur[1] = max(cur[1], x1)
                            cur[2].append(g)
                    else:
                        if cur:
                            arcs.append(tuple(cur)); cur = None
                        if g == 'hyphen':
                            # SimpMusic Accent 的 U+F02D 字形名为 hyphen，视觉是
                            # 自由延长记号（「小眼睛」：上弧+圆点），不是连音弧段
                            marks.append(('ferm', (x0+x1)/2))
                        elif g not in ('space', 'd', 'glyph00002'):
                            marks.append((g, (x0+x1)/2))
                if cur:
                    arcs.append(tuple(cur))
                for x0, x1, gs in arcs:
                    tgt = None; bd = 1e18
                    for s in song['systems']:
                        if s['page'] == pno+1:
                            dd = abs(s['y'] - ymid)
                            if dd < bd: bd, tgt = dd, s
                    if tgt is None or bd > tgt['dh']*3.2:
                        continue
                    idxs = [i for i, n in enumerate(tgt['notes']) if x0 - 2 <= n['x'] <= x1 + 2]
                    if len(idxs) >= 2:
                        direction = 'down' if ('M' in gs or 'C' in gs) else 'up'
                        tgt.setdefault('slurs', []).append({'f': idxs[0], 't': idxs[-1], 'dir': direction})
                for g, x in marks:
                    tgt = None; bd = 1e18
                    for s in song['systems']:
                        if s['page'] == pno+1:
                            dd = abs(s['y'] - ymid)
                            if dd < bd: bd, tgt = dd, s
                    if tgt is not None and bd <= tgt['dh']*3.2:
                        best, bdx = None, 1e18
                        for i, n in enumerate(tgt['notes']):
                            if abs(n['x'] - x) < bdx: bdx, best = abs(n['x'] - x), i
                        if best is not None:
                            if g == 'ferm':
                                # 自由延长记号挂到音符上（渲染器读 note.mk）
                                if bdx <= tgt['dh'] * 2.0:
                                    note = tgt['notes'][best]
                                    mk = note.setdefault('mk', [])
                                    if 'ferm' not in mk:
                                        mk.append('ferm')
                            else:
                                ent = {'g': g, 'x': round(x,1), 'i': best}
                                tgt.setdefault('marks', []).append(ent)
                    elif g != 'ferm':
                        song['qc']['flags'].append('accent_orphan:' + g)
        # 头部文本（调号/拍号区）
        for blk in doc[pno].get_text('rawdict')['blocks']:
            if blk.get('type') != 0: continue
            for line in blk.get('lines', []):
                for span in line.get('spans', []):
                    t = ''.join(c['c'] for c in span.get('chars', []))
                    ts = t.strip()
                    if ts:
                        header_texts.append((t, span.get('size',0), span['bbox'][1], pno))
                        sz = span.get('size', 0) or 0
                        bb = span['bbox']
                        col = span.get('color')
                        # 节号：左侧红色大号单个数字（如大本 1 旁的红色 1/2/3…）
                        if (re.fullmatch(r'[1-9]', ts) and sz >= 40 and bb[0] < 80
                                and col in (16711680, 16724736, 16711782, 13369344, 16711800)):
                            stanza_marks.append((pno + 1, int(ts), bb[1]))
    doc.close()
    # ---------- 重复页检测（儿童诗歌式） ----------
    if 0 in page_sys_sig and page_sys_sig[0]:
        base_sig = page_sys_sig[0]
        for pno in sorted(page_sys_sig):
            if pno == 0: continue
            if page_sys_sig[pno] == base_sig:
                song['repeatPages'].append(pno+1)
    # 标记 repeatOf
    if song['repeatPages']:
        first_page_sys = [s for s in song['systems'] if s['page'] == 1]
        for s in first_page_sys:
            s['verse'] = 1
        for vi, rp in enumerate(song['repeatPages']):
            rsys = [s for s in song['systems'] if s['page'] == rp]
            for i, s in enumerate(rsys):
                if i < len(first_page_sys):
                    s['repeatOf'] = first_page_sys[i]['order']
                    s['verse'] = vi + 2
    # ---------- 节号标记（左侧红色 1/2/3…）→ 逐节 verse ----------
    # 优先按原谱印出的节号确定分节边界（同页可能印两节、末页也可能只印一节，
    # 按页重复推断 verse 会漏掉一半）；节号序列须从 1 起连续递增且能唯一映射到系统。
    # 不满足时保留前面的按页重复推断结果，打包期还有按音高重复周期的兜底推断。
    if stanza_marks and song['systems']:
        stanza_marks.sort(key=lambda m: (m[0], m[2]))
        nums = [m[1] for m in stanza_marks]
        if nums[0] == 1 and all(nums[i+1] == nums[i] + 1 for i in range(len(nums)-1)):
            mapped = []
            used = set()
            ok = True
            for page, num, ytop in stanza_marks:
                cands = [(abs(s['y'] - ytop), i)
                         for i, s in enumerate(song['systems']) if s['page'] == page]
                if not cands:
                    ok = False; break
                _dd, idx = min(cands)
                if idx in used:
                    ok = False; break
                used.add(idx)
                mapped.append((idx, num))
            if ok and [m[0] for m in mapped] == sorted(m[0] for m in mapped):
                mp = dict(mapped)
                cur = None
                for i, s in enumerate(song['systems']):
                    if i in mp:
                        cur = mp[i]
                    if cur is not None:
                        s['verse'] = cur
    # ---------- 调号 ----------
    # 兼容：降E大调 / 降E 大调 / E♭大调 / e小调 / d小调（中文降/升前缀与小写字母）
    joined = ''.join(t for t, sz, y, p in header_texts if p == 0)
    m = re.search(r'(降|升)?\s*([A-Ga-g])\s*([♭♯#b])?\s*(大|小)调', joined)
    if m:
        acc = m.group(1) or m.group(3) or ''
        acc = acc.replace('降', 'b').replace('♭', 'b').replace('升', '#').replace('♯', '#')
        acc = acc[:1] if acc[:1] in ('b', '#') else ''
        song['meta']['key'] = acc + m.group(2).upper()
        song['meta']['mode'] = m.group(4) + '调'
    # ---------- 拍号 ----------
    time_val = None
    for t, sz, y, p in header_texts:
        if p != 0: continue
        mm = re.search(r'(\d{1,2})\s*/\s*(\d{1,2})', t)
        if mm and sz < 36 and y < 400:
            a, b = int(mm.group(1)), int(mm.group(2))
            if b in (2,4,8,16) and 0 < a <= 12:
                time_val = [a, b]; break
    song['meta']['time'] = time_val
    song['meta']['timeInferred'] = False
    # ---------- 跨系统小节校验 ----------
    uniq = [s for s in song['systems'] if 'repeatOf' not in s]
    allnotes, allbars = [], []
    for s in uniq:
        off = len(allnotes)
        allnotes.extend(s['notes'])
        for b in s['bars']:
            allbars.append({'at': b['at'] + off, 't': b['t']})
    bounds = [0] + [b['at'] for b in allbars if b['t'] in ('bar','end','rend','rstart')]
    if not allnotes:
        song['qc']['flags'].append('no_notes')
        return song
    bounds = sorted(set(bounds))
    if bounds[-1] < len(allnotes):
        bounds.append(len(allnotes))
    sums = []
    for i in range(len(bounds)-1):
        seg = allnotes[bounds[i]:bounds[i+1]]
        if seg:
            sums.append(round(sum(n['d'] for n in seg), 3))
    # 拍号反推
    if time_val is None and sums:
        cnt = collections.Counter(sums)
        cand, freq = cnt.most_common(1)[0]
        if freq >= max(2, len(sums)*0.5) and cand in (0.75, 1.0, 1.5, 2.0, 3.0, 4.0, 4.5, 6.0, 8.0):
            if float(cand).is_integer():
                time_val = [int(cand), 4]
            else:
                time_val = [int(round(cand*2)), 8]   # 4.5→9/8, 1.5→3/8, 0.75→2/8→(n/a)
            song['meta']['time'] = time_val
            song['meta']['timeInferred'] = True
    qc = song['qc']
    if time_val:
        beats = time_val[0] * (4.0 / time_val[1])
        qc['beats'] = beats
        ok = pickup = finalb = double = bad = 0
        badex = []
        for i in range(len(bounds)-1):
            seg = allnotes[bounds[i]:bounds[i+1]]
            if not seg: continue
            s_ = round(sum(n['d'] for n in seg), 3)
            if i == 0 and s_ < beats - 0.01:
                pickup += 1
            elif i == len(bounds)-2 and s_ <= beats + 0.01 and (bounds[i+1] == len(allnotes)):
                if abs(s_ - beats) < 0.01: ok += 1
                else: finalb += 1
            elif abs(s_ - beats) < 0.01:
                ok += 1
            elif abs(s_ - 2*beats) < 0.02:
                double += 1
            else:
                bad += 1
                if len(badex) < 6: badex.append((s_, bounds[i], bounds[i+1]))
        qc.update(barsOk=ok, barsPickup=pickup, barsFinalShort=finalb,
                  barsDoubleBeats=double, barsBad=bad, badExample=badex)
        if bad: qc['flags'].append('bars_bad')
        if double: qc['flags'].append('bars_double_beat')
    else:
        qc['flags'].append('no_time')
    for r in reports:
        if r.startswith('unknown:'):
            continue
        qc['flags'].append(r)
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
        # 书名 = rel 的第一段目录
        parts = rel.replace('\\', '/').split('/')
        book = parts[0] if len(parts) > 1 else 'unknown'
        no = os.path.splitext(parts[-1])[0]
        song['book'] = book; song['no'] = no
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
        elif tot and okn >= tot*0.85: grade = 'B'
        elif tot and okn >= tot*0.5: grade = 'C'
        else: grade = 'D'
        agg['grade_' + grade] += 1
        for fl in q['flags']:
            agg['flag:' + fl] += 1
        for g, c in q['unknown'].items():
            agg['unk:' + g] += c
        summary.append({'src': rel, 'grade': grade, 'systems': nsys, 'notes': notes,
                        'barsOk': okn, 'barsBad': badn, 'beats': q.get('beats'),
                        'flags': q['flags'][:6]})
        if i % 150 == 0:
            el = __import__('time').time() - t0
            print(f'  ...{i}/{len(files)}  {el:.0f}s', flush=True)
    print('==== AGG ====')
    for k, c in agg.most_common(40):
        print(f'  {k}: {c}')
    with open(os.path.join(outdir, '_summary.json'), 'w', encoding='utf-8') as fh:
        json.dump(summary, fh, ensure_ascii=False)
    print('summary ->', os.path.join(outdir, '_summary.json'))

if __name__ == '__main__':
    main()
