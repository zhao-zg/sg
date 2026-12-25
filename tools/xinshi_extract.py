# -*- coding: utf-8 -*-
"""《新詩_新歌_2022》真文本白版提取：定位 → 切分单页 PDF → JianPu 文本解码 → 白版-提取 JSON。

用法：
  python -X utf8 tools/xinshi_extract.py [--pdf PATH] [--books q,c,x] [--dry-run] [--limit N]

产物：
  resource/white/xs_split/<letter>/<stem>.pdf          选中版面的单页 PDF（来源页可追溯）
  resource/jianpu-json/白版-提取/<书>/<stem>.json      与 white_extract 同构的 v2 提取结果
  resource/jianpu-json/_xinshi_manifest.json           本次提取清单（页码/调/和弦键/对齐率/旧文件统计）

设计：
  * 目录/页码：页标题首行数字可从文本层直接解出（可读页是 ASCII 数字；乱码页是
    DFLiSong 字体子集编码 chr(9+d)，d=0..9），按四张章节扉页照片切分红本/蓝本/新歌颂咏/其他。
  * 候选曲目：按现库 songs/*.json 的标题在目录文本里匹配得到（与 2026-12-21 评估报告同口径），
    再把「章节+条目号」落到页码组；每首歌 1~3 个调/变调夹版本，逐页解码后与蓝版第一段
    音符流比对，选对齐率最高且优先「非变调夹、调号与蓝版一致」的版本。
  * 和弦：页面印的是该版面的调（变调夹版为括号内指法调）；若与蓝版 meta.key 不同，
    把和弦移调到蓝版调，保证 vj 和弦与 meta.key 口径一致。
  * 旧提取结果先备份到 .temp/xinshi_backup/白版-提取/<书>/<stem>.json（仅首次）。
"""
import argparse
import collections
import copy
import difflib
import hashlib
import json
import re
import shutil
import sys
import time
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for p in (ROOT / '.temp' / 'pylibs', ROOT / 'tools'):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

import pymupdf

from white_extract import jianpu_text as JT
from white_extract import text as T

try:
    from zhconv import convert as _zh
except ImportError:
    _zh = None

SONGS_DIR = ROOT / 'src' / 'static' / 'songs'
SRC = ROOT / 'resource' / 'jianpu-json'
OUT_VEC = SRC / '白版-提取'
SPLIT_DIR = ROOT / 'resource' / 'white' / 'xs_split'
BACKUP_DIR = ROOT / '.temp' / 'xinshi_backup' / '白版-提取'
MANIFEST = SRC / '_xinshi_manifest.json'
DEFAULT_PDF = ROOT / 'resource' / 'white' / 'xinshi' / '新詩_新歌_2022.pdf'

BOOK_LETTER = {'q': '青年诗歌', 'c': '唱诗人', 'x': '新歌颂咏'}
LETTER_BOOK = {v: k for k, v in BOOK_LETTER.items()}

# 四张章节扉页照片的起始页（本 PDF 固定版式，md5 校验会记入清单）
DIV_PAGES = [6, 132, 307, 482]
SECTIONS = ['红本', '蓝本', '新歌颂咏', '其他']

# 新歌颂咏 143–156 目前没有白版 PDF：对应红本 001–013、015
X_RED_MAP = {
    '143': '001', '144': '002', '145': '003', '146': '004', '147': '005',
    '148': '006', '149': '007', '150': '008', '151': '009', '152': '010',
    '153': '011', '154': '012', '155': '013', '156': '015',
}

# 标题匹配为「包含匹配」而目录条目号取不到时的人工订正（已核对目录文本）
FIX = {
    ('q', '068'): ('红本', '041'),   # 新耶路撒冷－涌流之三一神的目的地
    ('q', '077'): ('红本', '038'),   # 新耶路撒冷－永远的锡安山
    ('q', '023'): ('其他', '209'),   # 诗篇廿三篇(耶和华是我的牧者)
    ('q', '188'): ('其他', '209'),
    ('q', '179'): ('新歌颂咏', '045'),  # 耶稣－我最知心的朋友
}
SKIP = {('q', '116'), ('q', '115')}  # 你的爱 ← 误中「感谢你的爱(台)」；
# 锡安大道 ← 目录里只有「同走锡安大道」（不同歌词，非同一首），不匹配

# 未编号「其他」歌曲所在页段（p483 起至 201 号之前）
OTHER_UNNUM_RANGE = (483, 568)

