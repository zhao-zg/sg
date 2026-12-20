# -*- coding: utf-8 -*-
"""青年诗歌白版矢量页和弦提取（resource/white/split/q → resource/jianpu-json/白版-矢量/青年诗歌）

背景：青年诗歌白版 PDF 的 62 页是矢量绘图页（无文字层），和弦以矢量字形绘制；
本脚本把每个字形轮廓按子路径拆开、聚类成单字，再用系统字体模板识别音符数字与和弦字符，
输出与「白版-矢量/大本」相同的 {systems:[{notes:[{n,o}],chords:[{c,i}]}]} 结构，
供 tools/pack-jianpu.py 的 apply_vector_chords 对齐合入蓝版谱面。

用法：python -X utf8 tools/extract_white_q_vectors.py
"""
import sys, os, re, json, glob, math, collections
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / '.temp' / 'pylibs'))
import pymupdf
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
PDF_DIR = ROOT / 'resource' / 'white' / 'split' / 'q'
BLUE_DIR = ROOT / 'resource' / 'jianpu-json' / '蓝版' / '青年诗歌'
OUT_DIR = ROOT / 'resource' / 'jianpu-json' / '白版-矢量' / '青年诗歌'
FONT_DIR = r'C:\Windows\Fonts'
S = 4

FONTS_DIGIT = ['times.ttf', 'LiberationSerif-Regular.ttf', 'NotoSans-Regular.ttf', 'simsun.ttc', 'msyh.ttc']
FONTS_CHORD = ['times.ttf', 'constan.ttf', 'calibri.ttf', 'segoeui.ttf', 'simsun.ttc', 'cambria.ttc',
               'GenBkBasR.ttf', 'DejaVuSerifCondensed.ttf', 'arial.ttf', 'NotoSerif-Regular.ttf']

CHORD_OK_RE = re.compile(
    r'^[A-G][#b]?(?:m|M|maj|min|dim|aug|sus|add|no|\+|m7|maj7|m9|m6|m11|m13|m7b5|dim7|7m)?'
    r'(?:5|6|7|9|11|13)?(?:sus2|sus4)?(?:add[0-9]{1,2})?(?:/[A-G][#b]?)?$'
)


