# -*- coding: utf-8 -*-
"""矢量白版页提取：字形轮廓 → 行/带 → 模板分类 + 和弦语法解码。

适用于 PDF 里用矢量路径绘制的文字（无文字层）。输出坐标单位为 PDF pt。
"""
import collections
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for p in (ROOT / '.temp' / 'pylibs', ROOT / 'tools'):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

import numpy as np
import pymupdf
from PIL import Image

from white_extract import chord_grammar as G
from white_extract import scan as S
from white_extract.common import comp_crop, TemplateSet

S4 = 4


# ---------------- 矢量轮廓拆分（沿用旧 extract_white_q_vectors 的几何逻辑） ----------------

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
    """每条绘制路径按几何跳变拆成子路径（字形轮廓），忽略白色/透明背景框。"""
    subs = []
    for d in page.get_drawings():
        typ = d.get('type') or ''
        fill = d.get('fill')
        stroke = d.get('color')
        has_fill = ('f' in typ) and fill is not None and not all(v >= 0.99 for v in fill) and \
                   (d.get('fill_opacity') if d.get('fill_opacity') is not None else 1) > 0.01
        has_stroke = ('s' in typ) and stroke is not None and not all(v >= 0.99 for v in stroke) and \
                     (d.get('stroke_opacity') if d.get('stroke_opacity') is not None else 1) > 0.01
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
                xs = [p.x for p in pts]
                ys = [p.y for p in pts]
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
        xs = [p.x for p in s['pts']]
        ys = [p.y for p in s['pts']]
        s['x0'] = min(xs)
        s['y0'] = min(ys)
        s['x1'] = max(xs)
        s['y1'] = max(ys)
        if 'n' not in s:
            s['n'] = len(s['pts']) - 1
            s['closed'] = abs(s['start'].x - s['end'].x) + abs(s['start'].y - s['end'].y) < 0.3
    W, H = page.rect.width, page.rect.height
    subs = [s for s in subs if not (s['x1'] - s['x0'] > 0.45 * W or s['y1'] - s['y0'] > 0.35 * H)]
    return subs


def merge_glyphs(subs):
    """把同一字形的多个轮廓（孔洞、i 点）合并；相邻字符不合并。"""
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
        i = order[ii]
        a = subs[i]
        for jj in range(ii + 1, n):
            j = order[jj]
            b = subs[j]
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
        x0 = min(s['x0'] for s in g)
        x1 = max(s['x1'] for s in g)
        y0 = min(s['y0'] for s in g)
        y1 = max(s['y1'] for s in g)
        comps.append({'x0': x0, 'y0': y0, 'x1': x1, 'y1': y1, 'w': x1 - x0, 'h': y1 - y0})
    return comps


def find_bars(subs):
    bars = []
    for s in subs:
        w = s['x1'] - s['x0']
        h = s['y1'] - s['y0']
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
        x0 = min(c['x0'] for c in g)
        x1 = max(c['x1'] for c in g)
        if len(g) < 2 or x1 - x0 < 0.2 * W:
            continue
        y0 = min(c['y0'] for c in g)
        y1 = max(c['y1'] for c in g)
        systems.append({'y0': y0, 'y1': y1, 'h': y1 - y0, 'nb': len(g)})
    systems.sort(key=lambda s: s['y0'])
    return systems


