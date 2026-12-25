# -*- coding: utf-8 -*-
"""白版歌词对位：把歌词字对到音符索引（syls）并按节逐联展开，写回提取/白版 JSON。

用法：
  python -X utf8 tools/lyric_align.py [--letters q,biye,xuanji] [--stems 114,147]
                                      [--dry-run] [--verbose]

路由：
- scan（q 书 21 首）：白版-提取 vj + resource/white/split/q/<stem>.pdf 渲染检测歌词行；
- text（q 书 7 首）：xs_split / split 页文本层直读歌词字符（DFLiSong，坐标精确）；
- transfer-scan（biye/021 ← 合辑 p34、xuanji/7_12 ← 合辑 p63、xuanji/8_12 ← 合辑 p78）：
  检测在合辑页上进行，syls 写进 legacy 白版/<书>/<stem>.json（这些曲打包走 wj-only
  分支；q/-12、q/208、q/207、q/263 等克隆曲经 _reuse.json deepcopy 自动继承）。

结构规则（实测青年诗歌白版版面）：
- 每个旋律行下方垂直叠 N 行节词（N=节数），行首带「一、」「(副)」等标记（按 x 过滤）；
- 副歌系统段在谱尾，每系统 1 行（127 的叠置声部系统 0 行）；副歌段按「尾部连续系统
  槽位累计 ≈ 副歌字数」识别；
- 行→节归属按「行相对系统 y 的偏移层」匹配（119 末系统只印末节尾部 → 偏移层正确）；
- 多节曲输出逐联展开（verse=1..N，与 q/100 等既有曲一致）：每联克隆整遍谱面，
  节词挂对应联，副歌每联重复并只在起头系统标 chorus=True；
- 部分对位曲（209 两段谱面只对位第 1/5 节、其余节印成文字块）：单遍直出 +
  verseTexts 折叠卡（渲染器对有内嵌歌词的曲默认折叠）。

管线顺序：white_extract / xinshi_extract / csr_extract → lyric_align →
match-lyrics --apply → pack-jianpu（前三个重跑会整文件覆盖 vj，冲掉 syls）。
"""
import argparse
import copy
import difflib
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for p in (ROOT / '.temp' / 'pylibs', ROOT / 'tools'):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

import numpy as np
import pymupdf

from white_extract.lyrics import (melody_systems, coord_px_scale, render_ink,
                                   page_lyric_rows)

try:
    from zhconv import convert as _t2s_raw
except ImportError:
    _t2s_raw = None


def norm_c(c):
    """匹配用字符归一：繁→简 + 祂→他（页文本层是繁体、songs 歌词是简体）。"""
    if not is_cjk(c):
        return c
    if c == '\u7a37':            # 祂
        return '他'
    if _t2s_raw is not None:
        return _t2s_raw(c, 'zh-hans')
    return c

SRC = ROOT / 'resource' / 'jianpu-json'
SONGS = ROOT / 'src' / 'static' / 'songs'
LETTER_BOOK = {'q': '青年诗歌', 'biye': '毕业诗歌', 'xuanji': '唱诗人选辑'}
CSR_PDF = ROOT / 'resource' / 'white' / 'xinshi' / '唱诗人合辑.pdf'

SCAN_Q = ['102', '105', '106', '114', '115', '116', '119', '127', '130', '132',
          '139', '140', '147', '148', '149', '155', '156', '203', '205', '209', '210']
TEXT_Q = ['138', '141', '144', '151', '152', '206', '259']

