# -*- coding: utf-8 -*-
"""文本层白版页：直接读取 PDF 文字层里的和弦 token；音符骨架用渲染后扫描识别近似。

适用于 PDF 带文字层（chord 行为 Times/Calibri/MinionPro/SimSun 等真文本）。
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for p in (ROOT / '.temp' / 'pylibs', ROOT / 'tools'):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

import pymupdf

from white_extract import chord_grammar as G
from white_extract import scan

CJK_RE = re.compile(r'[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]')
_TOKEN_SPLIT = re.compile(r'\s+')


def _clean_token(s):
    s = s.strip()
    # 去掉首尾标点（保留 / # b 与括号内容）
    s = re.sub(r'^[,;:.·•]+', '', s)
    s = re.sub(r'[,;:.·•]+$', '', s)
    return s


def _split_concatenated(raw):
    """把一个无空格连写的和弦串拆成多个合法和弦（如 FmCm → Fm + Cm）。
    返回 [(chord, start_char, end_char)]；无法完全拆分返回 []。"""
    n = len(raw)
    if n < 2:
        return []
    # dp[i] = [(chord, start, end)] 覆盖 raw[:i] 的拆分方案
    dp = {0: []}
    for i in range(n):
        if i not in dp:
            continue
        for j in range(i + 1, min(n, i + 7) + 1):
            seg = raw[i:j]
            c = G.normalize(seg)
            if c and j not in dp:
                dp[j] = dp[i] + [(c, i, j)]
    return dp.get(n, []) if n in dp and len(dp.get(n, [])) >= 2 else []


def extract_text_chords(page):
    """返回 [{y, x0, x1, raw, items, conf}]（坐标 PDF pt）。"""
    d = page.get_text('rawdict')
    raw_lines = []
    for b in d['blocks']:
        for l in b.get('lines', []):
            chars = []
            for sp in l['spans']:
                for ch in sp['chars']:
                    c = ch['c']
                    if not c:
                        continue
                    bb = ch['bbox']
                    chars.append({'c': c, 'font': sp['font'], 'x0': bb[0], 'x1': bb[2],
                                  'y0': bb[1], 'y1': bb[3]})
            if not chars:
                continue
            chars.sort(key=lambda z: z['x0'])
            ys = sorted((c['y0'] + c['y1']) / 2.0 for c in chars if not c['c'].isspace())
            yc = ys[len(ys) // 2] if ys else (chars[0]['y0'] + chars[0]['y1']) / 2.0
            raw_lines.append((yc, chars))
    # 合并同一水平行的碎片：PDF 把和弦里的小号 m / 括号 / 上标 # 拆成独立文字行
    #（如 F# 与 m(Em) 分属两行，视觉上连成 F#m(Em)），按 y 中心把碎片并回同一行
    raw_lines.sort(key=lambda z: z[0])
    rows = []
    for yc, chars in raw_lines:
        if rows and abs(yc - rows[-1][0]) <= 8.0:
            rows[-1][1].extend(chars)
            rows[-1][1].sort(key=lambda z: z['x0'])
        else:
            rows.append([yc, list(chars)])
    lines = [chars for _, chars in rows]
    # 按行内空格/大间隙切成 token
    tokens = []
    for chars in lines:
        txt = ''.join(c['c'] for c in chars)
        if CJK_RE.search(txt):
            continue
        # 页头调号行「Bb (G) 4/4」：括号/key 与拍号同行，不是和弦行
        if re.search(r'(?:^|\s)\d+\s*/\s*\d+(?:\s|$)', txt):
            continue
        runs = []
        cur = []
        last_x1 = None
        widths = [c['x1'] - c['x0'] for c in chars if c['c'].strip()] or [8.0]
        medw = sorted(widths)[len(widths) // 2]
        for c in chars:
            if c['c'].isspace():
                if cur:
                    runs.append(cur)
                    cur = []
                last_x1 = None
                continue
            if cur and last_x1 is not None and c['x0'] - last_x1 > max(0.9 * medw, 5.0):
                runs.append(cur)
                cur = []
            cur.append(c)
            last_x1 = c['x1']
        if cur:
            runs.append(cur)
        if not runs:
            continue
        parsed = []
        valid_chars = 0
        for run in runs:
            raw = _clean_token(''.join(c['c'] for c in run))
            if not raw:
                continue
            items = G.parse_token(raw)
            if items:
                parsed.append((run, raw, items))
                valid_chars += len(raw)
                continue
            # 无空格连写（PDF 字距太紧）：FmCm → Fm + Cm，按字符位置拆开
            parts = _split_concatenated(raw)
            if parts:
                items = []
                total = len(raw)
                for chord, a, b in parts:
                    items.append({'c': chord, 'raw': raw[a:b],
                                  'pos': round((a + (b - a) / 2.0) / total, 4)})
                parsed.append((run, raw, items))
                valid_chars += total
        if not parsed:
            continue
        # 和弦行判定：合法 token 覆盖了该行至少 60% 的非空白字符
        total_chars = sum(1 for c in chars if not c['c'].isspace())
        if valid_chars < total_chars * 0.6:
            continue
        for run, raw, items in parsed:
            x0 = min(c['x0'] for c in run)
            x1 = max(c['x1'] for c in run)
            y0 = min(c['y0'] for c in run)
            y1 = max(c['y1'] for c in run)
            tokens.append({'y': (y0 + y1) / 2.0, 'y0': y0, 'y1': y1,
                           'x0': x0, 'x1': x1, 'raw': raw, 'items': items, 'conf': 1.0})
    return tokens


def anchor_tokens(tokens, notes, unit_h):
    if not notes:
        return []
    xs = [n['cx'] for n in notes]
    diffs = sorted(b - a for a, b in zip(xs, xs[1:]) if 0 < b - a < 3.0 * unit_h)
    spacing = diffs[len(diffs) // 2] if diffs else 1.2 * unit_h
    out = []
    for t in tokens:
        span = max(1.0, t['x1'] - t['x0'])
        for it in t['items']:
            x = t['x0'] + it.get('pos', 0.5) * span
            best_i, bd = None, 1e18
            for i, ncx in enumerate(xs):
                dd = abs(x - ncx)
                if dd < bd:
                    bd, best_i = dd, i
            if best_i is None:
                continue
            tol = max(spacing * 1.05, unit_h * 1.05)
            if bd > tol:
                if x > xs[-1] and x - xs[-1] <= 2.2 * spacing:
                    best_i = len(xs) - 1
                elif x < xs[0] and xs[0] - x <= 2.2 * spacing:
                    best_i = 0
                else:
                    continue
            ev = {'c': it.get('disp') or it['c'], 'i': best_i, 'x': round(float(x), 1),
                  'conf': 1.0, 'raw': it.get('raw') or t['raw']}
            if it.get('alt') and not it.get('disp'):
                ev['alt'] = it['alt']
            out.append(ev)
    return out


def extract_page(pdf_path, page_no=0):
    """文字层和弦（精确） + 扫描音符骨架（近似）；无文字和弦时回退扫描结果。"""
    # 用扫描路径取音符行骨架（渲染层对文本 PDF 同样清晰）
    base = scan.extract_page(pdf_path, page_no=page_no)
    try:
        page = pymupdf.open(str(pdf_path))[page_no]
        tokens = extract_text_chords(page)
    except Exception as e:
        tokens = []
        base.setdefault('warnings', []).append('text_extract_error:' + type(e).__name__)
    if not tokens:
        base['source'] = 'text'
        base['pageType'] = 'text'
        if base['status'] == 'ok':
            base['warnings'] = base.get('warnings', []) + ['text_chords_missing_fallback_scan']
        return base
    scale = base.get('raster', {}).get('scale') or 1.0
    systems = base.get('systems', [])
    for s in systems:
        for n in s['notes']:
            n['cx'] = round(n['cx'] / scale, 2)
        s['y'] = round(s['y'] / scale, 2)
        s['chords'] = []
    systems.sort(key=lambda s: s['y'])
    # 文字和弦行 y < 音符行 y（上方）。按最近的下方系统分配
    assigned = {i: [] for i in range(len(systems))}
    for t in tokens:
        target = None
        for i, s in enumerate(systems):
            if s['y'] >= t['y'] + 1.0:
                target = i
                break
        if target is None:
            # 允许吸附到最后一个系统（行尾和弦）
            if systems and t['y'] > systems[-1]['y']:
                target = len(systems) - 1
        if target is None:
            continue
        # 距离太远（可能是上一系统残留/标题），丢弃
        dist = systems[target]['y'] - t['y']
        dh = 36.0
        if systems[target]['notes']:
            dh = sorted(n.get('cx', 0) for n in []) or 36.0
        if dist > 90:
            continue
        assigned[target].append(t)
    any_chord = False
    for i, s in enumerate(systems):
        ts = assigned.get(i, [])
        if not ts:
            continue
        # 音符高度用字高的近似：取系统间距/8，最小 22
        unit_h = 30.0
        if len(systems) > 1 and i + 1 < len(systems):
            unit_h = max(22.0, min(42.0, (systems[i + 1]['y'] - s['y']) / 8.0))
        s['chords'] = anchor_tokens(sorted(ts, key=lambda z: z['x0']), s['notes'], unit_h)
        if s['chords']:
            any_chord = True
    chords_total = sum(len(s['chords']) for s in systems)
    if any_chord:
        status = 'ok'
    elif base.get('status') == 'failed':
        status = 'failed'
    else:
        status = 'no_chord'
    return {
        'v': 2, 'source': 'text', 'pageType': 'text+scan',
        'status': status, 'systems': systems,
        'warnings': base.get('warnings', [])[:20],
        'coord': 'pt',
    }
