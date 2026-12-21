# -*- coding: utf-8 -*-
"""扫描白版页面 OCR：抓取数字音符与和弦，输出「白版-矢量」同构 JSON。

适用：resource/white/split/e（儿童诗歌，一页多首）、q（青年诗歌，部分扫描页）。
纯图像扫描件无文字层/矢量字形，这里用二值化连通域 + 系统字体模板匹配，
输出 {systems:[{notes:[{n,o}], chords:[{c,i}]}]}；
再由 pack-jianpu.py 的 apply_vector_chords 按音高序列对齐合入蓝版谱面。

用法：python -X utf8 tools/ocr_white_scanned.py [--book e|q|all] [--limit N]
"""
import sys, os, re, json, glob, hashlib, collections
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
_LIB = ROOT / '.temp' / 'pylibs'
if _LIB.exists():
    sys.path.insert(0, str(_LIB))
import numpy as np
import pymupdf
from PIL import Image, ImageDraw, ImageFont

SRC = ROOT / 'resource' / 'jianpu-json'
OUT_ROOT = SRC / '白版-矢量'
WHITE = ROOT / 'resource' / 'white' / 'split'
BOOK_NAME = {'e': '儿童诗歌', 'q': '青年诗歌'}
FONT_DIR = r'C:\Windows\Fonts'
NS = 40

DIGIT_FONTS = ['LiberationSansNarrow-Bold.ttf', 'arialbd.ttf', 'LiberationSans-Bold.ttf', 'times.ttf',
               'LiberationSerif-Regular.ttf', 'NotoSans-Bold.ttf', 'simhei.ttf', 'simsun.ttc',
               'calibrib.ttf', 'constan.ttf', 'LiberationSans-Regular.ttf', 'Dengb.ttf']
CHORD_FONTS = ['times.ttf', 'LiberationSerif-Regular.ttf', 'constan.ttf', 'calibri.ttf', 'arial.ttf']
CHORD_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789#/+-()'
CHORD_OK_RE = re.compile(
    r'^[A-G][#b]?(?:m|M|maj|min|dim|aug|sus|add|no|\+|m7|maj7|m9|m6|m11|m13|m7b5|dim7|7m)?'
    r'(?:5|6|7|9|11|13)?(?:sus2|sus4)?(?:add[0-9]{1,2})?(?:/[A-G][#b]?)?$'
)
SYMBOL_FONTS = ['l_10646.ttf', 'seguisym.ttf', 'DejaVuSans.ttf', 'DejaVuSans-Bold.ttf',
                'segoeui.ttf', 'arial.ttf', 'NotoSansSymbols-Regular.ttf']


