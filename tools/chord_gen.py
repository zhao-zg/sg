# -*- coding: utf-8 -*-
"""根据调性与歌谱（旋律/拍号/小节）生成和弦 —— v2 混合模型（规则 + 语料统计）。

设计文档：docs/plans/2026-12-22-chord-generation-design.md

要点
----
1. 记谱读法：大调 do 式 `MAJ=[0,2,4,5,7,9,11]`；小调 la 式（1=关系大调、6=小调主音）
   `LA=[3,5,7,8,10,0,2]`（数据实测 90/117 首小调如此记谱）。
2. 「和弦有效调/调式」由印刷和弦 + 旋律匹配联合估计（同一主音 12 调 × 大小调，
   消解关系大小调歧义）；`diat/fit` 与疑似检测都基于此，兼容 C/G 指法转调
   （功能音级空间与绝对主音无关）。
3. 小节按 `bars[].at` 切分（`[a,b)`；at=小节末下一索引），按**实际区段时值**拆
   和弦槽（4.0→2 槽、3.0→1 槽、6.0→3 槽、8.0→4 槽）；无音高槽不进维特比。
4. 按 `verse` 联分组独立维特比（保证重复联/副歌和弦一致）；状态 = 相对主音
   `(根音偏移, 性质)`；发射 = 语料条件分布 + 完整和弦音规则；转移 = 语料二元
   + 联首/联末/行首先验；置信度 = 前向滤波后验均值。
5. 输出 `chordGen`（随打包 JSON 内嵌）与 `chordInfo`（原谱来源/标识/疑似原因）。
   来源追踪由 pack-jianpu.py 的逐事件 provenance 提供（trace 参数）。

独立命令
--------
  python -X utf8 tools/chord_gen.py --eval      # 留出法评估（写 resource/jianpu-json/_chord_gen_eval.json）
  python -X utf8 tools/chord_gen.py --audit     # 来源/标识/疑似/生成审计 CSV + 汇总 JSON
  python -X utf8 tools/chord_gen.py --check     # 打包数据不变量检查
"""
import argparse
import collections
import functools
import hashlib
import json
import math
import re
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BUNDLE_DIR = ROOT / 'src' / 'static' / 'jianpu'
EVAL_OUT = ROOT / 'resource' / 'jianpu-json' / '_chord_gen_eval.json'
SUMMARY_OUT = ROOT / 'resource' / 'jianpu-json' / '_chord_gen_summary.json'
AUDIT_CSV = ROOT / 'docs' / 'reports' / '2026-12-22-chord-audit.csv'
ALL_LETTERS = ['d', 'b', 'x', 'q', 'c', 'e', 'xuanji', 'biye', 'tehui']

# ── 音高/调性常量 ──────────────────────────────────────────────────────────
PITCH = {
    'C': 0, 'C#': 1, 'Db': 1, 'D': 2, 'D#': 3, 'Eb': 3, 'E': 4, 'Fb': 4, 'E#': 5,
    'F': 5, 'F#': 6, 'Gb': 6, 'G': 7, 'G#': 8, 'Ab': 8, 'A': 9, 'A#': 10, 'Bb': 10,
    'B': 11, 'Cb': 11, 'B#': 0,
}
NAMES_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']
NAMES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
FLAT_KEYS_PC = {5, 10, 3, 8, 1, 6}  # F Bb Eb Ab Db Gb：优先降号拼写
MAJ = [0, 2, 4, 5, 7, 9, 11]
MIN = [0, 2, 3, 5, 7, 8, 10]
LA = [3, 5, 7, 8, 10, 0, 2]  # 小调 la 式：1=关系大调 3（小调 ♭3），6=小调主音 0
MAJ_EXPECT = {0: 'M', 2: 'm', 4: 'm', 5: 'M', 7: 'M', 9: 'm', 11: 'dim'}
MIN_EXPECT = {0: 'm', 2: 'dim', 3: 'M', 5: 'm', 7: 'M', 8: 'M', 10: 'M'}
QUAL_SUFFIX = {
    'M': '', 'm': 'm', '7': '7', 'm7': 'm7', 'maj7': 'maj7', '6': '6', 'm6': 'm6', 'dim': 'dim',
    'dim7': 'dim7', 'sus4': 'sus4', 'sus2': 'sus2', '7sus4': '7sus4', 'aug': 'aug',
}
TONIC_STATES = {'大调': (0, 'M'), '小调': (0, 'm')}
DOMINANT_REL = 7
STABLE_RELS = {'大调': (0, 5, 7), '小调': (0, 5, 7, 3, 8, 10)}
MIN_STATE_COUNT = 25  # 状态入表最小语料计数
MAX_STATES = 12       # 每调式状态上限（控制 Viterbi 成本与体积；实测 12 与 16 指标相同）
SUFFIX_RE = re.compile(
    r'^(?:m(?:aj|in)?|M)?(?:dim|aug|sus[0-9]{0,2}|add[0-9]+|[0-9]{1,2}(?:[b#][0-9]+)?|[b#][0-9]+|\+)*$')

# 疑似检测阈值（设计 §5，已按全库实测校准：大调允许 bVII/bIII/bVI 借用根音，
# 避免把 Db in bE 等常见赞美诗写给误判）
BORROW_MAJOR_RELS = {10, 3, 8}
SUSPECT_BAD_RATIO = 0.10   # 噪声记号占比 >
SUSPECT_LOW_DIAT = 0.65    # 「可接受根音」比例 <（调内 + 常见借用）
SUSPECT_STRICT = 0.50      # 且调内根+性质一致（含属7）比例 <
SUSPECT_WEAK_FIT = 0.45    # 旋律-和弦音匹配度 <
SUSPECT_SPARSE_CPBAR = 0.25
SUSPECT_SPARSE_MIN_BARS = 8
SUSPECT_SPARSE_MIN_CHORDS = 3


# ── 基础工具：调号/和弦记号 ────────────────────────────────────────────────

def canon_key(k):
    """调号规范化 → 前缀风格 'bE'/'#C'/'G'；非法返回 None"""
    if not k:
        return None
    s = str(k).strip().replace('\u266d', 'b').replace('\u266f', '#') \
        .replace('降', 'b').replace('升', '#')
    m = re.match(r'^([A-Ga-g])([#b])?$', s)
    if m:
        return (m.group(2) or '') + m.group(1).upper()
    m = re.match(r'^([#b])?([A-Ga-g])$', s)
    if m:
        return (m.group(1) or '') + m.group(2).upper()
    return None


def key_pc_of(k):
    ck = canon_key(k)
    if not ck:
        return None
    if ck[0] in '#b':
        return PITCH.get(ck[1] + ck[0])
    return PITCH.get(ck)


def key_flatness(key_str, pc, mode='大调'):
    """是否用降号拼写：调号带 b 或用降号调；小调按关系大调判断
    （如 G 小调 → 关系大调 Bb → 降号表，不会写出 A#）。"""
    ck = canon_key(key_str) or ''
    rel_major = (pc + 3) % 12 if mode == '小调' else pc % 12
    if ck.startswith('b'):
        return True
    if ck.startswith('#'):
        return False
    return rel_major in FLAT_KEYS_PC


def key_name_from_pc(pc, mode='大调'):
    """缺失 meta.key 时按调号拼写生成 canonical key 串（前缀风格；小调按关系大调选升降）"""
    rel_major = (pc + 3) % 12 if mode == '小调' else pc % 12
    flat = rel_major in FLAT_KEYS_PC
    name = (NAMES_FLAT if flat else NAMES_SHARP)[pc % 12]
    if len(name) == 2:
        return ('b' if name[1] == 'b' else '#') + name[0]
    return name


def parse_chord_token(raw):
    """解析单个和弦记号（与 jianpu-renderer.js parseChordToken 同口径）。

    返回 (root_pc, suffix) 或 None。支持括号补充取主体、转位取根、串联取首个、
    等音 Cb/Fb/E#/B#、白名单后缀（m/maj7/dim/sus4/add9/9/11/13/…）。
    """
    s = str(raw if raw is not None else '').strip()
    if not s:
        return None
    p = s.find('(')
    if p >= 0:
        s = s[:p].strip()
    sl = s.find('/')
    if sl > 0:
        s = s[:sl].strip()
    m = re.match(r'^([A-G])([#b]?)(.*)$', s)
    if not m:
        return None
    rest = m.group(3)
    nx = re.search(r'[A-G]', rest)
    if nx:
        rest = rest[:nx.start()]
    if not SUFFIX_RE.match(rest):
        return None
    root = m.group(1) + m.group(2)
    pc = PITCH.get(root)
    if pc is None:
        return None
    return pc, rest.strip()