# 版面异常页订正（详见模块 docstring；键为 (letter, stem)）：
#   sys_slice  只取这段相对下标的系统（148 页顶混入附录曲《奇异恩典》 2 个系统）
#   row_caps   {相对系统: 行数上限}（209 sys3 / 合辑页尾系统下的纯文字块）
#   row_pick   {相对系统: [行下标]}（147 sys2 反复尾行只取第 2 行＝副歌首句）
#   verse_sys  节词系统相对下标（147 反复尾行不承载节词）
#   chorus_start 副歌段起始相对系统（147 副歌在反复尾行 sys2 起头）
#   chorus_slices {相对系统: [(字起,字止),…]}（147 sys4 尾句旋律反复印两遍）
#   sections   {节号: [相对系统]}（209 两段谱面各对位第 1/5 节）
#   meta       vj meta 缺项补值（115 书页印 G 4/4）
OVERRIDES = {
    ('q', '148'): {'sys_slice': (2, 6)},
    ('q', '209'): {'row_caps': {3: 1},
                   'sections': {1: [0, 1, 2, 3], 5: [4, 5, 6, 7]}},
    ('q', '147'): {'verse_sys': [0, 1], 'chorus_start': 2,
                  'row_pick': {2: [1], 3: [0], 4: [0]},
                  'chorus_slices': {2: [(0, 11)], 3: [(11, 34)],
                                       4: [(34, 42), (34, 42)]}},
    ('q', '115'): {'meta': {'key': 'G', 'mode': '大调', 'time': [4, 4]}},
    # 合辑页尾系统下印的是第 2+ 节纯文字块（实测 p34/p63/p78 版面）
    ('biye', '021'): {'row_caps': {6: 1}},
    ('xuanji', '7_12'): {'row_caps': {7: 1}},
    ('xuanji', '8_12'): {'row_caps': {8: 1}, 'chorus_start': 3},
}

CJK_LO, CJK_HI = '\u3400', '\u9fff'
_CN_NUM = {'一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7,
           '八': 8, '九': 9, '十': 10}


def is_cjk(c):
    return CJK_LO <= c <= CJK_HI


# ═══════════════════════════ 节解析 ═══════════════════════════

def parse_stanzas(lyrics):
    """songs 索引 lyrics → [{'kind':'v'|'c', 'no': 序, 'chars':[...], 'text':str}]
    兼容：节标独占一行（biye/021「一」）；无标记续行并入当前节（xuanji/85）；
    (副)… 独立成块；「注：」行剔除；节标后紧跟的（…）舞台指示剔除。"""
    out = []
    cur = None
    pending_no = None

    def flush():
        nonlocal cur
        if cur is not None and cur['chars']:
            out.append(cur)
        cur = None

    for raw in (lyrics or '').splitlines():
        line = raw.strip()
        if not line:
            continue
        if line[:2] in ('注：', '注:') or line == '注':
            # 「注：」起为出处/背景注记，其后皆非歌词（021 末尾注记行）
            break
        head = line[:5]
        if (head.startswith('(副)') or head.startswith('（副）')
                or head.startswith('(副歌)') or head.startswith('（副歌）')
                or head.startswith('副歌') or head.startswith('(尾声)')
                or head.startswith('（尾声）')):
            flush()
            cur = {'kind': 'c', 'no': 1 + sum(1 for s in out if s['kind'] == 'c'),
                   'chars': [], 'text': ''}
            if line[0] in '（(':  # 括号形式：取闭合括号后正文
                line = line.split(')', 1)[-1].split('）', 1)[-1]
            else:                 # 「副歌」前缀形式（可带冒号）
                line = line[2:].lstrip('：:　 ')
            cur['text'] = line
            cur['chars'] = [c for c in line if is_cjk(c)]
            continue
        if len(line) <= 3 and line.rstrip('.、．:：') in _CN_NUM:
            # 节标独占一行（biye/021「一」「二」…）：收束当前节，下一行起归新节
            pending_no = _CN_NUM[line.rstrip('.、．:：')]
            flush()
            continue
        if len(line) <= 3 and line.rstrip('.、．:：').isdigit():
            pending_no = int(line.rstrip('.、．:：'))
            flush()
            continue
        m = None
        for ch in line[:2]:
            if ch in _CN_NUM and line[:2].strip('一二三四五六七八九十') in ('、', '.'):
                m = _CN_NUM[ch]
                break
        if m is None and line[0].isdigit() and line[1:2] in ('、', '.'):
            m = int(line[0])
        if m is not None:
            flush()
            line = line.lstrip('0123456789' + ''.join(_CN_NUM) + '.、．::')
            cur = None
            pending_no = m
        if line[:1] in '（(':
            depth = 0
            for k, ch in enumerate(line):
                if ch in '（(':
                    depth += 1
                elif ch in '）)':
                    depth -= 1
                    if depth == 0:
                        line = line[k + 1:]
                        break
        chars = [c for c in line if is_cjk(c)]
        if not chars:
            continue
        if cur is None:
            no = pending_no if pending_no is not None else (
                (out[-1]['no'] + 1) if out and out[-1]['kind'] == 'v' else 1)
            cur = {'kind': 'v', 'no': no, 'chars': [], 'text': ''}
            pending_no = None
        cur['chars'].extend(chars)
        cur['text'] = (cur['text'] + line).strip()
    flush()
    return out


