# -*- coding: utf-8 -*-
"""扫描白版页歌词行检测与字形分割（供 tools/lyric_align.py 把歌词字对位到音符）。

坐标系：与渲染栅格一致（render_gray(target_w=2400) 的像素坐标）。
vj.systems[].y / notes[].cx 可能是栅格像素（旧提取）或 PDF pt（新提取，pipeline
已除以 scale）——用 `coord_px_scale()` 归一：返回 vj 坐标 → 栅格像素 的乘数。

版面结构（青年诗歌白版扫描页实测）：
- 每个旋律行（数字谱行）上方是和弦行（拉丁字母），下方紧挨 0..N 行歌词；
- 多节歌：每个旋律行下方垂直叠 V 行歌词（V=节数，第一列常带「1.」「一、」序号）；
- 副歌旋律行（尾段）下方只印 1 行副歌词（首行左端带「副」）；
- 有的歌（209 经历基督）旋律分两段，中缝夹「其余节的纯文字块」——文字块与
  对位歌词行之间行距明显拉大，且起始 x 更靠左（页边距），需要切断；
- 页眉「G 大调 4/4」「速度」等短数字会被 scan 误识别成音符系统：
  按音符数 < 8 且横向跨度窄过滤（melody_systems）。
"""
import numpy as np

from .common import render_gray

TARGET_W = 2400
MIN_SYS_NOTES = 8          # 少于 8 个音符的「系统」＝拍号/和弦行误读
MIN_SYS_CONF = 0.45        # 音符中位置信度低于此＝歌词字误读成数字的系统
SYS_SPAN_RATIO = 0.25      # 音符横向跨度不足页宽 1/4 也视为误读
ROW_MIN_H = 40             # 文本行最小高度（px；弧线/页码等矮行排除）
ROW_MIN_W = 160            # 文本行最小墨迹宽度（px）
GLYPH_SPLIT_GAP = 2        # 列投影 run 断开的空白列数
LYRIC_MIN_CHARS = 4        # 歌词行至少 4 个汉字
LYRIC_MAX_GAP = 12.0        # 歌词字间距上限（×字宽；安全网，和弦行靠和弦位置对齐排除）
CHORD_TOL = 27             # 和弦行判定：字形中心到和弦 x 的容差（px）
CHORD_RATE = 0.75          # 和弦行判定：容差内命中率阈值（真和弦行几乎全中，歌词行实测≤40%）


