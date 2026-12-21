# -*- coding: utf-8 -*-
"""从《01 整编本诗歌(大本+补充本+儿童诗歌).pdf》的电子排版儿童诗歌页提取简谱音符与和弦。

儿童诗歌位于该 PDF 约第 1433–1626 页（目录「兒童詩歌」到索引前），为矢量文字排版：
- 歌词/标题：DFLiSong（文本正常）；
- 简谱：JianPuRomanNew 自定义编码（a=1,s=2,d=3,f=4,g=5,h=6,j=7,k=0；
  零宽修饰符 z/v/m=低八度点，r=高八度点，其余为减时线/连线等）；
- 和弦：TimesNewRoman 品红色（0xff33cc），文本层是正常和弦字母。
输出与「白版-矢量」一致的 {systems:[{notes:[{n,o}],chords:[{c,i}]}]} JSON，
由 pack-jianpu.py 的 apply_vector_chords 按音高序列对齐合入蓝版谱面。

用法：python -X utf8 tools/extract_zb_children.py [--pdf <路径>]
"""
import sys, os, re, json, collections, difflib
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / 'resource' / 'jianpu-json'
OUT_DIR = SRC / '白版-矢量' / '儿童诗歌'
BLUE_DIR = SRC / '蓝版' / '儿童诗歌'
DEFAULT_PDF = r'C:\Users\zzg\Desktop\01 整编本诗歌(大本+补充本+儿童诗歌).pdf'
import pymupdf

BASE = {'a': 1, 's': 2, 'd': 3, 'f': 4, 'g': 5, 'h': 6, 'j': 7, 'k': 0}
LOW_MARKS = set('zvm')
HIGH_MARKS = set('r')
CHORD_COLORS = {0xff33cc, 0xff339a}
CHORD_OK_RE = re.compile(
    r'^[A-G][#b]?(?:m|M|maj|min|dim|aug|sus|add|no|\+|m7|maj7|m9|m6|m11|m13|m7b5|dim7|7m)?'
    r'(?:5|6|7|9|11|13)?(?:sus2|sus4)?(?:add[0-9]{1,2})?(?:/[A-G][#b]?)?$'
)


def extract_spans(raw):
    out = []
    for b in raw['blocks']:
        for l in b.get('lines', []):
            for s in l['spans']:
                out.append(s)
    return out


def parse_notes(span):
    """一行的 JianPuRomanNew 音符：返回 [{n,o,x}]，x 为字符中心。"""
    marks_by_x = collections.defaultdict(list)
    for c in span['chars']:
        ch = c['c']; x = round(c['origin'][0], 2)
        if ch == ' ' or ch in BASE or ch in ';’‘/':
            continue
        # 仅零宽/组合修饰符按同一 x 归属到音符（按位置分组）
        marks_by_x[x].append(ch)
    notes = []
    for c in span['chars']:
        ch = c['c']
        if ch not in BASE:
            continue
        x = round(c['origin'][0], 2)
        marks = ''.join(marks_by_x.get(x, []))
        o = 1 if any(m in HIGH_MARKS for m in marks) else (-1 if any(m in LOW_MARKS for m in marks) else 0)
        cx = (c['bbox'][0] + c['bbox'][2]) / 2.0
        notes.append({'n': BASE[ch], 'o': o, 'x': cx})
    return notes


def parse_chord_tokens(span_chars):
    """按 x 排序并把相邻字符拼成和弦 token；span_chars: [(origin_x, right_x, y, size, ch)]"""
    if not span_chars:
        return []
    chars = sorted(span_chars, key=lambda t: t[0])
    tokens = []
    cur = None
    for ox, rx, y, size, ch in chars:
        if cur is None:
            cur = {'chars': [(ox, rx, y, size, ch)], 'rx': rx}
        elif ox - cur['rx'] <= 8.0:
            cur['chars'].append((ox, rx, y, size, ch))
            cur['rx'] = max(cur['rx'], rx)
        else:
            tokens.append(cur)
            cur = {'chars': [(ox, rx, y, size, ch)], 'rx': rx}
    if cur is not None:
        tokens.append(cur)
    out = []
    for t in tokens:
        txt = ''.join(c[4] for c in t['chars'])
        # 双记谱 A(C)/F#m(Am) 只取括号外
        txt = re.sub(r'\([^)]*\)', '', txt).split('(')[0].rstrip('-')
        if re.match(r'^b[A-G]', txt):
            txt = txt[1] + 'b' + txt[2:]
        x0 = min(c[0] for c in t['chars'])
        x1 = max(c[1] for c in t['chars'])
        main_ys = [c[2] for c in t['chars'] if c[3] >= 14]
        my = sum(main_ys) / len(main_ys) if main_ys else sum(c[2] for c in t['chars']) / len(t['chars'])
        out.append({'txt': txt, 'x': (x0 + x1) / 2.0, 'y': my})
    return out