# ═══════════════════════════ 布点与 DP ═══════════════════════════

def distribute_chars(glyphs, chars):
    """M 个歌词字按字形槽位宽度加权布到 B 个盒上 → [(char, x)]（粘连字共盒分摊）。"""
    if not glyphs or not chars:
        return []
    xs = [g['cx'] for g in glyphs]
    slots = []
    for k, g in enumerate(glyphs):
        nxt = glyphs[k + 1]['x0'] if k + 1 < len(glyphs) else g['x1']
        slots.append(max(float(g.get('w', 1)), 1.0) + max(0.0, nxt - g['x1'] - 1))
    total = sum(slots)
    cw = float(np.median([g.get('w', 58) for g in glyphs]))
    out = []
    acc = 0.0
    taken = 0
    for gi, g in enumerate(glyphs):
        acc += slots[gi]
        want = int(round(acc * len(chars) / total))
        seg = chars[taken:min(want, len(chars))]
        for j, c in enumerate(seg):
            out.append((c, g['cx'] + (j - (len(seg) - 1) / 2.0) * cw * 0.62))
        taken += len(seg)
    while taken < len(chars):
        out.append((chars[taken], xs[-1]))
        taken += 1
    return out


def dp_assign(char_pts, notes):
    """字符 (char,x) 序列 → 音符单调对齐 → [{c,i}]；休止符(n==0)加惩罚避让。"""
    if not char_pts or not notes:
        return []
    nxs = [nn['cx'] for nn in notes]
    gaps = [b - a for a, b in zip(nxs, nxs[1:]) if b > a]
    pen = 1.5 * float(np.median(gaps)) if gaps else 30.0
    K, N = len(char_pts), len(notes)
    INF = float('inf')

    def cost(k, j):
        c = abs(char_pts[k][1] - nxs[j])
        if notes[j].get('n') == 0:
            c += pen
        return c

    prev = [cost(0, j) for j in range(N)]
    back = []
    for k in range(1, K):
        cur = [INF] * N
        bk = [0] * N
        best, best_j = INF, 0
        for j in range(N):
            if prev[j] < best:
                best, best_j = prev[j], j
            cur[j] = best + cost(k, j)
            bk[j] = best_j
        back.append(bk)
        prev = cur
    j = int(np.argmin(prev))
    idx = [0] * K
    for k in range(K - 1, -1, -1):
        idx[k] = j
        if k:
            j = back[k - 1][j]
    return [{'c': char_pts[k][0], 'i': notes[idx[k]]['_i']} for k in range(K)]


def notes_for_dp(sys_det):
    out = []
    for i, nn in enumerate(sys_det.get('notes') or []):
        if 'cx' in nn:
            out.append({'cx': float(nn['cx']), 'n': nn.get('n'), '_i': i})
    out.sort(key=lambda x: x['cx'])
    return out


# ═══════════════════════════ 行检测 ═══════════════════════════

def kept_indices(vj):
    kept = melody_systems(vj)
    idx, pos = [], 0
    for i, s in enumerate(vj.get('systems') or []):
        if pos < len(kept) and s is kept[pos]:
            idx.append(i)
            pos += 1
    return idx


def scan_detect(vj, pdf, page_no=0, filter_spurious=True):
    """渲染栅格 + vj 系统坐标换算 → (detect_syss, rows_per)。detect 系统含 notes(cx 栅格px)。
    filter_spurious=False 用于已有基准对齐过的转移源 vj（合辑 csr 提取），
    保持与 legacy 白版系统 1:1 对应；新扫描探针（biye/021）必须过滤误读系统。"""
    doc = pymupdf.open(str(pdf))
    page = doc[page_no] if page_no < len(doc) else doc[0]
    ink = render_ink(str(pdf)) if page_no == 0 else _render_page(pdf, page_no)
    kept = kept_indices(vj) if filter_spurious else list(range(len(vj.get('systems') or [])))
    if not kept:
        return [], []
    k = coord_px_scale(vj, page.rect.width, page.rect.height)
    det = []
    for i in kept:
        s = vj['systems'][i]
        det.append({'y': float(s['y']) * k,
                    'notes': [dict(nn, cx=float(nn['cx']) * k) if 'cx' in nn else dict(nn)
                              for nn in (s.get('notes') or [])],
                    'chords': [dict(c, x=float(c['x']) * k) if c.get('x') is not None else dict(c)
                               for c in (s.get('chords') or [])]})
    rows = page_lyric_rows(ink, det, ink.shape[0])
    for i, rs in enumerate(rows):
        for r in rs:
            r['_sy'] = det[i]['y']
    return det, rows


