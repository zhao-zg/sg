# -*- coding: utf-8 -*-
"""真文本层白版页（《新詩_新歌》系）：按 JianPu 专用字体的字符编码直接解码简谱。

适用：PDF 页带 `JianPu` 字体文本层（字符编码为键盘映射，见 DIGITS），
和弦为彩色普通文本，由 text.extract_text_chords 读出后按坐标锚定到音符。

与 scan.py 输出的 `白版-提取` JSON 同构（v2），坐标单位为 PDF pt，
notes 的 cx 即 PDF pt 中的音符中心 x；conf 恒为 1.0（文本精确值）。

JianPu 字体字符语义（由字体轮廓坐标 + 版面对照确定）：
  数字      a=1 s=2 d=3 f=4 g=5 h=6 j=7 k=0
  符号      ;  延长线（每枚 +1 拍，记 hold）    ’ 小节线   / 终止线
  减时线    x  单条（每个 +1 层）  c 成对减时线的左半（桥接，不计层数）
  八度点    r 高 1  R 高 2  z 低 1  Z 低 2
            v 低 1 + 1 层减时线   b/m/n 含低八度点的组合（见 _decode_marks）
  附点      l 贴住前音；L 落在后一字符槽位（零宽，紧跟前音右侧）
  升降      q 升 #   w 降 b   e 还原 n
  连线弧    t/u/y（忽略，和弦锚定不需要）
  其他      o 三连音标记  i 自由延长  以及反复房子括号（'1'..'4'、`、W 等忽略）
"""
import collections
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for p in (ROOT / '.temp' / 'pylibs', ROOT / 'tools'):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

import pymupdf

from white_extract import text as T

DIGITS = {'a': 1, 's': 2, 'd': 3, 'f': 4, 'g': 5, 'h': 6, 'j': 7, 'k': 0}
ZERO = frozenset('cxtuyqwebmnlRrzZ')
DASH = ';:'
BAR = '’‘\'"“”'
END = '/'
REPEAT = ',.'
EXTRACTOR_TAG = 'text-jianpu'


def _decode_marks(mods):
    """伴随符号 → (octave delta, underline levels, dot, acc, fermata)。

    u（减时线层数）不是逐枚相加：b/m 表示两层（十六分）字形，x/v 表示一层；
    同一音上可能同时出现 c/x/b（成对或成组的左右桥接），取最大层数即可。
    """
    o = 0
    u = 0
    dot = 0
    acc = None
    ferm = 0
    for m in mods:
        if m in ('b', 'm'):
            u = max(u, 2)
            if m == 'm':
                o -= 1
        elif m in ('x', 'v'):
            u = max(u, 1)
            if m == 'v':
                o -= 1
        elif m in ('c', 'n'):
            pass                  # 相邻音之间的减时线桥接（左半）
        elif m == 'r':
            o += 1
        elif m == 'R':
            o += 2
        elif m == 'z':
            o -= 1
        elif m == 'Z':
            o -= 2
        elif m == 'l':
            dot = 1
        elif m == 'q':
            acc = '#'
        elif m == 'w':
            acc = 'b'
        elif m == 'e':
            acc = 'n'
        elif m == 'i':
            ferm = 1
    return o, u, dot, acc, ferm


def _parse_header(page):
    """页头（调号/拍号/速度/变调夹）；失败字段为 None。"""
    d = page.get_text('dict')
    first_jp = 999.0
    for b in d['blocks']:
        for l in b.get('lines', []):
            for s in l['spans']:
                if s['font'] == 'JianPu' and s['text'].strip():
                    first_jp = min(first_jp, s['bbox'][1])
    lines = collections.defaultdict(list)
    for b in d['blocks']:
        for l in b.get('lines', []):
            for s in l['spans']:
                t = s['text'].strip()
                if not t:
                    continue
                if s['bbox'][1] < first_jp - 4 and s['bbox'][1] < 110 \
                        and 'DFLi' not in s['font'] and 'Bell' not in s['font']:
                    lines[round(s['bbox'][1], 1)].append((s['bbox'][0], t))
    key = mode = time = None
    shape_key = None
    capo = False
    for y in sorted(lines):
        txt = ' '.join(t for _, t in sorted(lines[y]))
        if 'Capo' in txt or 'Guitar' in txt:
            capo = True
            continue
        m = re.search(r'(\d)\s*/\s*(\d)', txt)
        if m and not time:
            time = [int(m.group(1)), int(m.group(2))]
            pre = txt[:m.start()].strip()
            if pre:
                # 形如 "F (D)" / "E♭(C)" / "d" / "G"：括号内为变调夹指法调
                m2 = re.match(r'^([A-Ga-g])\s*([#♭b]?)\s*\(\s*([A-Ga-g])\s*([#♭b]?)\s*\)', pre)
                if m2:
                    key = (m2.group(2).replace('♭', 'b') + m2.group(1).upper())
                    mode = '小调' if m2.group(1).islower() else '大调'
                    shape_key = (m2.group(4).replace('♭', 'b') + m2.group(3).upper())
                else:
                    m3 = re.match(r'^([A-Ga-g])\s*([#♭b]?)', pre)
                    if m3:
                        key = (m3.group(2).replace('♭', 'b') + m3.group(1).upper())
                        mode = '小调' if m3.group(1).islower() else '大调'
    return {'key': key, 'mode': mode, 'time': time, 'capo': capo, 'shapeKey': shape_key}


