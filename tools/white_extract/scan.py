# -*- coding: utf-8 -*-
"""扫描白版页提取：规范化渲染 + 自适应版面 + 和弦带 + 字形模板/语法解码。"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT / '.temp' / 'pylibs') not in sys.path:
    sys.path.insert(0, str(ROOT / '.temp' / 'pylibs'))
if str(ROOT / 'tools') not in sys.path:
    sys.path.insert(0, str(ROOT / 'tools'))

import numpy as np
from PIL import Image

from white_extract import chord_grammar as G
from white_extract.common import (
    TARGET_W, classify, classify_candidates, comp_crop, components, load_font_templates,
    merge_templates, render_gray, render_rgb, TemplateSet,
)

DIGIT_FONTS = ['times.ttf', 'timesbd.ttf', 'LiberationSerif-Regular.ttf', 'arial.ttf', 'arialbd.ttf',
               'calibri.ttf', 'constan.ttf', 'segoeui.ttf', 'simsun.ttc', 'simhei.ttf', 'Deng.ttf',
               'Dengb.ttf', 'msyh.ttc', 'cambria.ttc', 'georgia.ttf']
CHORD_FONTS = ['times.ttf', 'timesbd.ttf', 'timesi.ttf', 'constan.ttf', 'constanb.ttf', 'calibri.ttf',
               'calibrib.ttf', 'arial.ttf', 'arialbd.ttf', 'segoeui.ttf', 'cambria.ttc', 'georgia.ttf',
               'simsun.ttc', 'Deng.ttf', 'msyh.ttc']

_CHORD_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789#/+-'
# 矢量白版和弦字形横向被压窄（宽高比约 0.55），需带横向压缩尺度的模板
CHORD_SCALES_COMPRESSED = (1.0, 0.8, 0.65, 0.52, 0.42)
_DIGIT_TS = None
_CHORD_TS = None
_CHORD_TS_C = None


def templates():
    global _DIGIT_TS, _CHORD_TS
    if _DIGIT_TS is None:
        dpairs = [(c, c) for c in '01234567']
        _DIGIT_TS = TemplateSet(merge_templates(load_font_templates(dpairs, DIGIT_FONTS)), ar_w=0.05)
        cpairs = [(c, c) for c in _CHORD_CHARS] + [('\u266d', 'b'), ('\u266f', '#')]
        _CHORD_TS = TemplateSet(merge_templates(load_font_templates(cpairs, CHORD_FONTS)), ar_w=0.06)
    return _DIGIT_TS, _CHORD_TS


def chord_templates(compressed=False):
    """compressed=True 时返回含横向压缩尺度的和弦模板（矢量页窄字形）。"""
    global _CHORD_TS_C
    if compressed:
        dts, _ = templates()
        if _CHORD_TS_C is None:
            cpairs = [(c, c) for c in _CHORD_CHARS] + [('\u266d', 'b'), ('\u266f', '#')]
            _CHORD_TS_C = TemplateSet(
                merge_templates(load_font_templates(cpairs, CHORD_FONTS, scales=CHORD_SCALES_COMPRESSED)),
                ar_w=0.12)
        return dts, _CHORD_TS_C
    return templates()


# ---------------- 图像预处理 ----------------

def otsu_threshold(gray):
    hist, _ = np.histogram(gray, bins=256, range=(0, 256))
    hist = hist.astype(np.float64)
    total = hist.sum()
    if total <= 0:
        return 128
    p = hist / total
    om = np.cumsum(p * np.arange(256))
    w0 = np.cumsum(p)
    mt = om[-1]
    denom = w0 * (1 - w0)
    var = np.where(denom > 1e-9, (mt * w0 - om) ** 2 / np.maximum(denom, 1e-9), 0.0)
    return int(np.argmax(var))


def binarize(gray, rgb=None):
    """灰度阈值 + 彩色墨迹（彩色和弦/标题）：R/G/B 任一通道明显欠曝且带饱和度。"""
    thr = otsu_threshold(gray)
    thr = min(max(thr, 70), 205)
    ink = gray < thr
    if rgb is not None:
        mn = rgb.min(axis=2)
        mx = rgb.max(axis=2)
        sat = mx.astype(np.int16) - mn.astype(np.int16)
        colored = (sat > 42) & (mn < 200)
        ink = ink | colored
    return ink


def horizontal_blocks(ink, gap_px):
    nz = ink.any(axis=1)
    blocks = []
    s = last = None
    for y, v in enumerate(nz):
        if v:
            if s is None:
                s = y
            last = y
        elif s is not None and y - last > gap_px:
            blocks.append((s, last + 1))
            s = None
    if s is not None:
        blocks.append((s, last + 1))
    return blocks


def split_wide_comp(c):
    """按列投影谷把粘连的宽字符（如 Em 连写）切开。"""
    m = c['mask']
    h, w = m.shape
    if w <= 1.7 * h:
        return [c]
    col = m.sum(axis=0)
    th = max(1, int(0.08 * h))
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
        ys = np.where(sub.any(axis=1))[0]
        if len(xs) == 0 or len(ys) == 0:
            continue
        sub = sub[ys[0]:ys[-1] + 1, xs[0]:xs[-1] + 1]
        parts.append({'x0': c['x0'] + a + int(xs[0]), 'y0': c['y0'] + int(ys[0]),
                      'x1': c['x0'] + a + int(xs[-1]), 'y1': c['y0'] + int(ys[-1]),
                      'w': sub.shape[1], 'h': sub.shape[0], 'area': int(sub.sum()), 'mask': sub})
    return parts if len(parts) > 1 else [c]


# ---------------- 行检测 ----------------

def line_clusters(comps):
    """按 y 中心 + 高度相似聚成候选行。"""
    lines = []
    for c in sorted(comps, key=lambda z: ((z['y0'] + z['y1']) / 2.0, z['x0'])):
        cy = (c['y0'] + c['y1']) / 2.0
        placed = False
        for L in lines:
            tol = max(3.0, 0.38 * max(L['hm'], c['h']))
            if abs(cy - L['cy']) <= tol and 0.55 * L['hm'] <= c['h'] <= 1.85 * L['hm']:
                L['items'].append(c)
                n = len(L['items'])
                L['cy'] = (L['cy'] * (n - 1) + cy) / n
                L['hm'] = float(np.median([z['h'] for z in L['items']]))
                placed = True
                break
        if not placed:
            lines.append({'cy': cy, 'hm': float(c['h']), 'items': [c]})
    for L in lines:
        L['items'].sort(key=lambda z: z['x0'])
        L['x0'] = min(c['x0'] for c in L['items'])
        L['x1'] = max(c['x1'] for c in L['items'])
        L['y0'] = float(np.median([c['y0'] for c in L['items']]))
        L['y1'] = float(np.median([c['y1'] for c in L['items']]))
        L['h'] = float(np.median([c['h'] for c in L['items']]))
    lines.sort(key=lambda L: L['cy'])
    return lines


def _digit_candidates(comps, page_h, page_w):
    min_h = max(5.0, page_h * 0.0045)
    max_h = page_h * 0.10
    out = []
    for c in comps:
        h, w = c['h'], c['w']
        if h < min_h or h > max_h or w < 3 or w > page_w * 0.12:
            continue
        ar = w / max(1.0, float(h))
        if ar < 0.10 or ar > 2.1:
            continue
        fill = c['area'] / max(1.0, float(w * h))
        if fill < 0.08 or fill > 0.93:
            continue
        out.append(c)
    return out


def _row_features(L, digit_ts):
    """行级特征：字号一致性、间距规则性、字形到数字模板的距离。"""
    items = L['items']
    hs = np.array([c['h'] for c in items], dtype=float)
    hcv = float(hs.std() / max(1e-6, float(hs.mean())))
    ws_ = np.array([c['w'] for c in items], dtype=float)
    wcv = float(ws_.std() / max(1e-6, float(ws_.mean())))
    cxs = np.array([(c['x0'] + c['x1']) / 2.0 for c in items], dtype=float)
    gaps = np.diff(cxs)
    med_h = max(1.0, float(np.median(hs)))
    med_gap = float(np.median(gaps)) if len(gaps) else 0.0
    gaph = med_gap / med_h
    reg = float(np.mean((gaps >= 0.55 * med_gap) & (gaps <= 1.9 * med_gap))) if len(gaps) and med_gap > 0 else 0.0
    sample = items[:12] if len(items) <= 12 else [items[int(i * (len(items) - 1) / 11)] for i in range(12)]
    res = []
    for c in sample:
        r = digit_ts.classify(comp_crop(c), topk=1)
        res.append(r[0] if r else ('?', 1.0, 0.0))
    ds = [d for _, d, _ in res]
    good = sum(1 for lab, d, _conf in res if lab in '01234567' and d < 0.215)
    return {'avg': float(np.mean(ds)), 'med': float(np.median(ds)), 'good': good,
            'n': len(sample), 'hcv': hcv, 'reg': reg, 'gaph': gaph,
            'maxd': float(np.max(ds)), 'strong': float(np.mean([d < 0.11 for d in ds])),
            'f16': float(np.mean([d < 0.16 for d in ds])), 'wcv': wcv}


def find_digit_rows(comps, page_h, page_w, digit_ts):
    cand = _digit_candidates(comps, page_h, page_w)
    lines = line_clusters(cand)
    loose, rows = [], []
    for L in lines:
        items = L['items']
        if len(items) < 4:
            continue
        if L['x1'] - L['x0'] < 0.10 * page_w:
            continue
        ws = np.array([c['w'] for c in items], dtype=float)
        if float(ws.std() / max(ws.mean(), 1e-6)) > 0.55:
            continue
        f = _row_features(L, digit_ts)
        base_ok = f['good'] >= max(3, int(0.72 * f['n'] + 0.999))
        if base_ok:
            loose.append((L, f))
        # 真音符行的判定（扫描页字体/清晰度差异大，用三条并列分支）：
        #   - 间距：行内中位间距 1.4~2.5 字高（和弦 token 行拼得紧 0.6~0.85，稀疏行 >6）；
        #   - 字形：① 模板匹配干净（avg<0.125）；或 ② 中位距离好但个别字形离群
        #     （med<0.105、avg<0.20，①② 要求 ≥72% 的字形是数字）；或 ③ 字体偏细、
        #     整体匹配弱但字高/字宽都很一致、且多数字形在 0.16 以内
        #     （hcv<=0.08、wcv<=0.35、avg<0.20、f16>=0.40）——
        #     和弦行是大小写字母+括号混排，字高字宽都杂乱（hcv 0.11+、wcv 0.44+）；
        #     歌词行虽字高一致，但几乎没有贴近数字模板的字形（f16 约 0.2）。
        #     三条都过不了则判为非音符行。
        if not (f['reg'] >= 0.30 and 1.05 <= f['gaph'] <= 6.0):
            continue
        if not ((base_ok and (f['avg'] < 0.125 or (f['med'] < 0.105 and f['avg'] < 0.20)))
                or (f['hcv'] <= 0.08 and f['wcv'] <= 0.35 and f['avg'] < 0.20
                    and f['f16'] >= 0.40)):
            continue
        rows.append((L, f))
    if not rows:
        # 整页扫描质量差时退回宽松条件，避免整页丢行
        rows = [rf for rf in loose if rf[1]['avg'] < 0.20]
    rows.sort(key=lambda z: z[0]['cy'])
    # 同一物理行簇内的误检（和弦行/歌词行）已由上述条件剔除；仍有重叠时保留字形最清晰的一行
    if rows:
        med_h = float(np.median([L['h'] for L, _ in rows]))
        kept = []
        for L, f in sorted(rows, key=lambda z: z[1]['avg']):
            if any(abs(L['cy'] - K['cy']) < 1.9 * max(med_h, L['h'], K['h']) for K, _f in kept):
                continue
            kept.append((L, f))
        rows = sorted(kept, key=lambda z: z[0]['cy'])
    return [L for L, _f in rows]


def extract_row_notes(L, comps, digit_ts):
    hm = L['h']
    items = []
    for c in comps:
        cy = (c['y0'] + c['y1']) / 2.0
        if abs(cy - L['cy']) > 0.42 * hm:
            continue
        if c['h'] < 0.55 * hm or c['h'] > 1.75 * hm:
            continue
        if c['w'] < 0.15 * hm or c['w'] > 1.7 * hm:
            continue
        items.append(c)
    items.sort(key=lambda z: z['x0'])
    notes = []
    for c in items:
        r = digit_ts.classify(comp_crop(c), topk=2)
        if not r:
            continue
        lab, d, conf = r[0]
        if lab not in '01234567' or d > 0.27:
            continue
        cx = (c['x0'] + c['x1']) / 2.0
        if notes and cx - notes[-1]['cx'] < 0.35 * hm and abs(notes[-1]['n'] - int(lab)) == 0:
            continue
        notes.append({'n': int(lab), 'cx': cx, 'top': c['y0'], 'bot': c['y1'],
                      'h': c['h'], 'conf': conf, 'd': d})
    if not notes:
        return []
    dh = float(np.median([n['h'] for n in notes]))
    # 八度点（上下小点）
    dots = [c for c in comps
            if 0.03 * dh <= c['h'] <= 0.36 * dh and 0.03 * dh <= c['w'] <= 0.36 * dh
            and abs(c['w'] - c['h']) <= max(2.0, 0.3 * c['h'])]
    for n in notes:
        hi = lo = 0
        for c in dots:
            dcx = (c['x0'] + c['x1']) / 2.0
            if abs(dcx - n['cx']) > 0.30 * dh:
                continue
            if n['top'] - 0.85 * dh <= c['y0'] and c['y1'] < n['top'] - 0.03 * dh:
                hi += 1
            elif c['y0'] > n['bot'] + 0.03 * dh and c['y1'] <= n['bot'] + 0.85 * dh:
                lo += 1
        n['o'] = min(hi, 2) - min(lo, 2)
    return notes


# ---------------- 和弦带 ----------------

def _token_beam_decode(glyphs, chord_ts, beam_w=36):
    """token 内字形候选做束搜索，取语法合法且置信度最高的文本。"""
    beam = [('', 0.0, [])]
    for c in glyphs:
        cands = chord_ts.classify(comp_crop(c), topk=4)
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
            if len(beam) >= beam_w:
                break
    best = None
    seen = set()
    for text, sc, chosen in beam:
        # 允许在任意前缀处收尾：Dm(Bm) 这类双记谱在括号处截断，取主和弦 Dm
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
    # 无效：返回最高分的原始文本
    text, sc, chosen = beam[0]
    return {'valid': False, 'text': text, 'items': [], 'conf': float(np.mean(chosen)) if chosen else 0.0}


def _is_bracket(c, dh):
    if c['h'] <= 0 or c['w'] > 0.45 * c['h']:
        return False
    if not (0.55 * dh <= c['h'] <= 1.55 * dh):
        return False
    return True


def _bracket_dir(c):
    """薄弧线字形判方向：中段凸左 = '('，凸右 = ')'。"""
    m = c['mask']
    hs = m.shape[0]
    if hs < 6:
        return None

    def cx(r0, r1):
        sub = m[int(r0 * hs):max(int(r1 * hs), int(r0 * hs) + 1)]
        xs = np.where(sub.any(axis=0))[0]
        return float(xs.mean()) if len(xs) else None

    top, mid, bot = cx(0, 0.2), cx(0.4, 0.6), cx(0.8, 1.0)
    if None in (top, mid, bot):
        return None
    return '(' if mid < (top + bot) / 2.0 - 0.3 else ')'


_SUFFIX_RE = re.compile(r'^(?:m|M|\d{1,2}|#|b|sus\d?|add\d+|\+|-)$')


def _build_tokens(band, chord_ts, dh):
    glyphs = sorted(band, key=lambda z: z['x0'])
    hmed = float(np.median([c['h'] for c in glyphs]))
    gap_thr = 0.42 * max(hmed, 0.6 * dh)
    groups = []
    cur = []
    in_paren = False

    def flush():
        if cur:
            groups.append({'items': list(cur), 'x0': min(z['x0'] for z in cur),
                           'x1': max(z['x1'] for z in cur)})
            cur.clear()

    for c in glyphs:
        if _is_bracket(c, dh):
            d = _bracket_dir(c)
            flush()
            # '(' 进入括号内（双记谱的备选，跳过）；')' 结束（或被并进字形的括号尾）
            in_paren = (d == '(')
            continue
        if in_paren:
            continue
        if cur and c['x0'] - cur[-1]['x1'] > gap_thr:
            flush()
        cur.append(c)
    flush()
    tokens = []
    for g in groups:
        res = _token_beam_decode(g['items'], chord_ts)
        tokens.append({'x0': g['x0'], 'x1': g['x1'], 'n': len(g['items']),
                       'h': float(np.median([z['h'] for z in g['items']])), **res})
    # 后处理：把孤立的后缀字形（如被空白隔开的 7 / # / m）并到前一个合法 token
    merged = []
    for t in tokens:
        if (merged and not t['valid'] and _SUFFIX_RE.match(t['text'])
                and merged[-1]['valid'] and t['x0'] - merged[-1]['x1'] <= 0.9 * max(hmed, 0.6 * dh)):
            comb = merged[-1]['text'] + t['text']
            items = G.parse_token(comb)
            if items:
                merged[-1].update({'text': comb, 'items': items, 'valid': True,
                                   'x1': max(merged[-1]['x1'], t['x1']),
                                   'conf': (merged[-1]['conf'] + t['conf']) / 2.0, 'n': merged[-1]['n'] + t['n']})
                continue
        merged.append(t)
    return merged


def find_chord_band(comps, L, dh, chord_ts, page_w):
    """在音符行上方自适应搜索和弦带，返回 (tokens, band_center_y, score)。"""
    zone_top = L['y0'] - 4.6 * dh
    zone_bot = L['y0'] - 0.02 * dh
    cands = []
    for c in comps:
        if c['y1'] < zone_top or c['y0'] > zone_bot:
            continue
        h, w = c['h'], c['w']
        if h < 0.28 * dh or h > 2.6 * dh:
            continue
        if w < 0.10 * dh or w > 2.9 * dh:
            continue
        if c['area'] < 4 or w > 3.3 * h or h > 4.5 * w:
            continue
        if w > 1.7 * h:
            for sc in split_wide_comp(c):
                if sc['h'] >= 0.28 * dh and sc['w'] >= 0.10 * dh:
                    cands.append(sc)
        else:
            cands.append(c)
    if not cands:
        return None
    order = sorted(cands, key=lambda z: (z['y0'] + z['y1']) / 2.0)
    clusters = []
    tol = 0.42 * dh
    for c in order:
        cy = (c['y0'] + c['y1']) / 2.0
        if clusters and abs(cy - clusters[-1]['cy']) <= tol:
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
        x0 = min(c['x0'] for c in band)
        x1 = max(c['x1'] for c in band)
        if x1 - x0 < 0.12 * page_w:
            continue
        tokens = _build_tokens(band, chord_ts, dh)
        valid = [t for t in tokens if t['valid']]
        if not valid:
            continue
        total_g = sum(t['n'] for t in tokens)
        valid_g = sum(t['n'] for t in valid)
        avg_conf = float(np.mean([t['conf'] for t in valid]))
        ratio = valid_g / max(1, total_g)
        # 置信度加权：远带/歌词带混入的噪声字母置信度低，不能仅靠“合法 token 数量”取胜
        score = sum(t['conf'] for t in valid) + 0.45 * ratio + 0.15 * len(valid) - 0.5 * (len(tokens) - len(valid))
        dist_dh = (L['y0'] - cl['cy']) / dh
        if dist_dh > 2.8:
            score -= 0.7 * (dist_dh - 2.8)
        if best is None or score > best[2]:
            best = (tokens, cl['cy'], score)
    if best is None or best[2] < 0.9:
        return None
    return best


def anchor_chords(tokens, notes, dh):
    """和弦 token → 音符索引（就近 + 行首/行尾吸附）；返回 chords 列表。"""
    if not notes:
        return []
    xs = [n['cx'] for n in notes]
    diffs = sorted(b - a for a, b in zip(xs, xs[1:]) if 0 < b - a < 3.0 * dh)
    spacing = diffs[len(diffs) // 2] if diffs else 1.2 * dh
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
            tol = max(spacing * 1.05, dh * 1.05)
            if bd > tol:
                # 越过行尾/行首时吸附；其余丢弃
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


# ---------------- 单页提取 ----------------

def extract_row_metrics(comps, notes, L, dh):
    """从音符行组件估计时值（减时线/附点/增时线）与小节线，供 P2 白版整谱使用。"""
    if not notes:
        return [], []
    # 减时线：音符下方短横（可横跨多个音符，每个覆盖到的音符都记一层）
    unders = []
    dashes = []
    bars = []
    for c in comps:
        h, w = c['h'], c['w']
        cy = (c['y0'] + c['y1']) / 2.0
        if h <= 0.26 * dh and w >= 0.40 * dh:
            if L['cy'] + 0.05 * dh < c['y0'] < L['cy'] + 1.45 * dh:
                unders.append(c)
            elif abs(cy - L['cy']) <= 0.38 * dh:
                dashes.append(c)
        elif 1.15 * dh <= h <= 3.4 * dh and w <= 0.32 * dh and abs(cy - L['cy']) <= 0.9 * dh:
            bars.append(c)
    # 减时线分层（同一水平线算一层）
    under_levels = []
    for c in sorted(unders, key=lambda z: (z['y0'] + z['y1']) / 2.0):
        cy = (c['y0'] + c['y1']) / 2.0
        placed = False
        for lev in under_levels:
            if abs(cy - lev['cy']) <= 0.12 * dh:
                lev['items'].append(c)
                lev['cy'] = float(np.mean([(z['y0'] + z['y1']) / 2.0 for z in lev['items']]))
                placed = True
                break
        if not placed:
            under_levels.append({'cy': cy, 'items': [c]})
    # 附点候选
    dots = [c for c in comps
            if 0.04 * dh <= c['h'] <= 0.30 * dh and 0.04 * dh <= c['w'] <= 0.30 * dh
            and abs(c['w'] - c['h']) <= max(2.0, 0.3 * c['h'])]
    for i, n in enumerate(notes):
        cx = n['cx']
        u = 0
        for lev in under_levels:
            if any(c['x0'] - 0.25 * dh <= cx <= c['x1'] + 0.25 * dh for c in lev['items']):
                u += 1
        # 附点：位于音符右侧、靠近下沿的小点
        dot = 0
        for c in dots:
            dcx = (c['x0'] + c['x1']) / 2.0
            if cx + 0.35 * dh <= dcx <= cx + 0.95 * dh and n['bot'] - 0.45 * dh <= c['y0'] <= n['bot'] + 0.15 * dh:
                dot = 1
                break
        # 增时线：本音符与下一音符之间的横线
        nxt = notes[i + 1]['cx'] if i + 1 < len(notes) else cx + 2.6 * dh
        hold = 0
        for c in dashes:
            dcx = (c['x0'] + c['x1']) / 2.0
            if cx + 0.35 * dh <= dcx < nxt - 0.15 * dh:
                hold += 1
        base = 1.0 / (2 ** min(u, 3))
        d = base * (1.5 if dot else 1.0) + hold
        n['u'] = u
        n['dot'] = dot
        n['hold'] = hold
        n['d'] = round(float(d), 4)
    # 小节线 → {at, t}
    out_bars = []
    seen_at = set()
    for c in sorted(bars, key=lambda z: z['x0']):
        bx = (c['x0'] + c['x1']) / 2.0
        at = sum(1 for n in notes if n['cx'] < bx)
        if 0 < at <= len(notes) and at not in seen_at:
            seen_at.add(at)
            out_bars.append({'at': at, 't': 'bar'})
    return out_bars, notes


def extract_page(pdf_path, target_w=TARGET_W, page_no=0):
    digit_ts, chord_ts = templates()
    rgb, scale = render_rgb(pdf_path, target_w=target_w, page_no=page_no)
    gray = (rgb[:, :, 0].astype(np.float32) * 0.299 + rgb[:, :, 1].astype(np.float32) * 0.587
            + rgb[:, :, 2].astype(np.float32) * 0.114).astype(np.uint8)
    page_h, page_w = gray.shape
    ink = binarize(gray, rgb)
    blocks = horizontal_blocks(ink, max(60, int(page_h * 0.032)))
    systems = []
    warnings = []
    for a, b in blocks:
        sub = ink[a:b]
        if sub.size == 0 or b - a < page_h * 0.02:
            continue
        comps = [c for c in components(sub) if c['area'] >= 3]
        rows = find_digit_rows(comps, page_h, page_w, digit_ts)
        for L in rows:
            notes = extract_row_notes(L, comps, digit_ts)
            if not notes:
                continue
            dh = float(np.median([n['h'] for n in notes]))
            bars, notes = extract_row_metrics(comps, notes, L, dh)
            band = find_chord_band(comps, L, dh, chord_ts, page_w)
            chords = []
            y = float(L['y0']) + a
            if band:
                tokens, band_cy, score = band
                chords = anchor_chords(tokens, notes, dh)
                if not chords and any(t['valid'] for t in tokens):
                    warnings.append(f'chord tokens valid but unanchored at y={int(y)}')
            out_notes = []
            for n in notes:
                nn = {'n': n['n'], **({'o': n['o']} if n['o'] else {}),
                      'cx': round(float(n['cx']), 1), 'conf': round(float(n['conf']), 3),
                      'd': n.get('d', 1.0)}
                for k in ('u', 'dot', 'hold'):
                    if n.get(k):
                        nn[k] = n[k]
                out_notes.append(nn)
            sys_obj = {
                'y': round(y, 1),
                'notes': out_notes,
                'chords': chords,
            }
            if bars:
                sys_obj['bars'] = bars
            systems.append(sys_obj)
    notes_total = sum(len(s['notes']) for s in systems)
    chords_total = sum(len(s['chords']) for s in systems)
    if notes_total == 0:
        status = 'failed'
        warnings.append('no_note_rows')
    elif chords_total == 0:
        status = 'no_chord'
    else:
        status = 'ok'
    return {
        'v': 2, 'source': 'scan', 'pageType': 'raster', 'fullScore': True,
        'status': status, 'systems': systems, 'warnings': warnings[:20],
        'raster': {'w': int(page_w), 'h': int(page_h), 'scale': round(float(scale), 4)},
    }


def extract_pdf(pdf_path, target_w=TARGET_W):
    res = extract_page(pdf_path, target_w)
    return res