PITCH = {'C': 0, 'C#': 1, 'Db': 1, 'D': 2, 'D#': 3, 'Eb': 3, 'E': 4, 'F': 5, 'F#': 6,
         'Gb': 6, 'G': 7, 'G#': 8, 'Ab': 8, 'A': 9, 'A#': 10, 'Bb': 10, 'B': 11}
SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']


def norm(s):
    if _zh:
        s = _zh(unicodedata.normalize('NFKC', s), 'zh-cn')
    else:
        s = unicodedata.normalize('NFKC', s)
    s = re.sub(r'[\s\u3000·,，.。、()（）!！?？:：;；\-—–~～"“”\'‘’—－/]', '', s)
    return s.lower()


def canon_key(k):
    if not k:
        return None
    s = str(k).strip().replace('♭', 'b').replace('♯', '#').replace('降', 'b').replace('升', '#')
    m = re.match(r'^([A-Ga-g])([#b])?$', s)
    if m:
        return m.group(2) + m.group(1).upper() if m.group(2) else m.group(1).upper()
    m = re.match(r'^([b#]?)([A-Ga-g])$', s)
    if not m:
        return None
    return m.group(1) + m.group(2).upper()


def key_pc(k):
    ck = canon_key(k)
    if not ck:
        return None
    s = (ck[1] + ck[0]) if ck[0] in 'b#' else ck
    return PITCH.get(s)


def _spell(pc, flat):
    return (FLAT_NAMES if flat else SHARP_NAMES)[pc % 12]


def transpose_chord(c, delta, flat=False):
    """和弦根音（含斜杠低音）移调 delta 半音；保留后缀写法。"""
    if not c or not delta:
        return c
    m = re.match(r'^([A-G][#b]?)(.*)$', c)
    if not m:
        return c

    def shift(tok):
        if tok not in PITCH:
            return tok
        return _spell(PITCH[tok] + delta, flat)

    root, rest = shift(m.group(1)), m.group(2)
    if '/' in rest:
        pre, bass = rest.rsplit('/', 1)
        mb = re.match(r'^([A-G][#b]?)$', bass)
        if mb:
            rest = pre + '/' + shift(bass)
    return root + rest


# ---------------- 目录/页码定位 ----------------

def dec_title_num(t):
    """页标题首行 → 曲号（'001' / '301e'）。乱码页用 chr(9+d) 编码数字。"""
    t = t.lstrip(' ')
    m = re.match(r'^(\d{3}e?)', t)
    if m:
        return m.group(1)
    res = ''
    for ch in t:
        o = ord(ch)
        if 9 <= o <= 18 and len(res) < 3:
            res += str(o - 9)
        elif res:
            break
    if len(res) == 3:
        return res
    return ''


def section_of_page(p):
    cur = None
    if p <= DIV_PAGES[0]:
        return 'front'
    for name, d in zip(SECTIONS, DIV_PAGES):
        if p > d:
            cur = name
    return cur


def build_page_index(doc):
    """页 → {num, title, sec, key, capo, time, kind}；并返回 (sec,num) → [pages]。"""
    pages = {}
    groups = collections.defaultdict(list)
    for i, pg in enumerate(doc):
        p = i + 1
        sec = section_of_page(p)
        if sec == 'front':
            continue
        # 标题（顶部大字号 DFLiSong / 其他字体）
        d = pg.get_text('dict')
        cands = []
        for b in d['blocks']:
            for l in b.get('lines', []):
                for s in l['spans']:
                    t = s['text']
                    if t.strip() and s['bbox'][1] < 70 and s['size'] >= 15.5:
                        cands.append((round(s['bbox'][1], 1), s['text']))
        cands.sort()
        num = ''
        for _, t in cands:
            if 'Guitar' in t:
                continue
            num = dec_title_num(t)
            if num:
                break
        hdr = JT._parse_header(pg)
        jp = JT.has_jianpu_text(pg)
        pages[p] = {'num': num, 'sec': sec, 'header': hdr, 'hasJP': jp,
                    'notes': sum(len(s['notes']) for s in JT.decode_page(pg)[0]) if jp else 0}
        if num:
            groups[(sec, num)].append(p)
    return pages, groups


