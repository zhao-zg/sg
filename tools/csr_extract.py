# -*- coding: utf-8 -*-
"""《唱诗人合辑》P2 提取：按页分型调度 text / vector / scan，三路结果以「与现有谱面
音符流的对齐覆盖率 + 可映射和弦数」择优，写入 白版-提取/<书>/<stem>.json。

用法：
  python -X utf8 tools/csr_extract.py [--pdf PATH] [--jobs 6] [--dry-run] [--limit N] [--books xuanji,q,c]

候选：
  * xuanji 唱诗人选辑：目录标题匹配（59 首有对应页），基准谱面取 蓝版（若有）否则 白版；
  * q / c 补遗：唱诗人合辑中标题可匹配、但在《新詩_新歌》未覆盖的少量曲目。

只在对齐覆盖率 >= 0.60 且映射出的和弦数 > 0、并且不少于现状（仅白曲基准为 0 和弦）时写入；
旧提取结果首次覆盖前备份到 .temp/xinshi_backup/白版-提取/。
"""
import argparse
import collections
import copy
import hashlib
import importlib.util
import json
import shutil
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for p in (ROOT / '.temp' / 'pylibs', ROOT / 'tools'):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

import pymupdf

from white_extract import text as TT, vector as V, scan as S

try:
    from zhconv import convert as _zh
except ImportError:
    _zh = None

DEFAULT_PDF = ROOT / 'resource' / 'white' / 'xinshi' / '唱诗人合辑.pdf'
SRC = ROOT / 'resource' / 'jianpu-json'
OUT_VEC = SRC / '白版-提取'
BACKUP_DIR = ROOT / '.temp' / 'xinshi_backup' / '白版-提取'
MANIFEST = SRC / '_csr_manifest.json'
TMP_DIR = ROOT / '.temp' / 'csr_tmp'
BASELINE = ROOT / '.temp' / 'baseline_before_xinshi' / 'jianpu'
SONGS = ROOT / 'src' / 'static' / 'songs'

# 唱诗人合辑中可匹配的 q/c 补遗（不在《新詩_新歌》覆盖范围，见评估报告）
EXTRA_Q = ['-12', '018', '128', '177', '192', '194', '208', '228', '237', '258', '259']
EXTRA_C = ['051', '065', '075', '076', '080', '082']


def norm(s):
    import re
    import unicodedata
    s = unicodedata.normalize('NFKC', s)
    if _zh:
        s = _zh(s, 'zh-cn')
    s = re.sub(r'[\s\u3000·,，.。、()（）!！?？:：;；\-—–~～"“”\'‘’—－/]', '', s)
    return s.lower()


def load_pack():
    spec = importlib.util.spec_from_file_location('pack_jianpu', ROOT / 'tools' / 'pack-jianpu.py')
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


# ---------------- 页码定位 ----------------

def page_kind(pg):
    txt = pg.get_text().strip()
    dr = pg.get_drawings()
    imgs = pg.get_images(full=True)
    if not txt and not dr:
        return 'image' if imgs else 'blank'
    return 'text' if txt else 'vector'


def has_title(pg, kind):
    if kind == 'image':
        return True
    d = pg.get_text('dict')
    for b in d['blocks']:
        for l in b.get('lines', []):
            for s in l['spans']:
                if s['text'].strip() and s['bbox'][1] < 95 and \
                        ('Heavy' in s['font'] or s['size'] >= 22) and \
                        '/4' not in s['text'] and 'Guitar' not in s['text']:
                    return True
    for dr in pg.get_drawings():
        r = dr['rect']
        if r.y0 < 68 and 16 <= r.height <= 32 and (5 <= r.width <= 36 or (36 < r.width < 200 and r.height >= 18)):
            if 'f' in (dr.get('type') or ''):
                return True
    return False


def build_csr_pagemap(doc):
    starts, blanks = [], []
    for pn in range(12, len(doc) + 1):
        pg = doc[pn - 1]
        k = page_kind(pg)
        if k == 'blank':
            blanks.append(pn)
        elif has_title(pg, k):
            starts.append(pn)
    pmap = {}
    cur = None
    for pn in range(12, len(doc) + 1):
        if pn in blanks:
            continue
        if pn in starts:
            cur = len(pmap) + 1
            pmap[cur] = [pn]
        elif cur is not None:
            pmap[cur].append(pn)
    return pmap, starts, blanks


def toc_raw(doc):
    return norm('\n'.join(doc[i].get_text('text') for i in range(1, 11)))


def find_toc_no(raw, title):
    nt = norm(title)
    if len(nt) < 2:
        return None
    start = 0
    while True:
        i = raw.find(nt, start)
        if i < 0:
            return None
        pre = raw[max(0, i - 12):i]
        import re
        m = re.search(r'(\d{1,3})$', pre)
        if m:
            return m.group(1)
        start = i + 1


