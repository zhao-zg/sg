#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""match-lyrics.py — 按歌词（不按歌名）匹配是否同一首诗歌，并生成简谱复用/借和弦映射。

为什么不用歌名：
  扫描件、旧式白版、标语/毕业诗等曲目的歌名常与已有简谱异名（如「18夏季标语诗歌」对
  「2018年夏季训练标语诗歌」、「甚么使你为我舍命」对「什么使你为我舍命？」），按歌名
  匹配会漏掉；同一首诗歌的歌词内容高度一致，按歌词匹配更可靠。

匹配口径：
  1) 歌词归一：繁→简、NFKC、仅保留汉字，统一「祂→他」；
  2) 候选预筛：字符 3-gram 交集；
  3) 同曲判定（ordered containment + sequence ratio）：
       contain = SequenceMatcher 相等字符数 / 较短歌词长度
       ratio   = SequenceMatcher.ratio()
     强同曲：contain >= 0.85 且 ratio >= 0.50（包容短歌词/少节版本），或 ratio >= 0.80；
  4) 无和弦曲借和弦还须旋律音高流对齐验证（pack-jianpu.apply_vector_chords），
     对齐覆盖率 >= 0.85 且成功映射至少一条和弦，才写入 _chord_ref.json。

产物：
  resource/jianpu-json/_reuse.json      （--apply 时追加缺失简谱曲目 → 已有简谱 的复用映射）
  resource/jianpu-json/_chord_ref.json  （--apply 时写入：无和弦曲 → 同曲带和弦版本 的借和弦映射）
  .temp/lyric-match-report.json         （每次运行都写的完整报告：命中/未命中/候选得分）

用法：
  python -X utf8 tools/match-lyrics.py                 # 只分析并打印摘要
  python -X utf8 tools/match-lyrics.py --apply         # 写入 _reuse.json 与 _chord_ref.json
  python -X utf8 tools/match-lyrics.py --apply --verbose
