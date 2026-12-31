# -*- coding: utf-8 -*-
"""
convert-jianpu-legacy.py — 旧式「台湾福音书房」白版 PDF → raw 白版 JSON（首个模板：xuanji）

结构特征：
- 音符数字是矢量路径（不是字体文字），按字形轮廓模板匹配
- 减时线是音符下方的水平细线
- 小节线/附点/增时线多为 MingMedium/SimHei 文本层特殊字符（∣ ‧ －）
- 高/低音点是小方点矢量图形
- 歌词文本层按 x 最近音符对齐为 syls；多节歌词由 songs JSON 组装 verseTexts

用法：
  python -X utf8 tools/convert-jianpu-legacy.py \
    --book 唱诗人选辑 --pdf-dir .temp/legacy-pdfs/唱诗人选辑 \
    --out-dir resource/jianpu-json/白版/唱诗人选辑
"""
import sys, os, json, base64, io, re, argparse, collections
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, '.temp', 'pylibs'))
sys.path.insert(0, ROOT)
import pymupdf
import numpy as np
from PIL import Image

BAR_CH = set('│∣|Ɯǖ')
DOT_CH = set('·‧•Ć')
HOLD_CH = set('－—–-ů')
CJK_RE = re.compile(r'^[\u4e00-\u9fff]$')
PUNCT_RE = re.compile(r'^[，。、；：！？…—‘’“”（）·《》〈〉【】\s]+$')
CN_NUM = {'一':1,'二':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10}

def load_templates(family):
    p = os.path.join(ROOT, 'resource', 'jianpu-json', '_legacy_white_templates.json')
    data = json.load(open(p, encoding='utf-8'))[family]
    tpl = {}
    for k, b64 in data.items():
        im = Image.open(io.BytesIO(base64.b64decode(b64))).convert('L')
        v = np.asarray(im, dtype=np.float32) / 255.0
        tpl[int(k)] = v / (np.linalg.norm(v) + 1e-6)
    return tpl

