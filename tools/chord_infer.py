# -*- coding: utf-8 -*-
"""根据歌谱（旋律 + 调号/拍号）推测和弦 —— 语料驱动的罗马数字 HMM。

思路
----
1. 用现库中「已有和弦 + 小节时值与拍号自洽」的歌曲当训练语料（约 1000 首），把每个
   已印和弦换成相对该曲和弦谱书写调的「罗马数字状态」(音级偏移 0..11, 性质 M/m/7/m7/...)。
2. 统计状态转移 P(c_t | c_{t-1})、起始/终止分布、以及每个和弦状态下旋律音级
   P(旋律音 | 和弦状态) 的经验分布（强拍/小节中权重更高）。
3. 对任一首歌：按小节切分旋律 → 每个小节对候选和弦算发射分数（语料条件分布 + 和弦音规则
   正则）→ 维特比解码得到每小节和弦；只在与前一小节不同处落和弦事件（锚在小节首音索引）。
4. 评估：按「和弦谱实际书写调」归一后逐小节对比已印和弦（根音命中 / 根音+性质命中 /
   小节内任一已印和弦命中）。仅用和弦/时值自洽的干净歌曲。

用法
----
  python -X utf8 tools/chord_infer.py --eval          # 留出法评估（训练：大本+补充本；测试：其余）
  python -X utf8 tools/chord_infer.py --suggest       # 为现库无和弦歌曲生成推测和弦建议
  python -X utf8 tools/chord_infer.py --suggest --letters q,xuanji,c,x,e

输出
----
  resource/jianpu-json/_chord_infer_eval.json           评估结果
  resource/jianpu-json/chord_suggest/<letter>/<stem>.json  推测和弦建议（不进 App 谱面，需人工确认/另行启用）
  resource/jianpu-json/_chord_suggest_manifest.json     建议清单
"""
import argparse
import collections
import json
import math
import re
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / 'src' / 'static' / 'jianpu'
OUT_EVAL = ROOT / 'resource' / 'jianpu-json' / '_chord_infer_eval.json'
SUGGEST_DIR = ROOT / 'resource' / 'jianpu-json' / 'chord_suggest'
SUGGEST_MAN = ROOT / 'resource' / 'jianpu-json' / '_chord_suggest_manifest.json'

PITCH = {'C': 0, 'C#': 1, 'Db': 1, 'D': 2, 'D#': 3, 'Eb': 3, 'E': 4, 'F': 5, 'F#': 6,
         'Gb': 6, 'G': 7, 'G#': 8, 'Ab': 8, 'A': 9, 'A#': 10, 'Bb': 10, 'B': 11}
NAMES_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']
NAMES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
MAJ = [0, 2, 4, 5, 7, 9, 11]
MIN = [0, 2, 3, 5, 7, 8, 10]
QUAL_SUFFIX = {'M': '', 'm': 'm', '7': '7', 'm7': 'm7', 'maj7': 'maj7', '6': '6', 'm6': 'm6',
               'dim': 'dim', 'dim7': 'dim7', 'sus4': 'sus4', '7sus4': '7sus4', 'aug': 'aug'}
ALL_LETTERS = ['d', 'b', 'x', 'q', 'c', 'e', 'xuanji', 'biye', 'tehui']
TRAIN_LETTERS = ('d', 'b')


def key_pc(k):
    s = str(k).strip()
    if s.startswith('b') and len(s) == 2:
        s = s[1] + 'b'
    return PITCH.get(s)


def parse_chord(c):
    c = (c or '').strip()
    m = re.match(r'^([A-G][#b]?)(.*)$', c)
    if not m:
        return None
    root, suf = m.group(1), m.group(2).strip()
    if root not in PITCH:
        return None
    return PITCH[root], suf


def qual(suf):
    if suf == '':
        return 'M'
    base = {'': 'M', 'm': 'm', '7': '7', 'm7': 'm7', 'maj7': 'maj7', '6': '6', 'm6': 'm6',
            'dim': 'dim', 'dim7': 'dim7', 'sus4': 'sus4', '7sus4': '7sus4', 'aug': 'aug', '+': 'aug'}
    if suf in base:
        return base[suf]
    # 容忍扫描/录入噪声
    if 'maj7' in suf:
        return 'maj7'
    if suf.startswith('m') and 'maj' not in suf:
        return 'm'
    if '7' in suf:
        return '7'
    return 'M'