def find_systems_from_rows(page, comps, digit_ts):
    """无小节线/小节线不合规时，直接按数字行聚类构造系统（兜底）。"""
    W, H = page.rect.width, page.rect.height
    cand = [c for c in comps if 0.008 * H <= c['h'] <= 0.035 * H and 0.18 <= c['w'] / max(c['h'], 0.1) <= 1.7]
    if not cand:
        return []
    lines = []
    for c in sorted(cand, key=lambda z: (z['y0'] + z['y1']) / 2):
        cy = (c['y0'] + c['y1']) / 2
        placed = False
        for L in lines:
            if abs(cy - L['cy']) <= 0.35 * max(L['h'], c['h']) and 0.5 * L['h'] <= c['h'] <= 1.9 * L['h']:
                L['items'].append(c)
                L['cy'] = float(np.mean([(z['y0'] + z['y1']) / 2 for z in L['items']]))
                L['h'] = float(np.median([z['h'] for z in L['items']]))
                placed = True
                break
        if not placed:
            lines.append({'cy': cy, 'h': c['h'], 'items': [c]})
    systems = []
    for L in lines:
        items = sorted(L['items'], key=lambda z: z['x0'])
        if len(items) < 6:
            continue
        if items[-1]['x1'] - items[0]['x0'] < 0.38 * W:
            continue
        sample = items[:10] if len(items) <= 10 else [items[int(i * (len(items) - 1) / 9)] for i in range(10)]
        good = 0
        ds = []
        for c in sample:
            band, ox, oy = render_band(page, max(0, c['x0'] - 2), max(0, c['y0'] - 2), c['x1'] + 2, c['y1'] + 2)
            im = crop_glyph(band, c, ox, oy)
            if im is None or im.width < 2:
                continue
            r = digit_ts.classify(im, topk=1)
            if r:
                ds.append(r[0][1])
                if r[0][0] in '01234567' and r[0][1] < 0.24:
                    good += 1
        if good < max(4, int(0.72 * len(sample) + 0.999)):
            continue
        if ds and float(np.mean(ds)) > 0.22:
            continue
        y0 = min(c['y0'] for c in items)
        y1 = max(c['y1'] for c in items)
        systems.append({'y0': y0, 'y1': y1, 'h': max(y1 - y0, L['h']) * 1.2, 'nb': 0})
    return systems


def render_band(page, x0, y0, x1, y1, scale=S4):
    pix = page.get_pixmap(clip=pymupdf.Rect(x0, y0, x1, y1), matrix=pymupdf.Matrix(scale, scale),
                          colorspace=pymupdf.csGRAY)
    return Image.frombytes('L', (pix.width, pix.height), pix.samples), x0, y0


def crop_glyph(im, c, ox, oy):
    a = max(0, int((c['x0'] - ox) * S4) - 1)
    b = min(im.width, int((c['x1'] - ox) * S4) + 2)
    t = max(0, int((c['y0'] - oy) * S4) - 1)
    d = min(im.height, int((c['y1'] - oy) * S4) + 2)
    if b <= a or d <= t:
        return None
    cr = im.crop((a, t, b, d))
    bb = cr.point(lambda p: 255 if p < 128 else 0).getbbox()
    return cr.crop(bb) if bb else cr


def _note_row(comps, sys, page):
    y0, y1, h = sys['y0'], sys['y1'], sys['h']
    x0, x1 = 0.04 * page.rect.width, 0.97 * page.rect.width
    cand = []
    for c in comps:
        if c['y1'] < y0 - 0.12 * h or c['y0'] > y1 + 0.12 * h:
            continue
        if c['x0'] < x0 - 0.02 * h or c['x1'] > x1 + 0.02 * h:
            continue
        if c['w'] > 0.6 * h or c['h'] > 0.92 * h:
            continue
        if c['h'] / max(c['w'], 0.1) > 5:
            continue
        cand.append(c)
    tall = [c for c in cand if 0.24 * h <= c['h'] <= 0.92 * h and 0.04 * h <= c['w'] <= 0.6 * h]
    rows = []
    for c in sorted(tall, key=lambda z: z['y0']):
        if rows and abs(c['y0'] - rows[-1][-1]['y0']) <= 0.08 * h:
            rows[-1].append(c)
        else:
            rows.append([c])
    rows.sort(key=lambda r: -len(r))
    return sorted(rows[0], key=lambda z: z['x0']) if rows else []