def parse_toc(doc):
    """目录（p2–5）规范化全文 + 四节起点位置。"""
    raw = '\n'.join(doc[i].get_text('text') for i in range(1, 5))
    raw = norm(raw)
    pos = {}
    for k in ['红本', '蓝本', '新歌颂咏', '其他']:
        i = raw.find(k)
        if i < 0:
            raise RuntimeError('目录缺少章节标记: ' + k)
        pos[k] = i
    return raw, pos


def toc_loc(raw, pos, idx):
    sec = '红本'
    for k in ['蓝本', '新歌颂咏', '其他']:
        if idx >= pos[k]:
            sec = k
    pre = raw[max(0, idx - 14):idx]
    m = re.search(r'(\d{2,4}e?(?:-\d+)?)$', pre)
    if not m:
        return sec, ''
    num = m.group(1)
    if re.fullmatch(r'\d{4}', num):
        # 目录里 X-1 副本条目连写成 4 位（2221=222-1 壮年班）：拆回曲号+副本号，
        # 否则尾 3 位被当成曲号（2221→221，q/206 误中「我往那里去躲避你的灵」）
        num = num[:3] + '-' + num[3]
    return sec, num


def match_toc_title(raw, pos, title):
    """标题 → [(sec, num, strong)]。"""
    nt = norm(title)
    if len(nt) < 3:
        return []
    out = []
    for m in re.finditer(re.escape(nt), raw):
        i = m.start()
        b = raw[i - 1] if i > 0 else ''
        a = raw[i + len(nt)] if i + len(nt) < len(raw) else ''
        strong = (not b.isalpha()) and (not a.isalpha())
        sec, num = toc_loc(raw, pos, i)
        if num:
            out.append((sec, num, strong))
    out.sort(key=lambda x: not x[2])
    return out


# ---------------- 蓝版对照/评分 ----------------

_BLUE_CACHE = {}


def blue_first(book, stem):
    key = (book, stem)
    if key in _BLUE_CACHE:
        return _BLUE_CACHE[key]
    p = SRC / '蓝版' / book / (stem + '.json')
    res = None
    if p.exists():
        j = json.loads(p.read_text(encoding='utf-8'))
        syss = [s for s in (j.get('systems') or []) if s.get('notes')]
        if syss:
            vers = [s.get('verse') for s in syss]
            if any(v is not None for v in vers):
                v0 = vers[0]
                k = 0
                while k < len(vers) and vers[k] == v0:
                    k += 1
                if k >= 2:
                    syss = syss[:k]
            res = [n for s in syss for n in s['notes']]
    _BLUE_CACHE[key] = res
    return res


def blue_all(book, stem):
    """蓝版所有系统音符流（多节展开）；用于评估白版单遍谱面的对齐率。"""
    p = SRC / '蓝版' / book / (stem + '.json')
    if not p.exists():
        return None
    j = json.loads(p.read_text(encoding='utf-8'))
    syss = [s for s in (j.get('systems') or []) if s.get('notes')]
    if not syss:
        return None
    return [n for s in syss for n in s['notes']]


def blue_meta(book, stem):
    p = SRC / '蓝版' / book / (stem + '.json')
    if not p.exists():
        return {}
    return json.loads(p.read_text(encoding='utf-8')).get('meta') or {}


def seq_ratio(a, b):
    if not a or not b:
        return 0.0
    sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
    eq = sum(i2 - i1 for tag, i1, i2, j1, j2 in sm.get_opcodes() if tag == 'equal')
    return eq / len(a)


def score_against_blue(vj, bl):
    wn = [n['n'] for s in vj['systems'] for n in s['notes']]
    if not wn or not bl or not wn:
        return 0.0, 0.0, 0.0
    bn = [n.get('n') for n in bl]
    wo = [(n['n'], n.get('o', 0)) for s in vj['systems'] for n in s['notes']]
    bo = [(n.get('n'), n.get('o', 0) or 0) for n in bl]
    wu = [(n['n'], n.get('o', 0), n.get('u', 0)) for s in vj['systems'] for n in s['notes']]
    bu = [(n.get('n'), n.get('o', 0) or 0, n.get('u', 0) or 0) for n in bl]
    return seq_ratio(wn, bn), seq_ratio(wo, bo), seq_ratio(wu, bu)


def blue_stanza_len(bl):
    return len(bl) if bl else 0


# ---------------- 候选/页面选择/写出 ----------------

_TMP_DIR = ROOT / '.temp' / 'xinshi_tmp'
_PAGE_VJ = {}


