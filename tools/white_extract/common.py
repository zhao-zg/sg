# -*- coding: utf-8 -*-
"""白版识别提取共享工具：路径、页面分型、图像/字形基础。"""
import hashlib
import io
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LIB = ROOT / '.temp' / 'pylibs'
if LIB.exists() and str(LIB) not in sys.path:
    sys.path.insert(0, str(LIB))

import numpy as np
import pymupdf
from PIL import Image, ImageDraw, ImageFont

SRC = ROOT / 'resource' / 'jianpu-json'
WHITE_SPLIT = ROOT / 'resource' / 'white' / 'split'
NEW_OUT = SRC / '白版-提取'
LEGACY_OUT = SRC / '白版-矢量'
OVERRIDES = NEW_OUT / 'overrides'
SONGS_DIR = ROOT / 'src' / 'static' / 'songs'

BOOK_LETTER = {'大本': 'd', '补充本': 'b', '新歌颂咏': 'x', '青年诗歌': 'q', '儿童诗歌': 'e', '唱诗人': 'c'}
LETTER_BOOK = {v: k for k, v in BOOK_LETTER.items()}

# 规范工作分辨率：所有扫描页渲染到统一宽度，阈值全部按相对比例计算
TARGET_W = 2400
FONT_DIR = r'C:\Windows\Fonts'

EXTRACTOR_VERSION = 'white-v2.1'


_SONG_STEM_CACHE = {}


def song_stems(letter):
    """返回 songs/<书>.json 里全部条目 stem 集合。"""
    if letter in _SONG_STEM_CACHE:
        return _SONG_STEM_CACHE[letter]
    book = LETTER_BOOK[letter]
    p = SONGS_DIR / (book + '.json')
    stems = set()
    if p.exists():
        import json
        for e in (json.loads(p.read_text(encoding='utf-8')).get('songs') or []):
            stems.add(Path(e['path']).stem)
    _SONG_STEM_CACHE[letter] = stems
    return stems


def resolve_song_stem(stem, letter):
    """白版 PDF 文件名 → songs 索引里的规范 stem。
    例如 150.pdf 对应 songs 的 150-2（白版漏印 -2 后缀）；-001 → -1。"""
    c = canon_stem(stem)
    stems = song_stems(letter)
    if c in stems:
        return c
    cands = sorted(s for s in stems if s.startswith(c + '-'))
    if len(cands) == 1:
        return cands[0]
    return c


def canon_stem(stem):
    """白版附录零填充 alias：-001 → -1（蓝版 stem 为规范形式）"""
    m = re.match(r'^-(\d+)$', stem)
    return '-' + str(int(m.group(1))) if m else stem


def page_kind(pdf_path, page_no=0):
    """页面分型（不互斥）：返回 dict(text/vector/raster/...)。"""
    doc = pymupdf.open(str(pdf_path))
    pg = doc[page_no]
    txt = pg.get_text().strip()
    ndraw = len(pg.get_drawings())
    imgs = pg.get_images(full=True)
    kinds = []
    if txt:
        kinds.append('text')
    if ndraw >= 60:
        kinds.append('vector')
    if imgs and not txt:
        kinds.append('raster')
    if not kinds:
        kinds.append('raster' if imgs else 'vector')
    # 真文本白版（《新詩_新歌》系）：JianPu 专用字体里以字母编码的简谱数字
    try:
        has_jp = False
        if 'text' in kinds and txt:
            d = pg.get_text('dict')
            n = 0
            for b in d['blocks']:
                for l in b.get('lines', []):
                    for sp in l['spans']:
                        if sp['font'] == 'JianPu':
                            n += sum(1 for ch in sp['text'] if ch in 'asdfghjk')
                    if n >= 4:
                        break
                if n >= 4:
                    break
            has_jp = n >= 4
        if has_jp:
            kinds.append('jianpu')
    except Exception:
        pass
    return {
        'types': kinds,
        'text_len': len(txt),
        'drawings': ndraw,
        'images': [(i[2], i[3]) for i in imgs[:4]],
        'pages': len(doc),
        'width': pg.rect.width,
        'height': pg.rect.height,
        'md5': hashlib.md5(pdf_path.read_bytes()).hexdigest(),
    }


def render_gray(pdf_path, target_w=TARGET_W, page_no=0):
    """渲染为统一宽度的灰度图；返回 (uint8 ndarray, scale: raster_px / pdf_pt)。"""
    doc = pymupdf.open(str(pdf_path))
    pg = doc[page_no]
    s = float(target_w) / pg.rect.width
    pix = pg.get_pixmap(matrix=pymupdf.Matrix(s, s), colorspace=pymupdf.csGRAY)
    arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width).copy()
    return arr, s


def render_rgb(pdf_path, target_w=TARGET_W, page_no=0):
    """渲染为统一宽度的 RGB 图（供彩色标题/彩色和弦识别）。"""
    doc = pymupdf.open(str(pdf_path))
    pg = doc[page_no]
    s = float(target_w) / pg.rect.width
    pix = pg.get_pixmap(matrix=pymupdf.Matrix(s, s), colorspace=pymupdf.csRGB)
    arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n).copy()
    return arr[:, :, :3], s