def extract_block(raw, spans, y0, y1):
    # 系统 = block 内的 JianPuRomanNew 文本行
    jp_spans = [s for s in spans if s['font'].startswith('JianPu') and y0 <= s['bbox'][1] < y1]
    jp_spans.sort(key=lambda s: s['bbox'][1])
    systems = []
    for s in jp_spans:
        notes = parse_notes(s)
        if not notes:
            continue
        note_y = None
        ys = [c['origin'][1] for c in s['chars'] if c['c'] in BASE]
        if ys:
            note_y = sum(ys) / len(ys)
        systems.append({'notes': notes, 'y': note_y if note_y is not None else s['bbox'][1], 'chords': []})
    if not systems:
        return []
    # 和弦字符（品红色 TimesNewRoman），按垂直行聚类后切 token
    cchars = []
    for s in spans:
        if s.get('color') not in CHORD_COLORS:
            continue
        if not s['font'].startswith(('TimesNewRoman', 'PMingLiU')):
            continue
        yy = s['bbox'][1]
        if not (y0 - 5 <= yy < y1):
            continue
        for c in s['chars']:
            ch = c['c']
            if ch.strip() == '':
                continue
            b = c['bbox']
            cchars.append((c['origin'][0], b[2] if b[2] > c['origin'][0] else c['origin'][0] + 8, c['origin'][1], s['size'], ch))
    cchars.sort(key=lambda t: t[2])
    rows = []
    for t in cchars:
        if rows and abs(t[2] - rows[-1][0]) <= 11.0:
            rows[-1][1].append(t)
            rows[-1][0] = (rows[-1][0] * (len(rows[-1][1]) - 1) + t[2]) / len(rows[-1][1])
        else:
            rows.append([t[2], [t]])
    for _ry, row_chars in rows:
        for tok in parse_chord_tokens(row_chars):
            txt = tok['txt']
            if not CHORD_OK_RE.match(txt):
                continue
            # 匹配到最近的下方系统（和弦在音符行上方）
            best_sys = None
            for sy in systems:
                dy = sy['y'] - tok['y']
                if 4 <= dy <= 60 and (best_sys is None or dy < best_sys[0]):
                    best_sys = (dy, sy)
            if best_sys is None:
                continue
            sy = best_sys[1]
            notes = sy['notes']
            spacing = None
            if len(notes) >= 2:
                xs = [n['x'] for n in notes]
                diffs = sorted(b - a for a, b in zip(xs, xs[1:]) if 0 < b - a < 40)
                if diffs:
                    spacing = diffs[len(diffs) // 2]
            tol = (0.75 * spacing) if spacing else 22.0
            best_i, best_d = None, 1e9
            for i, n in enumerate(notes):
                dd = abs(tok['x'] - n['x'])
                if dd < best_d:
                    best_d, best_i = dd, i
            if best_i is not None and best_d <= tol:
                if all(c['i'] != best_i for c in sy['chords']):
                    sy['chords'].append({'c': txt, 'i': best_i})
    return systems


def blue_pitch(stem):
    p = BLUE_DIR / (stem + '.json')
    if not p.exists():
        return None
    try:
        j = json.load(open(p, encoding='utf-8'))
    except Exception:
        return None
    return [(n['n'], n.get('o', 0) or 0) for s in (j.get('systems') or []) for n in s.get('notes') or []]


def ratio_align(wn, bn):
    if not wn or not bn:
        return 0.0
    sm = difflib.SequenceMatcher(None, wn, bn[:len(wn) + 24], autojunk=False)
    matched = sum(i2 - i1 for tag, i1, i2, j1, j2 in sm.get_opcodes() if tag == 'equal')
    return matched / len(wn)


def main():
    pdf = DEFAULT_PDF
    if '--pdf' in sys.argv:
        pdf = sys.argv[sys.argv.index('--pdf') + 1]
    doc = pymupdf.open(pdf)
    toc = doc.get_toc(simple=True)
    # 儿童诗歌页码范围（回退固定页段）
    start_page = None
    end_page = None
    for i, (lvl, title, page) in enumerate(toc):
        if '兒童詩歌' in title and lvl == 1:
            start_page = page
            for j in range(i + 1, len(toc)):
                if '索引' in toc[j][1]:
                    end_page = toc[j][2] - 1
                    break
            break
    if not start_page or not end_page:
        start_page, end_page = 1433, 1626
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    # 重建本目录（仅此脚本产物，替换旧 OCR 结果）
    for old in OUT_DIR.glob('*.json'):
        old.unlink()
    stats = collections.Counter()
    for pi in range(start_page - 1, end_page):
        pg = doc[pi]
        raw = pg.get_text('rawdict')
        spans = extract_spans(raw)
        tlines = []
        for s in spans:
            if not s['font'].startswith('DFLiSong') or s['size'] < 18:
                continue
            txt = ''.join(c['c'] for c in s['chars']).strip()
            if not txt:
                continue
            y = s['bbox'][1]
            if tlines and abs(tlines[-1][0] - y) <= 2.5:
                tlines[-1][1].append((s['bbox'][0], txt))
            else:
                tlines.append([y, [(s['bbox'][0], txt)]])
        titles = []
        for y, parts in tlines:
            txt = ' '.join(t for _, t in sorted(parts))
            m = re.search(r'(?<![/\d])(\d+)\s*$', txt)
            if not m:
                continue
            num = int(m.group(1))
            stem = ('%03d' % num) if num < 1000 else str(num)
            titles.append((y, stem, txt))
        titles.sort()
        seen = set()
        for ti, (y0, num, title) in enumerate(titles):
            if num in seen:
                continue
            seen.add(num)
            y1 = titles[ti + 1][0] if ti + 1 < len(titles) else 800
            systems = extract_block(raw, spans, y0, y1)
            if not systems:
                stats['no_notes'] += 1
                continue
            bn = blue_pitch(num)
            if not bn:
                stats['no_blue'] += 1
                print('SKIP no_blue', num, flush=True)
                continue
            # 超长 block（同页下一首无标题行）：取对齐率>=0.8的最长前缀系统组
            best_k, best_r = 0, 0.0
            for k in range(1, len(systems) + 1):
                wn = [(n['n'], n['o']) for s in systems[:k] for n in s['notes']]
                r = ratio_align(wn, bn)
                if r >= 0.8:
                    best_k, best_r = k, r
            if best_k == 0:
                stats['low_ratio'] += 1
                full = [(n['n'], n['o']) for s in systems for n in s['notes']]
                print('SKIP low_ratio', num, round(ratio_align(full, bn), 3), flush=True)
                continue
            systems = systems[:best_k]
            out = []
            for s in systems:
                notes = []
                for n in s['notes']:
                    d = {'n': n['n']}
                    if n['o']:
                        d['o'] = n['o']
                    notes.append(d)
                if s['chords']:
                    out.append({'notes': notes, 'chords': s['chords']})
            # 保留全部系统（即使某些系统暂无和弦，供音高对齐）
            out = [{'notes': [({'n': n['n'], **({'o': n['o']} if n['o'] else {})}) for n in s['notes']],
                    'chords': s['chords']} for s in systems]
            if not any(s['chords'] for s in out):
                stats['no_chords'] += 1
                continue
            (OUT_DIR / (num + '.json')).write_text(
                json.dumps({'systems': out}, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
            stats['ok'] += 1
            stats['systems'] += len(out)
            stats['chords'] += sum(len(s['chords']) for s in out)
            stats['chorded_systems'] += sum(1 for s in out if s['chords'])
            if stats['ok'] <= 5 or stats['ok'] % 50 == 0:
                print('OK', num, 'ratio', round(best_r, 3), 'sys', len(out), 'chords', sum(len(s['chords']) for s in out), flush=True)
    # 「调同前首」的无谱页（无 JianPu 音符）：按蓝版音高序列完全相同复用已有曲子的矢量结果
    by_seq = {}
    for f in sorted(OUT_DIR.glob('*.json')):
        bp = blue_pitch(f.stem)
        if bp:
            by_seq.setdefault(tuple(bp), f)
    for f in sorted(BLUE_DIR.glob('*.json')):
        stem = f.stem
        if (OUT_DIR / (stem + '.json')).exists():
            continue
        bp = blue_pitch(stem)
        if not bp:
            continue
        src = by_seq.get(tuple(bp))
        if src is not None:
            (OUT_DIR / (stem + '.json')).write_bytes(src.read_bytes())
            stats['reuse_same_tune'] = stats.get('reuse_same_tune', 0) + 1
            print('REUSE same-tune', stem, '<-', src.stem, flush=True)
    print('stats', dict(stats))


if __name__ == '__main__':
    main()