def page_vj(doc, pn):
    """单页 vj（用临时单页 PDF 走 JT.extract_page，带缓存）。"""
    if pn in _PAGE_VJ:
        return _PAGE_VJ[pn]
    _TMP_DIR.mkdir(parents=True, exist_ok=True)
    tmp = _TMP_DIR / ('p%03d.pdf' % pn)
    if not tmp.exists():
        o = pymupdf.open()
        o.insert_pdf(doc, from_page=pn - 1, to_page=pn - 1)
        o.save(str(tmp))
    vj = JT.extract_page(tmp)
    _PAGE_VJ[pn] = vj
    return vj


def choose_edition(doc, pages, book, stem, target_key):
    """在候选版本页中选一页；返回 (page_no, vj, info) 或 None。"""
    bl = blue_all(book, stem)
    target_pc = key_pc(target_key) if target_key else None
    cand = []
    for pn in pages:
        vj = page_vj(doc, pn)
        if vj.get('status') == 'failed' or not vj.get('systems'):
            continue
        hdr = vj.get('header') or {}
        chord_key = hdr.get('shapeKey') if (hdr.get('capo') and hdr.get('shapeKey')) else hdr.get('key')
        rn = ro = ru = 0.0
        if bl:
            rn, ro, ru = score_against_blue(vj, bl)
        cpc = key_pc(chord_key) if chord_key else None
        same_key = (target_pc is not None and cpc is not None and target_pc == cpc)
        cand.append({'page': pn, 'vj': vj, 'rn': rn, 'ro': ro, 'ru': ru,
                     'chordKey': chord_key, 'capo': bool(hdr.get('capo')), 'sameKey': same_key})
    if not cand:
        return None
    if bl:
        best_rn = max(c['rn'] for c in cand)
        if best_rn < 0.80:
            return {'page': None, 'skip': 'low_align', 'best_rn': best_rn, 'cand': cand}
        elig = [c for c in cand if c['rn'] >= best_rn - 0.03]
    else:
        elig = cand
    elig.sort(key=lambda c: (c['capo'], 0 if c['sameKey'] else 1, -c['rn'], -c['ru'], c['page']))
    return elig[0]


def apply_transpose(vj, delta, flat, target_key, chord_key):
    """把 vj 的 chords 移调 delta 半音（保留索引与置信度）。"""
    if not delta:
        return 0
    n = 0
    for s in vj.get('systems') or []:
        for ch in s.get('chords') or []:
            c2 = transpose_chord(ch.get('c'), delta, flat)
            if ch.get('alt'):
                ch['alt'] = transpose_chord(ch['alt'], delta, flat)
            if c2 and c2 != ch.get('c'):
                ch['c'] = c2
                n += 1
    return n


def load_manifest():
    if MANIFEST.exists():
        try:
            return json.loads(MANIFEST.read_text(encoding='utf-8'))
        except Exception:
            pass
    return {}


def backup_once(book, stem):
    dst = BACKUP_DIR / book / (stem + '.json')
    if dst.exists():
        return False
    src = OUT_VEC / book / (stem + '.json')
    if src.exists():
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
    return True


def write_split(doc, pn, letter, stem):
    d = SPLIT_DIR / letter
    d.mkdir(parents=True, exist_ok=True)
    out = d / (stem + '.pdf')
    o = pymupdf.open()
    o.insert_pdf(doc, from_page=pn - 1, to_page=pn - 1)
    o.save(str(out))
    return out


# ---------------- 主流程 ----------------