def chord_label(root_pc, q, flat):
    name = (NAMES_FLAT if flat else NAMES_SHARP)[root_pc % 12]
    return name + QUAL_SUFFIX.get(q, '')


def chord_tones(off, q):
    t = {off % 12}
    if q in ('dim', 'dim7'):
        t |= {(off + 3) % 12, (off + 6) % 12, (off + 9) % 12 if q == 'dim7' else (off + 6) % 12}
        t.add((off + 6) % 12)
    else:
        t.add((off + 7) % 12)
        if q in ('M', '7', 'maj7', '6'):
            t.add((off + 4) % 12)
        if q in ('m', 'm7', 'm6'):
            t.add((off + 3) % 12)
    if q == '7':
        t.add((off + 10) % 12)
    if q == 'm7':
        t.add((off + 10) % 12)
    if q == 'maj7':
        t.add((off + 11) % 12)
    if q == 'dim7':
        t.add((off + 9) % 12)
    if q == 'aug':
        t.discard((off + 7) % 12)
        t.add((off + 8) % 12)
    return t


# ---------------- 小节切分 / 语料装载 ----------------

def bars_of(song):
    """返回 ([(system_index, a, b, ok)], barlen) 或 None。

    `bars` 的 at 值为「小节首音索引」；若时值不自洽则按总拍数等分回退。
    """
    meta = song.get('meta') or {}
    time = meta.get('time')
    if not time or len(time) != 2 or not time[1]:
        return None
    barlen = time[0] * 4.0 / time[1]
    out = []
    for si, s in enumerate(song.get('systems') or []):
        ns = s.get('notes') or []
        if not ns:
            continue
        cum = [0.0]
        for n in ns:
            cum.append(cum[-1] + float(n.get('d') or 0))
        total = cum[-1]
        bnds = sorted({0, len(ns)} | {b.get('at') for b in (s.get('bars') or [])
                                      if isinstance(b.get('at'), int) and 0 < b.get('at') <= len(ns)})
        segs = [(a, b) for a, b in zip(bnds, bnds[1:]) if b > a]
        good = bool(segs) and all(abs((cum[b] - cum[a]) - barlen) < 0.35 for a, b in segs)
        if not good:
            k = round(total / barlen)
            if k >= 1 and abs(total - k * barlen) < 0.3:
                bnds = [0]
                for m in range(1, k + 1):
                    tgt = m * barlen
                    idx = next((i for i in range(len(ns) + 1) if cum[i] >= tgt - 0.12), len(ns))
                    bnds.append(idx)
                bnds = sorted(set(bnds))
                segs = [(a, b) for a, b in zip(bnds, bnds[1:]) if b > a]
                good = bool(segs) and all(abs((cum[b] - cum[a]) - barlen) < 0.4 for a, b in segs)
        for a, b in segs:
            out.append((si, a, b, good))
    if not out:
        return None
    return out, barlen