def norm_img(im, size=NS):
    w, h = im.size
    c = Image.new('L', (size, size), 255)
    r = min(size / w, size / h)
    nw, nh = max(1, int(w * r)), max(1, int(h * r))
    c.paste(im.resize((nw, nh), Image.LANCZOS), ((size - nw) // 2, (size - nh) // 2))
    return np.asarray(c, dtype=np.float32).ravel()


def _load_maps(pairs, fonts):
    maps = {}
    for fn in fonts:
        fp = os.path.join(FONT_DIR, fn)
        if not os.path.exists(fp):
            continue
        try:
            f = ImageFont.truetype(fp, 160)
        except Exception:
            continue
        T = []
        for ch, lab in pairs:
            try:
                bb = f.getbbox(ch)
                if not bb:
                    continue
                t = Image.new('L', (bb[2] - bb[0] + 40, bb[3] - bb[1] + 40), 255)
                ImageDraw.Draw(t).text((20 - bb[0], 20 - bb[1]), ch, font=f, fill=0)
                b2 = t.point(lambda p: 255 if p < 128 else 0).getbbox()
                if b2:
                    T.append((lab, norm_img(t.crop(b2))))
            except Exception:
                pass
        if T:
            maps[fn] = T
    return maps


DIGIT_MAPS = _load_maps([(c, c) for c in '01234567'], DIGIT_FONTS)
CHORD_MAPS = _load_maps([(c, c) for c in CHORD_CHARS] + [('\u266d', 'b'), ('\u266f', '#')], CHORD_FONTS)
# 共享 ♭/♯ 符号模板
_sym = []
for _T in _load_maps([('\u266d', 'b'), ('\u266f', '#')], SYMBOL_FONTS).values():
    _sym.extend(_T)
if _sym:
    for _fp in list(CHORD_MAPS):
        CHORD_MAPS[_fp] = CHORD_MAPS[_fp] + _sym


def comp_img(c):
    return Image.fromarray((~c['mask']).astype(np.uint8) * 255)


def classify_vec(v, T):
    best = (1e9, '?')
    for lab, tv in T:
        d = float(np.abs(v - tv).mean())
        if d < best[0]:
            best = (d, lab)
    return best


def classify_comp(c, T):
    return classify_vec(norm_img(comp_img(c)), T)


def choose_font(samples, maps, default_fp='arialbd.ttf'):
    if not samples:
        return default_fp if default_fp in maps else next(iter(maps))
    avgs = {}
    for fp, T in maps.items():
        tot = 0.0
        for v in samples:
            tot += min(float(np.abs(v - tv).mean()) for _, tv in T)
        avgs[fp] = tot / len(samples)
    best_fp = min(avgs, key=lambda k: avgs[k])
    if default_fp in avgs and avgs[best_fp] >= 0.92 * avgs[default_fp]:
        return default_fp
    return best_fp


# ---------------- 连通域（run-length union-find） ----------------

def components(ink, min_px=3):
    H, W = ink.shape
    parent = {}

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    runs_by_row = []
    next_id = 0
    for y in range(H):
        idx = np.flatnonzero(ink[y])
        runs = []
        if len(idx):
            splits = np.where(np.diff(idx) > 1)[0]
            starts = np.r_[idx[0], idx[splits + 1]]
            ends = np.r_[idx[splits], idx[-1]]
            for s, e in zip(starts, ends):
                s, e = int(s), int(e)
                rid = next_id; next_id += 1
                parent[rid] = rid
                runs.append((s, e, rid))
            if runs_by_row:
                prev = runs_by_row[-1]
                j = 0
                for s, e, rid in runs:
                    while j < len(prev) and prev[j][1] < s - 1:
                        j += 1
                    k = j
                    while k < len(prev) and prev[k][0] <= e + 1:
                        union(rid, prev[k][2])
                        k += 1
        runs_by_row.append(runs)
    agg = {}
    root_runs = collections.defaultdict(list)
    for y, runs in enumerate(runs_by_row):
        for s, e, rid in runs:
            r = find(rid)
            root_runs[r].append((y, s, e))
            a = agg.get(r)
            if a is None:
                agg[r] = [s, y, e, y, e - s + 1]
            else:
                if s < a[0]: a[0] = s
                if e > a[2]: a[2] = e
                if y > a[3]: a[3] = y
                a[4] += e - s + 1
    comps = []
    for r, (x0, y0, x1, y1, area) in agg.items():
        if area < min_px:
            continue
        mask = np.zeros((y1 - y0 + 1, x1 - x0 + 1), dtype=bool)
        for yy, s, e in root_runs[r]:
            mask[yy - y0, s - x0:e - x0 + 1] = True
        comps.append({'x0': x0, 'y0': y0, 'x1': x1, 'y1': y1, 'w': x1 - x0 + 1, 'h': y1 - y0 + 1,
                      'area': area, 'mask': mask})
    comps.sort(key=lambda c: (c['y0'], c['x0']))
    return comps


def split_wide_comp(c):
    m = c['mask']
    h, w = m.shape
    if w <= 1.8 * h:
        return [c]
    col = m.sum(axis=0)
    th = max(1, int(0.1 * h))
    low = col <= th
    cuts = []
    i = 0
    while i < w:
        if low[i] and 0 < i < w - 1:
            j = i
            while j + 1 < w and low[j + 1]:
                j += 1
            mid = (i + j) // 2
            if mid > 2 and (w - mid) > 2:
                cuts.append(mid)
            i = j + 1
        else:
            i += 1
    if not cuts:
        return [c]
    bounds = [0] + cuts + [w]
    parts = []
    for a, b in zip(bounds, bounds[1:]):
        sub = m[:, a:b]
        if sub.sum() < 3:
            continue
        xs = np.where(sub.any(axis=0))[0]
        if len(xs) == 0:
            continue
        sub = sub[:, xs[0]:xs[-1] + 1]
        ys = np.where(sub.any(axis=1))[0]
        sub = sub[ys[0]:ys[-1] + 1, :]
        parts.append({'x0': c['x0'] + a + int(xs[0]), 'y0': c['y0'] + int(ys[0]),
                      'x1': c['x0'] + a + int(xs[-1]), 'y1': c['y0'] + int(ys[-1]),
                      'w': sub.shape[1], 'h': sub.shape[0], 'area': int(sub.sum()), 'mask': sub})
    return parts if parts else [c]


def render_page_ink(pdf_path):
    pg = pymupdf.open(pdf_path)[0]
    imgs = pg.get_images(full=True)
    if imgs:
        target_dpi = max(40, min(300, imgs[0][2] / pg.rect.width * 72))
    else:
        target_dpi = 150
    pix = pg.get_pixmap(dpi=int(round(target_dpi)), colorspace=pymupdf.csGRAY)
    im = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
    return im, pg


def horizontal_blocks(ink, gap_px):
    nz = ink.any(axis=1)
    blocks = []
    s = last = None
    for y, v in enumerate(nz):
        if v:
            if s is None: s = y
            last = y
        elif s is not None and y - last > gap_px:
            blocks.append((s, last)); s = None
    if s is not None: blocks.append((s, last))
    return [b for b in blocks if b[1] - b[0] > 20]


def line_clusters(comps):
    lines = []
    for c in sorted(comps, key=lambda z: (z['y0'], z['x0'])):
        placed = False
        for L in lines:
            if abs(c['y0'] - L['y0']) <= max(3, 0.25 * L['h']) and c['h'] >= 0.5 * L['h'] and c['h'] <= 2 * L['h']:
                L['items'].append(c)
                placed = True
                break
        if not placed:
            lines.append({'y0': c['y0'], 'h': c['h'], 'items': [c]})
    for L in lines:
        L['items'].sort(key=lambda z: z['x0'])
        L['y0'] = int(np.median([c['y0'] for c in L['items']]))
        L['h'] = int(np.median([c['h'] for c in L['items']]))
        L['x0'] = min(c['x0'] for c in L['items'])
        L['x1'] = max(c['x1'] for c in L['items'])
    lines.sort(key=lambda L: L['y0'])
    return lines


def extract_block(ink_block, y_off=0, dbg=False):
    comps = [c for c in components(ink_block) if c['area'] >= 3]
    digit_like = [c for c in comps if 12 <= c['h'] <= 80 and 0.25 * c['h'] <= c['w'] <= 1.4 * c['h']
                  and c['area'] <= 0.85 * c['w'] * c['h']]
    lines = line_clusters(digit_like)
    digit_rows = []
    for L in lines:
        if len(L['items']) < 4:
            continue
        if L['x1'] - L['x0'] < 0.35 * ink_block.shape[1]:
            continue
        ws = np.array([c['w'] for c in L['items']], dtype=float)
        if float(ws.std() / max(ws.mean(), 1e-6)) > 0.24:
            continue
        sample = L['items'][:12]
        vs = [norm_img(comp_img(c)) for c in sample]
        best_pair = None
        for fp, T in DIGIT_MAPS.items():
            res = [(c, *classify_vec(v, T)) for c, v in zip(sample, vs)]
            good = sum(1 for _, d, ch in res if d < 55)
            avg = sum(d for _, d, _ in res) / len(res)
            if best_pair is None or avg < best_pair[0]:
                best_pair = (avg, fp, good)
        avg, fp, good = best_pair
        if good >= max(3, len(sample) * 0.75) and avg < 50:
            digit_rows.append((L, fp))
    if not digit_rows:
        return []
    samples = []
    for L, _ in digit_rows:
        for c in L['items'][:8]:
            samples.append(norm_img(comp_img(c)))
    fp_digit = choose_font(samples, DIGIT_MAPS)
    Td = DIGIT_MAPS[fp_digit]
    Tc = CHORD_MAPS['times.ttf']
    systems = []
    for L, _ in digit_rows:
        row_comps = [c for c in comps if abs(c['y0'] - L['y0']) <= max(3, 0.15 * L['h'])
                     and 0.5 * L['h'] <= c['h'] <= 1.6 * L['h']
                     and 0.2 * L['h'] <= c['w'] <= 1.4 * L['h'] and c['h'] <= 2.2 * c['w']]
        row_comps.sort(key=lambda z: z['x0'])
        notes = []
        for c in row_comps:
            d, ch = classify_comp(c, Td)
            if d > 60 or ch not in '01234567':
                continue
            cx = (c['x0'] + c['x1']) / 2.0
            notes.append({'n': int(ch), 'cx': cx, 'top': c['y0'], 'bot': c['y1']})
        if not notes:
            continue
        dh = float(np.median([c['h'] for c in row_comps if any(abs((c['x0'] + c['x1']) / 2.0 - n['cx']) < 0.5 for n in notes)] or [L['h']]))
        dh = max(8.0, float(np.median([c['h'] for c in row_comps if 0.5 * L['h'] <= c['h'] <= 1.6 * L['h']])))
        dots = [c for c in comps if 0.05 * dh <= c['w'] <= 0.4 * dh and 0.05 * dh <= c['h'] <= 0.45 * dh
                and abs(c['w'] - c['h']) <= 0.2 * dh]
        for n in notes:
            hi = lo = 0
            for c in dots:
                dcx = (c['x0'] + c['x1']) / 2.0
                if abs(dcx - n['cx']) <= 0.28 * dh:
                    if n['top'] - 0.6 * dh <= c['y1'] < n['top'] - 0.04 * dh:
                        hi = 1
                    elif n['bot'] + 0.04 * dh < c['y0'] <= n['bot'] + 0.6 * dh:
                        lo = 1
            n['o'] = hi - lo
        # chord window above note row
        y_top = L['y0'] - 2.6 * dh
        y_bot = L['y0'] - 2
        ccomps = [c for c in comps if c['y0'] >= y_top and c['y1'] <= y_bot + 0.2 * dh and c['w'] >= 2
                  and 0.3 * dh <= c['h'] <= 3.0 * dh and not (c['w'] > 3 * c['h'])
                  and not (c['h'] > 4 * c['w']) and c['area'] >= 4]
        ccomps = [sc for c in ccomps for sc in split_wide_comp(c)]
        # 和弦横向基线与上方歌词/下方音符附件分开：取垂直中心最密集的一行
        if len(ccomps) >= 2:
            ctrs = sorted([((c['y0'] + c['y1']) / 2.0, c) for c in ccomps], key=lambda z: z[0])
            clusters = []
            for cy, c in ctrs:
                if clusters and cy - clusters[-1][-1][0] <= 0.7 * dh:
                    clusters[-1].append((cy, c))
                else:
                    clusters.append([(cy, c)])
            cands = [cl for cl in clusters if len(cl) >= 2] or clusters
            main = max(cands, key=lambda cl: float(np.median([cy for cy, _ in cl])))
            my = float(np.median([cy for cy, _ in main]))
            ccomps = [c for c in ccomps if abs((c['y0'] + c['y1']) / 2.0 - my) <= 0.75 * dh]
        cvs = [norm_img(comp_img(c)) for c in ccomps[:16]]
        if cvs:
            best_fp, best_avg = None, 1e9
            for fp, T in CHORD_MAPS.items():
                avg = sum(min(float(np.abs(v - tv).mean()) for _, tv in T) for v in cvs) / len(cvs)
                if avg < best_avg:
                    best_avg, best_fp = avg, fp
            Tc_page = CHORD_MAPS[best_fp] if best_fp else CHORD_MAPS['times.ttf']
        else:
            Tc_page = CHORD_MAPS['times.ttf']
        chars = []
        for c in sorted(ccomps, key=lambda z: z['x0']):
            d, ch = classify_comp(c, Tc_page)
            if d > 58:
                continue
            chars.append({'ch': ch, 'x0': c['x0'], 'x1': c['x1'], 'h': c['h']})
        tokens = []
        for c in chars:
            if tokens and c['x0'] - tokens[-1]['x1'] <= 0.5 * max(c['h'], tokens[-1]['h']):
                tokens[-1]['txt'] += c['ch']
                tokens[-1]['x1'] = max(tokens[-1]['x1'], c['x1'])
                tokens[-1]['h'] = max(tokens[-1]['h'], c['h'])
            else:
                tokens.append({'txt': c['ch'], 'x0': c['x0'], 'x1': c['x1'], 'h': c['h']})
        xs = [n['cx'] for n in notes]
        diffs = sorted(b - a for a, b in zip(xs, xs[1:]) if 0 < b - a < 2 * dh)
        spacing = diffs[len(diffs) // 2] if diffs else 1.2 * dh
        tol = 0.75 * spacing
        chords = []
        used = set()
        for t in tokens:
            raw = t['txt']
            txt = raw
            # 双记谱：A(C) / F#m(Am) —— 只取括号外和弦
            txt = re.sub(r'\([^)]*\)', '', txt).split('(')[0]
            # 有些页面用短横线衔接多个和弦（Asus4-C7-）：只保留首个完整和弦
            if '-' in txt:
                txt = txt.split('-')[0]
            if re.match(r'^b[A-G]', txt):
                txt = txt[1] + 'b' + txt[2:]
            elif txt and txt[0] in 'cdefgab':
                txt = txt[0].upper() + txt[1:]
            txt2 = txt.rstrip('-')
            # 扫描件中 F# 的 F 易被识成 E（E#/E#m 在和弦谱中不出现）
            if txt2.startswith('E#'):
                txt2 = 'F#' + txt2[2:]
            tc = (t['x0'] + t['x1']) / 2.0
            best, bd = None, 1e9
            for i, n in enumerate(notes):
                dd = abs(tc - n['cx'])
                if dd < bd:
                    bd, best = dd, i
            if best is not None and bd <= tol and CHORD_OK_RE.match(txt2):
                if best in used:
                    continue
                used.add(best)
                chords.append({'c': txt2, 'i': best})
        systems.append({'notes': notes, 'chords': chords, 'y': L['y0'] + y_off})
    return systems


def ocr_page(pdf_path):
    im, pg = render_page_ink(pdf_path)
    ink = im < 160
    blocks = horizontal_blocks(ink, max(45, im.shape[0] * 0.04))
    out = []
    for a, b in blocks:
        sub = ink[a:b + 1]
        try:
            systems = extract_block(sub, a)
        except Exception:
            systems = []
        if systems:
            out.append({'y0': a, 'y1': b, 'systems': systems})
    return out


def blue_pitch(book, stem):
    bp = SRC / '蓝版' / BOOK_NAME[book] / (stem + '.json')
    if not bp.exists():
        return None
    try:
        j = json.load(open(bp, encoding='utf-8'))
    except Exception:
        return None
    return [(n['n'], n.get('o', 0) or 0) for s in (j.get('systems') or []) for n in s.get('notes') or []]


def align_ratio(wn, bn):
    if not wn or not bn:
        return 0.0
    import difflib
    sm = difflib.SequenceMatcher(None, wn, bn[:len(wn) + 24], autojunk=False)
    matched = sum(i2 - i1 for tag, i1, i2, j1, j2 in sm.get_opcodes() if tag == 'equal')
    return matched / len(wn)


def canon(stem):
    m = re.match(r'^-(\d+)$', stem)
    return '-' + str(int(m.group(1))) if m else stem


def systems_to_out(systems):
    out = []
    for s in systems:
        notes = [{'n': n['n'], **({'o': n['o']} if n.get('o') else {})} for n in s['notes']]
        chords = [{'c': c['c'], 'i': c['i']} for c in s['chords']]
        if chords:
            out.append({'notes': notes, 'chords': chords})
    return out


def main():
    args = sys.argv[1:]
    book_sel = 'all'
    limit = None
    if '--book' in args:
        book_sel = args[args.index('--book') + 1]
    if '--limit' in args:
        limit = int(args[args.index('--limit') + 1])
    books = ['e', 'q'] if book_sel == 'all' else [book_sel]
    stats = collections.Counter()
    for book in books:
        out_dir = OUT_ROOT / BOOK_NAME[book]
        out_dir.mkdir(parents=True, exist_ok=True)
        pdf_dir = WHITE / book
        # group identical pages (儿童一页多首共用同一页)
        groups = collections.defaultdict(list)
        for f in sorted(pdf_dir.glob('*.pdf')):
            stem = f.stem
            doc = pymupdf.open(str(f))
            pg = doc[0]
            if len(doc) == 0 or pg.get_text().strip() or len(pg.get_drawings()) >= 100:
                stats['skip_nonvector'] += 1
                continue
            if blue_pitch(book, stem) is None:
                stats['skip_no_blue'] += 1
                continue
            h = hashlib.md5(pg.get_pixmap(dpi=30, colorspace=pymupdf.csGRAY).samples).hexdigest()
            groups[h].append((stem, str(f)))
        done = 0
        for h, items in groups.items():
            if limit is not None and done >= limit:
                break
            rep = items[0][1]
            try:
                blocks = ocr_page(rep)
            except Exception as e:
                print('ERR ocr', rep, type(e).__name__, e, flush=True)
                stats['err'] += 1
                continue
            for stem, path in items:
                if limit is not None and done >= limit:
                    break
                bn = blue_pitch(book, stem)
                best = None
                for blk in blocks:
                    wn = [(n['n'], n.get('o', 0)) for s in blk['systems'] for n in s['notes']]
                    r = align_ratio(wn, bn)
                    if best is None or r > best[0]:
                        best = (r, blk, wn)
                if best is None:
                    stats['no_block'] += 1
                    continue
                ratio, blk, wn = best
                if ratio < 0.8:
                    stats['low_ratio'] += 1
                    continue
                out = systems_to_out(blk['systems'])
                if not out or not any(s['chords'] for s in out):
                    stats['no_chords'] += 1
                    continue
                target = out_dir / (canon(stem) + '.json')
                target.write_text(json.dumps({'systems': out}, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
                stats['ok'] += 1
                stats['songs'] += 1
                stats['systems'] += sum(len(s['notes']) for s in out)
                stats['chords'] += sum(len(s['chords']) for s in out)
                stats['chorded_systems'] += sum(1 for s in out if s['chords'])
                done += 1
                if done <= 5 or done % 25 == 0:
                    print('OK', book, stem, 'ratio', round(ratio, 3), 'sys', len(out), 'chords', sum(len(s['chords']) for s in out), flush=True)
        print('==', book, 'done', done, 'groups', len(groups), flush=True)
    print('stats', dict(stats))


if __name__ == '__main__':
    main()