def _render_page(pdf, page_no):
    """多页 PDF 的指定页渲染（白版单页居多，走 render_ink 的 0 页）。"""
    from white_extract.common import render_gray
    gray, _ = render_gray(str(pdf), target_w=2400, page_no=page_no)
    return gray < 128


def text_detect(vj, pdf, page_no=0):
    """文本层路由：CJK 字符按系统 y 带分组成行 → (detect_syss, rows_per)（pt 空间）。"""
    doc = pymupdf.open(str(pdf))
    page = doc[page_no] if page_no < len(doc) else doc[0]
    chars = []
    for blk in page.get_text('rawdict').get('blocks', []):
        for ln in blk.get('lines', []):
            for sp in ln.get('spans', []):
                for ch in sp.get('chars', []):
                    if is_cjk(ch['c']):
                        chars.append({'c': ch['c'], 'x': ch['origin'][0],
                                      'y': ch['origin'][1]})
    syss = vj.get('systems') or []
    if not syss or not chars:
        return [], []
    ys = [float(s.get('y') or 0) for s in syss]
    same_line = [abs(a['x'] - b['x']) for a, b in zip(chars, chars[1:])
                 if abs(a['y'] - b['y']) < 4]
    cw = float(np.median(same_line or [10.0]))
    rows_per = []
    for i, s in enumerate(syss):
        y, ny = ys[i], (ys[i + 1] if i + 1 < len(syss) else page.rect.height)
        band = sorted([c for c in chars if y + 3 < c['y'] < ny - 2],
                      key=lambda c: (c['y'], c['x']))
        lines = []
        for c in band:
            if lines and abs(c['y'] - lines[-1][-1]['y']) <= 3.5:
                lines[-1].append(c)
            else:
                lines.append([c])
        first_cx = min((float(nn['cx']) for nn in (s.get('notes') or []) if 'cx' in nn),
                       default=0.0)
        rows = []
        for ln in lines:
            body = [c for c in ln if c['x'] >= first_cx - 0.9 * cw]
            if body and body[0]['c'] == '副' and len(body) > 1 \
                    and body[1]['x'] - body[0]['x'] < 2.2 * cw:
                body = body[1:]
            if len(body) >= 4:
                rows.append({'y0': ln[0]['y'], 'y1': ln[-1]['y'] + 4,
                             'chars': [(c['c'], c['x']) for c in body],
                             'glyphs': [{'cx': c['x'], 'x0': c['x'] - cw / 2,
                                         'x1': c['x'] + cw / 2, 'w': cw} for c in body],
                             'x0': body[0]['x'], 'x1': body[-1]['x'], '_sy': y})
        rows_per.append(rows)
    return syss, rows_per


# ═══════════════════════════ 行→节归属 ═══════════════════════════

def levels_of(rows_per, sys_ids):
    """指定系统集各行相对偏移聚层 → (层心列表, row_level 同构列表)。
    聚层阈值自适应：扫描页栅格 px 行距～90、文本页 pt 行距～15，
    取相邻偏移差中位数的一半（两者都适用）。"""
    offs = []
    for i in sys_ids:
        if i >= len(rows_per):
            continue
        for r in rows_per[i]:
            offs.append(r['y0'] - r['_sy'])
    offs.sort()
    groups = []
    if offs:
        gaps = [b - a for a, b in zip(offs, offs[1:]) if b > a]
        if gaps:
            # 阈值取「大间隙」（≥最大间隙一半）的中位数：全体间隙的中位数会被
            # 层内小间隙（系统间几 px 散布）拉低，把层拆碎导致整节挤到一行（210/139）
            mx = max(gaps)
            thr = 0.45 * float(np.median([g for g in gaps if g >= 0.5 * mx]))
        else:
            thr = 30.0
        thr = min(max(thr, 2.0), 40.0)
        for o in offs:
            if groups and o - groups[-1][-1] < thr:
                groups[-1].append(o)
            else:
                groups.append([o])
    centers = [float(np.median(g)) for g in groups]
    out = []
    for i in range(len(rows_per)):
        lv = []
        for r in rows_per[i]:
            d = [abs(r['y0'] - r['_sy'] - c) for c in centers]
            lv.append(int(np.argmin(d)) if d else 0)
        out.append(lv)
    return centers, out