def basis_systems(book, stem):
    """对齐基准：蓝版 systems 优先，其次白版，再次同内容复用源（_reuse.json）的已打包谱面。"""
    for tag, d in (('蓝版', SRC / '蓝版' / book), ('白版', SRC / '白版' / book)):
        p = d / (stem + '.json')
        if p.exists():
            j = json.loads(p.read_text(encoding='utf-8'))
            sy = [s for s in (j.get('systems') or []) if s.get('notes')]
            if sy:
                return tag, j
    rp = SRC / '_reuse.json'
    if rp.exists():
        try:
            ref = (json.loads(rp.read_text(encoding='utf-8')).get(book) or {}).get(stem)
            if ref and '/' in ref:
                sl, ss = ref.split('/', 1)
                fp = ROOT / 'src' / 'static' / 'jianpu' / sl / (ss + '.json')
                if fp.exists():
                    fj = json.loads(fp.read_text(encoding='utf-8'))
                    fsy = [s for s in (fj.get('systems') or []) if s.get('notes')]
                    if fsy:
                        return '复用源:' + ref, {'systems': fsy, 'meta': fj.get('meta') or {}}
        except Exception:
            pass
    return None, None


def baseline_chords(letter, stem):
    p = BASELINE / letter / (stem + '.json')
    if not p.exists():
        return None
    j = json.loads(p.read_text(encoding='utf-8'))
    return sum(len(s.get('chords') or []) for s in (j.get('systems') or []))


def backup_once(book, stem):
    dst = BACKUP_DIR / book / (stem + '.json')
    if dst.exists():
        return False
    src = OUT_VEC / book / (stem + '.json')
    if src.exists():
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
    return True


# ---------------- 单曲任务（可在子进程运行） ----------------

def _extract_route(page_pdfs, route):
    """对若干页（有序）用指定路由提取并合并 systems；返回 vj dict 或 None。"""
    systems = []
    srcs = []
    for pdf, pn in page_pdfs:
        try:
            if route == 'text':
                doc = pymupdf.open(str(pdf))
                if not doc[0].get_text().strip():
                    return None
                r = TT.extract_page(str(pdf))
            elif route == 'vector':
                doc = pymupdf.open(str(pdf))
                if len(doc[0].get_drawings()) < 60:
                    return None
                r = V.extract_page(str(pdf))
            else:
                r = S.extract_page(str(pdf))
        except Exception:
            return None
        sy = r.get('systems') or []
        if not sy:
            return None
        systems.extend(sy)
        srcs.append(pn)
    return {'systems': systems, 'route': route, 'pages': srcs}


def _evaluate(pack, basis_sys, vj):
    """把 vj 和弦对齐映射到基准谱面，返回 (info, mapped_chords)。"""
    if not basis_sys or not vj:
        return {'mode': 'none', 'coverage': 0.0}, 0
    tgt = copy.deepcopy(basis_sys)
    vsys = [{'notes': s.get('notes') or [], 'chords': s.get('chords') or []} for s in vj['systems']]
    before = sum(len(s.get('chords') or []) for s in tgt)
    try:
        info = pack.apply_vector_chords(tgt, vsys)
    except Exception:
        return {'mode': 'none', 'coverage': 0.0}, 0
    after = sum(len(s.get('chords') or []) for s in tgt)
    return info, after - before