# ---------------- 连通域（run-length union-find，纯 numpy） ----------------

def components(ink, min_px=3):
    import collections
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
                rid = next_id
                next_id += 1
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


# ---------------- 字形模板 ----------------

def norm_glyph(im, size=36):
    """灰度字形 → 归一向量（等比缩放居中）+ 宽高比。"""
    w, h = im.size
    if w <= 0 or h <= 0:
        return np.full(size * size, 1.0, dtype=np.float32), 1.0
    c = Image.new('L', (size, size), 255)
    r = min(size / w, size / h)
    nw, nh = max(1, int(round(w * r))), max(1, int(round(h * r)))
    c.paste(im.resize((nw, nh), Image.LANCZOS), ((size - nw) // 2, (size - nh) // 2))
    v = np.asarray(c, dtype=np.float32).ravel() / 255.0
    return v, float(w) / max(1.0, float(h))


def load_font_templates(pairs, font_names, size=160, vec=36, scales=None):
    """{font: [(label, vec, ar), ...]}；字体文件缺失时跳过。

    scales：可选横向压缩比例（如和弦字形在原谱里被水平压窄），
    对同一字形按比例缩窄后分别生成模板，ar 随模板实际宽高比记录。"""
    out = {}
    for fn in font_names:
        fp = os.path.join(FONT_DIR, fn)
        if not os.path.exists(fp):
            continue
        try:
            f = ImageFont.truetype(fp, size)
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
                if not b2:
                    continue
                base = t.crop(b2)
                for sc in (scales or (1.0,)):
                    if sc == 1.0:
                        im = base
                    else:
                        im = base.resize((max(1, int(round(base.width * sc))), base.height), Image.LANCZOS)
                    v, ar = norm_glyph(im, vec)
                    T.append((lab, v, ar))
            except Exception:
                pass
        if T:
            out[fn] = T
    return out


def comp_crop(c):
    """连通域 → 反色 PIL 灰度图（黑字形白底）"""
    return Image.fromarray((~c['mask']).astype(np.uint8) * 255)


def classify_candidates(im, templates, topk=3, ar_w=0.10):
    """返回 [(label, dist, conf)] 按距离升序；conf 由距离与次佳余量合成。"""
    v, ar = norm_glyph(im)
    best = {}
    for lab, tv, tar in templates:
        d = float(np.abs(v - tv).mean()) + ar_w * min(abs(ar - tar), 1.5)
        if lab not in best or d < best[lab]:
            best[lab] = d
    ranked = sorted(best.items(), key=lambda kv: kv[1])[:topk]
    out = []
    if not ranked:
        return out
    d1 = ranked[0][1]
    d2 = ranked[1][1] if len(ranked) > 1 else d1 + 0.5
    for lab, d in ranked:
        conf = max(0.0, min(1.0, 1.0 - d / 0.42)) * 0.6 + max(0.0, min(1.0, (d2 - d) / 0.25)) * 0.4
        out.append((lab, d, round(conf, 3)))
    return out


def classify(im, templates):
    r = classify_candidates(im, templates, topk=1)
    return (r[0][1], r[0][0], r[0][2]) if r else (1.0, '?', 0.0)


def merge_templates(maps, keys=None):
    """把 {font:[(lab,vec,ar)]} 合并成一个模板列表。"""
    out = []
    for k in (keys or maps.keys()):
        out.extend(maps.get(k, []))
    return out


class TemplateSet:
    """向量化字形模板集：距离 = 归一灰度 L1 + 宽高比惩罚。"""

    def __init__(self, entries, ar_w=0.06):
        self.entries = entries
        self.labels = [e[0] for e in entries]
        self.ar_w = ar_w
        if entries:
            self.M = np.stack([e[1] for e in entries]).astype(np.float32)
            self.ar = np.array([e[2] for e in entries], dtype=np.float32)
        else:
            self.M = np.zeros((0, 36 * 36), dtype=np.float32)
            self.ar = np.zeros((0,), dtype=np.float32)
        self._unique = sorted(set(self.labels))

    def __len__(self):
        return len(self.entries)

    def classify(self, im, topk=3):
        if not len(self.entries):
            return []
        v, ar = norm_glyph(im)
        d = np.abs(self.M - v).mean(axis=1) + self.ar_w * np.minimum(np.abs(self.ar - ar), 1.5)
        best = {}
        for lab, dist in zip(self.labels, d.tolist()):
            if lab not in best or dist < best[lab]:
                best[lab] = dist
        ranked = sorted(best.items(), key=lambda kv: kv[1])[:topk]
        out = []
        if not ranked:
            return out
        d1 = ranked[0][1]
        d2 = ranked[1][1] if len(ranked) > 1 else d1 + 0.3
        for lab, dist in ranked:
            conf = max(0.0, min(1.0, 1.0 - dist / 0.34)) * 0.6 + \
                   max(0.0, min(1.0, (d2 - dist) / 0.20)) * 0.4
            out.append((lab, round(float(dist), 4), round(float(conf), 3)))
        return out