def cap_rows(rows_per, vv, row_caps=None, row_pick=None):
    out = []
    for i, rows in enumerate(rows_per):
        r = rows[:vv]
        if row_caps and i in row_caps:
            r = r[:row_caps[i]]
        if row_pick and i in row_pick:
            r = [rows[j] for j in row_pick[i] if j < len(rows)]
        out.append(r)
    return out


def find_chorus_sys(rows_per, target, n):
    """副歌系统段：尾部连续系统，槽位累计 ≈ 副歌字数（0 行叠置声部并入）。"""
    if target <= 0 or n <= 0:
        return []
    tol = max(4.0, 0.15 * target)
    total, lo = 0, n
    for i in range(n - 1, -1, -1):
        add = sum(len(r.get('glyphs') or []) for r in rows_per[i])
        if add == 0 and total == 0:
            lo = i
            continue
        if abs(total + add - target) <= tol or total + add <= target + tol:
            total += add
            lo = i
        else:
            break
    if lo >= n:
        return []
    if abs(total - target) > max(6.0, 0.25 * target):
        return []
    return list(range(lo, n))


# ═══════════════════════════ 节词落位 ═══════════════════════════

def fill_stanza_scan(st, rows, det, syls_out, note_map, mismatch):
    """扫描路由：节字宽度加权分布到各 (系统,行) 再 DP。rows: [(相对系统k, row)]。"""
    chars = st['chars']
    if not rows:
        mismatch.append((_sk(st), '无行'))
        return
    slots = [len(r.get('glyphs') or []) for _k, r in rows]
    total = sum(slots)
    if total <= 0:
        mismatch.append((_sk(st), '无槽位'))
        return
    acc, bounds = 0, []
    for sl in slots:
        acc += sl
        bounds.append(int(round(acc * len(chars) / total)))
    taken = 0
    for (k, r), b in zip(rows, bounds):
        seg = chars[taken:min(b, len(chars))]
        taken = min(b, len(chars))
        if not seg:
            continue
        pts = distribute_chars(r['glyphs'], seg)
        _emit(k, pts, det, st, syls_out, note_map, mismatch)


def fill_stanza_text(st, rows, det, syls_out, note_map, mismatch):
    """文本路由：全部行字符与节文本做序列对齐（剔除序号/舞台指示等插入噪声），
    等价字符直接用行内坐标。"""
    if not rows:
        mismatch.append((_sk(st), '无行'))
        return
    row_seq = []          # [(字符, (系统k, 行内下标))]
    for k, r in rows:
        for li, (c, _x) in enumerate(r.get('chars', [])):
            row_seq.append((norm_c(c), (k, li)))
    txt = ''.join(norm_c(c) for c in st['chars'])
    if not row_seq or not txt:
        mismatch.append((_sk(st), '无字符'))
        return
    sm = difflib.SequenceMatcher(None, [c for c, _p in row_seq], list(txt),
                                 autojunk=False)
    used = {}
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == 'equal':
            for t in range(i2 - i1):
                k, li = row_seq[i1 + t][1]
                used.setdefault(k, []).append((j1 + t, li))
    covered = sum(len(v) for v in used.values())
    if covered < 0.5 * len(txt):
        mismatch.append((_sk(st), f'文本匹配率低 {covered}/{len(txt)}'))
    by_row = {}
    for k, r in rows:
        hit = sorted(used.get(k, []))
        if not hit:
            continue
        pts = []
        for txt_idx, li in hit:
            if li < len(r['chars']):
                pts.append((txt[txt_idx], r['chars'][li][1]))
        by_row[k] = pts
    for k, pts in by_row.items():
        _emit(k, pts, det, st, syls_out, note_map, mismatch)


def _emit(k, pts, det, st, syls_out, note_map, mismatch):
    if not pts:
        return
    notes = notes_for_dp(det[k])
    if not notes:
        mismatch.append((_sk(st), f'系统{k}无音符坐标'))
        return
    raw = dp_assign(pts, notes)
    for y in raw:
        tgt = note_map(k, y['i'])
        if tgt is None:
            continue
        syls_out.setdefault((_sk(st), tgt[0]), []).append({'c': y['c'], 'i': tgt[1]})