def process_song(task):
    """task: (letter, book, stem, title, tocNo, pages, tmp_dir) → dict"""
    letter, book, stem, title, tocno, pages, tmp_dir = task
    pack = load_pack()
    tag, bj = basis_systems(book, stem)
    basis_sys = [s for s in (bj.get('systems') or []) if s.get('notes')] if bj else []
    page_pdfs = [(Path(tmp_dir) / ('p%03d.pdf' % p), p) for p in pages]
    routes = ['text', 'vector', 'scan']
    cands = []
    for route in routes:
        vj = _extract_route(page_pdfs, route)
        if not vj:
            continue
        notes = sum(len(s.get('notes') or []) for s in vj['systems'])
        chords = sum(len(s.get('chords') or []) for s in vj['systems'])
        if not notes:
            continue
        info, mapped = _evaluate(pack, basis_sys, vj)
        mode = info.get('mode', 'none')
        cov = float(info.get('coverage') or 0.0)
        ok = 0
        if mode in ('global', 'stanza'):
            ok = 2
        elif mode in ('partial-global', 'partial-stanza'):
            ok = 1
        cands.append({'route': route, 'vj': vj, 'notes': notes, 'chords': chords,
                      'info': info, 'mapped': mapped, 'ok': ok, 'cov': cov})
    if not cands:
        return {'letter': letter, 'book': book, 'stem': stem, 'title': title, 'tocNo': tocno,
                'pages': pages, 'written': False, 'reason': 'no_route_result', 'basis': tag}
    base_ch = baseline_chords(letter, stem)
    fullscore_only = (tag is None)
    if fullscore_only:
        # 无蓝/白/复用基准可对齐：作为整谱兜底（fullScore）直接成谱，取自带和弦最多的路由
        cands.sort(key=lambda c: (c['chords'] > 0, c['chords'], c['notes']), reverse=True)
        best = cands[0]
        accept = (best['notes'] > 0 and best['chords'] > 0 and
                  (base_ch is None or base_ch == 0 or best['chords'] >= base_ch))
    else:
        cands.sort(key=lambda c: (c['ok'], c['cov'], c['mapped'], c['notes'], c['chords']), reverse=True)
        best = cands[0]
        accept = (best['ok'] >= 1 and best['cov'] >= 0.60 and best['mapped'] > 0 and
                  (base_ch is None or best['mapped'] >= base_ch or base_ch == 0))
    info = {
        'letter': letter, 'book': book, 'stem': stem, 'title': title, 'tocNo': tocno,
        'pages': pages, 'basis': tag, 'baselineChords': base_ch, 'fullScoreOnly': fullscore_only,
        'route': best['route'], 'notes': best['notes'], 'vjChords': best['chords'],
        'align': best['info'], 'mappedChords': best['mapped'],
        'alt': [{'route': c['route'], 'notes': c['notes'], 'chords': c['chords'],
                 'align': c['info'], 'mapped': c['mapped']} for c in cands[1:]],
        'written': False, 'reason': '' if accept else 'rejected_or_no_gain',
    }
    if not accept:
        return info
    vj = copy.deepcopy(best['vj'])
    vj['source'] = 'csr-' + best['route'] + ('-fullscore' if fullscore_only else '')
    vj['extractor'] = 'csr-mix-v1'
    vj['stem'] = stem
    vj['book'] = book
    vj['fullScore'] = True
    vj['status'] = 'ok' if best['chords'] else 'no_chord'
    vj['src'] = {'pdf': 'resource/white/xinshi/唱诗人合辑.pdf', 'pages': pages,
                 'tocNo': tocno, 'route': best['route'], 'basis': tag,
                 'align': best['info'], 'mappedChords': best['mapped'],
                 'fullScoreOnly': fullscore_only}
    # 页头 meta（若原结果未带）：从基准谱面补齐，保持与 App 口径一致
    bm = (bj.get('meta') or {}) if bj else {}
    meta = {}
    for k in ('key', 'mode', 'time'):
        if bm.get(k):
            meta[k] = bm[k]
    if meta and not vj.get('meta'):
        vj['meta'] = meta
    info['vj'] = vj
    info['written'] = True
    return info


# ---------------- 主流程 ----------------

