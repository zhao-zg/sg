#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
pack-jianpu.py — 简谱 JSON 打包链（Phase A，v2 单谱面合并，随 App 静态打包）

将 resource/jianpu-json/{蓝版,白版}/ 的转换产物合并为**单谱面** v2 格式并瘦身，
直接输出到 src/static/jianpu/（随 main.py 构建进入 output/：PWA 由 Pages 部署，
APK 由 cap sync 打进 assets——数据仅 18MB，无需 R2/Pages 资源上传与下载弹框）：

  输入：
    resource/jianpu-json/蓝版/<书>/<stem>.json   蓝版全量（6 书，逐节展开谱面）
    resource/jianpu-json/白版/<书>/<stem>.json   白版（单谱面 + 吉他和弦 + 繁体歌词）
    src/static/songs/<书>.json                   歌曲索引（条目覆盖自检用）

  输出（目录 src/static/jianpu/ 为本脚本产物，每次运行整体重建）：
    src/static/jianpu/<letter>/<stem>.json       v4 单曲 JSON（单谱面 + 合并白版和弦/节词）
    src/static/jianpu/index.json                可用性索引 {v:2, books:{letter:{all:[stem]}}}
      运行时路径：'jianpu/<letter>/<stem>.json'（relative to CX_ROOT）
      letter：d 大本 / b 补充本 / x 新歌颂咏 / q 青年诗歌 / e 儿童诗歌 / c 唱诗人
      stem  ：songs 条目 path 的 PDF 文件名（与蓝版 JSON 文件名一一对应）
      白版附录零填充 alias：-001 → -1（蓝版 stem 为规范 key）

  合并规则（谱子冲突以白版为准，其余打包期转换、汉字统一简体）：
    - 白版可解码 → **白版 systems 为基底**（含和弦、延音弧），蓝版仅贡献元数据
    - 白版缺文件/扫描件 → 蓝版 systems 为基底（逐节展开，简体歌词本就是简体）
    - 白版独有曲（如 b/306 蓝版为扫描件）→ 仅白版入包；蓝白均不可解码的曲不入包
      （运行时该曲无 JSON → 简谱入口隐藏，保持 PDF 视图）
    - meta 合并：key 取白版优先（缺则蓝）；mode 取蓝（白版无）；
      time 取「非推断」一方优先（同为非推断冲突时取白）——白版拍号多为推断，
      蓝版页面拍号是读取值，用于时值归一更可靠
    - 歌词字 syls、verseTexts、标题/出处统一繁→简（zhconv，打包期完成，
      渲染器零转换成本，离线自包含）
    - 多节词的「副」副歌标记拆为独立副歌表 choruses[]（同文去重只存一份），
      verseTexts[i].chorus 指向其下标（不同联可共用/各用不同副歌；仅一段副歌时
      未标「副」的联也复用该段，渲染成「1 副 2 副……」）

  瘦身规则：
    - 丢弃 src/pages/qc/edition 等调试字段
    - system 丢弃 page/order/dh/y（流式重排不需要原 PDF 坐标）
    - note 丢弃 x（坐标）/d0（附点前原始时值）；o/u/dot/hold 为 0 时省略
    - 时值统一归一到四分音符单位：d × 4/time[1]（用**合并后**的拍号；
      白版三连音 d 已含 ×2/3，不再重复处理）

  依赖：pip install zhconv --target .temp/pylibs（繁简转换，本地化安装）

  用法：python -X utf8 tools/pack-jianpu.py