def collect_candidates(doc, pages, groups, toc_raw, toc_pos, books):
    """候选列表：{'letter','stem','title','way','pairs':[(sec,num)],'pages':[...]}。

    同名曲可能在多个章节出现（如「我们是一家人」），把所有匹配到的目录条目都作为候选，
    由后续与蓝版音符流的对齐率挑选正确的一幕。"""
    cand = []
    skipped = []
    for letter in books:
        book = BOOK_LETTER[letter]
        songs = json.loads((SONGS_DIR / (book + '.json')).read_text(encoding='utf-8')).get('songs') or []
        for s in songs:
            stem = Path(s['path']).stem
            if (letter, stem) in SKIP:
                continue
            title = s.get('title') or ''
            pairs = []
            if letter == 'x':
                red = X_RED_MAP.get(stem)
                if red and groups.get(('红本', red)):
                    cand.append({'letter': letter, 'book': book, 'stem': stem, 'title': title,
                                 'way': 'x_red_map', 'pairs': [('红本', red)]})
                continue
            for (s2, n2, strong) in match_toc_title(toc_raw, toc_pos, title):
                if groups.get((s2, n2)) and (s2, n2) not in pairs:
                    pairs.append((s2, n2))
            fx = FIX.get((letter, stem))
            if fx and groups.get(fx) and fx not in pairs:
                pairs.insert(0, fx)
            if pairs:
                cand.append({'letter': letter, 'book': book, 'stem': stem, 'title': title,
                             'way': 'toc', 'pairs': pairs[:6]})
                continue
            # 兜底：其他未编号页段内用蓝版音符流找页（要求长度相符且连串一致）
            bl = blue_first(book, stem)
            if bl:
                bd = ''.join(str(n.get('n')) for n in bl)
                hits = []
                for pn in range(OTHER_UNNUM_RANGE[0], OTHER_UNNUM_RANGE[1] + 1):
                    pg = pages.get(pn)
                    if not pg or not pg['hasJP']:
                        continue
                    vj = page_vj(doc, pn)
                    wn = ''.join(str(n['n']) for s in vj['systems'] for n in s['notes'])
                    if len(wn) < 0.55 * len(bd) or len(wn) > 1.35 * len(bd):
                        continue
                    r = seq_ratio(list(wn), list(bd))
                    if r >= 0.92:
                        hits.append((r, pn))
                if hits:
                    hits.sort(reverse=True)
                    if len(hits) == 1 or hits[0][0] - hits[1][0] >= 0.02 or hits[0][0] >= 0.99:
                        cand.append({'letter': letter, 'book': book, 'stem': stem, 'title': title,
                                     'way': 'unnumbered_fallback', 'pairs': [('其他', '')],
                                     'pages': [hits[0][1]], 'matchr': hits[0][0]})
                        continue
            skipped.append((letter, stem, title))
    for x in skipped:
        print('    [未匹配] %s/%s %s' % x)
    return cand


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument('--pdf', default=str(DEFAULT_PDF))
    ap.add_argument('--books', default='q,c,x')
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--limit', type=int, default=0)
    args = ap.parse_args()

    pdf_path = Path(args.pdf)
    if not pdf_path.exists():
        sys.exit('找不到源 PDF：%s（可用 --pdf 指定）' % pdf_path)
    books = [b.strip() for b in args.books.split(',') if b.strip() in BOOK_LETTER]
    t0 = time.time()
    doc = pymupdf.open(str(pdf_path))
    md5 = hashlib.md5(pdf_path.read_bytes()).hexdigest()
    print('=== 《新詩_新歌》文本白版提取  pdf=%s  pages=%d  md5=%s' % (pdf_path.name, len(doc), md5[:12]))
    print('    分节扉页页号校验：', [p for p in DIV_PAGES if p <= len(doc)])

    pages, groups = build_page_index(doc)
    toc_raw, toc_pos = parse_toc(doc)
    cand = collect_candidates(doc, pages, groups, toc_raw, toc_pos, books)
    by_letter = collections.Counter(c['letter'] for c in cand)
    print('    候选：', dict(by_letter), ' 共', len(cand))
    if args.limit:
        cand = cand[:args.limit]

    manifest = load_manifest()
    if manifest.get('pdf_md5') and manifest.get('pdf_md5') != md5:
        manifest = {}
    manifest.update({'pdf': str(pdf_path.relative_to(ROOT)) if pdf_path.is_relative_to(ROOT) else str(pdf_path),
                     'pdf_md5': md5, 'pages': len(doc), 'divider_pages': DIV_PAGES,
                     'generated': time.strftime('%Y-%m-%d %H:%M:%S')})
    items = manifest.setdefault('items', {})

    stats = collections.Counter()
    rows = []
    for c in cand:
        letter, book, stem = c['letter'], c['book'], c['stem']
        pl, pg_pair = [], {}
        for (s2, n2) in c['pairs']:
            src_pages = c.get('pages') if (n2 == '' and c.get('pages')) else groups.get((s2, n2), [])
            for p in src_pages:
                if p not in pl:
                    pl.append(p)
                    pg_pair[p] = (s2, n2)
        if not pl:
            stats['no_page'] += 1
            rows.append((letter, stem, c['title'], 'no_page', '', '', '', ''))
            continue
        bm = blue_meta(book, stem)
        target_key = canon_key(bm.get('key'))
        sel = choose_edition(doc, pl, book, stem, target_key)
        if not sel or sel.get('skip'):
            stats['skip_align'] += 1
            rows.append((letter, stem, c['title'], sel.get('skip') if sel else 'decode_failed',
                         sel.get('best_rn') if sel else '', ','.join(map(str, pl)), '', ''))
            continue
        pn = sel['page']
        sec, num = pg_pair.get(pn, c['pairs'][0])
        how = c['way']
        vj = copy.deepcopy(sel['vj'])
        hdr = vj.get('header') or {}
        chord_key = sel['chordKey']
        chord_pc = key_pc(chord_key) if chord_key else None
        target_pc = key_pc(target_key) if target_key else None
        delta = 0
        if target_pc is not None and chord_pc is not None:
            delta = (target_pc - chord_pc) % 12
            if delta > 6:
                delta -= 12
        n_trans = apply_transpose(vj, delta, flat=('b' in (target_key or '')), target_key=target_key, chord_key=chord_key) if delta else 0
        out_key = target_key or chord_key
        meta = {}
        if out_key:
            meta['key'] = out_key
        if hdr.get('mode'):
            meta['mode'] = hdr['mode']
        if hdr.get('time'):
            meta['time'] = hdr['time']
        if meta:
            vj['meta'] = meta
        vj['stem'] = stem
        vj['book'] = book
        vj['extractor'] = 'xinshi-text-v1'
        vj['src'] = {
            'pdf': manifest['pdf'], 'page': pn, 'section': sec, 'tocNo': num,
            'editionKey': hdr.get('key'), 'capo': bool(hdr.get('capo')),
            'shapeKey': hdr.get('shapeKey'), 'chordKey': chord_key,
            'targetKey': target_key, 'transpose': delta,
            'match': {'n': round(sel['rn'], 3), 'no': round(sel['ro'], 3), 'nou': round(sel['ru'], 3)},
            'matchHow': how, 'editions': pl,
        }
        n_notes = sum(len(s.get('notes') or []) for s in vj['systems'])
        n_chords = sum(len(s.get('chords') or []) for s in vj['systems'])
        item = {'letter': letter, 'book': book, 'stem': stem, 'title': c['title'],
                'srcPage': pn, 'section': sec, 'tocNo': num, 'how': how,
                'editions': pl, 'status': vj.get('status'), 'notes': n_notes, 'chords': n_chords,
                'editionKey': hdr.get('key'), 'capo': bool(hdr.get('capo')), 'shapeKey': hdr.get('shapeKey'),
                'chordKey': chord_key, 'targetKey': target_key, 'transpose': delta, 'transposedChords': n_trans,
                'match': {'n': round(sel['rn'], 3), 'no': round(sel['ro'], 3), 'nou': round(sel['ru'], 3)}}
        stats[letter + '_ok'] += 1
        if not n_chords:
            stats['no_chord'] += 1
        rows.append((letter, stem, c['title'], 'ok', pn, n_notes, n_chords, n_trans))
        if args.dry_run:
            items['%s/%s' % (letter, stem)] = item
            continue
        # 备份旧 vj（仅首次）
        old_p = OUT_VEC / book / (stem + '.json')
        if old_p.exists() and backup_once(book, stem):
            try:
                oj = json.loads((BACKUP_DIR / book / (stem + '.json')).read_text(encoding='utf-8'))
                item['prev'] = {'source': oj.get('source'), 'status': oj.get('status'),
                                'notes': sum(len(s.get('notes') or []) for s in (oj.get('systems') or [])),
                                'chords': sum(len(s.get('chords') or []) for s in (oj.get('systems') or []))}
            except Exception:
                pass
        sp = write_split(doc, pn, letter, stem)
        item['splitPdf'] = str(sp.relative_to(ROOT)).replace('\\', '/')
        item['splitMd5'] = hashlib.md5(sp.read_bytes()).hexdigest()
        vj['pdfMd5'] = item['splitMd5']
        old_p.parent.mkdir(parents=True, exist_ok=True)
        old_p.write_text(json.dumps(vj, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
        items['%s/%s' % (letter, stem)] = item

    if not args.dry_run:
        MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding='utf-8')
    print('=== 完成，用时 %.1fs；统计：%s' % (time.time() - t0, dict(stats)))
    bad = [r for r in rows if r[3] != 'ok']
    if bad:
        print('  未写入/需关注：')
        for r in bad[:60]:
            print('   ', r)
    return 0


if __name__ == '__main__':
    main()