def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument('--pdf', default=str(DEFAULT_PDF))
    ap.add_argument('--jobs', type=int, default=6)
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--books', default='xuanji,q,c')
    args = ap.parse_args()
    pdf = Path(args.pdf)
    if not pdf.exists():
        sys.exit('找不到 唱诗人合辑 PDF：%s' % pdf)
    t0 = time.time()
    doc = pymupdf.open(str(pdf))
    md5 = hashlib.md5(pdf.read_bytes()).hexdigest()
    print('=== 《唱诗人合辑》P2 提取  pdf=%s pages=%d md5=%s' % (pdf.name, len(doc), md5[:12]))
    pmap, starts, blanks = build_csr_pagemap(doc)
    print('    页定位：歌曲始页 %d，空白 %d，续页 %d，映射曲目 %d' %
          (len(starts), len(blanks), len(doc) - 11 - len(starts) - len(blanks), len(pmap)))
    if len(starts) != 203:
        print('    ⚠ 检测到始页 %d != 203，页映射可能偏移，终止' % len(starts))
        return 2
    raw = toc_raw(doc)
    cands = []

    def add(letter, book, stem, title):
        tocno = find_toc_no(raw, title)
        if not tocno or int(tocno) not in pmap:
            return False
        if any(c[2] == stem and c[0] == letter for c in cands):
            return True
        cands.append((letter, book, stem, title, str(tocno), pmap[int(tocno)]))
        return True

    if 'xuanji' in args.books:
        songs = json.loads((SONGS / '唱诗人选辑.json').read_text(encoding='utf-8')).get('songs') or []
        mx = 0
        for s in songs:
            if add('xuanji', '唱诗人选辑', Path(s['path']).stem, s.get('title') or ''):
                mx += 1
        print('    xuanji 候选：%d' % mx)
    for letter, book, stems in (('q', '青年诗歌', EXTRA_Q), ('c', '唱诗人', EXTRA_C)):
        if letter not in args.books:
            continue
        songs = json.loads((SONGS / (book + '.json')).read_text(encoding='utf-8')).get('songs') or []
        by_stem = {Path(s['path']).stem: s for s in songs}
        ok = 0
        for st in stems:
            s = by_stem.get(st)
            if not s:
                continue
            if add(letter, book, st, s.get('title') or ''):
                ok += 1
        print('    %s 补遗候选：%d / %d' % (letter, ok, len(stems)))
    if args.limit:
        cands = cands[:args.limit]

    TMP_DIR.mkdir(parents=True, exist_ok=True)
    needed = sorted({p for c in cands for p in c[5]})
    for pn in needed:
        tp = TMP_DIR / ('p%03d.pdf' % pn)
        if not tp.exists():
            o = pymupdf.open()
            o.insert_pdf(doc, from_page=pn - 1, to_page=pn - 1)
            o.save(str(tp))

    manifest = {}
    if MANIFEST.exists():
        try:
            manifest = json.loads(MANIFEST.read_text(encoding='utf-8'))
        except Exception:
            manifest = {}
    if manifest.get('pdf_md5') and manifest.get('pdf_md5') != md5:
        manifest = {}
    manifest.update({'pdf': 'resource/white/xinshi/唱诗人合辑.pdf', 'pdf_md5': md5, 'pages': len(doc),
                     'generated': time.strftime('%Y-%m-%d %H:%M:%S')})
    items = manifest.setdefault('items', {})

    tasks = [(c[0], c[1], c[2], c[3], c[4], c[5], str(TMP_DIR)) for c in cands]
    results = []
    with ProcessPoolExecutor(max_workers=max(1, args.jobs)) as ex:
        futs = {ex.submit(process_song, t): t for t in tasks}
        done = 0
        for fut in as_completed(futs):
            try:
                r = fut.result()
            except Exception as e:
                t = futs[fut]
                r = {'letter': t[0], 'book': t[1], 'stem': t[2], 'title': t[3], 'tocNo': t[4],
                     'pages': t[5], 'written': False, 'reason': 'error:' + type(e).__name__ + ':' + str(e)[:80]}
            results.append(r)
            done += 1
            if done % 10 == 0 or done == len(tasks):
                print('    progress %d/%d  %.1fs' % (done, len(tasks), time.time() - t0))
    results.sort(key=lambda r: (r['letter'], r['stem']))

    stats = collections.Counter()
    for r in results:
        stats[r['letter'] + '_' + ('written' if r.get('written') else 'skip')] += 1
        item = {k: v for k, v in r.items() if k != 'vj'}
        if r.get('written'):
            letter, book, stem = r['letter'], r['book'], r['stem']
            vj = r['vj']
            old_p = OUT_VEC / book / (stem + '.json')
            if old_p.exists() and backup_once(book, stem):
                try:
                    oj = json.loads((BACKUP_DIR / book / (stem + '.json')).read_text(encoding='utf-8'))
                    item['prev'] = {'source': oj.get('source'), 'status': oj.get('status'),
                                    'notes': sum(len(s.get('notes') or []) for s in (oj.get('systems') or [])),
                                    'chords': sum(len(s.get('chords') or []) for s in (oj.get('systems') or []))}
                except Exception:
                    pass
            if not args.dry_run:
                vj['pdfMd5'] = 'csr:' + md5[:16] + ':' + ','.join(map(str, r['pages']))
                old_p.parent.mkdir(parents=True, exist_ok=True)
                old_p.write_text(json.dumps(vj, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
                item['file'] = str(old_p.relative_to(ROOT)).replace('\\', '/')
        items['%s/%s' % (r['letter'], r['stem'])] = item
    if not args.dry_run:
        MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding='utf-8')
    print('=== 完成 %.1fs；统计：%s' % (time.time() - t0, dict(stats)))
    for r in results:
        print('  %-6s %-6s %-4s %s p%s %-5s align=%s/%s mapped=%s base=%s -> %s' % (
            r['letter'], r['stem'], r.get('tocNo', ''), (r.get('title') or '')[:16],
            ','.join(map(str, r.get('pages', []))), (r.get('align') or {}).get('mode', '')[:8],
            (r.get('align') or {}).get('mode', ''),
            (r.get('align') or {}).get('coverage', ''), r.get('mappedChords', ''), r.get('baselineChords', ''),
            'WRITE' if r.get('written') else 'skip:' + str(r.get('reason', ''))[:24]))
    return 0


if __name__ == '__main__':
    main()