def _norm_key(tok):
    s = tok.replace('♭', 'b').replace('♯', '#').replace('降', 'b').replace('升', '#')
    m = re.match(r'^([A-Ga-g])([#b])?$', s)
    if not m:
        return None
    letter, acc = m.group(1), m.group(2) or ''
    minor = letter.islower()
    return acc + letter.upper(), ('小调' if minor else '大调')


def decode_page(page):
    """解码一页的 JianPu 文本层 → systems（不含和弦与页头）。"""
    raw = page.get_text('rawdict')
    lines = collections.defaultdict(list)
    for b in raw['blocks']:
        for l in b.get('lines', []):
            for s in l['spans']:
                if s['font'] != 'JianPu':
                    continue
                for ch in s['chars']:
                    c = ch['c']
                    if not c:
                        continue
                    bb = ch['bbox']
                    lines[round(ch['origin'][1] * 2) / 2].append(
                        (ch['origin'][0], c, bb[2] - bb[0]))
    ys = sorted(lines)
    groups = []
    for y in ys:
        if groups and y - groups[-1][0] <= 3.0:
            groups[-1][1].extend(lines[y])
        else:
            groups.append([y, list(lines[y])])

    systems = []
    warnings = []
    for y, arr in groups:
        arr.sort(key=lambda z: z[0])
        widths = [w for _, c, w in arr if c in DIGITS and w > 4]
        if not widths:
            continue
        em = sorted(widths)[len(widths) // 2]
        notes = []
        bars = []
        # 1) 音符：主字形（宽>4）+ 同 x 零宽伴随符号（与原始字符顺序无关）
        note_idx = [k for k, (_, c, w) in enumerate(arr) if c in DIGITS and w > 4]
        note_set = set(note_idx)
        for ni in note_idx:
            nx, nc, nw = arr[ni]
            mods = [arr[k][1] for k, (xk, ck, wk) in enumerate(arr)
                    if k not in note_set and abs(xk - nx) < 0.35 and ck != ' ']
            o, u, dot, acc, ferm = _decode_marks(mods)
            nt = {'n': DIGITS[nc], 'cx': round(nx + 0.436 * em, 2),
                  'conf': 1.0, 'hold': 0, 'dot': 0, '_x': nx}
            if o:
                nt['o'] = max(-2, min(2, o))
            if u:
                nt['u'] = u
            if dot:
                nt['dot'] = 1
            if acc:
                nt['acc'] = acc
            if ferm:
                nt['mk'] = ['ferm']
            notes.append(nt)
        note_xs = [n['_x'] for n in notes]
        # 2) 主符号：延长线 / 小节线 / 终止线 / 反复记号
        bar_xs = []
        for k, (x, c, w) in enumerate(arr):
            if k in note_set or w <= 4:
                continue
            if c in DASH:
                pos = None
                for q, nx in enumerate(note_xs):
                    if nx < x and (pos is None or nx > note_xs[pos]):
                        pos = q
                if pos is None:
                    continue
                if any(note_xs[pos] < bx < x for bx in bar_xs):
                    continue
                notes[pos]['hold'] = notes[pos].get('hold', 0) + 1
            elif c in (BAR, END):
                bars.append({'at': len([nx for nx in note_xs if nx < x]),
                             't': 'end' if c == END else 'bar'})
                bar_xs.append(x)
            elif c in REPEAT:
                at = len([nx for nx in note_xs if nx < x])
                if at > 0:
                    bars.append({'at': at, 't': 'bar'})
                bar_xs.append(x)
        # 3) 零宽后置附点 L（落在后一字符槽位，紧跟前音右侧）
        for x, c, w in arr:
            if c == 'L' and w == 0:
                for nt in notes:
                    if 0.9 * em <= x - nt['_x'] <= 1.9 * em:
                        nt['dot'] = 1
                        break
        for nt in notes:
            nt.pop('_x', None)
            nt.pop('_mods', None)
            hold = int(nt.get('hold') or 0)
            u = int(nt.get('u') or 0)
            dot = int(nt.get('dot') or 0)
            base = 1.0 / (2 ** min(u, 3))
            nt['d'] = round(float(base * (1.5 if dot else 1.0) + hold), 4)
            if not hold:
                nt.pop('hold', None)
            if not dot:
                nt.pop('dot', None)
        if notes:
            systems.append({'y': round(float(y), 2), 'notes': notes, 'chords': [], 'bars': bars})
    return systems, warnings


def extract_page(pdf_path, page_no=0):
    """解码单页文本白版 → 白版-提取 v2 同构 JSON。"""
    doc = pymupdf.open(str(pdf_path))
    page = doc[page_no]
    try:
        systems, warnings = decode_page(page)
        tokens = T.extract_text_chords(page)
    except Exception as e:  # 文本层损坏等
        return {'v': 2, 'source': EXTRACTOR_TAG, 'pageType': EXTRACTOR_TAG,
                'fullScore': False, 'status': 'failed', 'systems': [],
                'warnings': ['decode_error:' + type(e).__name__]}
    # 和弦 token → 上方 4~75pt 的全部系统：单行谱只命中下一行；双行谱（分节各一行旋律）
    # 两行相距约 30pt，同一枚和弦同时归属上下两行（和弦印在行组上方，两行共用）
    assigned = {i: [] for i in range(len(systems))}
    for t in tokens:
        for i, s in enumerate(systems):
            gap = s['y'] - t['y']
            if 4.0 <= gap <= 75.0:
                assigned[i].append(t)
    chord_total = 0
    for i, s in enumerate(systems):
        ts = assigned.get(i) or []
        if not ts:
            s.pop('chords', None)
            continue
        xs = [n['cx'] for n in s['notes']]
        diffs = sorted(b - a for a, b in zip(xs, xs[1:]) if 0 < b - a < 60.0)
        spacing = diffs[len(diffs) // 2] if diffs else 18.0
        unit_h = max(12.0, min(36.0, spacing))
        chords = T.anchor_tokens(sorted(ts, key=lambda z: z['x0']), s['notes'], unit_h)
        if chords:
            # 文本精确 → 置信度 1.0；补 x（token 中心）便于排查
            for c, tk in zip(chords, [None] * len(chords)):
                c['conf'] = 1.0
            s['chords'] = chords
            chord_total += len(chords)
        else:
            s.pop('chords', None)
    notes_total = sum(len(s['notes']) for s in systems)
    if notes_total == 0:
        status = 'failed'
        warnings.append('no_note_rows')
    elif chord_total == 0:
        status = 'no_chord'
    else:
        status = 'ok'
    hdr = _parse_header(page)
    meta = {}
    if hdr.get('key'):
        meta['key'] = hdr['key']
    if hdr.get('mode'):
        meta['mode'] = hdr['mode']
    if hdr.get('time'):
        meta['time'] = hdr['time']
    out = {
        'v': 2, 'source': EXTRACTOR_TAG, 'pageType': EXTRACTOR_TAG, 'fullScore': True,
        'status': status, 'systems': systems, 'warnings': warnings[:20],
        'meta': meta, 'header': hdr,
        'coord': 'pt',
    }
    return out


def has_jianpu_text(page):
    """页内是否存在 JianPu 文本层（字母数字主字形）。"""
    try:
        d = page.get_text('dict')
    except Exception:
        return False
    n = 0
    for b in d['blocks']:
        for l in b.get('lines', []):
            for s in l['spans']:
                if s['font'] == 'JianPu':
                    t = s['text']
                    for ch in t:
                        if ch in DIGITS:
                            n += 1
                    if n >= 4:
                        return True
    return n >= 4