def canon_quality(suffix):
    """后缀 → 归并性质（状态空间/和弦音/输出后缀共用）"""
    s = (suffix or '').strip()
    if s in ('', 'M'):
        return 'M'
    if s in ('m', 'min'):
        return 'm'
    if s == '7':
        return '7'
    if s in ('m7', 'min7'):
        return 'm7'
    if s == 'maj7':
        return 'maj7'
    if s == '6':
        return '6'
    if s == 'm6':
        return 'm6'
    if s == 'dim':
        return 'dim'
    if s == 'dim7':
        return 'dim7'
    if s in ('sus4', 'sus'):
        return 'sus4'
    if s == 'sus2':
        return 'sus2'
    if s == '7sus4':
        return '7sus4'
    if s in ('aug', '+'):
        return 'aug'
    if s.startswith('add'):
        return 'M'
    if 'maj7' in s or 'maj9' in s:
        return 'maj7'
    if s.startswith('m') and 'maj' not in s:
        return 'm7' if '7' in s or '9' in s or '11' in s or '13' in s else 'm'
    if '7' in s or '9' in s or '11' in s or '13' in s:
        return '7'
    if 'dim' in s:
        return 'dim'
    if 'aug' in s:
        return 'aug'
    return 'M'


@functools.lru_cache(maxsize=None)
def chord_tones(rel, q):
    """相对根音的和弦音集合（完整：三/五/七/六/四度/#5；frozenset 缓存）"""
    r = rel % 12
    if q == 'm':
        return {r, (r + 3) % 12, (r + 7) % 12}
    if q == '7':
        return {r, (r + 4) % 12, (r + 7) % 12, (r + 10) % 12}
    if q == 'm7':
        return {r, (r + 3) % 12, (r + 7) % 12, (r + 10) % 12}
    if q == 'maj7':
        return {r, (r + 4) % 12, (r + 7) % 12, (r + 11) % 12}
    if q == '6':
        return {r, (r + 4) % 12, (r + 7) % 12, (r + 9) % 12}
    if q == 'm6':
        return {r, (r + 3) % 12, (r + 7) % 12, (r + 9) % 12}
    if q == 'dim':
        return {r, (r + 3) % 12, (r + 6) % 12}
    if q == 'dim7':
        return {r, (r + 3) % 12, (r + 6) % 12, (r + 9) % 12}
    if q == 'sus4':
        return {r, (r + 5) % 12, (r + 7) % 12}
    if q == 'sus2':
        return {r, (r + 2) % 12, (r + 7) % 12}
    if q == '7sus4':
        return {r, (r + 5) % 12, (r + 7) % 12, (r + 10) % 12}
    if q == 'aug':
        return {r, (r + 4) % 12, (r + 8) % 12}
    return {r, (r + 4) % 12, (r + 7) % 12}


def chord_name(pc, q, flat):
    name = (NAMES_FLAT if flat else NAMES_SHARP)[pc % 12]
    return name + QUAL_SUFFIX.get(q, '')


def reading_for_mode(mode):
    return LA if mode == '小调' else MAJ


# ── 歌谱结构：小节 / 和弦槽 ────────────────────────────────────────────────

def _cum_times(system):
    cum = [0.0]
    for n in system.get('notes') or []:
        cum.append(cum[-1] + float(n.get('d') or 0))
    return cum


def system_segments(system, meta):
    """系统 → [(a, b, t_a, t_b)] 小节区段。`bars[].at` 为下一小节首音索引（[a,b)）；
    保留隐式尾段；无 bars 时用名义拍号按时长切分，无拍号则整行一段。"""
    ns = system.get('notes') or []
    ln = len(ns)
    if not ln:
        return []
    cum = _cum_times(system)
    ats = [b.get('at') for b in (system.get('bars') or [])
           if isinstance(b.get('at'), int)]
    if ats:
        bounds = sorted({0, ln} | {a for a in ats if 0 < a < ln})
    else:
        time = (meta or {}).get('time')
        bl = None
        if time and len(time) == 2 and time[1]:
            bl = float(time[0]) * 4.0 / float(time[1])
        if bl and bl > 0 and cum[-1] > bl * 1.5:
            bounds = [0]
            k = int(round(cum[-1] / bl))
            for i in range(1, k):
                tgt = i * bl
                idx = next((j for j in range(bounds[-1], ln + 1) if cum[j] >= tgt - 0.05), ln)
                if idx > bounds[-1] and idx < ln:
                    bounds.append(idx)
            bounds.append(ln)
        else:
            bounds = [0, ln]
    out = []
    for a, b in zip(bounds, bounds[1:]):
        if b > a and cum[b] - cum[a] > 1e-6:
            out.append((a, b, cum[a], cum[b]))
    return out


def effective_chord_maps(systems):
    """每系统渲染器实际生效的和弦映射：同 i 取首条（与 indexBy first-wins 一致）。
    返回 [{i: (root_pc, suffix, q)}]（只含可解析条目）。"""
    maps = []
    for sys in systems:
        d = {}
        seen = set()
        for ch in (sys.get('chords') or []):
            i = ch.get('i')
            if not isinstance(i, int) or i in seen:
                continue
            seen.add(i)  # 与渲染器 indexBy 一致：首条占用 i（即使不可解析也不再取后续同 i）
            p = parse_chord_token(ch.get('c'))
            if not p:
                continue
            d[i] = (p[0], p[1], canon_quality(p[1]))
        maps.append(d)
    return maps


def _metric(pos, dur):
    """拍位系数与强弱标志（区段首 1.2 / 中点 1.1 / 整拍 0.6 / 其余 0.3）"""
    strong = pos < 0.18 or abs(pos - dur / 2.0) < 0.18
    if pos < 0.18:
        return 1.2, True
    if abs(pos - dur / 2.0) < 0.18:
        return 1.1, True
    if abs(pos - round(pos)) < 0.12:
        return 0.6, False
    return 0.3, False


def note_rel_pc(n, reading):
    """有音高音符 → 相对主音 pc；休止/空返回 None"""
    deg = n.get('n')
    if not isinstance(deg, int) or deg < 1 or deg > 7:
        return None
    pc = reading[(deg - 1) % 7]
    acc = n.get('acc') or ''
    if acc == '#':
        pc += 1
    elif acc == 'b':
        pc -= 1
    return pc % 12


def build_system_slots(system, si, meta, reading):
    """系统 → 和弦槽列表。

    槽字段：si, seg（区段下标）, anchor（事件锚点音符索引；无起音为 None）,
    t0, t1, feats=[(pc, strong, weight)], W（总权重）, has_pitch
    """
    ns = system.get('notes') or []
    cum = _cum_times(system)
    slots = []
    segs = system_segments(system, meta)
    for seg_idx, (a, b, ta, tb) in enumerate(segs):
        dur = tb - ta
        if dur < 3.4:
            k = 1
        else:
            k = min(4, max(1, int(math.floor(dur / 2.0 + 0.5))))
        for j in range(k):
            t0 = ta + dur * j / k
            t1 = ta + dur * (j + 1) / k
            feats = {}
            W = 0.0
            anchor = None
            for idx in range(a, b):
                st = cum[idx]
                if st < t0 - 1e-6 or st >= t1 - 1e-6:
                    continue
                n = ns[idx]
                pc = note_rel_pc(n, reading)
                if pc is None:
                    continue
                if anchor is None:
                    anchor = idx  # 锚到槽内首个有音高音符（不把休止符当事件锚点）
                d = float(n.get('d') or 0)
                if d <= 0:
                    continue
                pos = st - ta
                fac, strong = _metric(pos, dur)
                w = d * fac
                feats[(pc, bool(strong))] = feats.get((pc, bool(strong)), 0.0) + w
                W += w
            flist = [(pc, strong, w) for (pc, strong), w in feats.items()]
            slots.append({
                'si': si, 'seg': seg_idx, 'anchor': anchor,
                't0': t0, 't1': t1, 'feats': flist, 'W': W,
                'has_pitch': W > 1e-9,
            })
    return slots


def verse_groups(systems):
    """连续同 `verse` 的系统分组（无 verse 时全曲一组）→ [[si,...], ...]"""
    groups = []
    cur_key = None
    cur = None
    for si, sys in enumerate(systems):
        if not (sys.get('notes') or []):
            continue
        v = sys.get('verse')
        key = ('v', v) if v is not None else ('all',)
        if cur is None or key != cur_key:
            cur = []
            groups.append(cur)
            cur_key = key
        cur.append(si)
    return groups


# ── 印刷和弦分析：有效调/调式、疑似检测 ──────────────────────────────────

def _fit_for_key(note_meta, items_maps, kp, reading):
    """旋律-和弦音匹配度：每音符取本系统最近上方和弦（相对功能音级同构）"""
    hit = 0.0
    tot = 0.0
    use_minor = reading is LA
    for si, notes in enumerate(note_meta):
        items = items_maps[si] if si < len(items_maps) else []
        if not items or not notes:
            continue
        ptr = 0
        cur = None
        for idx, pc_maj, pc_min, d in notes:
            while ptr < len(items) and items[ptr][0] <= idx:
                cur = items[ptr][1]
                ptr += 1
            if cur is None or d <= 0:
                continue
            rel = (cur[0] - kp) % 12
            tones = chord_tones(rel, cur[2])
            pc = pc_min if use_minor else pc_maj
            tot += d
            if pc in tones:
                hit += d
    return (hit / tot) if tot > 0 else 0.0