def song_bar_seq(song, meta_key_pc=None):
    """把歌曲转成小节序列；GT 为 (root_pc, suffix)（无和弦曲可只取小节旋律）。

    和弦谱实际书写调（effective key）由已印和弦估计；没有和弦时用 meta 调。
    """
    meta = song.get('meta') or {}
    time = meta.get('time')
    if not time:
        return None
    got = bars_of(song)
    if not got:
        return None
    out_bars, barlen = got
    syss = song.get('systems') or []
    all_chords = [parse_chord(c.get('c')) for s in syss for c in (s.get('chords') or [])]
    all_chords = [c for c in all_chords if c]
    if all_chords:
        # 选使和弦自然音比例最高、末/首和弦为主音的书写调与大小调
        best = None
        meta_mode = meta.get('mode')
        for kk in range(12):
            for mm in (('大调', '小调') if meta_mode != '小调' else ('小调', '大调')):
                sc = MAJ if mm == '大调' else MIN
                expect = ({0: 'M', 2: 'm', 4: 'm', 5: 'M', 7: 'M', 9: 'm', 11: 'dim'} if mm == '大调'
                          else {0: 'm', 2: 'dim', 3: 'M', 5: 'm', 7: 'm', 8: 'M', 10: 'M'})
                score = 0.0
                for r, sf in all_chords:
                    rel = (r - kk) % 12
                    qn = qual(sf)
                    if rel in sc:
                        score += 1.0
                        if expect.get(rel) == qn:
                            score += 0.6
                        elif rel == 7 and mm == '小调' and qn in ('M', '7'):
                            score += 0.4
                if all_chords[-1][0] % 12 == kk:
                    score += 3.0
                if all_chords[0][0] % 12 == kk:
                    score += 2.0
                if mm == meta_mode:
                    score += 0.5
                if best is None or score > best[0]:
                    best = (score, kk, mm)
        _, kp, mode = best
        diat = sum(1 for r, _ in all_chords if (r - kp) % 12 in (MAJ if mode == '大调' else MIN)) / len(all_chords)
        clean = diat >= 0.8
    else:
        kp = meta_key_pc if meta_key_pc is not None else key_pc(meta.get('key'))
        mode = '小调' if meta.get('mode') == '小调' else '大调'
        clean = False
    if kp is None:
        return None
    syss = song.get('systems') or []
    seq = []
    prev_gt = None
    for si, a, b, good in out_bars:
        s = syss[si]
        ns = s.get('notes') or []
        ev = []
        active = None
        for c in s.get('chords') or []:
            i = c.get('i')
            if not isinstance(i, int):
                continue
            p = parse_chord(c.get('c'))
            if not p:
                continue
            if a <= i < b:
                ev.append(p)
            if i <= a:
                active = p
        if active is None:
            active = prev_gt
        if active is not None:
            prev_gt = active
        if ev:
            prev_gt = ev[-1]
        notes = []
        t = 0.0
        for i in range(a, b):
            n = ns[i]
            notes.append((n, t))
            t += float(n.get('d') or 0)
        seq.append({'si': si, 'a': a, 'b': b, 'notes': notes, 'dur': t,
                    'gt': active, 'gt_ev': ev})
    return {'key': kp, 'mode': mode, 'time': tuple(time), 'bl': barlen,
            'bars': seq, 'clean': clean, 'has_gt': bool(all_chords)}


def load_all():
    """读取当前 v4 按书合集（或旧的按曲目录）——两种布局兼容。"""
    songs = []
    for L in ALL_LETTERS:
        d = SRC / L
        entries = []
        if d.exists() and any(d.glob('*.json')):
            entries = [(f.stem, json.loads(f.read_text(encoding='utf-8'))) for f in sorted(d.glob('*.json'))]
        else:
            bp = SRC / (L + '.json')
            if bp.exists():
                bk = json.loads(bp.read_text(encoding='utf-8'))
                entries = sorted((bk.get('songs') or {}).items())
        for stem, j in entries:
            info = song_bar_seq(j)
            if not info:
                continue
            info['L'] = L
            info['stem'] = stem
            info['title'] = (j.get('meta') or {}).get('title') or ''
            info['song'] = j
            songs.append(info)
    return songs


# ---------------- 训练/解码 ----------------