def _sk(st):
    return 'c' if st['kind'] == 'c' else st['no']


# ═══════════════════════════ 展开写回 ═══════════════════════════

def build_systems(orig_systems, tgt_ids, syls_by_key, verse_labels,
                  chorus_sys_t, multi_verse):
    """输出 systems：多节逐联展开（副歌每联重复、起头系统标 chorus）；
    单节单遍直出。syls_by_key: {(stanza_key, tgt_sys_idx): [syls]}。"""
    def clone(ti):
        s = copy.deepcopy(orig_systems[ti])
        s.pop('syls', None)
        s.pop('chorus', None)
        s.pop('verse', None)
        return s

    ckey = 'c'
    if multi_verse:
        out = []
        for v in verse_labels:
            for ti in tgt_ids:
                s = clone(ti)
                s['verse'] = v
                lst = syls_by_key.get((v, ti)) or []
                if lst:
                    s['syls'] = lst
                cl = syls_by_key.get((ckey, ti)) or []
                if cl:
                    s['syls'] = cl
                if chorus_sys_t and ti == chorus_sys_t[0]:
                    s['chorus'] = True
                out.append(s)
        return out
    out = []
    for ti in tgt_ids:
        s = clone(ti)
        for key in list(verse_labels) + [ckey]:
            lst = syls_by_key.get((key, ti)) or []
            if lst:
                s['syls'] = lst
                break
        if chorus_sys_t and ti == chorus_sys_t[0] and (syls_by_key.get((ckey, ti))):
            s['chorus'] = True
        out.append(s)
    return out


def save_json(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(',', ':')),
                    encoding='utf-8')


# ═══════════════════════════ 单曲主流程 ═══════════════════════════

def load_song_entry(letter, stem):
    book = LETTER_BOOK[letter]
    data = json.load(open(SONGS / (book + '.json'), encoding='utf-8'))
    for e in data.get('songs') or []:
        if e.get('noStr') == stem or Path(e.get('path') or '').stem == stem:
            return e
    return {}