def _chord_key_score(maps, kp, mode):
    """有效调和弦评分：调内根音 + 性质吻合 + 首尾主和弦加分"""
    scale = MAJ if mode == '大调' else MIN
    expect = MAJ_EXPECT if mode == '大调' else MIN_EXPECT
    events = []
    for cm in maps:
        for i in sorted(cm):
            events.append(cm[i])
    if not events:
        return 0.0, 0.0, 0.0
    hit = 0.0
    strict = 0.0
    for pc, _suf, q in events:
        rel = (pc - kp) % 12
        if rel in scale:
            hit += 1.0
            if expect.get(rel, 'M') == q or (rel == 7 and q in ('M', '7') and mode == '小调'):
                strict += 1.0
    cs = hit / len(events)
    if (events[-1][0] - kp) % 12 == 0:
        cs += 1.5 / len(events)
    if (events[0][0] - kp) % 12 == 0:
        cs += 0.8 / len(events)
    return cs, hit / len(events), strict / len(events)


def suspect_reasons(noisy, diat_acc, strict_adj, fit, bars, n_ch):
    """疑似错误原谱和弦原因列表（纯函数便于单测）"""
    fl = []
    if noisy > SUSPECT_BAD_RATIO:
        fl.append('noisyToken')
    if diat_acc < SUSPECT_LOW_DIAT and strict_adj < SUSPECT_STRICT:
        fl.append('lowDiatonic')
    if fit < SUSPECT_WEAK_FIT:
        fl.append('weakMelody')
    if bars >= SUSPECT_SPARSE_MIN_BARS and (n_ch < SUSPECT_SPARSE_MIN_CHORDS
                                           or n_ch / max(1, bars) < SUSPECT_SPARSE_CPBAR):
        fl.append('sparse')
    return fl