"""
import argparse
import copy
import difflib
import importlib.util
import io
import json
import re
import sys
import time
import unicodedata
from pathlib import Path

if sys.stdout.encoding and sys.stdout.encoding.lower() != 'utf-8':
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
    sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8', errors='replace')

ROOT = Path(__file__).resolve().parents[1]
for _p in (ROOT / '.temp' / 'pylibs', ROOT / 'tools'):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

try:
    from zhconv import convert as _zh
except ImportError:
    _zh = None

SONGS_DIR = ROOT / 'src' / 'static' / 'songs'
JP_DIR = ROOT / 'src' / 'static' / 'jianpu'
SRC = ROOT / 'resource' / 'jianpu-json'
REUSE_PATH = SRC / '_reuse.json'
CHORD_REF_PATH = SRC / '_chord_ref.json'
REPORT_PATH = ROOT / '.temp' / 'lyric-match-report.json'

# 分类 → 简谱书字母（与 pack-jianpu.LETTER_MAP 一致）
LETTER_MAP = {'大本': 'd', '补充本': 'b', '新歌颂咏': 'x', '青年诗歌': 'q', '儿童诗歌': 'e',
              '唱诗人': 'c', '唱诗人选辑': 'xuanji', '特会标语诗歌': 'tehui', '毕业诗歌': 'biye'}

# 同曲判定阈值
PREFILTER = 0.35       # 3-gram 交集 / 较短歌词的 3-gram 数
STRONG_CONTAIN = 0.85
STRONG_RATIO = 0.50
RATIO_ONLY = 0.80
ALIGN_WEAK_CONTAIN = 0.70   # 歌词弱同曲时，对齐覆盖率须更高才接受
ALIGN_WEAK_COVER = 0.90
ALIGN_COVER = 0.85
MIN_MAPPED = 4             # 借入和弦至少 4 个（源本身仅个别和弦的噪声曲不借）
TOP_ALIGN = 8


def _load_pack_module():
    spec = importlib.util.spec_from_file_location('pack_jianpu', ROOT / 'tools' / 'pack-jianpu.py')
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def load_json(p):
    return json.loads(Path(p).read_text(encoding='utf-8'))


def norm_lyrics(s):
    """歌词归一：繁→简、NFKC、只保留汉字、统一祂→他。"""
    if _zh:
        s = _zh(unicodedata.normalize('NFKC', s or ''), 'zh-cn')
    else:
        s = unicodedata.normalize('NFKC', s or '')
    s = re.sub(r'[^\u4e00-\u9fff]', '', s)
    return s.replace('祂', '他')


def trigrams(s, n=3):
    return set(s[i:i + n] for i in range(len(s) - n + 1)) if len(s) >= n else set(s)


def lyric_metrics(a, b):
    """歌词相似度：contain=匹配字符数/较短歌词长度；ratio=SequenceMatcher.ratio()。"""
    if not a or not b:
        return {'contain': 0.0, 'ratio': 0.0, 'matched': 0}
    sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
    matched = sum(i2 - i1 for tag, i1, i2, j1, j2 in sm.get_opcodes() if tag == 'equal')
    shorter = min(len(a), len(b))
    return {'contain': round(matched / max(1, shorter), 3),
            'ratio': round(sm.ratio(), 3), 'matched': matched}


def is_same_hymn(m):
    return bool((m['contain'] >= STRONG_CONTAIN and m['ratio'] >= STRONG_RATIO)
                or m['ratio'] >= RATIO_ONLY)


def is_weak_same(m):
    """歌词有偏差但可能同曲（交由旋律音高对齐确认）。"""
    return m['contain'] >= ALIGN_WEAK_CONTAIN or m['ratio'] >= 0.55


def collect_entries():
    """读取全部歌曲元数据 + 当前已打包简谱状态。"""
    idx = {}
    idx_p = JP_DIR / 'index.json'
    if idx_p.exists():
        idx = load_json(idx_p).get('books') or {}
    out = []
    for cat, letter in LETTER_MAP.items():
        sp = SONGS_DIR / (cat + '.json')
        if not sp.exists():
            continue
        songs = load_json(sp).get('songs') or []
        pack_p = JP_DIR / (letter + '.json')
        packed_map = load_json(pack_p).get('songs') or {} if pack_p.exists() else {}
        have = set((idx.get(letter) or {}).get('all') or [])
        for s in songs:
            stem = Path(s.get('path', '')).stem
            v = packed_map.get(stem)
            notes = sum(len(sy.get('notes') or []) for sy in (v or {}).get('systems') or [])
            chords = sum(len(sy.get('chords') or []) for sy in (v or {}).get('systems') or [])
            info = (v or {}).get('chordInfo') or {}
            # 「自有原谱和弦」：已借入的和弦（evSrc 仅 tune-ref）不算，
            # 保证重复运行 --apply 时无和弦目标集合一致（幂等）。
            ev_src = set(((info.get('stats') or {}).get('evSrc') or {}).keys())
            own_chords = 0 if (ev_src and ev_src <= {'tune-ref'}) else chords
            ly = norm_lyrics(s.get('lyrics'))
            out.append({
                'cat': cat, 'letter': letter, 'stem': stem,
                'title': s.get('title') or '',
                'lyrics': ly, 'grams': trigrams(ly),
                'packed': v is not None, 'inIndex': bool(have and stem in have),
                'notes': notes, 'chords': chords, 'own_chords': own_chords,
                'systems': (v or {}).get('systems') or [],
                'info': info,
            })
    return out


def _lyric_candidates(target, pool):
    """3-gram 预筛 + sequence 相似度打分；返回按得分降序的候选列表。"""
    tg = target['grams']
    if len(tg) < 6:
        return []
    res = []
    for y in pool:
        if y['cat'] == target['cat'] and y['stem'] == target['stem']:
            continue
        inter = len(tg & y['grams'])
        if inter < PREFILTER * min(len(tg), len(y['grams'])):
            continue
        m = lyric_metrics(target['lyrics'], y['lyrics'])
        if not (is_same_hymn(m) or is_weak_same(m)):
            continue
        res.append((m, y))
    res.sort(key=lambda t: (-t[0]['contain'], -t[0]['ratio'], -t[1]['own_chords']))
    return res


def _try_align(target, source, packmod):
    """在目标 systems 副本上试借和弦，返回 (coverage, mapped, suspect, src_tags)。"""
    tsys = copy.deepcopy(target['systems'])
    for sy in tsys:
        sy.pop('chords', None)   # 只用目标曲自己的谱面音符流做对齐（不带已借入/既有和弦）
    rsys = source['systems']
    try:
        res = packmod.apply_vector_chords(tsys, rsys)
        packmod.supplement_chords_from_white(tsys, rsys)
        packmod.fill_empty_chord_systems(tsys)
    except Exception:
        return 0.0, 0, True, []
    cov = float(res.get('coverage') or 0.0)
    mapped = sum(len(sy.get('chords') or []) for sy in tsys)
    info = source.get('info') or {}
    suspect = bool(info.get('suspect'))
    tags = list(info.get('tags') or [])
    return cov, mapped, suspect, tags


def analyze(verbose=False):
    t0 = time.time()
    entries = collect_entries()
    by_key = {(x['cat'], x['stem']): x for x in entries}
    reuse_p = REUSE_PATH
    reuse_map = load_json(reuse_p) if reuse_p.exists() else {}

    # 1) 缺失简谱（无法解码/未打包，多为扫描件或旧式白版）：已有简谱曲目里按歌词找同曲 → 整份复用
    packed_pool = [x for x in entries if x['packed'] and x['notes'] > 0 and len(x['lyrics']) >= 15]
    missing = [x for x in entries if not x['packed'] or x['notes'] == 0]
    reuse_hits = {}
    reuse_none = []
    for x in missing:
        # 已有复用映射的跳过：不覆盖人工/既有映射
        if (reuse_map.get(x['cat']) or {}).get(x['stem']):
            continue
        cands = [(m, y) for m, y in _lyric_candidates(x, packed_pool) if is_same_hymn(m)]
        if not cands:
            reuse_none.append({'cat': x['cat'], 'stem': x['stem'], 'title': x['title'], 'lyLimit': len(x['lyrics'])})
            continue
        # 选源：优先带和弦、次选歌词覆盖率/相似度、再同分类，最后音符更多
        cands.sort(key=lambda t: (0 if t[1]['own_chords'] > 0 else 1, -t[0]['contain'], -t[0]['ratio'],
                                  0 if t[1]['cat'] == x['cat'] else 1, -t[1]['notes']))
        m, y = cands[0]
        reuse_hits.setdefault(x['cat'], {})[x['stem']] = {
            'ref': y['letter'] + '/' + y['stem'],
            'srcCat': y['cat'], 'srcTitle': y['title'], 'srcChords': y['own_chords'], 'srcNotes': y['notes'],
            'contain': m['contain'], 'ratio': m['ratio'],
            'alts': [{'ref': y2['letter'] + '/' + y2['stem'], 'cat': y2['cat'], 'title': y2['title'],
                      'chords': y2['chords'], 'contain': m2['contain'], 'ratio': m2['ratio']}
                     for m2, y2 in cands[1:4]],
        }
        if verbose:
            print('  [复用] %s/%s %s → %s/%s %s（含 %.2f / 比 %.2f，和弦 %d）'
                  % (x['cat'], x['stem'], x['title'][:20], y['cat'], y['stem'], y['title'][:16],
                     m['contain'], m['ratio'], y['chords']))

    # 2) 无和弦曲（有简谱但无原谱和弦）：按歌词找同曲带和弦版本，再用音高对齐验证 → 借和弦
    packmod = _load_pack_module()
    tune_ref = set(getattr(packmod, 'TUNE_REF_SONGS', {}) or {})
    chorded_pool = [x for x in packed_pool if x['own_chords'] > 0]
    # 同调借和弦的 7 首已由 pack-jianpu.TUNE_REF_SONGS 处理，不重复纳入歌词借和弦
    nochord = [x for x in packed_pool if x['own_chords'] == 0
               and (x['letter'], x['stem']) not in tune_ref]
    chord_hits = {}
    chord_skips = []
    for x in nochord:
        scored = []
        tried = set()
        for m, y in _lyric_candidates(x, chorded_pool):
            if (y['letter'], y['stem']) in tried:
                continue
            tried.add((y['letter'], y['stem']))
            if not (is_same_hymn(m) or is_weak_same(m)):
                continue
            cov, mapped, suspect, tags = _try_align(x, y, packmod)
            ok = (cov >= ALIGN_COVER and mapped >= MIN_MAPPED and is_same_hymn(m)) or \
                 (cov >= ALIGN_WEAK_COVER and mapped >= MIN_MAPPED and is_weak_same(m))
            if suspect:   # 源曲原谱和弦本身疑似有误：不借
                ok = False
            scored.append({'m': m, 'y': y, 'cov': cov, 'mapped': mapped,
                           'suspect': suspect, 'tags': tags, 'ok': ok})
            if len(scored) >= TOP_ALIGN:
                break
        good = [s for s in scored if s['ok']]
        if not good:
            if scored:
                chord_skips.append({
                    'cat': x['cat'], 'stem': x['stem'], 'title': x['title'],
                    'best': {'ref': scored[0]['y']['letter'] + '/' + scored[0]['y']['stem'],
                             'cov': scored[0]['cov'], 'contain': scored[0]['m']['contain'],
                             'ratio': scored[0]['m']['ratio']}})
            continue
        # 源优先级：非可疑 > 非扫描识别 > 对齐覆盖 > 映射和弦数 > 歌词分 > 同分类 > 源和弦总数
        good.sort(key=lambda s: (1 if s['suspect'] else 0,
                                 1 if 'scan' in s['tags'] else 0,
                                 -s['cov'], -s['mapped'],
                                 -s['m']['contain'], -s['m']['ratio'],
                                 0 if s['y']['cat'] == x['cat'] else 1,
                                 -s['y']['own_chords']))
        b = good[0]
        y = b['y']
        chord_hits[x['letter'] + '/' + x['stem']] = {
            'ref': y['letter'] + '/' + y['stem'],
            'cat': x['cat'], 'stem': x['stem'], 'title': x['title'],
            'srcCat': y['cat'], 'srcStem': y['stem'], 'srcTitle': y['title'],
            'coverage': round(b['cov'], 3), 'mapped': b['mapped'], 'srcChords': y['own_chords'],
            'contain': b['m']['contain'], 'ratio': b['m']['ratio'],
            'suspect': b['suspect'], 'tags': b['tags'],
            'alts': [{'ref': s['y']['letter'] + '/' + s['y']['stem'], 'cat': s['y']['cat'],
                      'title': s['y']['title'], 'cov': round(s['cov'], 3), 'mapped': s['mapped'],
                      'contain': s['m']['contain'], 'ratio': s['m']['ratio'], 'suspect': s['suspect']}
                     for s in good[1:4]],
        }
        if verbose:
            print('  [借和弦] %s/%s %s → %s/%s %s（对齐 %.2f，映射 %d，歌词 %.2f/%.2f）'
                  % (x['cat'], x['stem'], x['title'][:20], y['cat'], y['stem'], y['title'][:16],
                     b['cov'], b['mapped'], b['m']['contain'], b['m']['ratio']))

    report = {
        'generated': time.strftime('%Y-%m-%d %H:%M:%S'),
        'seconds': round(time.time() - t0, 1),
        'stats': {
            'entries': len(entries),
            'missing': len(missing), 'missing_reuse': sum(len(v) for v in reuse_hits.values()),
            'nochord': len(nochord), 'nochord_ref': len(chord_hits), 'nochord_skipped': len(chord_skips),
        },
        'reuse': reuse_hits,
        'chordRef': chord_hits,
        'chordSkipped': chord_skips,
        'reuseNone': reuse_none,
        'thresholds': {
            'prefilter': PREFILTER, 'strongContain': STRONG_CONTAIN, 'strongRatio': STRONG_RATIO,
            'ratioOnly': RATIO_ONLY, 'alignCover': ALIGN_COVER,
            'alignWeakContain': ALIGN_WEAK_CONTAIN, 'alignWeakCover': ALIGN_WEAK_COVER,
        },
    }
    return report, entries


def apply(report, verbose=False):
    """写回 _reuse.json（追加新命中）与 _chord_ref.json（全量覆盖，由本工具生成）。"""
    reuse_p = REUSE_PATH
    reuse = load_json(reuse_p) if reuse_p.exists() else {}
    added = 0
    for cat, m in sorted((report.get('reuse') or {}).items()):
        d = reuse.setdefault(cat, {})
        for stem, rec in sorted(m.items()):
            if stem not in d:
                d[stem] = rec['ref']
                added += 1
    reuse_p.write_text(json.dumps(reuse, ensure_ascii=False, indent=2, sort_keys=True) + '\n', encoding='utf-8')
    chord_ref = {k: v['ref'] for k, v in sorted((report.get('chordRef') or {}).items())}
    CHORD_REF_PATH.write_text(json.dumps(chord_ref, ensure_ascii=False, indent=2, sort_keys=True) + '\n',
                              encoding='utf-8')
    print('写入 %s：新增复用 %d 条（合并后共 %d 条）；%s：%d 条借和弦映射'
          % (reuse_p.relative_to(ROOT), added, sum(len(v) for v in reuse.values()),
             CHORD_REF_PATH.relative_to(ROOT), len(chord_ref)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--apply', action='store_true', help='写入 _reuse.json 与 _chord_ref.json')
    ap.add_argument('--verbose', action='store_true')
    ap.add_argument('--report', default=str(REPORT_PATH), help='报告输出路径')
    args = ap.parse_args()
    report, _entries = analyze(args.verbose)
    rp = Path(args.report)
    rp.parent.mkdir(parents=True, exist_ok=True)
    rp.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding='utf-8')
    st = report['stats']
    print('=== 歌词匹配同曲（不用歌名）===  %d 曲，用时 %.1fs' % (st['entries'], report['seconds']))
    print('  缺失简谱 %d 首 → 歌词命中可复用 %d 首' % (st['missing'], st['missing_reuse']))
    print('  无和弦 %d 首 → 歌词+音高对齐命中可借和弦 %d 首（未过对齐 %d 首）'
          % (st['nochord'], st['nochord_ref'], st['nochord_skipped']))
    for letter, m in sorted(report['reuse'].items()):
        print('    [复用] %s: %s' % (letter, ', '.join('%s←%s' % (k, v['ref']) for k, v in sorted(m.items()))))
    rp_rel = rp.relative_to(ROOT) if rp.is_relative_to(ROOT) else rp
    print('  报告：%s' % rp_rel)
    if args.apply:
        apply(report, args.verbose)
    else:
        print('  （未写映射；加 --apply 写入 _reuse.json / _chord_ref.json）')


if __name__ == '__main__':
    main()