def _norm(im, size=36):
    w, h = im.size
    c = Image.new('L', (size, size), 255)
    r = min(size / w, size / h)
    nw, nh = max(1, int(w * r)), max(1, int(h * r))
    c.paste(im.resize((nw, nh), Image.LANCZOS), ((size - nw) // 2, (size - nh) // 2))
    return list(c.get_flattened_data())


def load_font_templates(pairs, font_names, size=160):
    """{font_file: [(label, normalized_vector), ...]}"""
    out = {}
    for fp in font_names:
        path = os.path.join(FONT_DIR, fp)
        if not os.path.exists(path):
            continue
        try:
            f = ImageFont.truetype(path, size)
        except Exception:
            continue
        T = []
        for ch, lab in pairs:
            bbox = f.getbbox(ch)
            if not bbox:
                continue
            t = Image.new('L', (bbox[2] - bbox[0] + 40, bbox[3] - bbox[1] + 40), 255)
            ImageDraw.Draw(t).text((20 - bbox[0], 20 - bbox[1]), ch, font=f, fill=0)
            bb = t.point(lambda p: 255 if p < 128 else 0).getbbox()
            if bb:
                T.append((lab, _norm(t.crop(bb))))
        if T:
            out[fp] = T
    if not out:
        raise RuntimeError('no usable font templates')
    return out


DIGIT_MAPS = load_font_templates([(c, c) for c in '01234567'], FONTS_DIGIT)
CHORD_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789#/+-'
_chord_pairs = [(c, c) for c in CHORD_CHARS] + [('\u266d', 'b'), ('\u266f', '#')]
CHORD_MAPS = load_font_templates(_chord_pairs, FONTS_CHORD)
DEFAULT_DIGIT = 'times.ttf' if 'times.ttf' in DIGIT_MAPS else next(iter(DIGIT_MAPS))
# 和弦字形跨页面使用不同字体（Times / Constantia / Calibri 等），合并常用字体模板
CHORD_T = []
for _fk in ['times.ttf', 'constan.ttf', 'calibri.ttf', 'simsun.ttc', 'DejaVuSerifCondensed.ttf']:
    CHORD_T.extend(CHORD_MAPS.get(_fk, []))
if not CHORD_T:
    CHORD_T = next(iter(CHORD_MAPS.values()))


def classify(crop, T):
    v = _norm(crop)
    return min((sum(abs(a - b) for a, b in zip(v, tv)) / len(v), c) for c, tv in T)


def pick_font(crops, maps, default):
    """按页面字形样本选择最贴合的系统字体模板集（平均最近距离 − 平均区分余量）。"""
    if not crops:
        return default
    best_fp, best_score = default, 1e9
    for fp, T in maps.items():
        tot = 0.0
        margin = 0.0
        for cr in crops:
            v = _norm(cr)
            ds = []
            for _, tv in T:
                ds.append(sum(abs(a - b) for a, b in zip(v, tv)) / len(v))
            ds.sort()
            tot += ds[0]
            if len(ds) > 1:
                margin += ds[1] - ds[0]
        score = (tot - margin) / len(crops)
        if score < best_score:
            best_score, best_fp = score, fp
    return best_fp


# ---------------- 矢量轮廓拆分 ----------------

def _item_points(it):
    op = it[0]
    if op == 'l':
        return [it[1], it[2]]
    if op == 'c':
        return [it[1], it[2], it[3], it[4]]
    if op == 're':
        r = it[1]
        return [pymupdf.Point(r.x0, r.y0), pymupdf.Point(r.x1, r.y1)]
    if op == 'qu':
        q = it[1]
        return [q.ul, q.ur, q.lr, q.ll]
    return []


def get_subpaths(page):
    """把每条绘制路径按几何跳变拆成子路径（字形轮廓），忽略白色/透明背景框。"""
    subs = []
    for d in page.get_drawings():
        typ = d.get('type') or ''
        fill = d.get('fill')
        stroke = d.get('color')
        has_fill = ('f' in typ) and fill is not None and not all(v >= 0.99 for v in fill) and (d.get('fill_opacity') if d.get('fill_opacity') is not None else 1) > 0.01
        has_stroke = ('s' in typ) and stroke is not None and not all(v >= 0.99 for v in stroke) and (d.get('stroke_opacity') if d.get('stroke_opacity') is not None else 1) > 0.01
        if not has_fill and not has_stroke:
            continue
        cur = None
        for it in d['items']:
            op = it[0]
            if op in ('re', 'qu'):
                if cur:
                    subs.append(cur)
                    cur = None
                pts = _item_points(it)
                xs = [p.x for p in pts]; ys = [p.y for p in pts]
                subs.append({'pts': pts, 'x0': min(xs), 'y0': min(ys), 'x1': max(xs), 'y1': max(ys),
                             'n': 1, 'closed': True})
                continue
            if op not in ('l', 'c'):
                continue
            pts = _item_points(it)
            p0, p1 = pts[0], pts[-1]
            if cur is None:
                cur = {'pts': list(pts), 'start': p0, 'end': p1}
            else:
                gap = abs(cur['end'].x - p0.x) + abs(cur['end'].y - p0.y)
                if gap > 0.05:
                    subs.append(cur)
                    cur = {'pts': list(pts), 'start': p0, 'end': p1}
                else:
                    cur['pts'].extend(pts[1:])
                    cur['end'] = p1
        if cur:
            subs.append(cur)
    for s in subs:
        xs = [p.x for p in s['pts']]; ys = [p.y for p in s['pts']]
        s['x0'] = min(xs); s['y0'] = min(ys); s['x1'] = max(xs); s['y1'] = max(ys)
        if 'n' not in s:
            s['n'] = len(s['pts']) - 1
            s['closed'] = abs(s['start'].x - s['end'].x) + abs(s['start'].y - s['end'].y) < 0.3
    W, H = page.rect.width, page.rect.height
    subs = [s for s in subs if not (s['x1'] - s['x0'] > 0.45 * W or s['y1'] - s['y0'] > 0.35 * H)]
    return subs


def merge_glyphs(subs):
    """把同一字形的多个轮廓（如 0/6/8 的孔洞、i 的点）合并；相邻字符不合并。"""
    n = len(subs)
    parent = list(range(n))

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    order = sorted(range(n), key=lambda k: subs[k]['x0'])
    for ii in range(n):
        i = order[ii]; a = subs[i]
        for jj in range(ii + 1, n):
            j = order[jj]; b = subs[j]
            if b['x0'] > a['x1'] + 30:
                break
            if b['y0'] > a['y1'] + 30 or a['y0'] > b['y1'] + 30:
                continue
            ox = min(a['x1'], b['x1']) - max(a['x0'], b['x0'])
            oy = min(a['y1'], b['y1']) - max(a['y0'], b['y0'])
            if ox <= 0 or oy <= 0:
                continue
            area_a = max((a['x1'] - a['x0']) * (a['y1'] - a['y0']), 1e-6)
            area_b = max((b['x1'] - b['x0']) * (b['y1'] - b['y0']), 1e-6)
            if ox * oy >= 0.75 * min(area_a, area_b):
                union(i, j)
                continue
            wa, wb = a['x1'] - a['x0'], b['x1'] - b['x0']
            ha, hb = a['y1'] - a['y0'], b['y1'] - b['y0']
            small, big = (a, b) if wa * ha <= wb * hb else (b, a)
            if (small['x0'] >= big['x0'] - 0.2 and small['x1'] <= big['x1'] + 0.2
                    and -0.3 <= (big['y0'] - small['y1']) <= 2.0):
                union(i, j)
    groups = collections.defaultdict(list)
    for i in range(n):
        groups[find(i)].append(subs[i])
    comps = []
    for g in groups.values():
        x0 = min(s['x0'] for s in g); x1 = max(s['x1'] for s in g)
        y0 = min(s['y0'] for s in g); y1 = max(s['y1'] for s in g)
        comps.append({'x0': x0, 'y0': y0, 'x1': x1, 'y1': y1, 'w': x1 - x0, 'h': y1 - y0})
    return comps


def find_bars(subs):
    bars = []
    for s in subs:
        w = s['x1'] - s['x0']; h = s['y1'] - s['y0']
        if (4 <= s['n'] <= 10 and s['closed'] and 0.5 <= w <= 6.5) or (s['n'] <= 2 and w <= 4.5):
            if 30 <= h <= 120 and h / max(w, 0.5) >= 5:
                bars.append(s)
    return bars


def find_systems(page, bars):
    W = page.rect.width
    bars = [b for b in bars if 32 <= (b['y1'] - b['y0']) <= 120 and (b['x1'] - b['x0']) <= 6.5]
    bars.sort(key=lambda c: c['y0'])
    groups = []
    cur = []
    for c in bars:
        tol = max(2.5, 0.04 * (c['y1'] - c['y0']))
        if cur and abs(c['y0'] - cur[-1]['y0']) > tol:
            groups.append(cur)
            cur = [c]
        else:
            cur.append(c)
    if cur:
        groups.append(cur)
    systems = []
    for g in groups:
        x0 = min(c['x0'] for c in g); x1 = max(c['x1'] for c in g)
        if len(g) < 2 or x1 - x0 < 0.2 * W:
            continue
        y0 = min(c['y0'] for c in g); y1 = max(c['y1'] for c in g)
        systems.append({'y0': y0, 'y1': y1, 'h': y1 - y0, 'nb': len(g)})
    systems.sort(key=lambda s: s['y0'])
    return systems


# ---------------- 渲染 + 识别 ----------------

def render_band(page, x0, y0, x1, y1):
    pix = page.get_pixmap(clip=pymupdf.Rect(x0, y0, x1, y1), matrix=pymupdf.Matrix(S, S), colorspace=pymupdf.csGRAY)
    return Image.frombytes('L', (pix.width, pix.height), pix.samples), x0, y0


def crop_glyph(band, c, ox, oy):
    im = band[0]
    a = max(0, int((c['x0'] - ox) * S) - 1)
    b = min(im.width, int((c['x1'] - ox) * S) + 2)
    t = max(0, int((c['y0'] - oy) * S) - 1)
    d = min(im.height, int((c['y1'] - oy) * S) + 2)
    cr = im.crop((a, t, b, d))
    bb = cr.point(lambda p: 255 if p < 128 else 0).getbbox()
    return cr.crop(bb) if bb else cr


def _note_row(comps, sys, page):
    y0, y1, h = sys['y0'], sys['y1'], sys['h']
    x0, x1 = 0.04 * page.rect.width, 0.97 * page.rect.width
    cand = []
    for c in comps:
        if c['y1'] < y0 - 0.05 * h or c['y0'] > y1 + 0.05 * h:
            continue
        if c['x0'] < x0 - 0.02 * h or c['x1'] > x1 + 0.02 * h:
            continue
        if c['w'] > 0.5 * h or c['h'] > 0.75 * h:
            continue
        if c['h'] / max(c['w'], 0.1) > 5:
            continue
        cand.append(c)
    tall = [c for c in cand if 0.25 * h <= c['h'] <= 0.7 * h and 0.05 * h <= c['w'] <= 0.5 * h]
    rows = []
    for c in sorted(tall, key=lambda z: z['y0']):
        if rows and abs(c['y0'] - rows[-1][-1]['y0']) <= 0.08 * h:
            rows[-1].append(c)
        else:
            rows.append([c])
    rows.sort(key=lambda r: -len(r))
    return sorted(rows[0], key=lambda z: z['x0']) if rows else []


def _chord_comps(comps, sys, top_f):
    y0, h = sys['y0'], sys['h']
    ctop = y0 - top_f * h
    cbot = y0
    cg = []
    for c in comps:
        if c['x0'] < 0.04 * 1600 - 0.02 * h or c['x1'] > 0.97 * 1600 + 0.02 * h:
            continue
        if c['y0'] < ctop or c['y0'] > cbot:
            continue
        if c['y1'] > y0 + 0.16 * h:
            continue
        if c['y1'] > y0 + 0.02 * h and c['h'] < 0.7 * c['w']:
            continue
        if c['y1'] < ctop:
            continue
        if c['h'] < 0.16 * h or c['h'] > 0.7 * h:
            continue
        if c['h'] < 0.5 * c['w']:
            continue
        if c['w'] > 0.5 * h or c['h'] / max(c['w'], 0.1) > 5:
            continue
        cg.append(c)
    return sorted(cg, key=lambda z: z['x0'])


def select_fonts(page, comps, systems):
    """按页面样本字形从候选字体里选出最贴合的音符/和弦模板集。"""
    dcrops = []
    for sys in systems:
        row = _note_row(comps, sys, page)
        if len(row) >= 5:
            x0 = 0.04 * page.rect.width
            ry0 = min(c['y0'] for c in row) - 2
            ry1 = max(c['y1'] for c in row) + 2
            band = render_band(page, x0, ry0, 0.97 * page.rect.width, ry1)
            for c in row[:10]:
                im = crop_glyph(band, c, x0, ry0)
                if im.width >= 2 and im.height >= 2:
                    dcrops.append(im)
            break
    return pick_font(dcrops, DIGIT_MAPS, DEFAULT_DIGIT)


def extract_system(page, comps, sys, digitT, chordT):
    y0, y1, h = sys['y0'], sys['y1'], sys['h']
    x0, x1 = 0.04 * page.rect.width, 0.97 * page.rect.width
    cand = []
    for c in comps:
        if c['y1'] < y0 - 0.05 * h or c['y0'] > y1 + 0.05 * h:
            continue
        if c['x0'] < x0 - 0.02 * h or c['x1'] > x1 + 0.02 * h:
            continue
        if c['w'] > 0.5 * h or c['h'] > 0.75 * h:
            continue
        if c['h'] / max(c['w'], 0.1) > 5:
            continue
        cand.append(c)
    row = _note_row(comps, sys, page)
    notes = []
    if row:
        row_y0 = min(c['y0'] for c in row)
        row_y1 = max(c['y1'] for c in row)
        nband = render_band(page, x0, row_y0 - 2, x1, row_y1 + 2)
        for c in row:
            im = crop_glyph(nband, c, x0, row_y0 - 2)
            if im.width < 2 or im.height < 2:
                continue
            d, ch = classify(im, digitT)
            if ch not in '01234567':
                continue
            cx = (c['x0'] + c['x1']) / 2.0
            notes.append({'n': int(ch), 'cx': cx, 'top': c['y0'], 'bot': c['y1'], 'd': round(d, 1)})
    dots = [c for c in comps if 0.03 * h <= c['w'] <= 0.16 * h and 0.03 * h <= c['h'] <= 0.16 * h
            and abs(c['w'] - c['h']) <= 0.07 * h and x0 - 5 <= c['x0'] and c['x1'] <= x1 + 5
            and y0 - 0.2 * h <= c['y0'] and c['y1'] <= y1 + 0.25 * h]
    for n in notes:
        hi = lo = 0
        for c in dots:
            dcx = (c['x0'] + c['x1']) / 2.0
            if abs(dcx - n['cx']) <= 0.28 * h:
                if c['y1'] < n['top'] - 0.02 * h:
                    hi += 1
                elif c['y0'] > n['bot'] - 0.02 * h:
                    lo += 1
        n['o'] = hi - lo

    def _chords(top_f):
        ctop = y0 - top_f * h
        cbot = y0 + 0.16 * h
        cg = _chord_comps(comps, sys, top_f)
        chars = []
        cband = render_band(page, x0, ctop - 2, x1, cbot + 2)
        for c in cg:
            im = crop_glyph(cband, c, x0, ctop - 2)
            if im.width < 2 or im.height < 2:
                continue
            d, ch = classify(im, chordT)
            chars.append({'ch': ch, 'x0': c['x0'], 'x1': c['x1'], 'h': c['h']})
        tokens = []
        for c in chars:
            if tokens and (c['x0'] - tokens[-1]['x1']) <= 0.1 * h:
                tokens[-1]['txt'] += c['ch']
                tokens[-1]['x1'] = max(tokens[-1]['x1'], c['x1'])
            else:
                tokens.append({'txt': c['ch'], 'x0': c['x0'], 'x1': c['x1']})
        spacing = None
        if len(notes) >= 2:
            xs = [n['cx'] for n in notes]
            diffs = sorted(b - a for a, b in zip(xs, xs[1:]) if 0 < b - a < 0.8 * h)
            if diffs:
                spacing = diffs[len(diffs) // 2]
        tol = (0.75 * spacing) if spacing else 0.45 * h
        out = []
        for t in tokens:
            raw = t['txt']
            txt = raw
            if re.match(r'^b[A-G]', txt):
                txt = txt[1] + 'b' + txt[2:]
            txt2 = txt.rstrip('-')
            tc = (t['x0'] + t['x1']) / 2.0
            best, bd = None, 999
            for i, n in enumerate(notes):
                dd = abs(tc - n['cx'])
                if dd < bd:
                    bd, best = dd, i
            if best is not None and bd <= tol and CHORD_OK_RE.match(txt2):
                out.append({'c': txt2, 'i': best})
        return out

    chords = _chords(0.8)
    if not chords:
        chords = _chords(0.95)
    return notes, chords


def chord_quality(pdf_path):
    """页面和弦字形与模板的平均匹配距离；字体被横向压缩等无法可靠识别的页面会被跳过。"""
    page = pymupdf.open(pdf_path)[0]
    subs = get_subpaths(page)
    comps = merge_glyphs(subs)
    systems = find_systems(page, find_bars(subs))
    crops = []
    for sys in (systems[1:] or systems):
        if len(crops) >= 12:
            break
        tf = 0.8
        cg = _chord_comps(comps, sys, tf)
        if len(cg) < 2:
            tf = 0.95
            cg = _chord_comps(comps, sys, tf)
        if len(cg) < 2:
            continue
        x0 = 0.04 * page.rect.width
        ctop = sys['y0'] - tf * sys['h']
        band = render_band(page, x0, ctop - 2, 0.97 * page.rect.width, sys['y0'] + 0.16 * sys['h'] + 2)
        for c in cg[:12]:
            im = crop_glyph(band, c, x0, ctop - 2)
            if im.width >= 2 and im.height >= 2:
                crops.append(im)
    if not crops:
        return 999
    return sum(classify(im, CHORD_T)[0] for im in crops) / len(crops)


def extract_page(pdf_path):
    doc = pymupdf.open(pdf_path)
    page = doc[0]
    subs = get_subpaths(page)
    comps = merge_glyphs(subs)
    bars = find_bars(subs)
    systems = find_systems(page, bars)
    dkey = select_fonts(page, comps, systems)
    digitT = DIGIT_MAPS[dkey]
    chordT = CHORD_T
    out = []
    for sys in systems:
        notes, chords = extract_system(page, comps, sys, digitT, chordT)
        if not notes:
            continue
        out.append({'notes': [{'n': n['n'], **({'o': n['o']} if n['o'] else {})} for n in notes],
                    'chords': chords})
    return out


def canon(stem):
    m = re.match(r'^-(\d+)$', stem)
    return '-' + str(int(m.group(1))) if m else stem


def blue_has_systems(stem):
    p = BLUE_DIR / (stem + '.json')
    if not p.exists():
        return False
    try:
        j = json.load(open(p, encoding='utf-8'))
        return any(s.get('notes') for s in (j.get('systems') or []))
    except Exception:
        return False


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    # 产物目录为本脚本独占重建
    for old in OUT_DIR.glob('*.json'):
        old.unlink()
    stats = collections.Counter()
    for p in sorted(glob.glob(str(PDF_DIR / '*.pdf'))):
        stem = Path(p).stem
        try:
            doc = pymupdf.open(p)
            pg = doc[0]
            if pg.get_text().strip() or len(pg.get_drawings()) < 100:
                stats['skip_nonvector'] += 1
                continue
        except Exception as e:
            print('ERR open', stem, e)
            continue
        if not blue_has_systems(canon(stem)):
            stats['skip_no_blue'] += 1
            continue
        try:
            systems = extract_page(p)
        except Exception as e:
            print('ERR', stem, type(e).__name__, e)
            stats['err'] += 1
            continue
        if not systems:
            stats['no_chords'] += 1
            continue
        q = chord_quality(p)
        if q > 35:
            stats['low_quality'] += 1
            print('SKIP low-quality', stem, round(q, 1), flush=True)
            continue
        chord_sys = sum(1 for s in systems if s['chords'])
        chord_n = sum(len(s['chords']) for s in systems)
        if chord_sys < max(2, 0.6 * len(systems)) or chord_n < 4:
            stats['weak_chords'] += 1
            continue
        stats['ok'] += 1
        stats['songs'] += 1
        stats['systems'] += len(systems)
        stats['chorded_systems'] += chord_sys
        stats['chords'] += chord_n
        (OUT_DIR / (canon(stem) + '.json')).write_text(
            json.dumps({'systems': systems}, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
        print('OK', stem, 'sys', len(systems), 'chords', sum(len(s['chords']) for s in systems), flush=True)
    print('stats', dict(stats))


if __name__ == '__main__':
    main()