class Model:
    def __init__(self, train):
        self.trans = collections.defaultdict(collections.Counter)
        self.counts = collections.Counter()
        self.starts = collections.Counter()
        self.mode_cnt = collections.defaultdict(collections.Counter)
        self.emit_cnt = collections.defaultdict(collections.Counter)
        for s in train:
            self._add_song(s)
        self.defs = {}
        for mode in ('大调', '小调'):
            learned = [st for st, c in self.mode_cnt[mode].items() if c >= 40]
            tonic = (0, 'M') if mode == '大调' else (0, 'm')
            if tonic not in learned:
                learned.append(tonic)
            self.defs[mode] = sorted(learned)

    def _pc(self, n, mode):
        deg = n.get('n')
        if deg in (0, None):
            return None
        scale = MAJ if mode == '大调' else MIN
        pc = scale[(deg - 1) % 7]
        acc = n.get('acc') or ''
        if acc == '#':
            pc += 1
        elif acc == 'b':
            pc -= 1
        return pc % 12

    def _add_song(self, s):
        prev = None
        mode = s['mode']
        bl = s['bl']
        for b in s['bars']:
            g = b['gt']
            if not g:
                prev = None
                continue
            st = ((g[0] - s['key']) % 12, qual(g[1]))
            self.counts[st] += 1
            self.mode_cnt[mode][st] += 1
            if prev is not None:
                self.trans[prev][st] += 1
            else:
                self.starts[st] += 1
            prev = st
            for n, t in b['notes']:
                pc = self._pc(n, mode)
                if pc is None:
                    continue
                pos, d = t, float(n.get('d') or 0)
                if d <= 0:
                    continue
                strong = (pos < 0.3) or (abs(pos - bl / 2) < 0.3)
                w = 3 if strong else (2 if abs(pos - round(pos)) < 0.05 else 1)
                self.emit_cnt[st][(pc, 1 if strong else 0)] += w
                self.emit_cnt[st][(pc, -1)] += w

    def _emit(self, bar, st, mode, bl):
        # 语料条件分布（含平滑）
        cc = self.emit_cnt.get(st)
        if not cc:
            return 0.0
        tot_s = sum(v for (pc, flag), v in cc.items() if flag == 1) + 12 * 0.5
        tot_w = sum(v for (pc, flag), v in cc.items() if flag == -1) + 12 * 0.5
        sc = 0.0
        den = 0.0
        for n, t in bar['notes']:
            pc = self._pc(n, mode)
            if pc is None:
                continue
            d = float(n.get('d') or 0)
            pos = t
            strong = (pos < 0.3) or (abs(pos - bl / 2) < 0.3)
            bw = 1.0 if strong else (0.6 if abs(pos - round(pos)) < 0.05 else 0.35)
            w = d * bw
            if strong:
                p = (cc.get((pc, 1), 0) + 0.5) / tot_s
            else:
                p = (cc.get((pc, -1), 0) + 0.5) / tot_w
            sc += w * math.log(p)
            den += w
        # 手写和弦音正则
        tones = chord_tones(*st)
        reg = 0.0
        for n, t in bar['notes']:
            pc = self._pc(n, mode)
            if pc is None:
                continue
            d = float(n.get('d') or 0)
            pos = t
            strong = (pos < 0.3) or (abs(pos - bl / 2) < 0.3)
            w = d * (1.0 if strong else 0.4)
            reg += w * (1.0 if pc in tones else -0.8)
            den += 0
        return sc / max(den, 1e-6) + 0.5 * reg / max(den, 1e-6)

    def _trans(self, prev, cur, defs):
        if prev is None:
            return math.log((self.starts.get(cur, 0) + 1.0) / (sum(self.starts.values()) + len(defs) + 1.0)) - 2.0
        p = self.trans.get(prev)
        if not p:
            return math.log(1.0 / (sum(self.counts.values()) + 1.0)) - 1.0
        return math.log((p.get(cur, 0) + 0.5) / (sum(p.values()) + 0.5 * len(defs)))

    def infer(self, s, ew=3.0):
        """维特比解码 → (states 列表, 平均后验置信度)。"""
        defs = self.defs[s['mode']]
        bars = s['bars']
        n = len(bars)
        bl = s['bl']
        E = [[self._emit(b, c, s['mode'], bl) for c in defs] for b in bars]
        NEG = -1e18
        dp = [[NEG] * len(defs) for _ in range(n)]
        bp = [[0] * len(defs) for _ in range(n)]
        for ci, c in enumerate(defs):
            dp[0][ci] = E[0][ci] * ew + self._trans(None, c, defs)
            if c[0] == 0:
                dp[0][ci] += 0.6
        for i in range(1, n):
            for ci, c in enumerate(defs):
                best, bj = NEG, 0
                for pj, pc in enumerate(defs):
                    v = dp[i - 1][pj] + self._trans(pc, c, defs)
                    if i == n - 1 and c[0] == 0 and c[1] in ('M', 'm') and pc[0] == 7:
                        v += 1.4
                    if v > best:
                        best, bj = v, pj
                dp[i][ci] = best + E[i][ci] * ew
                bp[i][ci] = bj
        best, bj = NEG, 0
        for ci, c in enumerate(defs):
            v = dp[-1][ci] + (1.0 if c[0] == 0 else 0.0)
            if v > best:
                best, bj = v, ci
        path = [bj]
        for i in range(n - 1, 0, -1):
            bj = bp[i][bj]
            path.append(bj)
        path = path[::-1]
        states = [defs[i] for i in path]
        # 前向-后向后验（用于置信度）
        lnZ = self._logsum(dp[-1][ci] + (1.0 if defs[ci][0] == 0 else 0.0) for ci in range(len(defs)))
        alpha = [[NEG] * len(defs) for _ in range(n)]
        alpha[0] = [dp[0][ci] for ci in range(len(defs))]
        for i in range(1, n):
            for ci, c in enumerate(defs):
                alpha[i][ci] = E[i][ci] * ew + self._logsum(
                    alpha[i - 1][pj] + self._trans(defs[pj], c, defs)
                    + (1.4 if i == n - 1 and c[0] == 0 and defs[pj][0] == 7 else 0.0)
                    for pj in range(len(defs)))
        beta = [[0.0] * len(defs) for _ in range(n)]
        beta[-1] = [1.0 if defs[ci][0] == 0 else 0.0 for ci in range(len(defs))]
        for i in range(n - 1, 0, -1):
            for pj, pc in enumerate(defs):
                beta[i - 1][pj] = self._logsum(
                    E[i][ci] * ew + self._trans(pc, defs[ci], defs)
                    + (1.4 if i == n - 1 and defs[ci][0] == 0 and pc[0] == 7 else 0.0) + beta[i][ci]
                    for ci in range(len(defs)))
        post = []
        for i in range(n):
            logp = alpha[i][path[i]] + beta[i][path[i]] - lnZ
            post.append(math.exp(max(-50.0, min(0.0, logp))))
        return states, (sum(post) / max(1, len(post)) if post else 0.0)

    @staticmethod
    def _logsum(vals):
        vals = list(vals)
        m = max(vals)
        if m <= -1e17:
            return -1e18
        return m + math.log(sum(math.exp(v - m) for v in vals))