def extract_system(page, comps, sys, digit_ts, chord_ts):
    y0, y1, h = sys['y0'], sys['y1'], sys['h']
    x0, x1 = 0.04 * page.rect.width, 0.97 * page.rect.width
    row = _note_row(comps, sys, page)
    notes = []
    if row:
        row_y0 = min(c['y0'] for c in row)
        row_y1 = max(c['y1'] for c in row)
        nband, nx0, ny0 = render_band(page, x0, row_y0 - 2, x1, row_y1 + 2)
        for c in row:
            im = crop_glyph(nband, c, nx0, ny0)
            if im is None or im.width < 2 or im.height < 2:
                continue
            cands = digit_ts.classify(im, topk=2)
            if not cands:
                continue
            lab, d, conf = cands[0]
            if lab not in '01234567' or d > 0.28:
                continue
            cx = (c['x0'] + c['x1']) / 2.0
            notes.append({'n': int(lab), 'cx': cx, 'top': c['y0'], 'bot': c['y1'],
                          'h': c['h'], 'conf': conf, 'd': d})
    if not notes:
        return [], []
    dh = float(np.median([n['h'] for n in notes]))
    # 八度点
    dots = [c for c in comps if 0.03 * h <= c['w'] <= 0.18 * h and 0.03 * h <= c['h'] <= 0.18 * h
            and abs(c['w'] - c['h']) <= 0.07 * h and x0 - 5 <= c['x0'] and c['x1'] <= x1 + 5
            and y0 - 0.2 * h <= c['y0'] and c['y1'] <= y1 + 0.25 * h]
    for n in notes:
        hi = lo = 0
        for c in dots:
            dcx = (c['x0'] + c['x1']) / 2.0
            if abs(dcx - n['cx']) > 0.3 * h:
                continue
            if c['y1'] < n['top'] - 0.02 * h:
                hi += 1
            elif c['y0'] > n['bot'] - 0.02 * h:
                lo += 1
        n['o'] = min(hi, 2) - min(lo, 2)

    # ---- 自适应和弦带：在系统上方 [y0-1.7h, y0+0.05h] 找文字带 ----
    ctop = y0 - 1.7 * h
    cbot = y0 + 0.06 * h
    cg = []
    for c in comps:
        if c['y1'] < ctop or c['y0'] > cbot:
            continue
        if c['x0'] < 0.03 * page.rect.width - 0.02 * h or c['x1'] > 0.98 * page.rect.width + 0.02 * h:
            continue
        if c['h'] < 0.05 * h or c['h'] > 0.85 * h:
            continue
        if c['w'] < 0.015 * h or c['w'] > 0.85 * h:
            continue
        if c['w'] > 2.8 * c['h'] or c['h'] > 4.0 * c['w']:
            continue
        cg.append(c)
    if not cg:
        return notes, []
    # 排除音符行自身（y 与 note row 重叠的）
    row_top = min(n['top'] for n in notes)
    cg = [c for c in cg if c['y1'] < row_top + 0.02 * h]
    # 垂直聚类成带
    order = sorted(cg, key=lambda z: (z['y0'] + z['y1']) / 2)
    clusters = []
    for c in order:
        cy = (c['y0'] + c['y1']) / 2.0
        if clusters and abs(cy - clusters[-1]['cy']) <= 0.30 * h:
            cl = clusters[-1]
            cl['items'].append(c)
            n = len(cl['items'])
            cl['cy'] = (cl['cy'] * (n - 1) + cy) / n
        else:
            clusters.append({'cy': cy, 'items': [c]})
    best = None
    for cl in clusters:
        band = cl['items']
        if len(band) < 2:
            continue
        bx0 = min(c['x0'] for c in band)
        bx1 = max(c['x1'] for c in band)
        if bx1 - bx0 < 0.10 * page.rect.width:
            continue
        # 渲染裁剪块并用统一模板分类
        ptop = min(c['y0'] for c in band) - 2
        pbot = max(c['y1'] for c in band) + 2
        band_im, ox, oy = render_band(page, max(0, bx0 - 4), ptop, min(page.rect.width, bx1 + 4), pbot)
        glyphs = []
        for c in sorted(band, key=lambda z: z['x0']):
            im = crop_glyph(band_im, c, ox, oy)
            if im is None or im.width < 2 or im.height < 2:
                continue
            cc = dict(c)
            cc['im'] = im
            glyphs.append(cc)
        if len(glyphs) < 2:
            continue
        tokens = _decode_group(glyphs, chord_ts, h)
        valid = [t for t in tokens if t['valid']]
        if not valid:
            continue
        total_g = sum(t['n'] for t in tokens)
        valid_g = sum(t['n'] for t in valid)
        ratio = valid_g / max(1, total_g)
        score = sum(t['conf'] for t in valid) + 0.45 * ratio + 0.15 * len(valid) - 0.5 * (len(tokens) - len(valid))
        dist = (row_y0 - cl['cy']) / h
        if dist > 1.5:
            score -= 0.4 * (dist - 1.5)
        if best is None or score > best[0]:
            best = (score, tokens)
    if best is None or best[0] < 0.9:
        return notes, []
    tokens = best[1]
    chords = anchor_token_items(tokens, notes, h)
    return notes, chords