def analyze_printed(song, original=None):
    """分析一首歌的印刷和弦：有效调/调式、fit/diat/噪声、疑似原因、训练用槽 GT。

    返回内部对象（不写入 JSON）：
      {'has_print', 'suspect', 'eff_kp', 'eff_mode', 'reading', 'diat', 'fit',
       'bars', 'chords', 'cov', 'dup', 'noisy', 'maps', 'segments', 'slots'...}
    系统下标与 song['systems']（全部系统，含空行）严格对齐。
    """
    meta = song.get('meta') or {}
    systems = song.get('systems') or []
    maps = effective_chord_maps(systems)
    items_maps = [sorted(cm.items()) for cm in maps]
    raw = []
    for sys in systems:
        for ch in (sys.get('chords') or []):
            raw.append(ch)
    n_raw = len(raw)
    bad = 0
    parsed_ok = 0
    for ch in raw:
        if parse_chord_token(ch.get('c')):
            parsed_ok += 1
        else:
            bad += 1
    noisy = (bad / n_raw) if n_raw else 0.0
    # 重复同 i（渲染器只取首条）计数
    dup = 0
    for sys in systems:
        seen = set()
        for ch in (sys.get('chords') or []):
            i = ch.get('i')
            if not isinstance(i, int):
                continue
            if i in seen:
                dup += 1
            else:
                seen.add(i)
    n_ch = sum(len(m) for m in maps)
    has_print = n_ch > 0
    # 统计
    segs_by_sys = []
    bars = 0
    for sys in systems:
        sg = system_segments(sys, meta)
        segs_by_sys.append(sg)
        bars += len(sg)
    intern = {
        'has_print': has_print, 'maps': maps, 'segs_by_sys': segs_by_sys,
        'bars': bars, 'chords': n_ch, 'dup': dup, 'noisy': round(noisy, 3),
        'suspect': [], 'eff_kp': None, 'eff_mode': None, 'reading': MAJ,
        'diat': 0.0, 'fit': 0.0, 'strict': 0.0, 'cov': 0.0,
        'slots': None, 'groups': None,
    }
    if not has_print:
        # 无原谱和弦：仍需系统槽（用于训练排除/生成），由外部按 mode 构建
        lyrics_sys = [s for s in systems if any((n.get('n') or 0) in range(1, 8) for n in (s.get('notes') or []))]
        intern['cov'] = 0.0 if lyrics_sys else 0.0
        return intern
    # 预先整理每系统音符（用于匹配度）
    note_meta = []
    for sys in systems:
        lst = []
        for idx, n in enumerate(sys.get('notes') or []):
            pm = note_rel_pc(n, MAJ)
            pn = note_rel_pc(n, LA)
            if pm is None:
                continue
            lst.append((idx, pm, pn, float(n.get('d') or 0)))
        note_meta.append(lst)
    # 仅为排词而整遍复制时，不能按复唱次数稀释首尾主和弦权重，或洗掉原谱疑点。
    # 实际音符、和弦或结尾不同则仍按全谱判调；展示统计和生成槽始终按展开后行号。
    size = len(systems)
    if (original and len(original) < size and size % len(original) == 0 and
            all(row.get(k) == original[i % len(original)].get(k)
                for i, row in enumerate(systems) for k in ('notes', 'bars', 'chords'))):
        size = len(original)
    key_maps = maps[:size]
    key_notes, key_items = note_meta[:size], items_maps[:size]
    # 有效调/调式联合估计：24 候选 × (和弦评分 + 旋律匹配 + meta 先验)
    meta_pc = key_pc_of(meta.get('key'))
    meta_mode = meta.get('mode') if meta.get('mode') in ('大调', '小调') else None
    best = None
    for kp in range(12):
        for mode in ('大调', '小调'):
            cs, diat_c, strict_c = _chord_key_score(key_maps, kp, mode)
            fit_c = _fit_for_key(key_notes, key_items, kp, reading_for_mode(mode))
            total = cs + 1.5 * fit_c
            if meta_pc is not None and kp == meta_pc:
                total += 0.6
            if meta_mode and mode == meta_mode:
                total += 0.35
            if best is None or total > best[0]:
                best = (total, kp, mode, cs, diat_c, strict_c, fit_c)
    _, kp, mode, cs, diat, strict, fit = best
    fit_major = _fit_for_key(note_meta, items_maps, kp, MAJ)
    fit_minor = _fit_for_key(note_meta, items_maps, kp, LA)
    intern.update({
        'eff_kp': kp, 'eff_mode': mode, 'reading': reading_for_mode(mode),
        'diat': diat, 'fit': fit, 'strict': strict,
        'fit_major': round(fit_major, 4), 'fit_minor': round(fit_minor, 4),
    })
    # 疑似原因
    # 可接受根音：调内根音 + 大调常见借用（bVII/bIII/bVI，如赞美诗常用 Db in bE）
    scale_set = set(MAJ if mode == '大调' else MIN)
    exp_map = MAJ_EXPECT if mode == '大调' else MIN_EXPECT
    acc_n = 0
    strict_n = 0
    for cm in maps:
        for _i, (pc, _suf, q) in cm.items():
            rel = (pc - kp) % 12
            if rel in scale_set or (mode == '大调' and rel in BORROW_MAJOR_RELS):
                acc_n += 1
            if rel in scale_set and (exp_map.get(rel, 'M') == q or (rel == 7 and q in ('M', '7'))):
                strict_n += 1
    diat_acc = acc_n / max(1, n_ch)
    strict_adj = strict_n / max(1, n_ch)
    copies = len(systems) // size
    fl = suspect_reasons(noisy, diat_acc, strict_adj, fit, bars // copies, n_ch // copies)
    intern['suspect'] = fl
    intern['trusted_chords'] = (not fl)
    intern['diat_acc'] = diat_acc
    return intern


def make_slots_for_song(song, reading):
    """构建全部系统的槽列表（含无音高槽）"""
    meta = song.get('meta') or {}
    systems = song.get('systems') or []
    per_sys = []
    for si, sys in enumerate(systems):
        if not (sys.get('notes') or []):
            per_sys.append([])
            continue
        per_sys.append(build_system_slots(sys, si, meta, reading))
    return per_sys


def active_chord_at(cmap, idx, sorted_items):
    """取本系统内 i <= idx 的最后一个和弦状态"""
    act = None
    for i, v in sorted_items:
        if i <= idx:
            act = v
        else:
            break
    return act


def build_analysis_units(song, intern):
    """把歌曲转为按联分组的槽序列（用于训练/评测/生成）。

    每槽：{si, seg, anchor, feats, W, has_pitch, gt（(rel_pc,q) 或 None）,
           is_sys_start, is_group_start, is_group_end}
    `gt` 仅在有原谱和弦时给出（槽起点时活跃和弦，相对有效调主音）。
    """
    systems = [s for s in (song.get('systems') or []) if True]
    reading = intern.get('reading') or MAJ
    per_sys = make_slots_for_song(song, reading)
    maps = intern.get('maps') or []
    kp = intern.get('eff_kp')
    groups_idx = verse_groups(systems)
    groups = []
    for gsys in groups_idx:
        slots = []
        for pos, si in enumerate(gsys):
            sys_slots = per_sys[si] if si < len(per_sys) else []
            # 原谱和弦（系统内首条生效）
            cm = maps[si] if si < len(maps) else {}
            items = sorted(cm.items()) if kp is not None else []
            for j, sl in enumerate(sys_slots):
                if not sl['has_pitch'] or sl['anchor'] is None:
                    continue
                gt = None
                if items:
                    act = active_chord_at(cm, sl['anchor'], items)
                    if act is not None:
                        gt = ((act[0] - kp) % 12, act[2])
                slots.append({
                    'si': si, 'seg': sl['seg'], 'anchor': sl['anchor'],
                    'feats': sl['feats'], 'W': sl['W'],
                    'gt': gt,
                    'is_sys_start': j == 0 or (slots and slots[-1]['si'] != si),
                    'is_group_start': len(slots) == 0,
                    'is_group_end': False,
                })
        if slots:
            slots[-1]['is_group_end'] = True
            groups.append(slots)
    return groups, per_sys


# ── 模型：状态转移 + 发射 ──────────────────────────────────────────────────

class Model:
    """分调式（大调/小调）的罗马数字 HMM（二元转移 + 条件发射 + 和弦音规则）。"""

    def __init__(self, examples=None):
        self.states = {'大调': [], '小调': []}
        self.sidx = {'大调': {}, '小调': {}}
        self.start_log = {}
        self.trans_log = {}
        self.emit_strong = {}
        self.emit_weak = {}
        self.tone_mask = {}
        self.corpus = {'大调': 0, '小调': 0}
        if examples:
            self._train(examples)

    def _train(self, examples):
        cnt = {'大调': collections.Counter(), '小调': collections.Counter()}
        starts = {'大调': collections.Counter(), '小调': collections.Counter()}
        trans = {'大调': collections.defaultdict(collections.Counter),
                 '小调': collections.defaultdict(collections.Counter)}
        emit = {'大调': collections.defaultdict(collections.Counter),
                '小调': collections.defaultdict(collections.Counter)}
        for ex in examples:
            mode = ex['mode']
            slots = ex['slots']
            if not slots:
                continue
            self.corpus[mode] += 1
            prev = None
            for sl in slots:
                gt = sl.get('gt')
                if gt is None:
                    prev = None
                    continue
                st = (gt[0] % 12, gt[1])
                cnt[mode][st] += 1
                if prev is not None:
                    trans[mode][prev][st] += 1
                else:
                    starts[mode][st] += 1
                prev = st
                em = emit[mode][st]
                for pc, strong, w in sl['feats']:
                    em[(pc, 1 if strong else 0)] += w
        for mode in ('大调', '小调'):
            learned = [st for st, c in cnt[mode].items() if c >= MIN_STATE_COUNT]
            tonic = TONIC_STATES[mode]
            dom_m = (DOMINANT_REL, 'M')
            dom_7 = (DOMINANT_REL, '7')
            for st in (tonic, dom_m, dom_7):
                if st not in learned:
                    learned.append(st)
            if not learned:
                learned = [tonic]
            learned.sort(key=lambda s: (-cnt[mode].get(s, 0), s[0], s[1]))
            if len(learned) > MAX_STATES:
                must = {TONIC_STATES[mode], (DOMINANT_REL, 'M'), (DOMINANT_REL, '7')}
                kept = [s for s in learned if s in must]
                for s in learned:
                    if len(kept) >= MAX_STATES:
                        break
                    if s not in kept:
                        kept.append(s)
                learned = kept
            self.states[mode] = learned
            idx = {st: k for k, st in enumerate(learned)}
            self.sidx[mode] = idx
            n = len(learned)
            # 起始分布
            tot_s = sum(starts[mode].values())
            self.start_log[mode] = [
                math.log((starts[mode].get(st, 0) + 1.0) / (tot_s + n + 1.0)) - 2.0
                for st in learned]
            # 转移（平滑 0.5）
            trans_m = []
            for pst in learned:
                pcnt = trans[mode].get(pst) or collections.Counter()
                ptot = sum(pcnt.values())
                trans_m.append([
                    math.log((pcnt.get(cst, 0) + 0.5) / (ptot + 0.5 * n))
                    for cst in learned])
            self.trans_log[mode] = trans_m
            # 发射：每个状态的强/弱拍 log P(pc|state)
            es = []
            ew = []
            masks = []
            for st in learned:
                em = emit[mode].get(st) or collections.Counter()
                tot_strong = sum(v for (pc, flag), v in em.items() if flag == 1) + 12 * 0.5
                tot_weak = sum(v for (pc, flag), v in em.items() if flag == 0) + 12 * 0.5
                es.append([math.log((em.get((pc, 1), 0) + 0.5) / tot_strong) for pc in range(12)])
                ew.append([math.log((em.get((pc, 0), 0) + 0.5) / tot_weak) for pc in range(12)])
                mask = 0
                for t in chord_tones(st[0], st[1]):
                    mask |= 1 << t
                masks.append(mask)
            self.emit_strong[mode] = es
            self.emit_weak[mode] = ew
            self.tone_mask[mode] = masks

    # ── 打分 ──
    def _emission_vec(self, mode, slot, ew, lscale=2.0):
        """单槽对全部状态的发射分列表"""
        feats = slot['feats']
        W = slot['W'] or 1.0
        es = self.emit_strong[mode]
        ewk = self.emit_weak[mode]
        masks = self.tone_mask[mode]
        n = len(self.states[mode])
        out = []
        for k in range(n):
            sc = 0.0
            es_k = es[k]
            ew_k = ewk[k]
            mask = masks[k]
            rule = 0.0
            for pc, strong, w in feats:
                sc += w * (es_k[pc] if strong else ew_k[pc])
                if (mask >> pc) & 1:
                    rule += w * 1.0
                else:
                    rule += w * (-0.9 if strong else -0.25)
            out.append(lscale * (0.55 * (sc / W) + 0.45 * (rule / W)))
        return out

    @staticmethod
    def _logsumexp(vals):
        m = max(vals)
        if m <= -1e17:
            return -1e18
        return m + math.log(sum(math.exp(v - m) for v in vals))

    def infer_group(self, mode, slots):
        """一组（同联）槽维特比 + 前向滤波后验均值 → (状态列表, conf)"""
        n = len(slots)
        if n == 0:
            return [], 0.0
        states = self.states[mode]
        K = len(states)
        if K == 0:
            return [(0, 'M' if mode == '大调' else 'm')] * n, 0.0
        idx = self.sidx[mode]
        tonic_k = idx.get(TONIC_STATES[mode])
        dom_ks = {idx.get((DOMINANT_REL, 'M')), idx.get((DOMINANT_REL, '7'))} - {None}
        stable_ks = {idx.get((r, q)) for (r, q) in states if r in STABLE_RELS[mode]} - {None}
        start_log = self.start_log[mode]
        trans_log = self.trans_log[mode]
        E = [self._emission_vec(mode, sl, None) for sl in slots]
        # 节点先验（联末主和弦 + 行首稳定和弦）与边界先验（联末属→主）
        node_bon = []
        edge_dom_to_tonic = []
        for sl in slots:
            nb = [0.0] * K
            if sl.get('is_group_end') and tonic_k is not None:
                nb[tonic_k] += 2.5
            if sl.get('is_sys_start') and not sl.get('is_group_start'):
                for c in stable_ks:
                    nb[c] += 0.4
            node_bon.append(nb)
            eb = [0.0] * K
            if sl.get('is_group_end') and tonic_k is not None:
                for p in dom_ks:
                    eb[p] += 0.8
            edge_dom_to_tonic.append(eb)
        NEG = -1e18
        dp = [[NEG] * K for _ in range(n)]
        bp = [[0] * K for _ in range(n)]
        for c in range(K):
            dp[0][c] = start_log[c] + node_bon[0][c] + E[0][c]
        for i in range(1, n):
            Ei = E[i]
            nb = node_bon[i]
            eb = edge_dom_to_tonic[i]
            dpi = dp[i]
            bpi = bp[i]
            dp_prev = dp[i - 1]
            has_eb = any(eb)
            for c in range(K):
                best = NEG
                bj = 0
                if has_eb:
                    for p in range(K):
                        v = dp_prev[p] + trans_log[p][c] + eb[p]
                        if v > best:
                            best, bj = v, p
                else:
                    for p in range(K):
                        v = dp_prev[p] + trans_log[p][c]
                        if v > best:
                            best, bj = v, p
                dpi[c] = best + nb[c] + Ei[c]
                bpi[c] = bj
        best = NEG
        bj = 0
        for c in range(K):
            v = dp[-1][c]
            if v > best:
                best, bj = v, c
        path = [0] * n
        path[-1] = bj
        for i in range(n - 1, 0, -1):
            path[i - 1] = bp[i][path[i]]
        # 置信度：按路径前态的局部后验（softmax over 转移 + 发射 + 节点先验，O(nK)）
        posts = []
        for i in range(n):
            if i == 0:
                base = start_log
                eb = None
            else:
                base = trans_log[path[i - 1]]
                eb = edge_dom_to_tonic[i]
            Ei = E[i]
            nb = node_bon[i]
            logits = [base[c] + (eb[path[i - 1]] if eb else 0.0) + nb[c] + Ei[c] for c in range(K)]
            m = max(logits)
            z = m + math.log(sum(math.exp(v - m) for v in logits))
            logp = logits[path[i]] - z
            posts.append(math.exp(max(-50.0, min(0.0, logp))))
        conf = sum(posts) / max(1, len(posts))
        return [states[k] for k in path], round(conf, 3)


def build_training_examples(song, intern):
    """从一首「可信原谱和弦」曲目生成训练样本（相对功能音级）"""
    if not intern.get('has_print') or intern.get('eff_kp') is None:
        return None
    if intern.get('suspect'):
        return None
    groups, _ = build_analysis_units(song, intern)
    slots = []
    for g in groups:
        slots.extend(g)
    if not slots:
        return None
    return {'mode': intern['eff_mode'], 'slots': slots}


# ── 生成 ────────────────────────────────────────────────────────────────────

def resolve_gen_meta(song, intern):
    """解析生成所用 key/mode/keySrc/modeSrc/reading/flat"""
    meta = song.get('meta') or {}
    mk = meta.get('key')
    meta_pc = key_pc_of(mk) if mk else None
    meta_mode = meta.get('mode') if meta.get('mode') in ('大调', '小调') else None
    trusted = bool(intern.get('has_print') and intern.get('trusted_chords')
                   and intern.get('eff_kp') is not None)
    if trusted:
        eff_mode = intern['eff_mode']
        mode = eff_mode
        mode_src = 'meta' if (meta_mode == eff_mode) else 'chords'
        # 设计 §4.1：仅当和弦侧调式的旋律匹配明显更优（≥0.15）才覆盖 meta.mode
        if meta_mode and meta_mode != eff_mode:
            fm = float(intern.get('fit_major') or 0.0)
            fn = float(intern.get('fit_minor') or 0.0)
            eff_fit = fn if eff_mode == '小调' else fm
            meta_fit = fm if meta_mode == '大调' else fn
            if meta_fit > eff_fit or (eff_fit - meta_fit) < 0.15:
                mode = meta_mode
                mode_src = 'meta'
        reading = reading_for_mode(mode)
        if meta_pc is not None:
            kp = meta_pc
            key_str = canon_key(mk)
            key_src = 'meta'
        else:
            kp = intern['eff_kp']
            key_str = key_name_from_pc(kp, mode)
            key_src = 'chords'
    else:
        # 无可靠和弦：meta 优先；mode 缺失时按末音级（6→la 小调，其余大调）
        if meta_mode:
            mode = meta_mode
            mode_src = 'meta'
        else:
            last_deg = None
            for sys in reversed(song.get('systems') or []):
                for n in reversed(sys.get('notes') or []):
                    if isinstance(n.get('n'), int) and 1 <= n.get('n') <= 7:
                        last_deg = n['n']
                        break
                if last_deg is not None:
                    break
            mode = '小调' if last_deg == 6 else '大调'
            mode_src = 'melody'
        reading = reading_for_mode(mode)
        if meta_pc is not None:
            kp = meta_pc
            key_str = canon_key(mk)
            key_src = 'meta'
        elif mode == '小调':
            # la 式小调按 1=C 记写时小调主音为 A（6=C 的关系小调主音）
            kp = 9
            key_str = key_name_from_pc(9, '小调')
            key_src = 'default'
        else:
            kp = 0
            key_str = 'C'
            key_src = 'default'
    return {
        'key': key_str, 'key_pc': kp, 'mode': mode, 'keySrc': key_src,
        'modeSrc': mode_src, 'reading': reading,
        'flat': key_flatness(key_str, kp, mode),
    }


def _fallback_chord_gen(song, gm):
    """极端兜底：主和弦贯穿各谱行（每行首个有音高音符）"""
    systems = song.get('systems') or []
    q = 'M' if gm['mode'] == '大调' else 'm'
    label = chord_name(gm['key_pc'], q, gm['flat'])
    ss = []
    for sys in systems:
        evs = []
        for idx, n in enumerate(sys.get('notes') or []):
            if isinstance(n.get('n'), int) and 1 <= n['n'] <= 7:
                evs.append('%d:%s' % (idx, label))
                break
        ss.append(','.join(evs))
    return {
        'v': 1, 'key': gm['key'], 'mode': gm['mode'], 'keySrc': gm['keySrc'],
        'modeSrc': gm['modeSrc'], 'conf': 0.0, 's': ss, 'fb': 1,
    }, True


def generate_song(song, model, intern=None):
    """为一首曲生成 chordGen → (chordGen dict, fallback bool)"""
    try:
        if intern is None:
            intern = analyze_printed(song)
        gm = resolve_gen_meta(song, intern)
        systems = song.get('systems') or []
        if not any((s.get('notes') or []) for s in systems):
            return _fallback_chord_gen(song, gm)
        # 用解析后的读法构建槽（与最终 key/mode 一致）
        from copy import copy
        intern2 = dict(intern)
        intern2['reading'] = gm['reading']
        # 无原谱和弦时 intern.eff_kp None → gt 不参与；仅用槽特征
        groups, per_sys = build_analysis_units(song, intern2)
        if not any(groups):
            # 可能所有音符都是休止 → 空生成
            return {
                'v': 1, 'key': gm['key'], 'mode': gm['mode'], 'keySrc': gm['keySrc'],
                'modeSrc': gm['modeSrc'], 'conf': 0.0,
                's': [''] * len(systems)}, False
        confs = []
        pred_by_sys = {si: [] for si in range(len(systems))}
        for g in groups:
            states, conf = model.infer_group(gm['mode'], g)
            confs.append(conf)
            for sl, st in zip(g, states):
                pred_by_sys[sl['si']].append((sl, st))
        ss = []
        for si, sys in enumerate(systems):
            evs = []
            last = None
            for sl, st in pred_by_sys.get(si, []):
                label = chord_name((gm['key_pc'] + st[0]) % 12, st[1], gm['flat'])
                if last is None or label != last:
                    evs.append('%d:%s' % (sl['anchor'], label))
                    last = label
            ss.append(','.join(evs))
        conf = round(sum(confs) / max(1, len(confs)), 3) if confs else 0.0
        return {
            'v': 1, 'key': gm['key'], 'mode': gm['mode'], 'keySrc': gm['keySrc'],
            'modeSrc': gm['modeSrc'], 'conf': conf, 's': ss,
        }, False
    except Exception:
        gm = resolve_gen_meta(song, intern or {}) if isinstance(intern, dict) else {
            'key': 'C', 'key_pc': 0, 'mode': '大调', 'keySrc': 'default', 'reading': MAJ, 'flat': False}
        return _fallback_chord_gen(song, gm)


# ── chordInfo（来源/标识/疑似）──────────────────────────────────────────────

def make_chord_info(song, intern, trace=None, existing=None):
    """生成写入 JSON 的 chordInfo。

    trace: {'src': [来源标签...], 'low_voice': [系统下标...]}（pack-jianpu 提供）
    existing: 已有的 chordInfo（独立审计/测试未传 trace 时回退）
    """
    systems = song.get('systems') or []  # 与 intern['maps'] 下标严格对齐
    low_voice = set()
    srcs = []
    if trace:
        low_voice = set(trace.get('low_voice') or [])
        srcs = [x for x in (trace.get('src') or []) if x]
    elif existing:
        srcs = list(existing.get('src') or [])
    has_print = bool(intern.get('has_print'))
    if not has_print:
        srcs = []
    # 来源（按计数排序去重；fill 继承已由 trace 处理，不单列）
    src_count = collections.Counter(srcs)
    src_list = [k for k, _n in src_count.most_common()]
    if 'fill' in src_list and len(src_list) > 1:
        src_list = [x for x in src_list if x != 'fill']
    tags = []
    if 'vj-scan' in src_list:
        tags.append('scan')
    if 'vj-vector' in src_list:
        tags.append('vector')
    if 'vj-text' in src_list:
        tags.append('text')
    # partial / cov：只统计非低声部主旋律谱行
    maps = intern.get('maps') or []
    cov = 0.0
    rows_ch = 0
    rows_n = 0
    partial = False
    if has_print:
        for si, sys in enumerate(systems):
            ns = sys.get('notes') or []
            if not any(isinstance(n.get('n'), int) and 1 <= n['n'] <= 7 for n in ns):
                continue
            if si in low_voice:
                continue
            rows_n += 1
            cm = maps[si] if si < len(maps) else {}
            if cm:
                rows_ch += 1
        cov = (rows_ch / rows_n) if rows_n else 0.0
        partial = bool(rows_ch > 0 and rows_ch < rows_n)
    if partial:
        tags.append('partial')
    stats = {
        'diat': round(float(intern.get('diat') or 0.0), 2),
        'fit': round(float(intern.get('fit') or 0.0), 2),
        'bars': int(intern.get('bars') or 0),
        'chords': int(intern.get('chords') or 0),
        'cov': round(cov, 2),
        'noisy': round(float(intern.get('noisy') or 0.0), 2),
        'dup': int(intern.get('dup') or 0),
        'lowVoice': len(low_voice),
    }
    ev_src = (trace or {}).get('src_counts') if trace else None
    if ev_src:
        stats['evSrc'] = {str(k): int(v) for k, v in sorted(ev_src.items()) if int(v) > 0}
    return {
        'src': src_list, 'tags': tags,
        'suspect': list(intern.get('suspect') or []) if has_print else [],
        'stats': stats,
    }


# ── 打包接入 ────────────────────────────────────────────────────────────────

def _iter_songs(packs):
    for letter in ALL_LETTERS:
        songs = packs.get(letter) or {}
        for stem in sorted(songs):
            yield letter, stem, songs[stem]


def attach_all(packs, traces=None, verbose=True):
    """供 pack-jianpu.py 调用：为全部曲目挂 chordInfo / chordGen。

    packs: {letter: {stem: song}}
    traces: {(letter, stem): {'src': [...], 'low_voice': [..], 'training': 可选的展开前谱行}}
    """
    t0 = time.time()
    traces = traces or {}
    stats = collections.Counter()
    analyses = {}
    infos = {}
    # 原谱结构不可变校验：挂字段不得改写 systems/meta
    orig_hash = {}
    for letter, stem, song in _iter_songs(packs):
        orig_hash[(letter, stem)] = hashlib.md5(json.dumps(
            song.get('systems'), ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')).hexdigest()
    # 1) 分析全部曲目 + chordInfo
    for letter, stem, song in _iter_songs(packs):
        key = (letter, stem)
        tr = traces.get(key)
        intern = analyze_printed(song, (tr or {}).get('training'))
        # 过滤后 systems 对齐：analyze_printed 内部过滤了无音符系统；
        # 这里按同样的过滤视图计算 partial（make_chord_info 内按此口径）
        analyses[key] = intern
        info = make_chord_info(song, intern, trace=tr)
        song['chordInfo'] = info
        infos[key] = info
        stats['songs'] += 1
        if intern.get('has_print'):
            stats['printed'] += 1
            for t in info['tags']:
                stats['tag_' + t] += 1
            if info['suspect']:
                stats['suspect'] += 1
                for r in info['suspect']:
                    stats['suspect_' + r] += 1
        else:
            stats['no_print'] += 1
    # 2) 训练样本（可信和弦：无 suspect、无噪声、diat>=0.85）
    examples = []
    for letter, stem, song in _iter_songs(packs):
        key = (letter, stem)
        intern = analyses[key]
        # 逐联排版会重复印刷的旋律；训练权重不随新增的歌词联数增长。
        original = (traces.get(key) or {}).get('training')
        if original:
            # 校勘时可能同时补回漏扫的拍号；旧训练行仍须按原始拍号切槽。
            song = dict(song, systems=original, meta=traces[key].get('training_meta', song.get('meta')))
            intern = analyze_printed(song)
        if not intern.get('has_print') or intern.get('eff_kp') is None:
            continue
        if intern.get('suspect') or (intern.get('noisy') or 0) > 0 or (intern.get('diat') or 0) < 0.85:
            continue
        ex = build_training_examples(song, intern)
        if ex and ex['slots']:
            examples.append(ex)
    model = Model(examples)
    stats['train_examples'] = len(examples)
    stats['states_major'] = len(model.states['大调'])
    stats['states_minor'] = len(model.states['小调'])
    # 3) 全部曲目生成
    for letter, stem, song in _iter_songs(packs):
        key = (letter, stem)
        cg, fb = generate_song(song, model, analyses[key])
        song['chordGen'] = cg
        stats['gen_songs'] += 1
        if fb:
            stats['genFallback'] += 1
        stats['keySrc_' + cg.get('keySrc', '?')] += 1
        stats['modeSrc_' + cg.get('modeSrc', '?')] += 1
    stats['seconds'] = round(time.time() - t0, 1)
    # 校验原谱结构未被改写（仅新增 chordInfo/chordGen）
    for letter, stem, song in _iter_songs(packs):
        h = hashlib.md5(json.dumps(
            song.get('systems'), ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')).hexdigest()
        if orig_hash.get((letter, stem)) != h:
            raise RuntimeError('attach_all 改写了原谱结构：%s/%s' % (letter, stem))
    if verbose:
        print('=== chord_gen.attach_all：%d 曲（有原谱 %d / 无原谱 %d），训练样本 %d（状态 大调 %d / 小调 %d），耗时 %.1fs'
              % (stats['songs'], stats['printed'], stats['no_print'], stats['train_examples'],
                 stats['states_major'], stats['states_minor'], stats['seconds']))
        print('    标识：scan %d / vector %d / text %d / partial %d；疑似 %d（%s）；兜底 %d；keySrc %s'
              % (stats['tag_scan'], stats['tag_vector'], stats['tag_text'], stats['tag_partial'],
                 stats['suspect'], ', '.join('%s=%d' % (k[7:], v) for k, v in sorted(stats.items())
                                              if k.startswith('suspect_') and k != 'suspect_'),
                 stats['genFallback'],
                 ', '.join('%s=%d' % (k[7:], v) for k, v in sorted(stats.items())
                           if k.startswith('keySrc_'))))
    return stats


# ── 读取打包数据（评估/审计/检查）───────────────────────────────────────────

def load_bundles():
    packs = {}
    for letter in ALL_LETTERS:
        p = BUNDLE_DIR / (letter + '.json')
        if p.exists():
            j = json.loads(p.read_text(encoding='utf-8'))
            packs[letter] = j.get('songs') or {}
    return packs


def parse_gen_events(s):
    """解析 chordGen.s[si] → [(i, chord)]；非法项忽略，按 i 升序去重（首发）"""
    out = {}
    for part in str(s or '').split(','):
        part = part.strip()
        if not part or ':' not in part:
            continue
        a, b = part.split(':', 1)
        try:
            i = int(a)
        except ValueError:
            continue
        ch = b.strip()
        if i < 0 or not ch or i in out:
            continue
        if parse_chord_token(ch) is None:
            continue
        out[i] = ch
    return sorted(out.items())


GEN_EVENT_RE = re.compile(r'^\d+:[^,:]+$')
ALLOWED_SRC = {'white', 'blue', 'vj-scan', 'vj-vector', 'vj-text', 'reuse', 'tune-ref', 'fill'}
ALLOWED_TAGS = {'scan', 'vector', 'text', 'partial'}
ALLOWED_SUSPECT = {'noisyToken', 'lowDiatonic', 'weakMelody', 'sparse'}


def check_all(packs=None):
    """打包数据不变量检查：返回问题列表（空 = 通过）。"""
    packs = packs or load_bundles()
    problems = []
    for letter, stem, song in _iter_songs(packs):
        sid = letter + '/' + stem
        cg = song.get('chordGen')
        info = song.get('chordInfo')
        systems = song.get('systems') or []
        if not isinstance(cg, dict):
            problems.append(sid + ': 缺 chordGen')
            continue
        if not isinstance(info, dict):
            problems.append(sid + ': 缺 chordInfo')
            info = {}
        if cg.get('v') != 1:
            problems.append(sid + ': chordGen.v 非 1')
        if canon_key(cg.get('key')) is None:
            problems.append(sid + ': chordGen.key 非法（%s）' % cg.get('key'))
        if cg.get('mode') not in ('大调', '小调'):
            problems.append(sid + ': chordGen.mode 非法')
        if cg.get('keySrc') not in ('meta', 'chords', 'default'):
            problems.append(sid + ': keySrc 非法')
        if cg.get('modeSrc') not in ('meta', 'chords', 'melody'):
            problems.append(sid + ': modeSrc 非法')
        conf = cg.get('conf')
        if not isinstance(conf, (int, float)) or not (0.0 <= float(conf) <= 1.0):
            problems.append(sid + ': chordGen.conf 非法')
        ss = cg.get('s')
        if not isinstance(ss, list) or len(ss) != len(systems):
            problems.append(sid + ': chordGen.s 长度与 systems 不符')
            ss = ss if isinstance(ss, list) else []
        for si, srow in enumerate(ss):
            ns = (systems[si] or {}).get('notes') or []
            pitched = [k for k, n in enumerate(ns)
                       if isinstance(n.get('n'), int) and 1 <= n['n'] <= 7]
            if not isinstance(srow, str):
                problems.append('%s: chordGen.s[%d] 非字符串' % (sid, si))
                continue
            parts = [x.strip() for x in srow.split(',') if x.strip()]
            if not parts:
                if pitched:
                    problems.append('%s: 有音高行无生成和弦 sys%d' % (sid, si))
                continue
            prev = -1
            seen = set()
            evs = []
            bad = False
            for pt in parts:
                if not GEN_EVENT_RE.match(pt):
                    problems.append('%s: 生成事件格式非法 %r sys%d' % (sid, pt, si))
                    bad = True
                    continue
                ai, ch = pt.split(':', 1)
                i = int(ai)
                if i in seen or i <= prev:
                    problems.append('%s: 生成事件未严格升序/重复 sys%d i=%d' % (sid, si, i))
                    bad = True
                if not (0 <= i < len(ns)):
                    problems.append('%s: 生成事件索引越界 sys%d i=%d' % (sid, si, i))
                    bad = True
                elif not (isinstance(ns[i].get('n'), int) and 1 <= ns[i]['n'] <= 7):
                    problems.append('%s: 生成事件锚在无音高音符 sys%d i=%d' % (sid, si, i))
                if parse_chord_token(ch) is None:
                    problems.append('%s: 生成和弦名非法 %r' % (sid, ch))
                prev = i
                seen.add(i)
                evs.append(i)
            if evs and pitched and not bad and evs[0] != pitched[0]:
                problems.append('%s: 首事件未锚在首个有音高音符 sys%d（%d != %d）'
                                % (sid, si, evs[0], pitched[0]))
        # chordInfo 字段与一致性
        src = info.get('src')
        tags = info.get('tags')
        suspect = info.get('suspect')
        stats = info.get('stats')
        if not isinstance(src, list) or any(x not in ALLOWED_SRC for x in src):
            problems.append(sid + ': chordInfo.src 非法')
            src = []
        if not isinstance(tags, list) or any(x not in ALLOWED_TAGS for x in tags):
            problems.append(sid + ': chordInfo.tags 非法')
            tags = []
        if not isinstance(suspect, list) or any(x not in ALLOWED_SUSPECT for x in suspect):
            problems.append(sid + ': chordInfo.suspect 非法')
            suspect = []
        if not src and suspect:
            problems.append(sid + ': 无原谱和弦却有 suspect')
        if not isinstance(stats, dict):
            problems.append(sid + ': chordInfo.stats 缺失')
        else:
            for k in ('diat', 'fit', 'cov', 'noisy'):
                v = stats.get(k)
                if not isinstance(v, (int, float)) or not (0.0 <= float(v) <= 1.0):
                    problems.append('%s: stats.%s 非法' % (sid, k))
            for k in ('bars', 'chords', 'dup', 'lowVoice'):
                if not isinstance(stats.get(k), int) or stats.get(k) < 0:
                    problems.append('%s: stats.%s 非法' % (sid, k))
            evs = stats.get('evSrc')
            if evs is not None:
                if not isinstance(evs, dict) or any(k not in ALLOWED_SRC or not isinstance(v, int)
                                                    for k, v in evs.items()):
                    problems.append(sid + ': stats.evSrc 非法')
        for tag, lab in (('scan', 'vj-scan'), ('vector', 'vj-vector'), ('text', 'vj-text')):
            if (tag in tags) != (lab in src):
                problems.append('%s: tags.%s 与 src 不一致' % (sid, tag))
        if 'partial' in tags and not src:
            problems.append(sid + ': 无原谱和弦却标 partial')
    return problems


# ── 留出法评估 ──────────────────────────────────────────────────────────────

def _clean_for_eval(intern):
    return bool(intern.get('has_print') and intern.get('eff_kp') is not None
                and not intern.get('suspect') and (intern.get('noisy') or 0) == 0
                and (intern.get('diat') or 0) >= 0.85)


def evaluate(verbose=True):
    """留出法评估：读打包数据；md5('letter/stem')%5==0 为测试集（约 20%），其余训练；
    同留出集报告槽级/小节级指标、恒主和弦基线（槽级/小节级）、按书/调式/来源分桶
    与旋律-和弦音匹配度。写 resource/jianpu-json/_chord_gen_eval.json。"""
    packs = load_bundles()
    t0 = time.time()
    items = []
    for letter, stem, song in _iter_songs(packs):
        intern = analyze_printed(song)
        if not _clean_for_eval(intern):
            continue
        sid = letter + '/' + stem
        is_test = int(hashlib.md5(sid.encode('utf-8')).hexdigest(), 16) % 5 == 0
        items.append((letter, stem, song, intern, is_test, sid))
    train_ex = []
    for letter, stem, song, intern, is_test, sid in items:
        if is_test:
            continue
        ex = build_training_examples(song, intern)
        if ex:
            train_ex.append(ex)
    model = Model(train_ex)
    agg = collections.Counter()
    perL = collections.defaultdict(collections.Counter)
    perM = collections.defaultdict(collections.Counter)
    perSrc = collections.defaultdict(collections.Counter)
    fit_gt_sum = 0.0
    fit_gen_sum = 0.0
    fit_n = 0
    n_test = 0
    for letter, stem, song, intern, is_test, sid in items:
        if not is_test:
            continue
        n_test += 1
        mode = intern['eff_mode']
        kp = intern['eff_kp']
        tonic = TONIC_STATES[mode]
        info = song.get('chordInfo') or {}
        src_labels = info.get('src') or ['(none)']
        buckets = [agg, perL[letter], perM[mode]] + [perSrc[lab] for lab in src_labels]
        groups, _ = build_analysis_units(song, intern)
        # 预测
        pred_by_key = {}
        for g in groups:
            states, _c = model.infer_group(mode, g)
            for sl, st in zip(g, states):
                pred_by_key[id(sl)] = st
        # 槽级（GT 槽 = 该槽起点时活跃印刷和弦，相对有效调）
        seg_nodes = collections.defaultdict(list)
        for g in groups:
            for sl in g:
                gt = sl.get('gt')
                if gt is None:
                    continue
                pred = pred_by_key.get(id(sl))
                if pred is None:
                    continue
                hit_r = pred[0] % 12 == gt[0] % 12
                hit_e = hit_r and pred[1] == gt[1]
                base_r = tonic[0] % 12 == gt[0] % 12
                base_e = base_r and tonic[1] == gt[1]
                for bucket in buckets:
                    bucket['slots'] += 1
                    bucket['s_root'] += 1 if hit_r else 0
                    bucket['s_exact'] += 1 if hit_e else 0
                    bucket['base_s_root'] += 1 if base_r else 0
                    bucket['base_s_exact'] += 1 if base_e else 0
                seg_nodes[(sl['si'], sl['seg'])].append((sl, pred, gt))
        # 小节级（首槽比较 + 小节内任一印刷和弦，仅限本小节音符区间 [a,b)）
        for (si, seg), lst in seg_nodes.items():
            first = lst[0]
            pred = first[1]
            gt0 = first[2]
            hit_r = pred[0] % 12 == gt0[0] % 12
            hit_e = hit_r and pred[1] == gt0[1]
            cm = intern['maps'][si] if si < len(intern['maps']) else {}
            segs = intern.get('segs_by_sys') or []
            a, b = 0, 10 ** 9
            if si < len(segs) and seg < len(segs[si]):
                a, b = segs[si][seg][0], segs[si][seg][1]
            any_hit = False
            for i, (pc, _suf, q) in cm.items():
                if not (a <= i < b):
                    continue
                if ((pc - kp) % 12, q) == (pred[0] % 12, pred[1]):
                    any_hit = True
                    break
            base_r = tonic[0] % 12 == gt0[0] % 12
            base_e = base_r and tonic[1] == gt0[1]
            for bucket in buckets:
                bucket['bars'] += 1
                bucket['b_root'] += 1 if hit_r else 0
                bucket['b_exact'] += 1 if hit_e else 0
                bucket['b_any'] += 1 if any_hit else 0
                bucket['base_b_root'] += 1 if base_r else 0
                bucket['base_b_exact'] += 1 if base_e else 0
        # 旋律-和弦音匹配度：原谱 vs 生成（同一槽集：只统计有印刷 GT 的槽）
        def fit_states(state_of_slot):
            hit = 0.0
            tot = 0.0
            for g in groups:
                for sl in g:
                    if sl.get('gt') is None:
                        continue
                    st = state_of_slot(sl)
                    if st is None:
                        continue
                    tones = chord_tones(st[0], st[1])
                    for pc, _strong, w in sl['feats']:
                        tot += w
                        if pc in tones:
                            hit += w
            return hit / tot if tot > 0 else 0.0
        fg = fit_states(lambda sl: sl.get('gt'))
        fp = fit_states(lambda sl: pred_by_key.get(id(sl)))
        fit_gt_sum += fg
        fit_gen_sum += fp
        fit_n += 1

    def metrics(c):
        slots = max(1, c['slots'])
        bars = max(1, c['bars'])
        return {
            'slots': c['slots'], 'bars': c['bars'],
            'slot_root': round(c['s_root'] / slots, 3),
            'slot_exact': round(c['s_exact'] / slots, 3),
            'bar_root': round(c['b_root'] / bars, 3),
            'bar_exact': round(c['b_exact'] / bars, 3),
            'bar_any': round(c['b_any'] / bars, 3),
            'baseline_tonic_slot_root': round(c['base_s_root'] / slots, 3),
            'baseline_tonic_slot_exact': round(c['base_s_exact'] / slots, 3),
            'baseline_tonic_bar_root': round(c['base_b_root'] / bars, 3),
            'baseline_tonic_bar_exact': round(c['base_b_exact'] / bars, 3),
        }

    res = {
        'generated': time.strftime('%Y-%m-%d %H:%M:%S'),
        'corpus': {'songs_clean': len(items), 'train': len(train_ex), 'test': n_test,
                   'split': "md5('letter/stem') % 5 == 0 → 测试集，其余训练（排除 suspect/噪声/diat<0.85）",
                   'states_major': len(model.states['大调']), 'states_minor': len(model.states['小调'])},
        'overall': metrics(agg),
        'by_letter': {L: metrics(c) for L, c in sorted(perL.items())},
        'by_mode': {m: metrics(c) for m, c in sorted(perM.items())},
        'by_source': {s: metrics(c) for s, c in sorted(perSrc.items())},
        'fit': {'printed_avg': round(fit_gt_sum / max(1, fit_n), 3),
                'gen_avg': round(fit_gen_sum / max(1, fit_n), 3), 'songs': fit_n,
                'note': '同一槽集（只含有印刷 GT 的槽）上计算'},
        'note': 'GT=该槽/小节起点时活跃印刷和弦（相对和弦有效调）；槽级按所有有 GT 的有音高槽，' \
                '小节级按小节首槽；bar_any=小节首预测和弦命中本小节音符区间 [a,b) 内任一印刷和弦（根+性质）；' \
                'by_source 按 chordInfo.src 来源分桶（多来源歌曲可计入多桶）。与旧 chord_infer.py 的' \
                'd+b 训练/其余测试切分与口径不同，数值不可直接对比。',
        'seconds': round(time.time() - t0, 1),
    }
    EVAL_OUT.parent.mkdir(parents=True, exist_ok=True)
    EVAL_OUT.write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding='utf-8')
    if verbose:
        ov = res['overall']
        print('=== chord_gen --eval：干净语料 %d（训练 %d / 测试 %d）；状态 大调 %d / 小调 %d；耗时 %.1fs'
              % (res['corpus']['songs_clean'], res['corpus']['train'], res['corpus']['test'],
                 res['corpus']['states_major'], res['corpus']['states_minor'], res['seconds']))
        print('    槽级：根 %.3f / 根+性质 %.3f（恒主和弦 根 %.3f / 精确 %.3f）'
              % (ov['slot_root'], ov['slot_exact'],
                 ov['baseline_tonic_slot_root'], ov['baseline_tonic_slot_exact']))
        print('    小节级：根 %.3f / 精确 %.3f / 任一 %.3f（恒主和弦 根 %.3f）'
              % (ov['bar_root'], ov['bar_exact'], ov['bar_any'], ov['baseline_tonic_bar_root']))
        print('    旋律-和弦音匹配 fit：原谱 %.3f / 生成 %.3f'
              % (res['fit']['printed_avg'], res['fit']['gen_avg']))
        for L, m in res['by_letter'].items():
            print('      %-7s slots=%-4d root=%.3f exact=%.3f | bars=%-4d root=%.3f exact=%.3f any=%.3f'
                  % (L, m['slots'], m['slot_root'], m['slot_exact'], m['bars'],
                     m['bar_root'], m['bar_exact'], m['bar_any']))
    return res


# ── 审计输出 ────────────────────────────────────────────────────────────────

AUDIT_COLS = ['id', 'title', 'src', 'event_by_src', 'tags', 'suspect', 'partial', 'cov', 'diat', 'fit',
              'noisy', 'dupChord', 'key', 'keySrc', 'mode', 'modeSrc', 'conf', 'genEvents',
              'genFallback', 'lowVoice']


def audit(packs=None, write=True):
    packs = packs or load_bundles()
    rows = []
    summary = collections.Counter()
    all_src = collections.Counter()
    suspect_list = []
    scan_list = []
    vector_list = []
    for letter, stem, song in _iter_songs(packs):
        sid = letter + '/' + stem
        info = song.get('chordInfo') or {}
        cg = song.get('chordGen') or {}
        meta = song.get('meta') or {}
        ev = sum(len(parse_gen_events(x)) for x in (cg.get('s') or []))
        st = info.get('stats') or {}
        src = info.get('src') or []
        tags = info.get('tags') or []
        ev_src = st.get('evSrc') or {}
        row = {
            'id': sid, 'title': meta.get('title', ''), 'src': '+'.join(src),
            'event_by_src': ';'.join('%s:%d' % kv for kv in sorted(ev_src.items())),
            'tags': '+'.join(tags), 'suspect': '+'.join(info.get('suspect') or []),
            'partial': 1 if 'partial' in tags else 0,
            'cov': st.get('cov', 0), 'diat': st.get('diat', 0), 'fit': st.get('fit', 0),
            'noisy': st.get('noisy', 0), 'dupChord': st.get('dup', 0),
            'key': cg.get('key') or meta.get('key', ''), 'keySrc': cg.get('keySrc', ''),
            'mode': cg.get('mode', ''), 'modeSrc': cg.get('modeSrc', ''),
            'conf': cg.get('conf', 0), 'genEvents': ev, 'genFallback': 1 if cg.get('fb') else 0,
            'lowVoice': st.get('lowVoice', 0),
        }
        rows.append(row)
        summary['songs'] += 1
        summary['genEvents'] += ev
        if not cg.get('s') or ev == 0:
            summary['genEmpty'] += 1
        if cg.get('fb'):
            summary['genFallback'] += 1
        summary['keySrc_' + str(cg.get('keySrc', '?'))] += 1
        summary['modeSrc_' + str(cg.get('modeSrc', '?'))] += 1
        if not info.get('src'):
            summary['no_print'] += 1
        else:
            summary['printed'] += 1
        for s in src:
            all_src[s] += 1
        for t in tags:
            summary['tag_' + t] += 1
        if info.get('suspect'):
            summary['suspect'] += 1
            suspect_list.append({'id': sid, 'title': row['title'], 'suspect': info.get('suspect'),
                                 'src': src, 'diat': st.get('diat'), 'fit': st.get('fit'),
                                 'bars': st.get('bars'), 'chords': st.get('chords')})
        if 'scan' in tags:
            scan_list.append(sid)
        if 'vector' in tags:
            vector_list.append(sid)
    summary['songs_with_scan_tag'] = len(scan_list)
    summary['songs_with_vector_tag'] = len(vector_list)
    out = {
        'generated': time.strftime('%Y-%m-%d %H:%M:%S'),
        'summary': dict(summary),
        'src_song_counts': dict(all_src.most_common()),
        'suspect_songs': suspect_list,
        'scan_tag_count': len(scan_list),
        'vector_tag_count': len(vector_list),
        'scan_tag_ids': scan_list,
        'vector_tag_ids': vector_list,
    }
    if write:
        AUDIT_CSV.parent.mkdir(parents=True, exist_ok=True)
        lines = [','.join(AUDIT_COLS)]
        for r in rows:
            vals = []
            for c in AUDIT_COLS:
                v = r.get(c, '')
                s = str(v).replace('"', '""')
                if any(ch in s for ch in ',"\n'):
                    s = '"' + s + '"'
                vals.append(s)
            lines.append(','.join(vals))
        AUDIT_CSV.write_text('\n'.join(lines) + '\n', encoding='utf-8')
        SUMMARY_OUT.parent.mkdir(parents=True, exist_ok=True)
        SUMMARY_OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')
    return out


# ── 命令行 ──────────────────────────────────────────────────────────────────

def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument('--eval', action='store_true')
    ap.add_argument('--audit', action='store_true')
    ap.add_argument('--check', action='store_true')
    args = ap.parse_args()
    if not (args.eval or args.audit or args.check):
        ap.print_help()
        return 0
    if args.check:
        packs = load_bundles()
        probs = check_all(packs)
        print('=== chord_gen --check：%s' % ('通过' if not probs else '发现 %d 个问题' % len(probs)))
        for p in probs[:40]:
            print('   ', p)
        if probs:
            return 1
    if args.audit:
        out = audit()
        s = out['summary']
        print('=== chord_gen --audit：%d 曲；有原谱 %d / 无原谱 %d；scan 标识 %d / vector 标识 %d；疑似 %d；空生成 %d'
              % (s.get('songs', 0), s.get('printed', 0), s.get('no_print', 0),
                 s.get('songs_with_scan_tag', 0), s.get('songs_with_vector_tag', 0),
                 s.get('suspect', 0), s.get('genEmpty', 0)))
        print('    来源分布（曲数）：%s' % ', '.join('%s=%d' % kv for kv in out['src_song_counts'].items()))
        print('    → %s / %s' % (AUDIT_CSV.relative_to(ROOT), SUMMARY_OUT.relative_to(ROOT)))
    if args.eval:
        evaluate()
    return 0


if __name__ == '__main__':
    sys.exit(main())