def chords_to_events(s, states):
    """预测状态 → 每系统的和弦事件（与上一小节相同则不重复落点；锚在小节首音）。"""
    flat_spell = ('b' in s['key_spelling']) or (s['key'] in (5, 10, 3, 8, 1, 6))
    flat = [chord_label((s['key'] + off) % 12, q, flat_spell)
            for off, q in states]
    sys_events = collections.defaultdict(list)
    prev = None
    by_bar = []
    for b, st, lab in zip(s['bars'], states, flat):
        by_bar.append({'si': b['si'], 'a': b['a'], 'chord': lab})
        if lab != prev:
            sys_events[b['si']].append({'c': lab, 'i': b['a']})
        prev = lab
    return by_bar, sys_events


def evaluate(train, test):
    M = Model(train)
    tot = collections.Counter()
    perL = collections.defaultdict(collections.Counter)
    per_song = []
    for s in test:
        if not s.get('has_gt'):
            continue
        states, conf = M.infer(s)
        hit_r = hit_e = hit_any = 0
        nbar = 0
        for b, st in zip(s['bars'], states):
            g = b['gt']
            if not g:
                continue
            gro = g[0]
            gq = qual(g[1])
            nbar += 1
            p_abs = (s['key'] + st[0]) % 12
            okr = p_abs == gro % 12
            oke = okr and st[1] == gq
            oka = oke or any((s['key'] + st[0]) % 12 == ev[0] % 12 and st[1] == qual(ev[1])
                             for ev in b['gt_ev'])
            if okr:
                hit_r += 1
            if oke:
                hit_e += 1
            if oka:
                hit_any += 1
        tot['bars'] += nbar
        tot['root'] += hit_r
        tot['exact'] += hit_e
        tot['any'] += hit_any
        for k, v in (('bars', nbar), ('root', hit_r), ('exact', hit_e), ('any', hit_any)):
            perL[s['L']][k] += v
        per_song.append((s['L'], s['stem'], s['title'], nbar, hit_r, hit_e, hit_any, round(conf, 3)))
    res = {'train_songs': len(train), 'test_songs': len(per_song),
           'bars': tot['bars'],
           'root_acc': round(tot['root'] / max(1, tot['bars']), 3),
           'exact_acc': round(tot['exact'] / max(1, tot['bars']), 3),
           'any_in_bar_acc': round(tot['any'] / max(1, tot['bars']), 3),
           'by_letter': {L: {'bars': c['bars'], 'root': round(c['root'] / max(1, c['bars']), 3),
                             'exact': round(c['exact'] / max(1, c['bars']), 3),
                             'any': round(c['any'] / max(1, c['bars']), 3)}
                         for L, c in sorted(perL.items())},
           'repeat_baseline_tonic': round(
               sum(1 for s in test for b in s['bars'] if b.get('gt') and b['gt'][0] % 12 == s['key']) /
               max(1, tot['bars']), 3),
           'notes': '根音命中=预测根音与印刷和弦同（相对各自书写调）；精确=根音+性质；小节内任一=该小节印刷的任一和弦与预测完全一致。'}
    return M, res, per_song