def _decode_group(glyphs, chord_ts, unit_h):
    """对一组字形做束搜索 + 语法校验（含括号内备选跳过、前缀收尾）。"""
    # 过滤括号类字形后按间隙分组（复用扫描的括号逻辑，但阈值按系统高度 unit_h 缩放）
    groups = []
    cur = []

    def flush():
        if cur:
            groups.append({'items': list(cur), 'x0': min(z['x0'] for z in cur), 'x1': max(z['x1'] for z in cur)})
            cur.clear()

    in_paren = False
    # 按字形中心 x 排序：升/降号等上标字形位于前后字母之间且左侧可能被后一字母包围，
    # 用 x0 排序会把 "#" 排到 "m" 之后导致 F#m 读成 Fm。
    for c in sorted(glyphs, key=lambda z: (z['x0'] + z['x1']) / 2.0):
        hh = c['h']
        if hh > 0 and c['w'] <= 0.32 * hh and 0.08 * unit_h <= hh <= 0.35 * unit_h:
            # 细弧线：按顶部/中部位置判断方向
            im = c.get('im')
            d = None
            if im is not None:
                m = np.asarray(im) < 128
                hs = m.shape[0]
                if hs >= 6:
                    def cx(r0, r1):
                        sub = m[int(r0 * hs):max(int(r1 * hs), int(r0 * hs) + 1)]
                        xs = np.where(sub.any(axis=0))[0]
                        return float(xs.mean()) if len(xs) else None
                    top, mid, bot = cx(0, 0.2), cx(0.4, 0.6), cx(0.8, 1.0)
                    if None not in (top, mid, bot):
                        d = '(' if mid < (top + bot) / 2.0 - 0.3 else ')'
            if d == '(':
                flush()
                in_paren = True
                continue
            if d == ')':
                flush()
                in_paren = False
                continue
            flush()
            continue
        if in_paren:
            continue
        if cur and c['x0'] - cur[-1]['x1'] > 0.13 * unit_h:
            flush()
        cur.append(c)
    flush()
    tokens = []
    for g in groups:
        res = _beam_decode_images(g['items'], chord_ts)
        tokens.append({'x0': g['x0'], 'x1': g['x1'], 'n': len(g['items']),
                       'h': float(np.median([z['h'] for z in g['items']])), **res})
    # 后缀并回前一个合法 token（如 A + m → Am；避免空白/分组阈值把 m/7/# 分开）
    merged = []
    for t in tokens:
        if (merged and not t['valid'] and S._SUFFIX_RE.match(t['text'])
                and merged[-1]['valid'] and t['x0'] - merged[-1]['x1'] <= 0.25 * unit_h):
            comb = merged[-1]['text'] + t['text']
            items = G.parse_token(comb)
            if items:
                merged[-1].update({'text': comb, 'items': items, 'valid': True,
                                   'x1': max(merged[-1]['x1'], t['x1']),
                                   'conf': (merged[-1]['conf'] + t['conf']) / 2.0,
                                   'n': merged[-1]['n'] + t['n']})
                continue
        merged.append(t)
    return merged