def process(letter, stem, cfg, dry, report):
    book = LETTER_BOOK[letter]
    entry = load_song_entry(letter, stem)
    stanzas = parse_stanzas(entry.get('lyrics'))
    verses = [s for s in stanzas if s['kind'] == 'v']
    choruses = [s for s in stanzas if s['kind'] == 'c']
    vv = len(verses)
    ov = OVERRIDES.get((letter, stem), {})
    if not stanzas:
        report.append((stem, 'FAIL', 'songs 索引无歌词'))
        return

    target = json.load(open(cfg['out'], encoding='utf-8'))
    if cfg['route'] == 'text':
        vj = target
        det, rows = text_detect(vj, cfg['pdf'])
        tgt_ids = list(range(len(det)))
        note_map = lambda k, i: (tgt_ids[k], i)
    else:
        vj = cfg.get('vj_obj') or json.load(open(cfg['vj'], encoding='utf-8'))
        det, rows = scan_detect(vj, cfg['pdf'], cfg.get('page', 0),
                                filter_spurious=not cfg.get('trust_vj'))
        if cfg.get('write_target'):
            tgt_ids = list(range(len(det)))
            tsys = target.get('systems') or []
            if len(tsys) != len(det) or any(
                    len((tsys[k].get('notes') or [])) != len((det[k].get('notes') or []))
                    for k in range(len(det))):
                report.append((stem, 'FAIL', '检测系统与目标系统音符数不一致'))
                return
            note_map = lambda k, i: (tgt_ids[k], i)
        else:
            tgt_ids = kept_indices(vj)
            note_map = lambda k, i: (tgt_ids[k], i)
    if not det:
        report.append((stem, 'FAIL', '无可检测系统'))
        return

    # 订正：系统切片
    lo, hi = ov.get('sys_slice', (0, len(rows)))
    sel = list(range(lo, min(hi, len(rows))))
    det = [det[i] for i in sel]
    rows = [rows[i] for i in sel]
    tgt_ids = [tgt_ids[i] for i in sel]

    rows = cap_rows(rows, vv, ov.get('row_caps'), ov.get('row_pick'))
    n = len(det)
    syls = {}
    mismatch = []

    if ov.get('sections'):
        # 显式节→段映射（209）：每节用其段内系统的第 1 行
        for vno, sys_list in ov['sections'].items():
            st = next((s for s in verses if s['no'] == vno), None)
            if st is None:
                continue
            ksel = [k for k in range(n) if k in sys_list]
            rws = [(k, rows[k][0]) for k in ksel if rows[k]]
            _fill(cfg, st, rws, det, syls, note_map, mismatch)
        chorus_sys = []
    else:
        # 副歌段
        ctarget = sum(len(c['chars']) for c in choruses)
        if ov.get('chorus_start') is not None:
            chorus_sys = list(range(ov['chorus_start'], n))
        elif choruses:
            chorus_sys = find_chorus_sys(rows, ctarget, n)
        else:
            chorus_sys = []
        verse_sys = ov.get('verse_sys', [k for k in range(n)
                                         if not chorus_sys or k < chorus_sys[0]])
        # 节词归属：按系统内行序（行 j → 第 j+1 节）。行偏移分层在系统间
        # 行距不齐时会把层拆碎（116/210），行序才是稳定依据；行数少于众数
        # 的混合系统是旋律尾段延续，其行归属末尾几节（119 末系统只印末节
        # 尾句）；行数全体一致且少于节数（合辑页只印第 1 节）时行归第 1 节。
        if len(verses) == 1:
            rws_all = [(k, r) for k in verse_sys if k < n for r in rows[k]]
            _fill(cfg, verses[0], rws_all, det, syls, note_map, mismatch)
        else:
            vcounts = [len(rows[k]) for k in verse_sys if k < n and rows[k]]
            vmode = max(set(vcounts), key=vcounts.count) if vcounts else 0
            mixed = len(set(vcounts)) > 1
            for li, st in enumerate(verses):
                rws = []
                for k in verse_sys:
                    if k >= n:
                        continue
                    rk = len(rows[k])
                    base = (len(verses) - rk) if (mixed and rk < vmode) else 0
                    rws.extend((k, r) for j, r in enumerate(rows[k])
                               if base + j == li)
                _fill(cfg, st, rws, det, syls, note_map, mismatch)
        # 副歌：块内层匹配（多副歌变体）或全部行归第一块
        for ci, cst in enumerate(choruses):
            if ov.get('chorus_slices'):
                continue
            if len(choruses) == 1:
                rws = [(k, r) for k in chorus_sys for r in rows[k]]
            else:
                ccenters, clevel = levels_of(rows, chorus_sys)
                rws = [(k, r) for k in chorus_sys
                       for lv, r in zip(clevel[k], rows[k]) if lv == ci]
            _fill(cfg, cst, rws, det, syls, note_map, mismatch)
        if ov.get('chorus_slices') and choruses:
            _fill_slices(choruses[0], ov['chorus_slices'], rows, det, syls,
                         note_map, mismatch)

    # 147 chorus_slices 情况下副歌块已手动填充
    covered = {key for (key, _ti) in syls.keys()}
    verse_ok = all(st['no'] in covered for st in verses)
    chorus_ok = ('c' in covered) if choruses else True
    n_syls = sum(len(v) for v in syls.values())
    full = verse_ok and chorus_ok

    desc = (f'行/系统 {[len(r) for r in rows]} 副歌段{len(chorus_sys)} '
            f'syls{n_syls} ' + ('全对位' if full else '部分对位')
            + (' 异常:' + ';'.join(str(m) for m in mismatch[:3]) if mismatch else ''))
    if dry:
        report.append((stem, 'DRY', desc))
        return
    if n_syls == 0:
        report.append((stem, 'FAIL', '无落位歌词 ' + desc))
        return

    verse_labels = [st['no'] for st in verses]
    multi = len(verse_labels) > 1 and verse_ok
    systems = build_systems(target.get('systems') or [], tgt_ids, syls,
                            verse_labels, tgt_ids and [tgt_ids[k] for k in chorus_sys],
                            multi)
    target['systems'] = systems
    # verseTexts：完整对位则删卡（对齐 q/100 形态）；部分对位补卡
    # （多段副歌变体以「副」分隔内嵌末节，保内容不丢）
    if not full and len(stanzas) > 1:
        vts = [{'verse': st['no'], 'text': st['text']} for st in verses if st['text']]
        if choruses and verses:
            vts[-1]['text'] = vts[-1]['text'] + \
                ''.join('副' + c['text'] for c in choruses)
        target['verseTexts'] = vts
    elif cfg.get('write_target'):
        target.pop('verseTexts', None)
    else:
        target.pop('verseTexts', None)
    meta_ov = ov.get('meta')
    if meta_ov and not cfg.get('write_target'):
        m = target.get('meta')
        if not isinstance(m, dict):
            m = {}
            target['meta'] = m
        for kk, vv2 in meta_ov.items():
            if not m.get(kk):
                m[kk] = vv2
    save_json(cfg['out'], target)
    report.append((stem, 'OK', desc))