def melody_systems(vj):
    """过滤误读系统：拍号/和弦行（音符少、跨度窄）与歌词行误读成数字
    的系统（中位置信度明显低于真旋律行，如 210 的「四 我是华轿…」一行）。"""
    page_w = (vj.get('raster') or {}).get('w') or TARGET_W
    out = []
    for s in vj.get('systems') or []:
        notes = s.get('notes') or []
        if len(notes) < MIN_SYS_NOTES:
            continue
        confs = [float(n.get('conf') or 0) for n in notes]
        if confs and sorted(confs)[len(confs) // 2] < MIN_SYS_CONF:
            continue
        xs = [n['cx'] for n in notes if 'cx' in n]
        if not xs or (max(xs) - min(xs)) < SYS_SPAN_RATIO * page_w:
            continue
        out.append(s)
    return out


def coord_px_scale(vj, page_w_pt, page_h_pt=None):
    """vj 坐标 → 渲染栅格像素 的乘数。

    旧提取（pipeline 未除 scale）：坐标就是栅格像素 → 乘 1；
    新提取（已除 scale）：坐标是 PDF pt → 乘 raster.scale（无 raster 字段的
    csr vj 按 2400/页宽pt 折算）。判定：所有系统 y 都不超过 pt 口径页高
    （约为 raster.h/scale）视为 pt。
    """
    raster = vj.get('raster') or {}
    scale = float(raster.get('scale') or 0)
    if scale <= 1.0:
        scale = TARGET_W / max(1.0, float(page_w_pt))
    ys = [float(s.get('y') or 0) for s in (vj.get('systems') or [])]
    if not ys:
        return 1.0
    page_h_pt = float(page_h_pt or 0) or (float(raster.get('h') or 0) / scale) \
        or page_w_pt * 1.41
    if max(ys) <= page_h_pt * 1.05:
        return scale
    return 1.0


def render_ink(pdf_path, page_no=0):
    gray, _scale = render_gray(pdf_path, target_w=TARGET_W, page_no=page_no)
    return gray < 128


def _row_bands(ink, y0, y1):
    """[y0,y1) 内按水平投影切文本行 → [(a, b)]（页面绝对 y，含头不含尾）。"""
    if y1 <= y0:
        return []
    sub = ink[y0:y1]
    prof = sub.sum(axis=1)
    on = prof > 8
    starts = np.where(on & ~np.r_[False, on[:-1]])[0]
    ends = np.where(on & ~np.r_[on[1:], False])[0]
    out = []
    for st, en in zip(starts, ends):
        if en - st + 1 < ROW_MIN_H:
            continue
        cols = sub[st:en + 1].sum(axis=0)
        xs = np.where(cols > 0)[0]
        if len(xs) == 0 or xs.max() - xs.min() < ROW_MIN_W:
            continue
        out.append((int(y0 + st), int(y0 + en + 1)))
    return out


def _glyph_boxes(ink, a, b):
    """一行 [a,b) 内的字形盒（列投影 run → 按字宽自适应合并）。

    返回 [{x0,x1,w,h,cx,cjk}]，按 x 升序。cjk=True 表示方整汉字
    （宽高比接近 1 且高度占行高一半以上）；标点/拉丁字母/弧线为 False。
    """
    sub = ink[a:b]
    h_band = b - a
    cols = sub.sum(axis=0)
    xs = np.where(cols > 0)[0]
    if len(xs) == 0:
        return []
    runs = []
    s0 = xs[0]
    prev = xs[0]
    for x in xs[1:]:
        if x - prev > GLYPH_SPLIT_GAP:
            runs.append((int(s0), int(prev)))
            s0 = x
        prev = x
    runs.append((int(s0), int(prev)))
    big = [q - p + 1 for p, q in runs if q - p + 1 >= 30]
    cw = float(np.median(big)) if big else 58.0
    cw = max(30.0, cw)
    glyphs = []
    cur = None
    for p, q in runs:
        if cur is not None:
            combined = q - cur[0] + 1
            gap = p - cur[1] - 1
            if gap <= max(3.0, 0.13 * cw) and combined <= 1.28 * cw:
                cur[1] = q
                continue
            glyphs.append(tuple(cur))
        cur = [p, q]
    if cur is not None:
        glyphs.append(tuple(cur))
    out = []
    for p, q in glyphs:
        w = q - p + 1
        col = sub[:, p:q + 1]
        rows_ink = np.where(col.sum(axis=1) > 0)[0]
        if len(rows_ink) == 0:
            continue
        g0, g1 = int(rows_ink.min()), int(rows_ink.max())
        h = g1 - g0 + 1
        ar = w / float(h) if h else 99.0
        out.append({'x0': p, 'x1': q, 'w': w, 'h': h,
                    'y0': a + g0, 'y1': a + g1 + 1,
                    'cx': (p + q) / 2.0,
                    'cjk': h >= 0.45 * h_band and h >= 30 and 0.5 <= ar <= 1.6})
    return out


def _is_lyric_row(boxes):
    """歌词行判定：汉字数足够且字距均匀（和弦 token 成簇、簇间空隙大）。"""
    c = [g for g in boxes if g['cjk']]
    if len(c) < LYRIC_MIN_CHARS:
        return False
    xs = sorted(g['cx'] for g in c)
    diffs = [b - a for a, b in zip(xs, xs[1:])]
    w_med = float(np.median([g['w'] for g in c]))
    if not diffs or max(diffs) > LYRIC_MAX_GAP * w_med:
        return False
    return True


def _is_chord_row(boxes, chord_xs, tol=CHORD_TOL, rate=CHORD_RATE):
    """和弦行判定：行内汉字字形与下一系统和弦 x 对齐（命中≥3 且 ≥rate）。
    真和弦行的字形就来自同一条印刷 token 带，命中率接近全中（实测≥0.75）；
    歌词字与和弦位置只是偶然重叠，实测命中率≤0.40。"""
    if not chord_xs:
        return False
    c = [g for g in boxes if g['cjk']]
    if len(c) < 3:
        return False
    hit = sum(1 for g in c if min(abs(g['cx'] - cx) for cx in chord_xs) <= tol)
    return hit >= 3 and hit >= rate * len(c)


def page_lyric_rows(ink, systems_px, page_h):
    """每个旋律行的候选歌词行（已滤和弦行/序号标签）。

    systems_px: vj 系统（y/cx/chords.x 已换算为栅格像素），按 y 升序。
    返回与系统等长的列表；每项为 [{'y0','y1','glyphs':[...],'x0','x1'}]。
    和弦行排除：下一系统的 vj 和弦带 x 坐标（与音符同坐标系），
    行内字形盒与这些 x 对齐（≥3 个且命中≥75%）即为该系统的和弦行。
    注意：谱下纯文字块（209）与短和弦行残留不在此截断，由 lyric_align
    按歌词节数上限与 per-stem 订正表处理——行距/x 边距启发式在密排页（210）
    与带序号的节词行（105/116 等）上均不可靠。
    """
    sys_ys = [float(s['y']) for s in systems_px]
    n = len(systems_px)
    results = []
    for i in range(n):
        y = sys_ys[i]
        ny = sys_ys[i + 1] if i + 1 < n else page_h - 8
        chord_xs = []
        if i + 1 < n:
            chord_xs = [float(c.get('x')) for c in (systems_px[i + 1].get('chords') or [])
                        if c.get('x') is not None]
        band0 = int(min(y + 52, ny - 8))
        band1 = int(min(max(ny - 6, band0 + 1), page_h))
        rows = []
        first_cx = min((nn['cx'] for nn in systems_px[i].get('notes') or []
                        if 'cx' in nn), default=0.0)
        for a, b in _row_bands(ink, band0, band1):
            if b - a < ROW_MIN_H:
                continue                      # 弧线/页码等矮行
            boxes = _glyph_boxes(ink, a, b)
            if not _is_lyric_row(boxes):
                continue
            if _is_chord_row(boxes, chord_xs):
                continue                      # 与下一系统和弦位置对齐 → 和弦行
            cw = float(np.median([g['w'] for g in boxes if g['cjk']] or [58]))
            chars = [g for g in boxes
                     if g['cjk'] and g['cx'] >= first_cx - 0.5 * cw]
            if len(chars) < LYRIC_MIN_CHARS:
                continue
            rows.append({'y0': a, 'y1': b,
                         'glyphs': chars,
                         'x0': chars[0]['x0'], 'x1': chars[-1]['x1']})
        results.append(rows)
    return results