"""
import copy
import difflib
import json
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / '.temp' / 'pylibs'))
try:
    from zhconv import convert as t2s_raw
except ImportError:
    sys.exit('缺少 zhconv：请先执行 python -m pip install zhconv --target .temp/pylibs')


def t2s(s):
    """繁→简（对已是简体的文本幂等）"""
    return t2s_raw(s, 'zh-hans')


SRC = ROOT / 'resource' / 'jianpu-json'
SONGS_DIR = ROOT / 'src' / 'static' / 'songs'
OUT_DIR = ROOT / 'src' / 'static' / 'jianpu'

LETTER_MAP = {'d': '大本', 'b': '补充本', 'x': '新歌颂咏',
              'q': '青年诗歌', 'e': '儿童诗歌', 'c': '唱诗人',
              # 个人收集类（仅部分曲目有可解析蓝版 PDF，缺失时自动跳过）
              'xuanji': '唱诗人选辑', 'tehui': '特会标语诗歌', 'biye': '毕业诗歌'}
# 白版参与合并的全部书（实际生效由 decodable 过滤决定：
# d/e/q/c 的白版多为扫描/矢量绘图页，天然回落蓝版基底）
WHITE_LETTERS = {'d', 'b', 'x', 'q', 'e', 'c', 'xuanji', 'biye'}


def canon(stem):
    """白版附录零填充 alias：-001 → -1（蓝版 stem 为规范形式）"""
    m = re.match(r'^-(\d+)$', stem)
    return '-' + str(int(m.group(1))) if m else stem


def decodable(j):
    """可渲染判定：存在任一含音符的系统（NO_SYS 扫描/矢量绘图页排除）"""
    syss = j.get('systems') or []
    return any(s.get('notes') for s in syss)


def norm_d(d, time):
    """归一到四分音符单位；无拍号时保持原值（渲染器 P0 不依赖 d）"""
    if time and len(time) == 2 and time[1]:
        d = d * 4.0 / time[1]
    return round(d, 4)


def slim_note(n, time):
    nn = {'n': n['n']}
    if n.get('o'):
        nn['o'] = n['o']
    if n.get('u'):
        nn['u'] = n['u']
    nn['d'] = norm_d(float(n.get('d') or 0), time)
    if n.get('dot'):
        nn['dot'] = n['dot']
    if n.get('hold'):
        nn['hold'] = n['hold']
    if n.get('r'):
        nn['r'] = 1
    for k in ('acc', 'trip', 'mk', 'end'):
        if n.get(k) is not None:
            nn[k] = n[k]
    return nn


def slim_systems(j, time):
    """系统数组瘦身：保留渲染所需字段，歌词字转简体，时值归一"""
    systems = []
    for s in j.get('systems') or []:
        ns = {}
        if s.get('openEnd'):
            ns['openEnd'] = True
        if s.get('verse') is not None:
            ns['verse'] = s['verse']
        if s.get('repeatOf') is not None:
            ns['repeatOf'] = s['repeatOf']
        ns['notes'] = [slim_note(n, time) for n in (s.get('notes') or [])]
        if s.get('bars'):
            ns['bars'] = s['bars']
        if s.get('syls'):
            # 「副」是蓝版谱面上的副歌起头标记，不算歌词字：剥离后转成系统级 chorus 标记
            cleaned = []
            has_fu = False
            for y in s['syls']:
                if y.get('c') == '副':
                    has_fu = True
                    continue
                cleaned.append({'c': t2s(y['c']), 'i': y['i']})
            if cleaned:
                ns['syls'] = cleaned
            if has_fu:
                ns['chorus'] = True
        elif s.get('chorus'):
            ns['chorus'] = True
        for k in ('slurs', 'marks', 'chords'):
            if s.get(k):
                ns[k] = s[k]
        systems.append(ns)
    return systems


_VERSE_NOISE_RE = re.compile(r'^(?:[大小]调|[（(）)\s]+)$')
_VERSE_PUNCT_RE = re.compile(r'[\s，。、；：！？,.!?;:（）()「」“”"\'·]')


def _vt_norm(s):
    """歌词比较用归一：去空白与常见标点（判断是否与歌名重复）"""
    return _VERSE_PUNCT_RE.sub('', s or '')


def clean_verse_texts(verse_texts, title=''):
    """verseTexts 清洗与合并（打包期，渲染器零转换成本）：
    - 去噪声条目：空行 / 纯调号（大调、小调）/ 纯括号（（ ）、( )）/ 与歌名重复的首行；
    - 同一 verse/page 的碎行合并为一节（蓝版 OCR 把一页歌词拆成多行 verseTexts）；
    - 文本内嵌的「副」副歌保留在合并文本尾部，交 split_verse_choruses 拆成 choruses[]；
    - 只有 page 的分组按出现顺序重编号为 1..N（歌词卡药丸显示「1」而非「页3」）。"""
    tnorm = _vt_norm(title)
    groups = []
    by_key = {}
    for idx, vt in enumerate(verse_texts):
        v, p = vt.get('verse'), vt.get('page')
        key = ('v', v) if v is not None else (('p', p) if p is not None else ('i', idx))
        g = by_key.get(key)
        if g is None:
            g = {'verse': v, 'page': p, 'lines': [], 'chorus': None, 'chorus_idx': None}
            by_key[key] = g
            groups.append(g)
        t = (vt.get('text') or '').strip()
        if vt.get('chorus') is not None and g['chorus_idx'] is None:
            g['chorus_idx'] = vt['chorus']
        if not t or _VERSE_NOISE_RE.match(t):
            continue
        if not g['lines'] and tnorm and _vt_norm(t) == tnorm:
            continue  # 与歌名重复的首行（页头误识别为歌词）
        if t.startswith('副'):
            post = t[1:].strip()
            if post and g['chorus'] is None:
                g['chorus'] = post
            continue
        g['lines'].append(t)
    out = []
    for g in groups:
        text = ''.join(g['lines'])
        if not text and not g['chorus'] and g['chorus_idx'] is None:
            continue
        nv = {}
        if g['verse'] is not None:
            nv['verse'] = g['verse']
        elif g['page'] is not None:
            nv['verse'] = len(out) + 1  # 按节重编号（页号只用于分组）
            nv['page'] = g['page']
        if g['chorus']:
            text = text + '副' + g['chorus']
        nv['text'] = text
        if g['chorus_idx'] is not None:
            nv['chorus'] = g['chorus_idx']
        out.append(nv)
    return out


def slim_verse_texts(j, title=''):
    """多节歌词文本瘦身 + 简体化（跳过空文本）→ 清洗 / 按节合并"""
    out = []
    for vt in (j.get('verseTexts') or []):
        nv = {}
        if vt.get('verse') is not None:
            nv['verse'] = vt['verse']
        if vt.get('page') is not None:
            nv['page'] = vt['page']
        nv['text'] = t2s(vt.get('text') or '')
        if nv['text']:
            out.append(nv)
    return clean_verse_texts(out, title)


def split_verse_choruses(verse_texts):
    """把 verseTexts 文本里内嵌的「副」拆为独立副歌表（去重复用）+ 逐节引用。

    返回 (verse_texts, choruses)：
      choruses: 该曲去重后的副歌文本列表（同文只存一份）
      verse_texts[i]['chorus']: 指向 choruses 的下标
    同一首歌不同联可以引用不同副歌（各自「副」后文本不同时）；
    若全曲只有一段副歌，未标「副」的联也复用这段副歌（「1 副 2 副……」）。
    """
    choruses = []
    cmap = {}
    out = []
    for vt in verse_texts:
        nv = dict(vt)
        text = nv.get('text') or ''
        pos = text.find('副')
        if pos >= 0:
            post = text[pos + 1:].strip()
            nv['text'] = text[:pos]
            if post:
                ci = cmap.get(post)
                if ci is None:
                    ci = len(choruses)
                    cmap[post] = ci
                    choruses.append(post)
                nv['chorus'] = ci
        out.append(nv)
    if len(choruses) == 1:
        for nv in out:
            if 'chorus' not in nv and nv.get('verse') is not None \
                    and (nv.get('text') or '').strip():
                nv['chorus'] = 0
    return out, choruses


def canon_key(k):
    """调号规范化 → 降/升前缀+大写字母（'Bb'→'bB'、'降E'→'bE'）；非法返回 None"""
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


def merge_meta(bj, wj):
    """meta 合并：key 蓝优先（蓝版页头解析最可靠：中文降/升+小写小调已修）、缺则白；
    mode 蓝优先缺则白；time 非推断方优先（平级取白）"""
    bm = (bj.get('meta') or {}) if bj else {}
    wm = (wj.get('meta') or {}) if wj else {}
    meta = {}
    key = canon_key(bm.get('key')) or canon_key(wm.get('key'))
    if key:
        meta['key'] = key
    mode = bm.get('mode') or wm.get('mode') or ''
    if isinstance(mode, str) and mode:
        meta['mode'] = mode.replace('\u8abf', '\u8c03')
    wt, bt = wm.get('time'), bm.get('time')
    wi = wm.get('timeInferred', wt is None) if wt else True
    bi = bm.get('timeInferred', bt is None) if bt else True
    if wt and not wi:
        time, inferred = wt, False
    elif bt and not bi:
        time, inferred = bt, False
    elif wt:
        time, inferred = wt, wi
    else:
        time, inferred = bt, bi
    if time:
        meta['time'] = time
        if inferred:
            meta['timeInferred'] = True
    for k in ('title', 'ref'):
        v = wm.get(k)
        if v:
            meta[k] = t2s(v)
    return meta


def load_json(p):
    return json.loads(p.read_text(encoding='utf-8'))


_REUSE_CACHE = None
PENDING_REUSE = []  # 跨分类延迟复用：目标-letter 构建时源分类尚未构建
def reuse_map():
    """同内容曲复用表：{目标书名: {目标 stem: '源 letter/stem'}}（resource/jianpu-json/_reuse.json）"""
    global _REUSE_CACHE
    if _REUSE_CACHE is None:
        p = SRC / '_reuse.json'
        _REUSE_CACHE = load_json(p) if p.exists() else {}
    return _REUSE_CACHE


def entry_stems(book):
    p = SONGS_DIR / (book + '.json')
    stems = []
    if p.exists():
        for e in (load_json(p).get('songs') or []):
            stems.append(Path(e['path']).stem)
    return stems


def align_chords(blue_systems, white_systems):
    """把白版 chords（白版音符索引）映射到蓝版系统。
    白版=单遍谱面（带和弦），蓝版=逐节展开（前缀）；以音高序列 (n,o) 做
    SequenceMatcher 对齐，匹配率 < 80% 或白版更长则放弃（返回 None）。
    返回 {blue_system_index: [{'c','i'}]}（i 为蓝版系统内音符索引）。"""
    if not any(s.get('chords') for s in white_systems):
        return None

    def flat(syss):
        out = []
        for s in syss:
            for n in (s.get('notes') or []):
                out.append((n.get('n', 0), n.get('o', 0) or 0))
        return out

    wn = flat(white_systems)
    bn = flat(blue_systems)
    if not wn or len(wn) > len(bn):
        return None
    w_off, acc = [], 0
    for s in white_systems:
        w_off.append(acc)
        acc += len(s.get('notes') or [])
    b_off, acc = [], 0
    for s in blue_systems:
        b_off.append(acc)
        acc += len(s.get('notes') or [])

    nwn = len(wn)
    bpref = bn[: min(len(bn), nwn + 24)]
    sm = difflib.SequenceMatcher(None, wn, bpref, autojunk=False)
    ops = sm.get_opcodes()
    matched = sum(i2 - i1 for tag, i1, i2, j1, j2 in ops if tag == 'equal')
    if matched < 0.80 * nwn:
        return None

    # 白版全局索引 → 蓝版全局索引
    bmap = {}
    for tag, i1, i2, j1, j2 in ops:
        if tag == 'equal':
            for k in range(i2 - i1):
                bmap[i1 + k] = j1 + k
        elif i2 > i1:  # replace / delete：按长度比例线性映射到对应段
            span = max(1, j2 - j1)
            for k in range(i2 - i1):
                bmap[i1 + k] = j1 + min(span - 1, int((k + 0.5) / (i2 - i1) * span))

    out = {}
    for si, s in enumerate(white_systems):
        for ch in (s.get('chords') or []):
            gi = w_off[si] + int(ch.get('i', 0))
            bg = bmap.get(gi)
            if bg is None or bg >= len(bn) or bg < 0:
                continue
            bi = 0
            for k in range(len(b_off)):
                if b_off[k] <= bg:
                    bi = k
                else:
                    break
            out.setdefault(bi, []).append({'c': ch.get('c'), 'i': bg - b_off[bi]})
    for k in out:
        out[k].sort(key=lambda x: x['i'])
        seen = set()
        uniq = []
        for it in out[k]:
            if it['i'] in seen:
                continue
            seen.add(it['i'])
            uniq.append(it)
        out[k] = uniq
    return out or None


def pitch_seq(syss):
    """系统列表的音高序列 [(n,o)]（判断两版/各节内容是否同一旋律）"""
    return [(n.get('n', 0), n.get('o', 0) or 0)
            for s in syss for n in (s.get('notes') or [])]


def fill_empty_chord_systems(systems):
    """空和弦系统按音高序列复用同曲已有和弦（修复重复段映射漏挂，如 b017/b126/d188）"""
    sources = {}
    for i, s in enumerate(systems):
        if s.get('chords') and s.get('notes'):
            k = tuple(pitch_seq([s]))
            sources.setdefault(k, i)
    if not sources:
        return
    for s in systems:
        if s.get('chords') or not s.get('notes'):
            continue
        src = sources.get(tuple(pitch_seq([s])))
        if src is not None:
            s['chords'] = [dict(c) for c in systems[src]['chords']]


def stanza_groups(syss):
    """把逐节展开的系统按节分组 → [(label, [sys_index...])]；非多节返回 None。
    优先 verse 字段（连续同 verse 归一组）；无 verse 字段时按「各系统音高序列」
    的重复周期推断（如 9 节×4 行的 36 个系统 → 周期 4）。"""
    vers = [s.get('verse') for s in syss]
    if any(v is not None for v in vers):
        groups = []
        for i, v in enumerate(vers):
            if not groups or groups[-1][0] != v:
                groups.append([v, []])
            groups[-1][1].append(i)
        return [(v, idxs) for v, idxs in groups] if len(groups) > 1 else None
    syms = [tuple(pitch_seq([s])) for s in syss]
    n = len(syms)
    for p in range(1, n // 2 + 1):
        if n % p == 0 and all(syms[i] == syms[i % p] for i in range(n)):
            return [(None, list(range(k * p, (k + 1) * p))) for k in range(n // p)]
    return None


def label_stanzas(systems):
    """无 verse 的多节曲：按音高重复周期推断节分组并写入 verse=1..N。
    蓝版只在「每页重印旋律」时写 verse；像 d/005 这样同页印出两节歌词的曲目
    没有节号，这里补上，渲染器即可显示 1. / 2. 节序号标识。"""
    if not systems or any(s.get('verse') is not None for s in systems):
        return
    groups = stanza_groups(systems)
    if not groups or len(groups) < 2:
        return
    for vi, (_label, idxs) in enumerate(groups, 1):
        for i in idxs:
            systems[i]['verse'] = vi


def expand_white_over_stanzas(bsys, wsys, groups):
    """以白版谱面为内容、蓝版逐节展开为排版：
    前提是蓝版每一节的音高序列都与白版单遍音高序列完全相同（内容其实重复）。
    保留蓝版每节每行的音符数切分、verse 编号、openEnd、repeatOf、歌词、连线弧、
    marks；把白版的音符（含时值/附点/连音等）、和弦、小节线按节重复铺进蓝版行里
    —— 这样和弦天然落在白版自己的音符位置，且每节都带和弦。"""
    wnotes = []
    wbars = []
    wchords = {}
    off = 0
    for s in wsys:
        for b in (s.get('bars') or []):
            at = b.get('at')
            if isinstance(at, int):
                wbars.append((off + at, b.get('t')))
        for ch in (s.get('chords') or []):
            ci = ch.get('i')
            if isinstance(ci, int):
                wchords.setdefault(off + ci, []).append(ch.get('c'))
        ns = s.get('notes') or []
        wnotes.extend(ns)
        off += len(ns)

    out = []
    for _label, idxs in groups:
        cur = 0
        for bi in idxs:
            src = bsys[bi]
            k = len(src.get('notes') or [])
            ns = dict(src)                     # 浅拷贝：保留蓝版排版字段
            ns['notes'] = copy.deepcopy(wnotes[cur:cur + k])
            # 白版音符序列与蓝版逐音对应：保留蓝版识别出的音符标注（如自由延长记号）
            src_notes = src.get('notes') or []
            for j in range(min(k, len(src_notes))):
                bmk = src_notes[j].get('mk')
                if bmk:
                    wmk = ns['notes'][j].setdefault('mk', [])
                    for m in bmk:
                        if m not in wmk:
                            wmk.append(m)
            bars = []
            for bnd, typ in wbars:
                if cur < bnd <= cur + k:
                    bars.append({'at': bnd - cur, 't': typ})
            if bars:
                ns['bars'] = bars
            else:
                ns.pop('bars', None)
            chords = []
            for i in range(cur, cur + k):
                for c in wchords.get(i, []):
                    chords.append({'c': c, 'i': i - cur})
            if chords:
                ns['chords'] = chords
            else:
                ns.pop('chords', None)
            out.append(ns)
            cur += k
    return out


def chord_flat_map(systems, cmap):
    """align_chords 的 {sys: [{c,i}]} → {本谱面全局音符索引: c}"""
    offsets = []
    acc = 0
    for s in systems:
        offsets.append(acc)
        acc += len(s.get('notes') or [])
    flat = {}
    for bi, lst in cmap.items():
        base = offsets[bi] if bi < len(offsets) else None
        if base is None:
            continue
        for it in lst:
            flat[base + int(it.get('i', 0))] = it.get('c')
    return flat


def apply_flat_chords(systems, idxs, flat):
    """把全局音符索引 → 和弦映射写回指定系统组（按该组自己的音符偏移切片）"""
    cur = 0
    for bi in idxs:
        s = systems[bi]
        k = len(s.get('notes') or [])
        chords = []
        for i in range(k):
            c = flat.get(cur + i)
            if c:
                chords.append({'c': c, 'i': i})
        if chords:
            s['chords'] = chords
        else:
            s.pop('chords', None)
        cur += k


def replicate_chords_to_equal_stanzas(systems, groups, base_flat):
    """多节曲各节音乐相同（音高序列一致）时，把第一节的和弦挂到其余各节"""
    if not groups or len(groups) < 2:
        return
    base_pitch = pitch_seq([systems[i] for i in groups[0][1]])
    for _label, idxs in groups[1:]:
        if pitch_seq([systems[i] for i in idxs]) == base_pitch:
            apply_flat_chords(systems, idxs, base_flat)


def _flat_stream(syss, with_conf=False):
    """系统列表 → 扁平音符流 + 每系统在流中的起始偏移。"""
    notes, offs = [], []
    acc = 0
    for s in syss:
        offs.append(acc)
        for n in (s.get('notes') or []):
            t = (n.get('n', 0), n.get('o', 0) or 0)
            if with_conf:
                t = t + (float(n.get('conf', 1.0)),)
            notes.append(t)
        acc += len(s.get('notes') or [])
    offs.append(acc)
    return notes, offs


def _map_ops_to_index(ops, wn, b_len, low_conf=None):
    """SequenceMatcher opcodes → {白版全局索引: 蓝版全局索引}。
    低置信白版音符（OCR 不确定）按已匹配邻居线性插值，避免一处错字拉低整首覆盖率。"""
    m = {}
    for tag, i1, i2, j1, j2 in ops:
        if tag == 'equal':
            for k in range(i2 - i1):
                m[i1 + k] = j1 + k
        elif j2 > j1:  # replace / delete：蓝版有对应段，按长度比例线性映射
            span = j2 - j1
            for k in range(i2 - i1):
                m[i1 + k] = j1 + min(span - 1, int((k + 0.5) / (i2 - i1) * span))
    keys = sorted(k for k, v in m.items() if v is not None)
    for k in range(len(wn)):
        if k in m:
            continue
        if low_conf is not None and not low_conf[k]:
            continue
        prev = max((x for x in keys if x < k), default=None)
        nxt = min((x for x in keys if x > k), default=None)
        if prev is not None and nxt is not None:
            b0, b1 = m[prev], m[nxt]
            m[k] = int(round(b0 + (b1 - b0) * (k - prev) / max(1, (nxt - prev))))
        elif prev is not None and b_len:
            m[k] = min(b_len - 1, m[prev] + (k - prev))
        elif nxt is not None:
            m[k] = max(0, m[nxt] - (nxt - k))
    return m


def _align_streams(wn, bn, low_conf=None):
    """白版音高流 ↔ 蓝版音高流：返回 (有效覆盖率, 匹配数, 索引映射)。"""
    if not wn or not bn:
        return 0.0, 0, {}
    sm = difflib.SequenceMatcher(None, wn, bn, autojunk=False)
    ops = sm.get_opcodes()
    matched = sum(i2 - i1 for tag, i1, i2, j1, j2 in ops if tag == 'equal')
    denom = len(wn)
    if low_conf is not None:
        denom = max(1, len(wn) - sum(1 for x in low_conf if x))
    # 白版可能把整首（多节）印在一页而蓝版只展开其中一节：按较短流计算覆盖率
    denom = min(denom, len(bn))
    cov = matched / max(1, denom)
    mapping = _map_ops_to_index(ops, wn, len(bn), low_conf)
    return cov, matched, mapping


def _merge_mapped_chords(systems, mapping, scope_offsets, wch):
    """把白版和弦（全局索引）按映射写入 scope 内蓝版系统；与已有和弦合并去重。
    白版多出的音符（蓝版无对应，对齐记为 insert）上挂的和弦：若该音符位于本 scope
    对齐区间内部，则吸附到最近的有映射邻居（≤2 个音符），避免整枚和弦被丢掉；
    区间外（分节 scope 里属于别的节的音符）不吸附，避免把别节的和弦吸过来。"""
    written = 0
    lo = min(mapping) if mapping else 0
    hi = max(mapping) if mapping else 0
    for wi, c, alt in wch:
        if not c:
            continue
        bg = mapping.get(wi)
        if bg is None:
            if not (lo < wi < hi):
                continue
            for dist in (1, 2):
                for cand in (wi - dist, wi + dist):
                    if cand in mapping:
                        bg = mapping[cand]
                        break
                if bg is not None:
                    break
        if bg is None:
            continue
        for bi, off in scope_offsets:
            k = len(systems[bi].get('notes') or [])
            if off <= bg < off + k:
                lst = systems[bi].setdefault('chords', [])
                loc = bg - off
                if not any(x.get('i') == loc and x.get('c') == c for x in lst):
                    ev = {'c': c, 'i': loc}
                    if alt:
                        ev['alt'] = alt
                    lst.append(ev)
                    written += 1
                break
    for bi, _off in scope_offsets:
        if systems[bi].get('chords'):
            systems[bi]['chords'].sort(key=lambda x: (x.get('i', 0), x.get('c', '')))
    return written


def apply_vector_chords(systems, vsys):
    """白版提取结果（带和弦索引的 vsys）→ 蓝版系统。
    1) 整首优先：白版整首流 ↔ 蓝版整首流；白版一页印整首、蓝版逐节展开时不再误拒；
    2) 分节回退：白版只覆盖单节时，对每个分节组分别对齐（等音高节可各自命中）；
    3) 部分对齐：覆盖率 0.60~0.85 时只写有把握的锚点，并在 warnings 中记录（不整首丢）。
    返回 {'mode','coverage'}。"""
    wnotes, woffs = _flat_stream(vsys, with_conf=True)
    wpairs = [(n, o) for n, o, _c in wnotes]
    wpitch = [n for n, _o, _c in wnotes]
    wlow = [_c < 0.45 for _n, _o, _c in wnotes]
    wch = []
    for si, vs in enumerate(vsys):
        base = woffs[si]
        for ch in (vs.get('chords') or []):
            idx = int(ch.get('i', 0))
            ns = vs.get('notes') or []
            if 0 <= idx < len(ns):
                wch.append((base + idx, ch.get('c'), ch.get('alt')))
    if not wpairs or not wch:
        return {'mode': 'none', 'coverage': 0.0}
    bnotes, boffs = _flat_stream(systems, with_conf=False)
    bpairs = [(n, o) for n, o in bnotes]
    bpitch = [n for n, o in bnotes]
    if not bpairs:
        return {'mode': 'none', 'coverage': 0.0}

    def _align_confident(go, gpitch):
        """(音级, 八度) 对齐；若覆盖率低于 0.70，再看只用音级 n 的对齐能否达到 0.85。
        白版扫描的八度点漏检/误检频繁（如 6v 读成 6），会让整行失配（q/131 0.60→1.00）；
        只比 n 时重复旋律可能被 SequenceMatcher 贪心错位（q/003 0.82→0.22），
        且会把仅在八度上有差异的近似行误配，所以只在 pair 对齐明显失败、
        而 n-only 又能达到 0.85 高置信时才采用。"""
        c, m, mp = _align_streams(wpairs, go, wlow)
        if c < 0.70:
            c2, m2, mp2 = _align_streams(wpitch, gpitch, wlow)
            if c2 >= 0.85 and c2 > c:
                return c2, m2, mp2
        return c, m, mp

    def _extra_segment_maps(wpairs, gnotes, base, mapping_local, low_conf=None):
        """蓝版把白版反复记号展开成多遍时，未覆盖区段若与白版某段再次一致，复用同段和弦。"""
        covered = set(v for v in mapping_local.values() if v is not None)
        out_maps = []
        pos = 0
        n = len(gnotes)
        while pos < n:
            if pos in covered:
                pos += 1
                continue
            end = pos
            while end < n and end not in covered:
                end += 1
            seg = gnotes[pos:end]
            if len(seg) >= 4:
                sm = difflib.SequenceMatcher(None, wpairs, seg, autojunk=False)
                ops = sm.get_opcodes()
                matched = sum(i2 - i1 for tag, i1, i2, j1, j2 in ops if tag == 'equal')
                if matched >= 0.80 * len(seg):
                    mp = {}
                    for tag, i1, i2, j1, j2 in ops:
                        if tag == 'equal':
                            for k in range(i2 - i1):
                                mp[i1 + k] = base + pos + j1 + k
                    if mp:
                        out_maps.append(mp)
            pos = end
        return out_maps

    def emit_scope(idxs, base, mapping_local, gnotes):
        """把一个 scope（整首或某节组）的对齐结果写入蓝版系统，并按白版周期平铺。"""
        scope_offsets = [(bi, boffs[bi]) for bi in idxs]
        maps = [{wi: base + gi for wi, gi in mapping_local.items() if gi is not None}]
        L = len(wpairs)
        if len(gnotes) > L and len(gnotes) % L == 0:
            k = len(gnotes) // L
            if all(gnotes[p] == wpairs[p % L] for p in range(len(gnotes))):
                maps = [{wi: base + gi + r * L for wi, gi in mapping_local.items() if gi is not None}
                        for r in range(k)]
        maps.extend(_extra_segment_maps(wpairs, gnotes, base, mapping_local, wlow))
        for mp in maps:
            _merge_mapped_chords(systems, mp, scope_offsets, wch)

    cov, matched, mapping = _align_confident(bpairs, bpitch)
    global_ok = cov >= 0.85
    if global_ok:
        emit_scope(list(range(len(systems))), 0, mapping, bpairs)
    # 分节回退：即使整首流已命中，也逐节组补映射（蓝版各节有尾声/反复变体时避免某几节丢和弦）
    groups = stanza_groups(systems) or []
    best = None
    for _lab, idxs in groups:
        gn, gnp = [], []
        for bi in idxs:
            for n in (systems[bi].get('notes') or []):
                gn.append((n.get('n', 0), n.get('o', 0) or 0))
                gnp.append(n.get('n', 0))
        c2, _m2, mp2 = _align_confident(gn, gnp)
        base = boffs[idxs[0]]
        if c2 >= 0.85:
            emit_scope(idxs, base, mp2, gn)
        if best is None or c2 > best[0]:
            best = (c2, mp2, idxs, base, gn)
    if global_ok:
        return {'mode': 'global', 'coverage': round(cov, 3)}
    if best is not None and best[0] >= 0.85:
        return {'mode': 'stanza', 'coverage': round(best[0], 3)}
    # 部分对齐：全局覆盖率更高用全局，否则用最佳分节组；阈值 0.60
    if cov >= 0.60 and (best is None or cov >= best[0]):
        emit_scope(list(range(len(systems))), 0, mapping, bpairs)
        return {'mode': 'partial-global', 'coverage': round(cov, 3)}
    if best is not None and best[0] >= 0.60:
        emit_scope(best[2], best[3], best[1], best[4])
        return {'mode': 'partial-stanza', 'coverage': round(best[0], 3)}
    return {'mode': 'none', 'coverage': round(cov, 3)}


def build_letter(letter):
    book = LETTER_MAP[letter]
    blue_dir = SRC / '蓝版' / book
    white_dir = SRC / '白版' / book
    reuse_targets = reuse_map().get(book, {}) or {}
    if not blue_dir.exists() and not white_dir.exists() and not reuse_targets:
        print('  [%s] 目录不存在，跳过' % letter)
        return None

    # 蓝版索引（stem 原样）+ 白版索引（canonical stem）
    blue = {}
    for f in (blue_dir.glob('*.json') if blue_dir.exists() else []):
        blue[f.stem] = f
    white = {}
    if letter in WHITE_LETTERS and white_dir.exists():
        for f in white_dir.glob('*.json'):
            white[canon(f.stem)] = f
    # 白版提取结果（新目录「白版-提取」优先，旧「白版-矢量」兜底）：
    # 白版无文本层页的音符流 + 和弦索引
    vec = {}
    for vec_dir in (SRC / '白版-提取' / book, SRC / '白版-矢量' / book):
        if not vec_dir.exists():
            continue
        for f in vec_dir.glob('*.json'):
            k = canon(f.stem)
            if k not in vec:           # 新目录先入，旧目录不覆盖
                vec[k] = f

    # 歌曲索引（title 权威字段：补全 meta 歌名；author/scripture 有则带上）
    songs_meta = {}
    sp = SONGS_DIR / (book + '.json')
    if sp.exists():
        for e in (load_json(sp).get('songs') or []):
            songs_meta[Path(e['path']).stem] = e

    packs = {}
    n_both = n_blue_only = n_white_only = b_skip = w_skip = w_notime = 0
    chorded = 0
    n_expand = 0
    n_vec = 0
    n_reused = 0
    n_white_only = 0
    n_white_vec = 0
    keys = sorted(set(blue) | set(white) | set(vec))
    for key in keys:
        bj = wj = vj = None
        if key in vec:
            vj = load_json(vec[key])
        if key in blue:
            j = load_json(blue[key])
            if decodable(j):
                bj = j
            else:
                b_skip += 1
        if key in white:
            j = load_json(white[key])
            if decodable(j):
                wj = j
            else:
                w_skip += 1
        if not bj and not wj:
            # 复用目标：交给下方复用分支克隆源谱并合入本曲 vj 和弦（保留源谱歌词/对位），
            # 不因本曲仅有 vj 整谱而抢先成包（否则会跳过复用、丢掉克隆谱面）
            if key in reuse_targets:
                continue
            # 白版整谱兜底（P2）：蓝版不可解码且白版文本层也不可解码时，
            # 用扫描整谱提取（含音符时值/小节线/和弦）单独成谱
            if not (vj and vj.get('fullScore') and any((s.get('notes') or []) for s in (vj.get('systems') or []))):
                continue
            n_white_vec += 1
        # v4 单版本（最多最详细）：蓝版逐节展开为基底（更全的歌词/音符），
        # 合并白版的和弦（音符序列对齐映射到蓝版）、多节词 verseTexts、出处 ref；
        # 蓝版缺失（扫描件）时以白版单独成谱。meta 为合并结果。
        meta = merge_meta(bj, wj)
        # 文本白版提取（vj）自带的页头 meta：仅在蓝/白 meta 缺失时补缺（如 x/146 蓝版无调号）
        if vj and isinstance(vj.get('meta'), dict):
            vm = vj['meta']
            if not meta.get('key') and vm.get('key'):
                k = canon_key(vm['key'])
                if k:
                    meta['key'] = k
            if not meta.get('mode') and vm.get('mode'):
                meta['mode'] = str(vm['mode']).replace('\u8abf', '\u8c03')
            if not meta.get('time') and vm.get('time'):
                meta['time'] = vm['time']
        if vj and vj.get('titleRuns'):
            meta['titleRuns'] = vj['titleRuns']
        ent = songs_meta.get(key) or {}
        if ent.get('title'):
            meta['title'] = ent['title']
        for k2 in ('author', 'scripture'):
            if ent.get(k2) and k2 not in meta:
                meta[k2] = ent[k2]
        tm = meta.get('time')
        systems = None
        verse_texts = None
        repeat_pages = None
        if bj:
            systems = slim_systems(bj, tm)
            if wj:
                wsys = slim_systems(wj, tm)
                groups = stanza_groups(systems)
                w_pitch = pitch_seq(wsys)
                if groups:
                    b_pitch = pitch_seq([systems[i] for i in groups[0][1]])
                    if (b_pitch == w_pitch and
                            all(pitch_seq([systems[i] for i in g])
                                == w_pitch for _, g in groups)):
                        systems = expand_white_over_stanzas(systems, wsys, groups)
                        n_expand += 1
                        if any(s.get('chords') for s in systems):
                            chorded += 1
                    else:
                        cmap = align_chords(systems, wsys)
                        if cmap:
                            for bi, lst in cmap.items():
                                systems[bi]['chords'] = lst
                            replicate_chords_to_equal_stanzas(
                                systems, groups, chord_flat_map(systems, cmap))
                            chorded += 1
                else:
                    cmap = align_chords(systems, wsys)
                    if cmap:
                        for bi, lst in cmap.items():
                            systems[bi]['chords'] = lst
                        chorded += 1
                wvts = slim_verse_texts(wj, meta.get('title'))
                if wvts:
                    verse_texts = wvts
            if vj and vj.get('systems'):
                vsys = [{'notes': (s.get('notes') or []), 'chords': (s.get('chords') or [])}
                        for s in vj['systems']]
                apply_vector_chords(systems, vsys)
                if any(s.get('chords') for s in systems):
                    chorded += 1
                    n_vec += 1
            if bj.get('repeatPages'):
                repeat_pages = bj['repeatPages']
            if not verse_texts:
                bvts = slim_verse_texts(bj, meta.get('title'))
                if bvts:
                    verse_texts = bvts
            if wj:
                n_both += 1
            else:
                n_blue_only += 1
        else:
            if wj:
                systems = slim_systems(wj, tm)
                verse_texts = slim_verse_texts(wj, meta.get('title')) or None
                # 仅白曲（无蓝版）也尝试把 vj 提取结果的和弦合入白版谱面
                if vj and vj.get('systems') and systems:
                    vsys = [{'notes': (s.get('notes') or []), 'chords': (s.get('chords') or [])}
                            for s in vj['systems']]
                    apply_vector_chords(systems, vsys)
                    if any(s.get('chords') for s in systems):
                        chorded += 1
                        n_vec += 1
            else:
                systems = slim_systems({'systems': vj['systems']}, None)
                verse_texts = None
            n_white_only += 1
        label_stanzas(systems)
        fill_empty_chord_systems(systems)
        choruses = None
        if verse_texts:
            verse_texts, choruses = split_verse_choruses(verse_texts)
            if not choruses:
                choruses = None
        obj = {'v': 4, 'book': book, 'no': key, 'meta': meta, 'systems': systems}
        if verse_texts:
            obj['verseTexts'] = verse_texts
        if choruses:
            obj['choruses'] = choruses
        if repeat_pages:
            obj['repeatPages'] = repeat_pages
        if not meta.get('time'):
            w_notime += 1
        packs[key] = obj

    # 同内容诗歌复用：直接克隆已打包的源曲 JSON（保留和弦/歌词/副歌结构），
    # 仅替换目标书名/曲号与目标 songs 索引里的标题等元数据；不覆盖已有真实简谱。
    for tstem, ref in sorted(reuse_targets.items()):
        if tstem in packs:
            continue
        if '/' not in ref:
            print('        ⚠ 复用映射格式错误：%s <- %s' % (tstem, ref))
            continue
        s_letter, s_stem = ref.split('/', 1)
        if s_letter == letter:
            src_pack = packs.get(s_stem)
        else:
            src_file = OUT_DIR / s_letter / (s_stem + '.json')
            src_pack = load_json(src_file) if src_file.exists() else None
        if not src_pack:
            if s_letter != letter and not src_file.exists():
                # 源分类可能在 LETTER_MAP 后面构建，延迟到 main 统一补写（支持跨类任意顺序复用）
                PENDING_REUSE.append((letter, tstem, ref))
            else:
                print('        ⚠ 复用源缺失：%s/%s <- %s' % (book, tstem, ref))
            continue
        obj = copy.deepcopy(src_pack)
        obj['book'] = book
        obj['no'] = tstem
        meta = obj.setdefault('meta', {})
        ent = songs_meta.get(tstem) or {}
        if ent.get('title'):
            meta['title'] = ent['title']
        for k2 in ('author', 'scripture'):
            if ent.get(k2):
                meta[k2] = ent[k2]
        # 复用目标自身带 vj 提取（如《唱诗人合辑》P2）时，把 vj 和弦按音符流对齐合入克隆谱面
        if tstem in vec:
            try:
                vj_t = load_json(vec[tstem])
                sy_t = obj.get('systems') or []
                if vj_t.get('systems') and sy_t:
                    vsys_t = [{'notes': (s.get('notes') or []), 'chords': (s.get('chords') or [])}
                              for s in vj_t['systems']]
                    apply_vector_chords(sy_t, vsys_t)
            except Exception:
                pass
        packs[tstem] = obj
        n_reused += 1

    # 条目覆盖自检：songs 条目 stem 应全部有包（缺的 = 蓝白均不可渲染的曲，
    # 运行时 fetch 失败/404 → 简谱入口隐藏，保持 PDF 视图）
    entries = entry_stems(book)
    estems = set(entries)
    missing = sorted(estems - set(packs))
    orphan = sorted(set(packs) - estems)

    # 写出（紧凑 UTF-8 无 BOM；与 songs/*.json 同仓库同发布通道）
    out_letter = OUT_DIR / letter
    out_letter.mkdir(parents=True, exist_ok=True)
    raw_total = 0
    for stem in sorted(packs):
        data = json.dumps(packs[stem], ensure_ascii=False,
                          separators=(',', ':')).encode('utf-8')
        (out_letter / (stem + '.json')).write_bytes(data)
        raw_total += len(data)

    print('  [%s] %s: 打包 %d 曲（蓝基底 %d，其中白版和弦合入 %d，白版谱面逐节复用 %d；仅蓝 %d / 仅白 %d）；'
          '跳过 蓝NO_SYS %d、白NO_SYS %d'
          % (letter, book, len(packs), n_both + n_blue_only, chorded, n_expand,
             n_blue_only, n_white_only, b_skip, w_skip)
          + ('；扫描整谱兜底 %d 首' % n_white_vec if n_white_vec else ''))
    if n_reused:
        print('        同内容复用 %d 曲（来自 _reuse.json）' % n_reused)
    if w_notime:
        print('        无拍号 %d 首（渲染器按 4/4 回退）' % w_notime)
    print('        条目缺包 %d（= 蓝白均不可渲染曲，简谱按钮将隐藏）；孤儿包 %d'
          % (len(missing), len(orphan)))
    if orphan:
        print('        ⚠ 孤儿：%s' % ', '.join(orphan[:10]))
    print('        直链目录 %.2f MB' % (raw_total / 1048576))
    return {'letter': letter, 'book': book, 'count': len(packs),
            'bytes': raw_total, 'stems': sorted(packs)}


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    print('=== pack-jianpu.py — 简谱 JSON 打包（v4 单版本：蓝基底+白版和弦/节词合入，随 App 打包）===\n')

    # 重建脚本自有的输出目录（只允许清除纯 JSON 内容，防误删）
    if OUT_DIR.exists():
        for p in OUT_DIR.rglob('*'):
            if p.is_file() and p.suffix != '.json':
                sys.exit('拒绝重建：src/static/jianpu 下存在非 JSON 文件 %s' % p)
        shutil.rmtree(OUT_DIR)
    OUT_DIR.mkdir(parents=True)

    stats = []
    for letter in LETTER_MAP:
        s = build_letter(letter)
        if s:
            stats.append(s)

    # 跨分类延迟复用：全部基础分类写出后统一解析（源可以是后置分类，甚至源本身是复用产物）
    stats_by_letter = {s['letter']: s for s in stats}
    pending = list(PENDING_REUSE)
    for _pass in range(3):
        rest = []
        progressed = False
        for letter, tstem, ref in pending:
            if '/' not in ref:
                continue
            s_letter, s_stem = ref.split('/', 1)
            src_file = OUT_DIR / s_letter / (s_stem + '.json')
            dst_file = OUT_DIR / letter / (tstem + '.json')
            if not src_file.exists():
                rest.append((letter, tstem, ref))
                continue
            if dst_file.exists():
                continue
            book = LETTER_MAP[letter]
            src_pack = load_json(src_file)
            obj = copy.deepcopy(src_pack)
            obj['book'] = book
            obj['no'] = tstem
            meta = obj.setdefault('meta', {})
            sp = SONGS_DIR / (book + '.json')
            ent = {}
            if sp.exists():
                for e in (load_json(sp).get('songs') or []):
                    if Path(e['path']).stem == tstem:
                        ent = e; break
            if ent.get('title'):
                meta['title'] = ent['title']
            for k2 in ('author', 'scripture'):
                if ent.get(k2):
                    meta[k2] = ent[k2]
            # 延迟复用目标若自带 vj（如 q/-12、q/208 ← 毕业诗歌/021），同样把 vj 和弦合入克隆谱面
            vj_p = SRC / '白版-提取' / book / (tstem + '.json')
            if vj_p.exists():
                try:
                    vj_t = load_json(vj_p)
                    sy_t = obj.get('systems') or []
                    if vj_t.get('systems') and sy_t:
                        apply_vector_chords(sy_t, [{'notes': (s.get('notes') or []),
                                                    'chords': (s.get('chords') or [])}
                                                   for s in vj_t['systems']])
                except Exception:
                    pass
            data = json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
            dst_file.write_bytes(data)
            st = stats_by_letter.get(letter)
            if st:
                st['count'] += 1
                st['bytes'] += len(data)
                st['stems'] = sorted(set(st['stems']) | {tstem})
            progressed = True
        pending = rest
        if not pending or not progressed:
            break
    for letter, tstem, ref in pending:
        print('  ⚠ 延迟复用源缺失：%s/%s <- %s' % (LETTER_MAP[letter], tstem, ref))

    total = sum(s['count'] for s in stats)
    total_b = sum(s['bytes'] for s in stats)
    # 可用性索引：运行时 song-app 同步判定（免 404 探测）
    # v4 单版本：books[letter] = {all:[有简谱数据的 stem]}
    idx = {'v': 2, 'books': {s['letter']: {'all': s['stems']} for s in stats}}
    (OUT_DIR / 'index.json').write_bytes(
        json.dumps(idx, ensure_ascii=False, separators=(',', ':')).encode('utf-8'))
    print('\n=== 汇总 ===')
    for s in stats:
        print('  [%s] %s — %.2f MB（%d 曲）'
              % (s['letter'], s['book'], s['bytes'] / 1048576, s['count']))
    print('共 %d 曲，总计 %.1f MB → src/static/jianpu/（随 App 静态打包）'
          % (total, total_b / 1048576))


if __name__ == '__main__':
    main()