def _fill(cfg, st, rws, det, syls, note_map, mismatch):
    if cfg['route'] == 'text':
        fill_stanza_text(st, rws, det, syls, note_map, mismatch)
    else:
        fill_stanza_scan(st, rws, det, syls, note_map, mismatch)


def _fill_slices(st, slices, rows, det, syls, note_map, mismatch):
    """147 式手动切分：{相对系统: [(字起,字止),…]}，每片对应该系统行（重复印刷各占一片）。"""
    for k, piece_list in slices.items():
        if k >= len(rows) or not rows[k]:
            continue
        r = rows[k][0]
        for (a, b) in piece_list:
            seg = st['chars'][a:b]
            if not seg:
                continue
            pts = distribute_chars(r['glyphs'], seg)
            _emit(k, pts, det, st, syls, note_map, mismatch)


# ═══════════════════════════ 配置与入口 ═══════════════════════════

def build_configs(letters, stems_filter):
    cfgs = []
    if 'q' in letters:
        for stem in SCAN_Q:
            if stems_filter and stem not in stems_filter:
                continue
            vj = SRC / '白版-提取' / '青年诗歌' / (stem + '.json')
            cfgs.append((('q', stem), {'route': 'scan', 'vj': vj, 'out': vj,
                                      'pdf': ROOT / 'resource' / 'white' / 'split' /
                                             'q' / (stem + '.pdf')}))
        for stem in TEXT_Q:
            if stems_filter and stem not in stems_filter:
                continue
            vj = SRC / '白版-提取' / '青年诗歌' / (stem + '.json')
            pdf = ROOT / 'resource' / 'white' / 'xs_split' / 'q' / (stem + '.pdf')
            if not pdf.exists():
                pdf = ROOT / 'resource' / 'white' / 'split' / 'q' / (stem + '.pdf')
            cfgs.append((('q', stem), {'route': 'text', 'vj': vj, 'out': vj,
                                      'pdf': pdf}))
    if 'biye' in letters and (not stems_filter or '021' in stems_filter):
        cfgs.append((('biye', '021'),
                     {'route': 'scan', 'pdf': CSR_PDF, 'page': 33,
                      'out': SRC / '白版' / '毕业诗歌' / '021.json',
                      'write_target': True, '_probe': True}))
    if 'xuanji' in letters:
        for stem, page in [('7_12', 62), ('8_12', 77)]:
            if stems_filter and stem not in stems_filter:
                continue
            cfgs.append((('xuanji', stem),
                         {'route': 'scan', 'pdf': CSR_PDF, 'page': page,
                          'vj': SRC / '白版-提取' / '唱诗人选辑' / (stem + '.json'),
                          'out': SRC / '白版' / '唱诗人选辑' / (stem + '.json'),
                          'write_target': True, 'trust_vj': True}))
    return cfgs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--letters', default='q')
    ap.add_argument('--stems', default='')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()
    stems_filter = set(args.stems.split(',')) if args.stems else None
    report = []
    t0 = time.time()
    for (letter, stem), cfg in build_configs(args.letters.split(','), stems_filter):
        try:
            if cfg.pop('_probe', False):
                from white_extract import scan as wx_scan
                probe = wx_scan.extract_page(str(cfg['pdf']), page_no=cfg.get('page', 0))
                cfg['vj_obj'] = probe
            process(letter, stem, cfg, args.dry_run, report)
        except Exception as e:
            import traceback
            report.append((stem, 'ERROR', f'{type(e).__name__}: {e} '
                                          + traceback.format_exc(limit=1)))
    for stem, status, msg in report:
        print(f'  {stem:>6} {status:4} {msg}')
    print(f'-- {len(report)} 曲，{time.time() - t0:.1f}s')


if __name__ == '__main__':
    main()