def extract_pdf(path, tpl, *, with_positions=False):
    doc = pymupdf.open(path)
    systems = []
    for pno in range(len(doc)):
        pg = doc[pno]
        Z = 4.0
        pix = pg.get_pixmap(matrix=pymupdf.Matrix(Z, Z), colorspace=pymupdf.csGRAY)
        arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
        ink = 255 - arr
        def get_sub(r):
            x0 = max(0, int(r.x0 * Z) - 1); y0 = max(0, int(r.y0 * Z) - 1)
            x1 = min(arr.shape[1], int(r.x1 * Z) + 2); y1 = min(arr.shape[0], int(r.y1 * Z) + 2)
            if x1 <= x0 or y1 <= y0: return None
            sub = ink[y0:y1, x0:x1]
            ys, xs = np.where(sub > 60)
            if len(xs) == 0: return None
            return sub[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
        digits, dots, hlines, vlines = [], [], [], []
        arcs, glyphs, sharps = [], [], []
        for d in pg.get_drawings():
            r = d['rect']
            kinds = [it[0] for it in d.get('items', [])]
            # 三连音弧线（纯曲线、很矮、较宽）与小标记字形（如弧上方的「3」）
            if kinds and all(k == 'c' for k in kinds) and r.height <= 5.5 and r.width >= 12:
                arcs.append((r.x0, r.x1, r.y0, r.y1))
            if 3 <= r.width <= 5.5 and 5 <= r.height <= 8.5:
                glyphs.append(((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2))
            # 音符前的升号「♯」：纯直线绘制、黑色填充、比音符数字略高
            fill = d.get('fill')
            if kinds and set(kinds) == {'l'} and len(kinds) >= 20 and 3.8 <= r.width <= 7 \
                    and 9 <= r.height <= 14.5 and fill is not None and sum(fill) < 1.2:
                sharps.append(((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2))
            # 水平细线（减时线/增时线/长连线）收集每个 line 段
            if r.height < 2 and r.width > 1.5:
                segs = []
                for it in d['items']:
                    if it[0] == 'l':
                        p1, p2 = it[1], it[2]
                        if abs(p1.y - p2.y) < 2:
                            segs.append((min(p1.x, p2.x), max(p1.x, p2.x), (p1.y + p2.y) / 2))
                if segs:
                    hlines.extend(segs)
                elif (d.get('fill') is not None or d.get('color') is not None) \
                        and kinds and all(k == 're' for k in kinds):
                    hlines.append((r.x0, r.x1, (r.y0 + r.y1) / 2))
                continue
            # 全矢量版式的小节线（细高矩形）
            if r.width < 2.2 and r.height > 6:
                vlines.append(((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2, r.width, r.height))
                continue
            if not (0.5 <= r.width <= 40 and 0.5 <= r.height <= 40): continue
            sub = get_sub(r)
            if sub is None: continue
            # 小方点（高/低音点）
            if 0.8 <= r.width <= 6 and 0.8 <= r.height <= 6 and 0.45 <= r.width / max(r.height, 1e-6) <= 2.2:
                dots.append(((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2, r.width, r.height))
                continue
            im = Image.fromarray(sub).resize((20, 28), Image.LANCZOS)
            v = np.asarray(im, dtype=np.float32) / 255.0
            v = v / (np.linalg.norm(v) + 1e-6)
            best_num, best_sim = 0, 0.0
            for num, tv in tpl.items():
                s = float((v * tv).sum())
                if s > best_sim: best_sim, best_num = s, num
            if best_sim >= 0.84:
                digits.append({'num': best_num, 'x': (r.x0 + r.x1) / 2, 'y': (r.y0 + r.y1) / 2,
                               'h': r.height, 'w': r.width})
        # 合并同一 y 上首尾相接（或几乎相接）的水平线段：部分文档的减时线被升号等切成多段
        hlines.sort(key=lambda s: (s[2], s[0]))
        clusters = []
        for seg in hlines:
            if clusters and abs(clusters[-1]['y'] - seg[2]) <= 0.2:
                clusters[-1]['segs'].append(seg)
            else:
                clusters.append({'y': seg[2], 'segs': [seg]})
        merged_h = []
        for cl in clusters:
            cur = None
            for x0, x1, sy in sorted(cl['segs'], key=lambda s: s[0]):
                if cur is not None and x0 - cur[1] <= 0.5:
                    cur = (cur[0], max(cur[1], x1), cur[2])
                else:
                    if cur is not None: merged_h.append(cur)
                    cur = (x0, x1, sy)
            if cur is not None: merged_h.append(cur)
        hlines = merged_h
        # 按 y 聚谱行（相对音符高度容差）
        digits.sort(key=lambda g: g['y'])
        lines = []
        for g in digits:
            tol = max(3.0, 0.55 * g['h'])
            for line in lines:
                if abs(line['y'] - g['y']) <= tol:
                    line['gs'].append(g)
                    line['y'] = sum(x['y'] for x in line['gs']) / len(line['gs'])
                    break
            else:
                lines.append({'y': g['y'], 'gs': [g]})
        markers, syl_chars, tri_chars = [], [], []
        for b in pg.get_text('rawdict')['blocks']:
            if b.get('type') != 0: continue
            for l in b.get('lines', []):
                for s in l.get('spans', []):
                    for c in s.get('chars', []):
                        ch = c['c']; bb = c['bbox']
                        x = (bb[0] + bb[2]) / 2; y = (bb[1] + bb[3]) / 2
                        if ch in BAR_CH: markers.append(('bar', x, y))
                        elif ch in DOT_CH: markers.append(('dot', x, y))
                        elif ch in HOLD_CH: markers.append(('hold', x, y))
                        elif ch == '3' and s.get('size', 0) < 12: tri_chars.append((x, y))
                        elif CJK_RE.match(ch):
                            syl_chars.append((ch, x, y))
        for line in sorted(lines, key=lambda l: l['y']):
            gs = sorted(line['gs'], key=lambda g: g['x'])
            if len(gs) < 6: continue
            ly = sum(g['y'] for g in gs) / len(gs)
            nh = sorted(g['h'] for g in gs)[len(gs) // 2]
            nw = sorted(g['w'] for g in gs)[len(gs) // 2]
            # 升号「♯」归属：位于音符数字左侧、紧邻该音符
            acc_map = {}
            for acx, acy in sharps:
                if abs(acy - ly) > 0.7 * nh: continue
                cand = [(g['x'] - acx, i) for i, g in enumerate(gs)
                        if 0.25 * nh <= g['x'] - acx <= 2.4 * nh]
                if cand:
                    bdx, bi = min(cand)
                    if bi not in acc_map or bdx < acc_map[bi]: acc_map[bi] = bdx
            lm = [m for m in markers if abs(m[2] - ly) <= 1.6 * nh]
            dm = [0] * len(gs); hd = [0] * len(gs)
            # 三连音：位于谱行上方的弧线 + 弧心上方「3」小标记 + 弧线恰好覆盖 3 个音符
            trip_set = set()
            for ax0, ax1, ay0, ay1 in arcs:
                if not (ly - 2.4 * nh <= ay1 and ay0 <= ly - 0.35 * nh): continue
                acx = (ax0 + ax1) / 2
                has3 = any(abs(gx - acx) <= 0.8 * nh and ay0 - 1.3 * nh <= gy <= ay0 + 0.35 * nh
                           for gx, gy in glyphs + tri_chars)
                if not has3: continue
                tix = [i for i, g in enumerate(gs) if ax0 - 0.45 * nh <= g['x'] <= ax1 + 0.45 * nh]
                if len(tix) == 3:
                    trip_set.update(tix)
            text_bars = [m for m in lm if m[0] == 'bar']
            bars = []
            if text_bars:
                # 文本标记版式：附点/增时线为文本字符
                for typ, mx, my in lm:
                    if typ == 'bar': continue
                    best_i, best_d = -1, 1e9
                    for i, g in enumerate(gs):
                        if mx >= g['x'] - 0.3 * nh and mx <= g['x'] + 6.0 * nh:
                            d = mx - g['x']
                            if d < best_d: best_d, best_i = d, i
                    if best_i >= 0:
                        if typ == 'dot': dm[best_i] += 1
                        elif typ == 'hold': hd[best_i] += 1
                for typ, mx, my in lm:
                    if typ == 'bar':
                        at = sum(1 for g in gs if g['x'] < mx)
                        bars.append({'at': at, 't': 'bar'})
            else:
                # 全矢量版式：小节线/增时线/附点均为矢量绘图
                for vx, vy, vw, vh in vlines:
                    if abs(vy - ly) <= 1.0 * nh and 1.2 * nh <= vh <= 2.8 * nh:
                        at = sum(1 for g in gs if g['x'] < vx)
                        bars.append({'at': at, 't': 'bar'})
                for dx, dy, dw, dh in dots:
                    if abs(dy - ly) <= 0.45 * nh:
                        best_i, best_d = -1, 1e9
                        for i, g in enumerate(gs):
                            if dx > g['x'] and dx - g['x'] <= 3.0 * nh:
                                d = dx - g['x']
                                if d < best_d: best_d, best_i = d, i
                        if best_i >= 0: dm[best_i] += 1
                for x0, x1, sy in hlines:
                    if abs(sy - ly) <= 0.35 * nh:
                        best_i, best_d = -1, 1e9
                        for i, g in enumerate(gs):
                            if x0 >= g['x'] + 0.2 * g['w']:
                                d = x0 - g['x']
                                if d < best_d: best_d, best_i = d, i
                        if best_i >= 0 and best_d <= 8.0 * nh:
                            hd[best_i] += max(1, int(round((x1 - x0) / (1.45 * nw))))
            bars.sort(key=lambda b: b['at'])
            notes = []
            for idx, g in enumerate(gs):
                u = 0
                for x0, x1, sy in hlines:
                    if x0 <= g['x'] + 0.65 * g['w'] + 0.1 * nh and x1 >= g['x'] - 0.65 * g['w'] - 0.1 * nh \
                            and 0.35 * nh <= sy - ly <= 1.45 * nh:
                        u += 1
                o = 0
                for dx, dy, dw, dh in dots:
                    if abs(dx - g['x']) <= 0.55 * nw and abs(dy - ly) <= 1.5 * nh:
                        if dy < ly - 0.25 * nh: o = 1
                        elif dy > ly + 0.25 * nh: o = -1
                base = {0: 1.0, 1: 0.5, 2: 0.25}.get(u, 1.0)
                d = base * (1.5 if dm[idx] else 1.0) + hd[idx] * 1.0
                if idx in trip_set: d = d * 2.0 / 3.0
                rec = {'n': g['num'], 'd': round(d, 3)}
                if with_positions:  # 再识别歌词时用原页坐标对位，不改变既有原谱格式
                    rec['cx'] = round(g['x'], 2)
                if o: rec['o'] = o
                if u: rec['u'] = u
                if dm[idx]: rec['dot'] = 1
                if hd[idx]: rec['hold'] = hd[idx]
                if idx in trip_set: rec['trip'] = 1
                if idx in acc_map and g['num'] != 0: rec['acc'] = '#'
                notes.append(rec)
            sraw = []
            first_x = min(g['x'] for g in gs)
            for ch, cx, cy in syl_chars:
                if ly + 0.7 * nh <= cy <= ly + 3.6 * nh:
                    # 段号（一/二/三…）位于谱行最左侧，不属于音符歌词
                    if ch in CN_NUM and cx < first_x - 0.8 * nh:
                        continue
                    # nearest note
                    best = min(range(len(gs)), key=lambda i: abs(gs[i]['x'] - cx))
                    sraw.append((cx, ch, best))
            sraw.sort(key=lambda x: x[0])
            syls = [{'c': ch, 'i': i} for cx, ch, i in sraw]
            systems.append({'page': pno + 1, 'y': round(ly, 1),
                            'notes': notes, 'bars': bars, 'syls': syls})
    doc.close()
    return systems


def lyric_baselines(page, systems):
    """旧白版没有可靠的 Unicode 映射，保留字框而不是把乱码当歌词。

    一些页是 MingMedium/CID 字体，另一些整页转曲，每个汉字是一条复合路径。
    返回每个谱行下方的文字基线；不假定第一行以后一定是下一节（可能是和弦）。
    """
    glyphs = []
    for span in page.get_texttrace():
        for uni, gid, (x, y), box in span['chars']:
            w, h = box[2] - box[0], box[3] - box[1]
            # 旧字库 520 是「十」；排除引号、括号、逗号等低编号字形。
            if w >= 9 and h >= 7 and (CJK_RE.match(chr(uni)) or
                    (uni == 0xfffd and (gid >= 600 or gid == 520))):
                glyphs.append((x + w / 2, y - h * .37, gid))
    for shape in page.get_drawings():
        b = shape['rect']
        # 单横的「一」也有独立字框。
        if (9 <= b.width <= 23 and 6 <= b.height <= 23 and len(shape['items']) >= 5 or
                9 < b.width < 21 and .5 < b.height < 2.2):
            glyphs.append(((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, None))
    for i, row in enumerate(systems):
        y = row['y']
        end = systems[i + 1]['y'] - 10 if i + 1 < len(systems) else y + 64
        lines = []
        for item in sorted(glyphs, key=lambda p: p[1]):
            if not y + 11 < item[1] < end or item[0] < row['notes'][0]['cx'] - 10:
                continue
            if not lines or item[1] > lines[-1][0][1] + 5:
                lines.append([])
            lines[-1].append(item)
        yield [sorted(line, key=lambda p: p[0]) for line in lines if len(line) > 1]

def infer_time(systems):
    """按现有白版转换器同口径反推拍号并校验小节（返回 time, bad, sums）"""
    sums = []
    for s in systems:
        notes = s['notes']
        bounds = sorted(set([0] + [b['at'] for b in s['bars'] if 0 <= b['at'] <= len(notes)] + [len(notes)]))
        for i in range(len(bounds) - 1):
            seg = notes[bounds[i]:bounds[i + 1]]
            if seg:
                sums.append(round(sum(n['d'] for n in seg), 3))
    if not sums:
        return None, 0, []
    cnt = collections.Counter(sums)
    cand, freq = cnt.most_common(1)[0]
    time_val = None
    if cand in (0.75, 1.0, 1.5, 2.0, 3.0, 4.0, 4.5, 6.0, 8.0):
        if float(cand).is_integer():
            time_val = [int(cand), 4]
        else:
            time_val = [int(round(cand * 2)), 8]
    if not time_val:
        return None, 0, sums
    cands = sorted(set([float(time_val[0]), time_val[0] * (4.0 / time_val[1])]))
    dom = cnt.most_common(1)[0][0]
    beats = min(cands, key=lambda c: abs(c - dom))
    bad = 0
    for s in systems:
        notes = s['notes']
        ats = [b['at'] for b in s['bars'] if 0 <= b['at'] <= len(notes)]
        cnt_at = collections.Counter(ats)
        bounds = sorted(set([0] + ats + [len(notes)]))
        for i in range(len(bounds) - 1):
            seg = notes[bounds[i]:bounds[i + 1]]
            if not seg: continue
            sm = round(sum(n['d'] for n in seg), 3)
            if i == 0 and sm < beats - 0.01:
                continue
            if i == len(bounds) - 2 and sm <= beats + 0.01 and bounds[i + 1] == len(notes):
                continue  # 末小节可短（正常结尾）
            if sm <= beats + 0.01 and cnt_at.get(bounds[i + 1], 0) >= 2:
                continue  # 双小节线前的短小节（乐段/尾声收束）
            if abs(sm - beats) < 0.01 or abs(sm - 2 * beats) < 0.02:
                continue
            bad += 1
    return time_val, bad, sums

def build_verse_texts(lyrics):
    lines = [l.strip() for l in (lyrics or '').splitlines() if l.strip()]
    if not lines:
        return None
    stanzas = []
    cur = None
    for line in lines:
        if re.fullmatch(r'[一二三四五六七八九十]+', line):
            if cur is not None: stanzas.append(cur)
            cur = {'verse': CN_NUM.get(line, len(stanzas) + 1), 'parts': []}
            continue
        if re.fullmatch(r'[（(]副[）)]', line):
            if cur is None: cur = {'verse': 1, 'parts': []}
            cur['parts'].append('副')
            continue
        if re.fullmatch(r'[（(]尾声[）)]', line):
            if cur is None: cur = {'verse': 1, 'parts': []}
            cur['parts'].append('尾声')
            continue
        if re.fullmatch(r'[（(].*[）)]', line):
            # 经节出处/说明行（如 （提前三章十六节）），不并入歌词
            continue
        if cur is None:
            cur = {'verse': 1, 'parts': []}
        cur['parts'].append(line)
    if cur is not None:
        stanzas.append(cur)
    out = []
    for st in stanzas:
        txt = ''.join(st['parts'])
        txt = re.sub(r'[^\u4e00-\u9fffA-Za-z0-9副]', '', txt)
        if txt:
            out.append({'verse': st['verse'], 'text': txt})
    return out or None

def extract_meta(pdf_path, systems):
    doc = pymupdf.open(pdf_path)
    pg = doc[0]
    mode = None
    for b in pg.get_text('dict')['blocks']:
        if b.get('type') != 0: continue
        for l in b['lines']:
            for s in l['spans']:
                bb = s['bbox']
                if bb[3] < 90 and re.search(r'[大小][调調]', s['text']):
                    mode = '大调' if '大' in s['text'] else '小调'
                    break
            if mode: break
        if mode: break
    time_val, bad, sums = infer_time(systems)
    meta = {'timeInferred': True}
    if mode: meta['mode'] = mode
    if time_val: meta['time'] = time_val
    return meta, bad

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--book', required=True)
    ap.add_argument('--family', default='xuanji')
    ap.add_argument('--pdf-dir', required=True)
    ap.add_argument('--out-dir', required=True)
    ap.add_argument('--only', default='')
    ap.add_argument('--allow-bad', action='store_true')
    args = ap.parse_args()
    tpl = load_templates(args.family)
    songs_path = os.path.join(ROOT, 'src', 'static', 'songs', args.book + '.json')
    songs = json.load(open(songs_path, encoding='utf-8')).get('songs', [])
    by_stem = {}
    for s in songs:
        stem = os.path.splitext(s['path'].split('/')[-1])[0]
        by_stem[stem] = s
    only = set(x for x in args.only.split(',') if x)
    os.makedirs(args.out_dir, exist_ok=True)
    files = sorted(f for f in os.listdir(args.pdf_dir) if f.lower().endswith('.pdf'))
    done = skipped = 0
    for fn in files:
        stem = os.path.splitext(fn)[0]
        if only and stem not in only: continue
        pdfp = os.path.join(args.pdf_dir, fn)
        s = by_stem.get(stem)
        if not s:
            print('skip no song meta', stem); continue
        try:
            systems = extract_pdf(pdfp, tpl)
        except Exception as e:
            print('ERR', stem, repr(e)[:120]); skipped += 1; continue
        if not systems:
            print('skip no systems', stem); skipped += 1; continue
        meta, bad = extract_meta(pdfp, systems)
        if not meta.get('time') or any(not s['bars'] for s in systems):
            print('skip no bars/time', stem); skipped += 1; continue
        if bad and not args.allow_bad:
            print('skip bars_bad=%d %s' % (bad, stem)); skipped += 1; continue
        verse_texts = build_verse_texts(s.get('lyrics') or '')
        doc = pymupdf.open(pdfp)
        obj = {
            'src': s['path'].replace('../', ''),
            'pages': len(doc),
            'systems': systems,
            'meta': meta,
            'qc': {'flags': (['bars_bad'] if bad else []), 'barsBad': bad},
            'book': args.book,
            'no': stem,
        }
        if verse_texts: obj['verseTexts'] = verse_texts
        outp = os.path.join(args.out_dir, stem + '.json')
        with open(outp, 'w', encoding='utf-8') as fh:
            json.dump(obj, fh, ensure_ascii=False, separators=(',', ':'))
        done += 1
        print('OK', stem, 'systems', len(systems), 'notes', sum(len(x['notes']) for x in systems),
              'bars_bad', bad, 'time', meta.get('time'))
    print('done', done, 'skipped', skipped)

if __name__ == '__main__':
    main()
