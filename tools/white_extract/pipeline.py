# -*- coding: utf-8 -*-
"""白版识别提取 v2 统一入口。

用法：
  python -X utf8 tools/white_extract/pipeline.py --book q [--force] [--jobs 6] [--stems 004,005]
  python -X utf8 tools/white_extract/pipeline.py --book all

产物：resource/jianpu-json/白版-提取/<书>/<stem>.json
  {v, source, pageType, status, systems:[{notes:[{n,o,cx,conf}], chords:[{c,i,x,conf}]}], warnings, pdfMd5, extractor}
不互斥分型：文本层页优先文字和弦 + 扫描音符骨架；矢量页优先矢量提取，失败回退扫描渲染。
"""
import argparse
import json
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for p in (ROOT / '.temp' / 'pylibs', ROOT / 'tools'):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))


def _extract_one(args):
    stem, letter, force, scan_only = args
    root = Path(__file__).resolve().parents[2]
    for p in (root / '.temp' / 'pylibs', root / 'tools'):
        if str(p) not in sys.path:
            sys.path.insert(0, str(p))
    from white_extract import common, scan, vector, text, jianpu_text
    book = common.LETTER_BOOK[letter]
    pdf = common.WHITE_SPLIT / letter / (stem + '.pdf')
    out_dir = common.NEW_OUT / book
    out_stem = common.resolve_song_stem(stem, letter)
    out_path = out_dir / (out_stem + '.json')
    try:
        info = common.page_kind(pdf)
    except Exception as e:
        return stem, {'status': 'failed', 'error': f'{type(e).__name__}: {e}', 'systems': [], 'warnings': ['page_open_error']}
    if out_path.exists() and not force:
        try:
            old = json.loads(out_path.read_text(encoding='utf-8'))
            if old.get('pdfMd5') == info['md5'] and old.get('extractor') == common.EXTRACTOR_VERSION:
                return stem, old
        except Exception:
            pass
    # 选择：ok 优先（JianPu 文本解码 > 文本 > 矢量 > 扫描）；否则 no_chord 中 systems/notes 多的；否则 failed 保留最完整
    def rank(item):
        src, r = item
        order = {'textj': 4, 'text': 3, 'vector': 2, 'scan': 1}
        st = r.get('status')
        return ({'ok': 3, 'no_chord': 2, 'failed': 1}.get(st, 0),
                sum(len(s.get('notes') or []) for s in (r.get('systems') or [])), order.get(src, 0))

    def extract_page(page_no, types):
        results = []
        errors = []
        if scan_only:
            try:
                results.append(('scan', scan.extract_page(pdf, page_no=page_no)))
            except Exception as e:
                errors.append(f'scan:{type(e).__name__}: {e}')
        if 'jianpu' in types and not scan_only:
            try:
                results.append(('textj', jianpu_text.extract_page(pdf, page_no=page_no)))
            except Exception as e:
                errors.append(f'textj:{type(e).__name__}: {e}')
        if 'text' in types and not scan_only:
            try:
                results.append(('text', text.extract_page(pdf, page_no=page_no)))
            except Exception as e:
                errors.append(f'text:{type(e).__name__}: {e}')
        if 'vector' in types and not scan_only:
            try:
                results.append(('vector', vector.extract_page(pdf, page_no=page_no)))
            except Exception as e:
                errors.append(f'vector:{type(e).__name__}: {e}')
        if ('raster' in types or not results) and not scan_only:
            try:
                results.append(('scan', scan.extract_page(pdf, page_no=page_no)))
            except Exception as e:
                errors.append(f'scan:{type(e).__name__}: {e}')
        if results:
            results.sort(key=rank, reverse=True)
            r = dict(results[0][1])
            # 矢量无结果/无和弦但扫描渲染能识别时，回退扫描结果
            if r.get('status') != 'ok':
                for src, rr in results:
                    if src == 'scan' and rr.get('status') == 'ok':
                        r = dict(rr)
                        r.setdefault('warnings', []).append('scan_fallback_for_' + results[0][0])
                        break
        else:
            r = {'status': 'failed', 'systems': [], 'warnings': []}
        return r, errors

    n_pages = info.get('pages') or 1
    page_results = []
    errors = []
    all_types = []
    for p in range(n_pages):
        try:
            pinfo = common.page_kind(pdf, page_no=p)
        except Exception as e:
            errors.append(f'page{p}:{type(e).__name__}: {e}')
            continue
        types = pinfo['types']
        all_types.extend(types)
        rp, errs = extract_page(p, types)
        errors.extend(f'p{p}:{e}' for e in errs)
        page_results.append((p, rp))

    if not page_results:
        r = {'status': 'failed', 'systems': [], 'warnings': []}
    else:
        systems = []
        warnings = []
        statuses = []
        sources = []
        page_types = []
        metas = []
        headers = []
        full_score = False
        coord = None
        raster = None
        for p, rp in page_results:
            statuses.append(rp.get('status'))
            sources.append(rp.get('source'))
            page_types.append(rp.get('pageType'))
            if rp.get('fullScore'):
                full_score = True
            if rp.get('coord'):
                coord = rp.get('coord')
            if rp.get('raster') and raster is None:
                raster = rp.get('raster')
            if isinstance(rp.get('meta'), dict):
                metas.append(rp['meta'])
            if isinstance(rp.get('header'), dict):
                headers.append(rp['header'])
            for w in (rp.get('warnings') or []):
                warnings.append(f'p{p}:{w}')
            scale = (rp.get('raster') or {}).get('scale') or 1.0
            is_pt = rp.get('coord') == 'pt'
            for s in (rp.get('systems') or []):
                s2 = dict(s)
                if not is_pt and scale:
                    s2['y'] = round(float(s.get('y', 0)) / scale, 2)
                    notes = []
                    for n in (s.get('notes') or []):
                        n2 = dict(n)
                        if 'cx' in n2:
                            n2['cx'] = round(float(n2['cx']) / scale, 2)
                        notes.append(n2)
                    s2['notes'] = notes
                    chords = []
                    for c in (s.get('chords') or []):
                        c2 = dict(c)
                        if 'x' in c2:
                            c2['x'] = round(float(c2['x']) / scale, 2)
                        chords.append(c2)
                    s2['chords'] = chords
                # 多页系统按页偏移 y，保持顺序；pack-jianpu 不依赖 y
                s2['y'] = round(float(s2.get('y', 0)) + p * 10000.0, 2)
                systems.append(s2)
        if 'ok' in statuses:
            status = 'ok'
        elif 'no_chord' in statuses:
            status = 'no_chord'
        else:
            status = 'failed'
        meta = {}
        for m in metas:
            for k, v in m.items():
                if k not in meta and v:
                    meta[k] = v
        r = {
            'v': 2,
            'source': sources[0] if sources else None,
            'pageType': page_types[0] if page_types else None,
            'fullScore': full_score,
            'status': status,
            'systems': systems,
            'warnings': warnings[:20],
        }
        if meta:
            r['meta'] = meta
        if headers:
            r['header'] = headers[0]
        if coord:
            r['coord'] = coord
        if raster:
            r['raster'] = raster
    r['stem'] = common.resolve_song_stem(stem, letter)
    r['book'] = book
    r['pdfMd5'] = info['md5']
    r['extractor'] = common.EXTRACTOR_VERSION
    r.setdefault('warnings', [])
    if errors:
        r['warnings'] = (r.get('warnings') or []) + ['extract_error:' + e[:120] for e in errors]
    seen_types = []
    for t in all_types:
        if t not in seen_types:
            seen_types.append(t)
    r['pageKinds'] = seen_types
    out_dir.mkdir(parents=True, exist_ok=True)
    tmp = out_path.with_suffix('.json.tmp')
    tmp.write_text(json.dumps(r, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    tmp.replace(out_path)
    return stem, r


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--book', default='q', help='book letter(s): q / all / q,d')
    ap.add_argument('--force', action='store_true')
    ap.add_argument('--jobs', type=int, default=6)
    ap.add_argument('--stems', default='', help='comma separated stems (debug)')
    ap.add_argument('--target-w', type=int, default=0, help='override canonical raster width')
    ap.add_argument('--scan-only', action='store_true', help='仅扫描路径（强制整谱：时值/小节线）')
    args = ap.parse_args()
    from white_extract import common
    letters = ['q'] if args.book == 'all' else [x.strip() for x in args.book.split(',') if x.strip() in common.LETTER_BOOK]
    if args.book == 'all':
        letters = ['q']
    stems_filter = set(x.strip() for x in args.stems.split(',') if x.strip())
    t0 = time.time()
    total = 0
    for letter in letters:
        book = common.LETTER_BOOK[letter]
        pdf_dir = common.WHITE_SPLIT / letter
        stems = sorted(f.stem for f in pdf_dir.glob('*.pdf'))
        if stems_filter:
            stems = [s for s in stems if s in stems_filter or common.canon_stem(s) in stems_filter]
        print(f'=== [{book}] {len(stems)} 页 → {common.NEW_OUT / book}')
        tasks = [(s, letter, args.force, args.scan_only) for s in stems]
        stats = {}
        done = 0
        with ProcessPoolExecutor(max_workers=max(1, args.jobs)) as ex:
            futs = {ex.submit(_extract_one, t): t[0] for t in tasks}
            for fut in as_completed(futs):
                stem, r = fut.result()
                st = r.get('status', 'failed')
                stats.setdefault(st, []).append(stem)
                done += 1
                if done % 20 == 0 or done == len(tasks):
                    print(f'  progress {done}/{len(tasks)}  {time.time() - t0:.1f}s')
        for k in ('ok', 'no_chord', 'failed'):
            arr = sorted(stats.get(k, []))
            print(f'  {k}: {len(arr)}' + (f'  {arr[:30]}' if k != 'ok' and arr else ''))
        total += len(tasks)
    print(f'done {total} pages in {time.time() - t0:.1f}s')


if __name__ == '__main__':
    main()