def _beam_decode_images(glyphs, chord_ts):
    beam = [('', 0.0, [])]
    for c in glyphs:
        im = c.get('im')
        if im is None:
            im = comp_crop(c)
        cands = chord_ts.classify(im, topk=4)
        if not cands:
            cands = [('?', 1.0, 0.0)]
        new = []
        for text, sc, chosen in beam:
            for lab, d, conf in cands:
                new.append((text + lab, sc + conf, chosen + [conf]))
        new.sort(key=lambda x: -x[1])
        seen = set()
        beam = []
        for item in new:
            if item[0] in seen:
                continue
            seen.add(item[0])
            beam.append(item)
            if len(beam) >= 36:
                break
    best = None
    seen = set()
    for text, sc, chosen in beam:
        for k in range(1, len(text) + 1):
            pref = text[:k]
            if pref in seen:
                continue
            seen.add(pref)
            items = G.parse_token(pref)
            if items:
                total = sum(chosen[:k]) + 0.35 * len(items)
                if best is None or total > best[0]:
                    best = (total, pref, items, chosen[:k])
    if best:
        return {'valid': True, 'text': best[1], 'items': best[2], 'conf': float(np.mean(best[3]))}
    text, sc, chosen = beam[0]
    return {'valid': False, 'text': text, 'items': [], 'conf': float(np.mean(chosen)) if chosen else 0.0}


def anchor_token_items(tokens, notes, unit_h):
    if not notes:
        return []
    xs = [n['cx'] for n in notes]
    diffs = sorted(b - a for a, b in zip(xs, xs[1:]) if 0 < b - a < 3.0 * unit_h)
    spacing = diffs[len(diffs) // 2] if diffs else 1.2 * unit_h
    out = []
    for t in tokens:
        if not t['valid']:
            continue
        span = max(1.0, t['x1'] - t['x0'])
        for it in t['items']:
            x = t['x0'] + it.get('pos', 0.5) * span
            best_i, bd = None, 1e18
            for i, ncx in enumerate(xs):
                d = abs(x - ncx)
                if d < bd:
                    bd, best_i = d, i
            if best_i is None:
                continue
            tol = max(spacing * 1.05, unit_h * 0.05)
            if bd > tol:
                if x > xs[-1] and x - xs[-1] <= 2.2 * spacing:
                    best_i = len(xs) - 1
                elif x < xs[0] and xs[0] - x <= 2.2 * spacing:
                    best_i = 0
                else:
                    continue
            ev = {'c': it.get('disp') or it['c'], 'i': best_i, 'x': round(float(x), 1),
                  'conf': round(float(t['conf']), 3), 'raw': it.get('raw') or t['text']}
            if it.get('alt') and not it.get('disp'):
                ev['alt'] = it['alt']
            out.append(ev)
    return out


def extract_page(pdf_path, page_no=0):
    digit_ts, chord_ts = S.chord_templates(compressed=True)
    doc = pymupdf.open(str(pdf_path))
    page = doc[page_no]
    subs = get_subpaths(page)
    comps = merge_glyphs(subs)
    systems = find_systems(page, find_bars(subs))
    if not systems:
        systems = find_systems_from_rows(page, comps, digit_ts)
    out_systems = []
    warnings = []
    for sys in systems:
        notes, chords = extract_system(page, comps, sys, digit_ts, chord_ts)
        if not notes:
            continue
        out_systems.append({
            'y': round(float(sys['y0']), 1),
            'notes': [{'n': n['n'], **({'o': n['o']} if n.get('o') else {}),
                       'cx': round(float(n['cx']), 2), 'conf': round(float(n.get('conf', 0.8)), 3)}
                      for n in notes],
            'chords': chords,
        })
    notes_total = sum(len(s['notes']) for s in out_systems)
    chords_total = sum(len(s['chords']) for s in out_systems)
    if notes_total == 0:
        status = 'failed'
        warnings.append('no_systems_or_notes')
    elif chords_total == 0:
        status = 'no_chord'
    else:
        status = 'ok'
    return {
        'v': 2, 'source': 'vector', 'pageType': 'vector',
        'status': status, 'systems': out_systems, 'warnings': warnings[:20],
        'coord': 'pt',
    }