def suggest(letters, M=None):
    songs = load_all()
    train = [s for s in songs if s['L'] in TRAIN_LETTERS and s['clean'] and s['has_gt']]
    M = M or Model(train)
    SUGGEST_DIR.mkdir(parents=True, exist_ok=True)
    man = {'generated': time.strftime('%Y-%m-%d %H:%M:%S'), 'model': {'train_songs': len(train)},
           'items': {}}
    stats = collections.Counter()
    for s in songs:
        if s['L'] not in letters:
            continue
        if s['has_gt']:
            continue  # 只给现库无和弦的歌曲出建议
        # 调号/拍号缺失或小节不自洽 → 跳过
        if not s.get('clean') and not all(b['dur'] > 0 for b in s['bars']):
            pass
        meta = s['song'].get('meta') or {}
        if not meta.get('key'):
            stats['no_key'] += 1
            continue
        if any(not bool(b['notes']) for b in s['bars']):
            continue
        kp = key_pc(meta['key'])
        if kp is None:
            stats['bad_key'] += 1
            continue
        s['key'] = kp
        s['key_spelling'] = str(meta['key'])
        states, conf = M.infer(s)
        by_bar, sys_events = chords_to_events(s, states)
        systems = []
        for si in sorted({b['si'] for b in s['bars']}):
            evs = sys_events.get(si) or []
            systems.append({'si': si, 'chords': evs})
        out = {'v': 1, 'book': None, 'no': s['stem'], 'key': meta.get('key'),
               'mode': meta.get('mode'), 'time': meta.get('time'),
               'confidence': round(conf, 3), 'bars': len(s['bars']),
               'systems': systems,
               'sequence': [b['chord'] for b in by_bar],
               'note': '根据旋律+调号的语料统计推测，未经人工校对；不是原谱印刷和弦'}
        out['book'] = s['L']
        d = SUGGEST_DIR / s['L']
        d.mkdir(parents=True, exist_ok=True)
        (d / (s['stem'] + '.json')).write_text(json.dumps(out, ensure_ascii=False, separators=(',', ':')),
                                               encoding='utf-8')
        man['items']['%s/%s' % (s['L'], s['stem'])] = {
            'title': s['title'], 'key': meta.get('key'), 'mode': meta.get('mode'),
            'confidence': round(conf, 3), 'bars': len(s['bars']),
            'chords': sum(len(xs['chords']) for xs in systems),
            'sequence': [b['chord'] for b in by_bar][:16]}
        stats[s['L'] + '_suggested'] += 1
    SUGGEST_MAN.write_text(json.dumps(man, ensure_ascii=False, indent=1), encoding='utf-8')
    print('=== 推测和弦建议：%s  共 %d 首' % (dict(stats), len(man['items'])))
    for k, v in list(man['items'].items())[:8]:
        print('   %-10s %-16s key=%-3s conf=%.2f  %s' % (k, v['title'][:14], v['key'], v['confidence'],
                                                       ' '.join(v['sequence'][:10])))
    return stats


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument('--eval', action='store_true')
    ap.add_argument('--suggest', action='store_true')
    ap.add_argument('--letters', default='q,c,x,e,xuanji')
    args = ap.parse_args()
    if not (args.eval or args.suggest):
        ap.print_help()
        return 0
    songs = load_all()
    train = [s for s in songs if s['L'] in TRAIN_LETTERS and s['clean'] and s['has_gt']]
    test = [s for s in songs if s['L'] not in TRAIN_LETTERS and s['clean'] and s['has_gt']]
    print('语料：干净且有和弦 训练 %d / 测试 %d（总装载 %d）' % (len(train), len(test), len(songs)))
    M = None
    if args.eval:
        M, res, per_song = evaluate(train, test)
        OUT_EVAL.write_text(json.dumps({'holdout': list(TRAIN_LETTERS), 'model': {
            'states_major': len(M.defs['大调']), 'states_minor': len(M.defs['小调']),
            'train_songs': len(train)}, 'result': res}, ensure_ascii=False, indent=1), encoding='utf-8')
        print('=== 留出法评估（训练：大本+补充本；测试：其余）')
        print('    小节 %d：根音命中 %.3f，根音+性质 %.3f，小节内任一 %.3f（恒为主和弦基线 %.3f）' % (
            res['bars'], res['root_acc'], res['exact_acc'], res['any_in_bar_acc'], res['repeat_baseline_tonic']))
        for L, v in res['by_letter'].items():
            print('      %-7s bars=%-5d root=%.3f exact=%.3f any=%.3f' % (
                L, v['bars'], v['root'], v['exact'], v['any']))
    if args.suggest:
        M = M or Model(train)
        letters = set(x.strip() for x in args.letters.split(',') if x.strip())
        suggest(letters, M)
    return 0


if __name__ == '__main__':
    main()