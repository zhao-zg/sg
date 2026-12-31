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
    src/static/jianpu/<letter>.json              v4 按书合集 {v, letter, book, songs:{stem: 单曲对象}}
      （单曲对象 = 单谱面 + 合并白版和弦/节词；按书一次下发，首装后全部简谱离线可用）
    src/static/jianpu/index.json                可用性索引 {v:2, books:{letter:{all:[stem]}}}
      运行时路径：'jianpu/<letter>.json'（relative to CX_ROOT；页面按 stem 切片）
      letter：d 大本 / b 补充本 / x 新歌颂咏 / q 青年诗歌 / e 儿童诗歌 / c 唱诗人
      stem  ：songs 条目 path 的 PDF 文件名（与蓝版 JSON 文件名一一对应）
      白版附录零填充 alias：-001 → -1（蓝版 stem 为规范 key）

  合并规则（歌词/歌谱以白版为主，蓝版只保留逐联展开编排，其余打包期转换、汉字统一简体）：
    - 白版可解码且与蓝版单联音高流可信 → **白版 systems 为内容主体**（音符/时值/小节线/
      和弦/连线/歌词/副歌），蓝版只提供「一联一联」的联数与联号编排，以及「有副歌
      情况时每一联都有副歌」的逐联副歌标记；每联重复白版一整遍谱面（副歌随各联复制）
    - 白版缺文件/扫描件/与蓝版音高流差异过大 → 蓝版 systems 为基底（逐节展开，简体
      歌词本就是简体）；多节且等音高时仍把白版音符/和弦逐节铺进蓝版排版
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
import collections
import difflib
import json
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import jianpu_stanzas
import jianpu_legacy_lyrics
import jianpu_blue_lyrics
import jianpu_book_lyrics
import jianpu_children_lyrics
import jianpu_misc_lyrics
import jianpu_q_lyrics
import jianpu_reprises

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
# 蓝版旋律整首有误、以白版为准的曲目（letter/stem）：
# x/086《释放》蓝版与白版音高流一致率仅 32%，已确认白版 PDF 正确；
# 其白版 JSON 的和弦/歌词/分节词已按白版 PDF 重新校正，打包时忽略蓝版谱面。
WHITE_BASE_SONGS = {
    'x/086': '蓝版旋律有误，白版为准',
}
# 白版只印「调同前首」/续节歌词或无独立白版页，拟按同调且白版和弦完整的成曲沿用和弦
# （target → reference，均为打包后的同调曲；仅在 target 无和弦时生效）：
#   261 调同前首(260)；292 调同前首(291)；379 调同前首(378, 英500) → 取同调全和弦的 234；
#   393 与 392 同调（白版 393 仅有续节歌词页）；388-2/485-2/717-2 为同调补遗版。
TUNE_REF_SONGS = {
    ('d', '261'): ('d', '260'),
    ('d', '292'): ('d', '291'),
    ('d', '379'): ('d', '234'),
    ('d', '393'): ('d', '392'),
    ('d', '388-2'): ('d', '388'),
    ('d', '485-2'): ('d', '485'),
    ('d', '717-2'): ('d', '717'),
}

# 逐事件和弦来源追踪（chord_gen.chordInfo.src/tags 用；不写入曲目 JSON）
PROVS = {}  # (letter, stem) → {'prov': ChordProv, 'low_voice': [si...], 'extra_src': set()}


def _vj_source_tag(source, legacy=False):
    """白版-提取 source（或旧白版-矢量）→ 来源标签"""
    if legacy:
        return 'vj-vector'
    s = str(source or '').strip().lower()
    if 'scan' in s:
        return 'vj-scan'
    if 'vector' in s:
        return 'vj-vector'
    if 'text' in s:
        return 'vj-text'
    return 'vj-vector'  # 无 source（旧矢量）按矢量页


def _eff_chord_map(systems):
    """渲染器实际生效的和弦映射（同 i 首条优先，与 jianpu-renderer indexBy 一致）"""
    out = []
    for s in systems or []:
        d = {}
        for ch in (s.get('chords') or []):
            i = ch.get('i')
            if isinstance(i, int) and i not in d and ch.get('c'):
                d[i] = ch.get('c')
        out.append(d)
    return out


class ChordProv:
    """逐事件和弦来源：{(系统下标, 音符索引): (和弦名, 来源标签)}。

    sync() 对比同步前后「首次生效」和弦映射：新出现或和弦名变化的事件归因为 label，
    被移除/不再生效的条目删除，未变条目保留原归因。fill 复制补齐继承本曲多数来源。"""

    def __init__(self, systems=None, label=None, events=None):
        self.ev = dict(events) if events else {}
        if systems is not None:
            self.reset(systems, label or 'white')

    def reset(self, systems, label):
        self.ev = {}
        eff = _eff_chord_map(systems)
        for si, d in enumerate(eff):
            for i, c in d.items():
                self.ev[(si, i)] = (c, label)

    def sync(self, systems, label):
        eff = _eff_chord_map(systems)
        for si, d in enumerate(eff):
            for i, c in d.items():
                old = self.ev.get((si, i))
                if old is None or old[0] != c:
                    self.ev[(si, i)] = (c, label)
        for k in list(self.ev):
            si, i = k
            c = self.ev[k][0]
            if si >= len(eff) or eff[si].get(i) != c:
                del self.ev[k]

    def dominant(self):
        cnt = collections.Counter(v[1] for (k, v) in self.ev.items() if v[1] != 'fill')
        return cnt.most_common(1)[0][0] if cnt else 'fill'

    def fill_inherit(self, systems):
        """跨系统补齐后的新事件继承本曲当前多数来源"""
        dom = self.dominant()
        eff = _eff_chord_map(systems)
        for si, d in enumerate(eff):
            for i, c in d.items():
                old = self.ev.get((si, i))
                if old is None or old[0] != c:
                    self.ev[(si, i)] = (c, dom)

    def labels_counts(self):
        return collections.Counter(v[1] for v in self.ev.values())

    def src_list(self):
        cnt = self.labels_counts()
        items = sorted(cnt.items(), key=lambda kv: (-kv[1], kv[0]))
        out = [k for k, _n in items if _n > 0]
        if 'fill' in out and len(out) > 1:
            out = [x for x in out if x != 'fill']
        return out

    def clone(self):
        return ChordProv(events=self.ev)

    def remap(self, before, after, origins):
        """按原行、原事件继承；补音、拆房、复唱后不能用旋律或和弦名猜来源。"""
        events = {}
        for si, (row, src) in enumerate(zip(after, origins, strict=True)):
            selected = row.pop('_chordOrigins', None)
            new = row.get('chords', [])
            if not new:
                continue
            if selected is None:
                selected = range(len(before[src].get('chords', [])))
            for origin, b in zip(selected, new, strict=True):
                # 默认来自同一谱行；误挂到下声部的和弦须按原行号取来源。
                line, index = origin if isinstance(origin, tuple) else (src, origin)
                a = before[line]['chords'][index]
                if a['c'] != b['c']:
                    raise ValueError('校勘不应改写和弦：%s → %s' % (a, b))
                # 同音只计首条。原来挤在一个音上的两条和弦在补音后可能分别生效。
                events.setdefault((si, b['i']), (b['c'], self.ev[line, a['i']][1]))
        self.ev = events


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


def _chorus_marker(text, i):
    """同为「副」字，独立标记才是副歌；全副军装、全副武装和副本均属正文。"""
    return (text[i] == '副' and not text.startswith('副本', i) and
            text[max(0, i - 1):i + 2] not in ('全副军', '全副軍', '全副武'))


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
            # 「副」是蓝版谱面上的副歌起头标记，不算歌词字：剥离后转成系统级 chorus 标记；
            # 系统级 chorus 标记（lyric_align 写回的副歌起头系统）同样保留
            cleaned = []
            has_fu = False
            syllables = s['syls']
            for i, y in enumerate(syllables):
                # 「全副军装」「全副武装」的副是有独立音位的歌词，不是副歌标记。
                if y.get('c') == '副' and _chorus_marker(''.join(v['c'] for v in syllables), i):
                    has_fu = True
                    continue
                cleaned.append({'c': t2s(y['c']), 'i': y['i']})
            if cleaned:
                ns['syls'] = cleaned
            if has_fu or s.get('chorus'):
                ns['chorus'] = True
        elif s.get('chorus'):
            ns['chorus'] = True
        for k in ('slurs', 'marks', 'chords'):
            if s.get(k):
                ns[k] = s[k]
        systems.append(ns)
    return systems


_VERSE_NOISE_RE = re.compile(r'^(?:转?[大小]调|[（(）)\s]+|新歌颂咏|辞接下页(?:第[一二三四五六七八九十]+[节段])?)$')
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
        if not t or _VERSE_NOISE_RE.match(t) or re.match(r'^注(?:[：:]|此首诗辞|参出埃及|活在可改唱)', t):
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
        pos = next((i for i, c in enumerate(text) if c == '副' and _chorus_marker(text, i)), -1)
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


_CN_NUM = {'一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7,
           '八': 8, '九': 9, '十': 10}


def lyrics_verse_texts(lyrics):
    """songs 索引 lyrics 文本 → verseTexts 兜底（蓝白两版都取不到歌词的扫描白版曲）。

    口径与 legacy 转换（convert-jianpu-legacy.build_verse_texts）一致：
    - 「一、」「二、」或独占一行的节号开新节；
    - 「(副)」行并入当前节文本（内嵌「副」标记，交 split_verse_choruses 拆 choruses[]）；
    - 纯括号说明行（经节出处/分节说明）跳过；无节号时全部归 verse 1；
    - 文本去标点，与既有蓝/白 verseTexts 数据风格一致。"""
    lines = [l.strip() for l in (lyrics or '').splitlines() if l.strip()]
    if not lines:
        return None
    stanzas = []
    cur = None
    for line in lines:
        if re.match(r'^注[：:]', line):
            break
        line = re.sub(r'[（(]接上面副歌[）)]$', '', line)
        m = re.fullmatch(r'([一二三四五六七八九十]+)(?:、(.*))?', line)
        if m:
            cur = {'verse': _CN_NUM.get(m.group(1), len(stanzas) + 1),
                   'parts': [m.group(2) or '']}
            stanzas.append(cur)
            continue
        m = re.match(r'^(?:[（(]副[）)]|副$)(.*)$', line)
        if m:
            if cur is None:
                cur = {'verse': len(stanzas) + 1, 'parts': []}
                stanzas.append(cur)
            cur['parts'].append('副' + m.group(1))
            continue
        if re.fullmatch(r'[（(].*[）)]', line):
            continue
        if cur is None:
            cur = {'verse': 1, 'parts': []}
            stanzas.append(cur)
        cur['parts'].append(line)
    out = []
    for st in stanzas:
        txt = re.sub(r'[^\u4e00-\u9fffA-Za-z0-9副]', '', ''.join(st['parts']))
        if txt:
            out.append({'verse': st['verse'], 'text': txt})
    return out or None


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
BUILT_PACKS = {}  # letter → {stem: 单曲对象}；全部构建后在 main 统一写出按书合集
def reuse_map():
    """同内容曲复用表：{目标书名: {目标 stem: '源 letter/stem'}}（resource/jianpu-json/_reuse.json）"""
    global _REUSE_CACHE
    if _REUSE_CACHE is None:
        p = SRC / '_reuse.json'
        _REUSE_CACHE = load_json(p) if p.exists() else {}
    return _REUSE_CACHE


_CHORD_REF_CACHE = None
def chord_ref_map():
    """同曲借和弦表（按歌词匹配同曲 + 音高对齐验证）：
    {'目标 letter/stem': '源 letter/stem'}（resource/jianpu-json/_chord_ref.json，
    由 tools/match-lyrics.py --apply 生成；仅对无原谱和弦的曲目生效）。"""
    global _CHORD_REF_CACHE
    if _CHORD_REF_CACHE is None:
        p = SRC / '_chord_ref.json'
        _CHORD_REF_CACHE = load_json(p) if p.exists() else {}
    return _CHORD_REF_CACHE


def entry_stems(book):
    p = SONGS_DIR / (book + '.json')
    stems = []
    if p.exists():
        for e in (load_json(p).get('songs') or []):
            stems.append(Path(e['path']).stem)
    return stems


def align_chords(blue_systems, white_systems):
    """把白版 chords（白版音符索引）映射到蓝版系统。
    先按旧口径以音高序列 (n,o) 做 SequenceMatcher 对齐（白版音符数不多于蓝版、前缀
    取 nwn+24、匹配率 >= 80%）；失败时再走回退：
    - 白版多出个别音符/多节时不再直接放弃，按较短流计覆盖率（阈值 70%）；
    - 两版八度记法整体错位时，回退到仅按音级 n 对齐（阈值 85%）；
    - 白版多出的音符（insert）上挂的和弦吸附到最近已映射音符。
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
    if not wn or not bn:
        return None
    w_off, acc = [], 0
    for s in white_systems:
        w_off.append(acc)
        acc += len(s.get('notes') or [])
    b_off, acc = [], 0
    for s in blue_systems:
        b_off.append(acc)
        acc += len(s.get('notes') or [])

    def build_map(ops):
        bmap = {}
        for tag, i1, i2, j1, j2 in ops:
            if tag == 'equal':
                for k in range(i2 - i1):
                    bmap[i1 + k] = j1 + k
            elif i2 > i1:  # replace / delete：按长度比例线性映射到对应段
                span = max(1, j2 - j1)
                for k in range(i2 - i1):
                    bmap[i1 + k] = j1 + min(span - 1, int((k + 0.5) / (i2 - i1) * span))
        return bmap

    def emit(bmap, snap=False):
        out = {}
        for si, s in enumerate(white_systems):
            for ch in (s.get('chords') or []):
                gi = w_off[si] + int(ch.get('i', 0))
                bg = bmap.get(gi)
                if bg is None and snap:
                    for dist in (1, 2):
                        for cand in (gi - dist, gi + dist):
                            if cand in bmap:
                                bg = bmap[cand]
                                break
                        if bg is not None:
                            break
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
        return out

    # 旧口径：白版不多于蓝版时先比对蓝版前缀，保持已命中歌曲的映射完全不变
    if len(wn) <= len(bn):
        bpref = bn[: min(len(bn), len(wn) + 24)]
        sm = difflib.SequenceMatcher(None, wn, bpref, autojunk=False)
        ops = sm.get_opcodes()
        matched = sum(i2 - i1 for tag, i1, i2, j1, j2 in ops if tag == 'equal')
        if matched >= 0.80 * len(wn):
            out = emit(build_map(ops))
            if out:
                return out

    # 回退一：整首对整首；白版多出个别音符（insert）或印成多节时不整首放弃
    wn_pitch = [x[0] for x in wn]
    bn_pitch = [x[0] for x in bn]

    def match_rate(a, b):
        sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
        ops = sm.get_opcodes()
        matched = sum(i2 - i1 for tag, i1, i2, j1, j2 in ops if tag == 'equal')
        # 白版比蓝版长（多出反复/多节）或更短时，按较短流计覆盖率
        return matched / max(1, min(len(a), len(b))), ops

    cov, ops = match_rate(wn, bn)

    # 回退一之前先试分节：各节音高完全相同时，把白版对齐到第一节，
    # 再由 replicate_chords_to_equal_stanzas 平铺到其余各节（白版常多出引子/尾声，
    # 整首对齐会把和弦散落到后面的节，造成部分系统缺和弦，如 b/316、x/118）。
    groups = stanza_groups(blue_systems) or []
    if len(groups) > 1:
        g0_pitch = pitch_seq([blue_systems[i] for i in groups[0][1]])
        if all(pitch_seq([blue_systems[i] for i in g]) == g0_pitch for _, g in groups):
            idxs = groups[0][1]
            gnotes = [p for i in idxs for p in flat([blue_systems[i]])]
            cov_g, ops_g = match_rate(wn, gnotes)
            if cov_g < 0.70:
                cov_gp, ops_gp = match_rate(wn_pitch, [p[0] for p in gnotes])
                if cov_gp >= 0.85 and cov_gp > cov_g:
                    cov_g, ops_g = cov_gp, ops_gp
            if cov_g >= 0.85:
                base = b_off[idxs[0]]
                gmap = {wi: base + gi for wi, gi in build_map(ops_g).items()
                        if 0 <= base + gi < len(bn)}
                out = emit(gmap, snap=True)
                if out:
                    return out

    # 回退一：整首对整首；白版多出个别音符（insert）或印成多节时不整首放弃
    if cov < 0.70:
        # 回退二：两版八度记法整体错位时，仅按音级 n 对齐（需高置信才采用）
        cov_p, ops_p = match_rate(wn_pitch, bn_pitch)
        if cov_p >= 0.85 and cov_p > cov:
            cov, ops = cov_p, ops_p
    if cov < 0.70:
        return None
    out = emit(build_map(ops), snap=True)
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


def repair_ninth_stanza(systems):
    """旧提取器把第十联及以后都记作 9。必须在白版按联复制前恢复，否则后几联被合成一遍。"""
    groups = stanza_groups(systems)
    if not groups or [v for v, _ in groups] != list(range(1, 10)):
        return
    size = len(groups[0][1])
    if (len(systems) <= 9 * size or len(systems) % size or
            any(len(g) != size for _, g in groups[:8])):
        return
    # 只拆确为同一旋律的整遍；第九联带尾声等情况不能凭行数切分。
    melody = pitch_seq(systems[:size])
    if melody and all(pitch_seq(systems[i:i + size]) == melody
                      for i in range(8 * size, len(systems), size)):
        for i in range(9 * size, len(systems)):
            systems[i]['verse'] = i // size + 1
        return True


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


def _note_stream(syss):
    """系统列表 → 全局音高对 [(n,o)] + 每系统在流中的起止偏移"""
    pairs, offs = [], []
    acc = 0
    for s in syss:
        offs.append(acc)
        for n in (s.get('notes') or []):
            pairs.append((n.get('n', 0), n.get('o', 0) or 0))
        acc += len(s.get('notes') or [])
    offs.append(acc)
    return pairs, offs


def _map_stream(src_pairs, dst_pairs):
    """src 全局音符索引 → dst 全局音符索引（等音/替换段线性映射）+ 覆盖率。"""
    if not src_pairs or not dst_pairs:
        return {}, 0.0
    sm = difflib.SequenceMatcher(None, src_pairs, dst_pairs, autojunk=False)
    ops = sm.get_opcodes()
    matched = 0
    mp = {}
    for tag, i1, i2, j1, j2 in ops:
        if tag == 'equal':
            matched += i2 - i1
            for k in range(i2 - i1):
                mp[i1 + k] = j1 + k
        elif tag == 'replace' and j2 > j1:
            span = j2 - j1
            for k in range(i2 - i1):
                mp[i1 + k] = j1 + min(span - 1, int((k + 0.5) / (i2 - i1) * span))
    cov = matched / max(1, min(len(src_pairs), len(dst_pairs)))
    return mp, cov


def _sys_at(offs, gi):
    """全局音符索引 → (系统下标, 系统内音符下标)"""
    for k in range(len(offs) - 1):
        if offs[k] <= gi < offs[k + 1]:
            return k, gi - offs[k]
    return None, None


def _mapped_anchors(src_syss, smap, target_offs):
    """源系统 syls 锚点（按出现顺序）经 smap 映射到目标白版音符位置 → [(系统, 音符, 字)]"""
    anchors = []
    off = 0
    for ss in src_syss:
        for y in (ss.get('syls') or []):
            # slim_systems 已将副歌标记迁到系统级，剩余的「副」仍需对位。
            gi = off + int(y.get('i', 0))
            tg = smap.get(gi)
            if tg is None:
                continue
            ti, li = _sys_at(target_offs, tg)
            if ti is not None:
                anchors.append((ti, li, y.get('c')))
        off += len(ss.get('notes') or [])
    return anchors


def _write_syls(target_syss, anchors, only_existing=False):
    """把锚点 [(系统, 音符, 字)] 写回目标系统；only_existing=True 仅补写空歌词谱行。"""
    by = {}
    for ti, li, c in anchors:
        by.setdefault(ti, [])
        if not any(x['i'] == li for x in by[ti]):
            by[ti].append({'c': c, 'i': li})
    for ti, lst in by.items():
        if only_existing and target_syss[ti].get('syls'):
            continue
        lst.sort(key=lambda x: x['i'])
        target_syss[ti]['syls'] = lst


def _assign_chars(anchors, text):
    """把白版正文分配到蓝版锚点序列；等长直接对应，长度略差按字符相似度对齐替换。"""
    base = [c for _ti, _li, c in anchors]
    if not text:
        return base
    s = ''.join(base)
    if len(text) == len(s):
        return list(text)
    sm = difflib.SequenceMatcher(None, s, text, autojunk=False)
    if sm.ratio() < 0.60:
        return base
    out = list(base)
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == 'equal':
            for k in range(i2 - i1):
                out[i1 + k] = text[j1 + k]
        elif tag == 'replace' and i2 > i1 and j2 > j1:
            span = j2 - j1
            for k in range(i2 - i1):
                out[i1 + k] = text[j1 + min(span - 1, int((k + 0.5) / (i2 - i1) * span))]
    return out


def _white_stanza_texts(wvts, wchoruses):
    """白版清洗后的分节歌词 → ({节号: 无标点正文}, {节号: 该节副歌文本})"""
    texts, chorus_of = {}, {}
    for vt in (wvts or []):
        v = vt.get('verse')
        if v is None:
            continue
        t = _vt_norm(vt.get('text') or '')
        if t:
            texts[v] = t
        ci = vt.get('chorus')
        if ci is not None and 0 <= ci < len(wchoruses or []):
            chorus_of[v] = _vt_norm(wchoruses[ci])
    return texts, chorus_of


def white_low_voice_flags(wj):
    """白版双声部排版：低声部行（白版只在主旋律上方印和弦，低声部行
    既无和弦也无自己的歌词；主旋律行即使某行未印和弦也带歌词）。
    用「无和弦且无歌词」识别，避免仅按行距把主旋律误判为低声部。"""
    syss = wj.get('systems') or []
    flags = [False] * len(syss)
    if not any(s.get('chords') for s in syss):
        return flags
    for i, s in enumerate(syss):
        if s.get('notes') and not s.get('chords') and not s.get('syls'):
            flags[i] = True
    return flags


def white_primary_systems(wsys, bsys, wvts=None, wchoruses=None, wlow=None):
    """白版为主、蓝版编排为辅重建 systems（返回 (systems, info)，不可信时 None）。

    白版提供歌词、歌谱（音符/时值/小节线/和弦/连线）与副歌内容；蓝版只保留
    「一联一联」的逐节展开编排（联数/联号），以及「有副歌时每联都有副歌」：
    每联重复白版整遍谱面，副歌标记按蓝版各联的副歌起头映射到白版对应谱行。
    白版单遍与蓝版单联音高流差异过大（提取失败/版本不同）时不采用，回落蓝版基底。
    双声部曲（白版主旋律 + 低声部）：低声部无和弦/无歌词，歌词按主旋律声部
    单独对齐（不能把主/低声部混在一条音高流里，否则歌词会溢到低声部行）。
    """
    if not wsys:
        return None
    if not wlow or len(wlow) != len(wsys):
        wlow = [False] * len(wsys)
    two_voice = any(wlow)
    top_idx = [i for i in range(len(wsys)) if not wlow[i]]
    wtop = [wsys[i] for i in top_idx]
    wtop_notes, wtop_offs = _note_stream(wtop)
    wnotes, woffs = _note_stream(wsys)
    if not wnotes:
        return None
    groups = stanza_groups(bsys)
    if not groups:
        # 单联：白版谱面直接为主；白版谱行缺歌词时用蓝版（按音高对齐）补齐
        out = copy.deepcopy(wsys)
        if two_voice:
            for i in range(len(out)):
                if wlow[i]:
                    out[i].pop('syls', None)
                    out[i].pop('chorus', None)
            btop = bsys[0::2] if len(bsys) > 1 else bsys
            btnotes, _boffs = _note_stream(btop)
            mp, cov = _map_stream(btnotes, wtop_notes) if btnotes else ({}, 0.0)
            if mp:
                raw = _mapped_anchors(btop, mp, wtop_offs)
                anchors = [(top_idx[ti], li, c) for ti, li, c in raw]
                _write_syls(out, anchors, only_existing=True)
        else:
            bnotes, _boffs = _note_stream(bsys)
            mp, cov = _map_stream(bnotes, wnotes) if bnotes else ({}, 0.0)
            if mp:
                anchors = _mapped_anchors(bsys, mp, woffs)
                _write_syls(out, anchors, only_existing=True)
        return out, {'mode': 'single', 'coverage': round(cov, 3),
                     'low_voice': [i for i in range(len(wsys)) if wlow[i]]}

    # 可信判定：白版单遍与蓝版任一联（整联含副歌）音高流一致且音符量级相当。
    # 不固定取 groups[0]：蓝版个别曲目首联漏了副歌/反复尾句（如 b/308），
    # 其它联仍与白版整遍完全一致，此时仍以白版为主。
    trusted = False
    cov0 = 0.0
    for _lab, idxs in groups:
        gnotes0, _o = _note_stream([bsys[i] for i in idxs])
        if not gnotes0:
            continue
        _mp, gcov = _map_stream(gnotes0, wnotes)
        ratio = len(wnotes) / max(1, len(gnotes0))
        if gcov >= 0.75 and 0.75 <= ratio <= 1.30:
            trusted = True
            cov0 = max(cov0, gcov)
            break
    if not trusted:
        return None

    w_has_chorus = any(s.get('chorus') for s in wsys)
    vtexts, vchorus = _white_stanza_texts(wvts, wchoruses)
    out = []
    low_voice_out = []
    chorus_stanzas = 0
    chorus_pos = []        # 白版谱行中副歌起头所在系统下标（各联沿用）
    chorus_start = None
    for gi, (label, idxs) in enumerate(groups):
        gsys = [bsys[i] for i in idxs]
        gn, _goff = _note_stream(gsys)
        gmap, gcov = _map_stream(gn, wnotes)
        stanza = copy.deepcopy(wsys)
        vlabel = label if label is not None else gi + 1
        for s in stanza:
            s['verse'] = vlabel
        # 副歌谱行白版自带歌词优先保留（各联副歌相同），不再按蓝版逐字重铺
        locked = set()
        if gi > 0 and chorus_start is not None:
            for ti in range(chorus_start, len(stanza)):
                if wsys[ti].get('syls'):
                    locked.add(ti)
        bchor = [k for k, bi in enumerate(idxs) if bsys[bi].get('chorus')]
        if gcov >= 0.60:
            if two_voice:
                # 蓝版双声部按「主旋律、低声部」成对排布，只映射主旋律声部
                gt = gsys[0::2] if len(gsys) > 1 else gsys
                gtn, _gto = _note_stream(gt)
                gmap_t, _gcov_t = _map_stream(gtn, wtop_notes)
                raw_anchors = _mapped_anchors(gt, gmap_t, wtop_offs)
                anchors = [(top_idx[ti], li, c) for ti, li, c in raw_anchors]
            else:
                anchors = _mapped_anchors(gsys, gmap, woffs)
            if gi == 0:
                # 首联：白版自带歌词优先，但需经蓝版同位置歌词校验（白版旧提取器
                # 偶把别的谱行/副歌行误配到某行）；不匹配的谱行改用映射回的蓝版歌词。
                by_sys = {}
                for ti, li, c in anchors:
                    by_sys.setdefault(ti, []).append((li, c))
                for ti, alist in by_sys.items():
                    bchars = [c for _li, c in alist]
                    wsyls = sorted(stanza[ti].get('syls') or [], key=lambda y: y.get('i', 0))
                    wchars = [y.get('c') for y in wsyls]
                    if stanza[ti].get('chorus'):
                        # 该行印有副歌起头（副），白版歌词常含行末+副歌前半，原样保留
                        ok = True
                    else:
                        ok = len(wchars) == len(bchars)
                        if ok and bchars:
                            sm = difflib.SequenceMatcher(
                                None, ''.join(t2s(x) for x in wchars),
                                ''.join(t2s(x) for x in bchars), autojunk=False)
                            ok = sm.ratio() >= 0.5
                    if not ok:
                        stanza[ti]['syls'] = [{'c': c, 'i': li}
                                              for li, c in sorted(alist)]
                    else:
                        stanza[ti]['syls'] = wsyls
            else:
                text = vtexts.get(vlabel)
                if text and vchorus.get(vlabel) and len(text + vchorus[vlabel]) == len(anchors):
                    text = text + vchorus[vlabel]
                chars = _assign_chars(anchors, text)
                _write_syls(stanza, [(ti, li, chars[k])
                                     for k, (ti, li, c) in enumerate(anchors)
                                     if ti not in locked])
        # 副歌编排：白版自带副歌标记可信时优先；白版缺标记才按蓝版副歌起头映射。
        # 首联确定副歌起头系统后，其余各联沿用同一谱行（每联都有副歌）。
        if gi == 0:
            chorus_pos = [ti for ti, s in enumerate(stanza) if s.get('chorus')]
            if not chorus_pos and bchor:
                k0 = bchor[0]
                boff = sum(len(gsys[k].get('notes') or []) for k in range(k0))
                ns = gsys[k0].get('notes') or []
                wg = gmap.get(boff) if ns else None
                ti = _sys_at(woffs, wg)[0] if wg is not None else None
                if ti is not None:
                    chorus_pos = [ti]
                    stanza[ti]['chorus'] = True
            if chorus_pos:
                chorus_start = min(chorus_pos)
        else:
            for s in stanza:
                s.pop('chorus', None)
            for ti in chorus_pos:
                stanza[ti]['chorus'] = True
        if chorus_pos:
            chorus_stanzas += 1
        if len(stanza) == len(idxs):
            for si, bi in enumerate(idxs):
                if bsys[bi].get('repeatOf') is not None:
                    stanza[si]['repeatOf'] = bsys[bi]['repeatOf']
        out.extend(stanza)
        base_off = len(out) - len(stanza)
        for ti in range(len(wsys)):
            if wlow[ti]:
                low_voice_out.append(base_off + ti)
    return out, {'mode': 'stanzas', 'coverage': round(cov0, 3),
                 'stanzas': len(groups), 'chorus_stanzas': chorus_stanzas,
                 'low_voice': low_voice_out}


def _flat_pairs(syss):
    return [(n.get('n', 0), n.get('o', 0) or 0) for s in syss for n in (s.get('notes') or [])]


def _map_sys_to_white(pat, wnotes):
    """蓝版单系统音高流 → 白版全谱音高流位置映射（先精确子串最早出现，再序列相似对齐）。"""
    L = len(pat)
    if not L or not wnotes:
        return {}, 0.0
    for p in range(len(wnotes) - L + 1):
        if wnotes[p:p + L] == pat:
            return {i: p + i for i in range(L)}, 1.0
    sm = difflib.SequenceMatcher(None, pat, wnotes, autojunk=False)
    mp, matched = {}, 0
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == 'equal':
            matched += i2 - i1
            for k in range(i2 - i1):
                mp[i1 + k] = j1 + k
        elif tag == 'replace' and i2 > i1 and j2 > j1:
            for k in range(i2 - i1):
                mp[i1 + k] = j1 + min(j2 - j1 - 1,
                                      int((k + 0.5) / (i2 - i1) * (j2 - j1)))
    return mp, matched / max(1, L)


def supplement_chords_from_white(systems, wsys):
    """回落蓝版基底时，把白版和弦按系统级音高匹配补到仍缺和弦的系统。

    蓝版逐联展开常重复同一段音乐（白版只印一遍），旧 align_chords 的整首前缀
    对齐会错位/漏行；这里按每个蓝版系统的音高流在白版全谱中的位置（精确子串
    优先，其次序列相似）回填缺和弦系统，不改已有和弦。返回补到的系统数。"""
    if not any(s.get('chords') for s in wsys):
        return 0
    wnotes = _flat_pairs(wsys)
    woffs, acc = [], 0
    for s in wsys:
        woffs.append(acc)
        acc += len(s.get('notes') or [])
    wch = {}
    for wi, s in enumerate(wsys):
        for ch in s.get('chords') or []:
            wch[woffs[wi] + int(ch.get('i', 0))] = ch.get('c')
    n = 0
    for bi, s in enumerate(systems):
        if not s.get('notes') or s.get('chords'):
            continue
        bp = _flat_pairs([s])
        mp, cov = _map_sys_to_white(bp, wnotes)
        if cov < 0.30:
            continue
        seen = {}
        for i, wg in mp.items():
            c = wch.get(wg)
            if c:
                seen[i] = c
        if seen:
            s['chords'] = [{'c': seen[i], 'i': i} for i in sorted(seen)]
            n += 1
    return n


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
    vec_kind = {}
    for vec_dir, kind in ((SRC / '白版-提取' / book, 'extract'),
                          (SRC / '白版-矢量' / book, 'legacy')):
        if not vec_dir.exists():
            continue
        for f in vec_dir.glob('*.json'):
            k = canon(f.stem)
            if k not in vec:           # 新目录先入，旧目录不覆盖
                vec[k] = f
                vec_kind[k] = kind

    def _vj_tag(k, vj_obj=None):
        """本曲 vj 文件的和弦来源标签（vj-scan / vj-vector / vj-text）"""
        if vec_kind.get(k) == 'legacy':
            return 'vj-vector'
        src = (vj_obj or {}).get('source')
        if src is None and k in vec:
            try:
                src = load_json(vec[k]).get('source')
            except Exception:
                src = None
        return _vj_source_tag(src)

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
    n_white_primary = 0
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
            if f'{letter}/{key}' in WHITE_BASE_SONGS:
                bj = None  # 蓝版整首有误，走下方「仅白」分支以白版谱面成曲
            elif decodable(j):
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
        # v4 单版本：白版为主（歌词+歌谱+和弦），蓝版只保留逐联展开编排与
        # 「有副歌时每联都有副歌」；白版不可信时回落蓝版底座。蓝版缺失时白版单独成谱。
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
        verse_split = False
        vts_choruses = None
        repeat_pages = None
        white_primary = False
        long_song = False
        prov = None          # ChordProv 逐事件来源
        low_voice = []       # 白版双声部低声部系统下标
        vj_label = _vj_tag(key, vj) if vj else None
        if bj:
            systems = slim_systems(bj, tm)
            prov = ChordProv(systems, 'blue')
            if wj:
                long_song = repair_ninth_stanza(systems)
                wsys = slim_systems(wj, tm)
                wraw = slim_verse_texts(wj, meta.get('title'))
                wvts, wchor = split_verse_choruses(wraw) if wraw else (None, None)
                # 白版为主：白版谱面/歌词/和弦为内容主体，蓝版只保留逐联展开与
                # 「有副歌时每联都有副歌」编排；白版不可信时回落蓝版基底
                res = white_primary_systems(wsys, systems, wvts, wchor, white_low_voice_flags(wj))
                if res:
                    blue_rows = systems
                    systems, _winfo = res
                    white_primary = True
                    prov = ChordProv(systems, 'white')
                    low_voice = list(_winfo.get('low_voice') or [])
                    if not low_voice and _winfo['mode'] == 'stanzas':
                        verses = lyrics_verse_texts(ent.get('lyrics')) or []
                        jianpu_stanzas.check_stanza_words(
                            systems, blue_rows, *split_verse_choruses(verses), pitch_seq)
                    n_white_primary += 1
                    if any(s.get('chords') for s in systems):
                        chorded += 1
                else:
                    groups = stanza_groups(systems)
                    w_pitch = pitch_seq(wsys)
                    if groups:
                        b_pitch = pitch_seq([systems[i] for i in groups[0][1]])
                        if (b_pitch == w_pitch and
                                all(pitch_seq([systems[i] for i in g])
                                    == w_pitch for _, g in groups)):
                            systems = expand_white_over_stanzas(systems, wsys, groups)
                            prov.sync(systems, 'white')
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
                            prov.sync(systems, 'white')
                            supplement_chords_from_white(systems, wsys)
                            prov.sync(systems, 'white')
                    else:
                        cmap = align_chords(systems, wsys)
                        if cmap:
                            for bi, lst in cmap.items():
                                systems[bi]['chords'] = lst
                            chorded += 1
                        prov.sync(systems, 'white')
                        supplement_chords_from_white(systems, wsys)
                        prov.sync(systems, 'white')
                if wvts:
                    verse_texts = wvts
                    verse_split = True
                    vts_choruses = wchor or None
            if vj and vj.get('systems'):
                vsys = [{'notes': (s.get('notes') or []), 'chords': (s.get('chords') or [])}
                        for s in vj['systems']]
                apply_vector_chords(systems, vsys)
                supplement_chords_from_white(systems, vsys)
                # 白版双声部低声部行按约定不挂和弦：vj 对齐可能写入低声部，必须清除
                if low_voice:
                    for si in low_voice:
                        if 0 <= si < len(systems):
                            systems[si].pop('chords', None)
                prov.sync(systems, vj_label)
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
                if vj and vj.get('systems') and \
                        any(s.get('syls') for s in vj['systems']):
                    # lyric_align 已把歌词对位进 vj（内嵌 syls，多节曲逐联展开），
                    # 比 legacy 白版（无歌词层）更完整：以 vj 为谱面主体
                    #（259 等「legacy 白版 + 新提取并位」曲；和弦若 legacy 更全
                    #  会被 vj 覆盖，当前仅缺词修复曲走此路径）
                    systems = slim_systems({'systems': vj['systems']}, tm)
                    prov = ChordProv(systems, vj_label or 'vj-vector')
                    verse_texts = slim_verse_texts(vj, meta.get('title')) or None
                else:
                    systems = slim_systems(wj, tm)
                    prov = ChordProv(systems, 'white')
                    verse_texts = slim_verse_texts(wj, meta.get('title')) or None
                    # 仅白曲（无蓝版）也尝试把 vj 提取结果的和弦合入白版谱面
                    if vj and vj.get('systems') and systems:
                        vsys = [{'notes': (s.get('notes') or []), 'chords': (s.get('chords') or [])}
                                for s in vj['systems']]
                        apply_vector_chords(systems, vsys)
                        supplement_chords_from_white(systems, vsys)
                        prov.sync(systems, vj_label)
                        if any(s.get('chords') for s in systems):
                            chorded += 1
                            n_vec += 1
            else:
                systems = slim_systems({'systems': vj['systems']}, tm)
                prov = ChordProv(systems, vj_label or 'vj-vector')
                # lyric_align 部分对位曲把未落位节写在 vj verseTexts（209/144 等
                # 谱面只印部分节），有内嵌 syls 时作为补充歌词卡随包输出
                verse_texts = slim_verse_texts(vj, meta.get('title')) or None
            n_white_only += 1
        if not white_primary:
            label_stanzas(systems)
            # 白版为主时逐联已重复白版和弦布局，不再跨系统补齐（尊重白版部分谱行无和弦）
            fill_empty_chord_systems(systems)
            if prov is not None:
                prov.fill_inherit(systems)
        # 歌词兜底：蓝白两版都提取不到歌词（扫描白版无歌词层、蓝版未印谱）时，
        # 用 songs 索引 lyrics 生成 verseTexts（渲染器对无内嵌歌词的曲默认展开歌词卡）
        if not verse_texts and not any(s.get('syls') for s in systems):
            verse_texts = lyrics_verse_texts((ent or {}).get('lyrics'))
        choruses = None
        if verse_texts:
            if verse_split:
                choruses = vts_choruses
            else:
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
        if prov is None:
            prov = ChordProv(systems, 'blue')
        # 复用曲要沿用原曲的歌词版本和版面规则，但须等各曲自己的和弦合入后再展开。
        full_key = letter + '/' + key
        blue_ref = slim_systems(bj, tm) if bj and full_key in jianpu_stanzas.BLUE_REFERENCE else None
        layout = (full_key, ent.get('lyrics'), len(wsys) if long_song and white_primary else 0, blue_ref)
        PROVS[(letter, key)] = {'prov': prov, 'low_voice': low_voice, 'extra_src': set(),
                                'layout': layout}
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
            src_pack = BUILT_PACKS.get(s_letter, {}).get(s_stem)
        if not src_pack:
            if s_letter != letter and s_letter not in BUILT_PACKS:
                # 源分类可能在 LETTER_MAP 后面构建，延迟到 main 统一补写（支持跨类任意顺序复用）
                PENDING_REUSE.append((letter, tstem, ref))
            else:
                print('        ⚠ 复用源缺失：%s/%s <- %s' % (book, tstem, ref))
            continue
        obj = copy.deepcopy(src_pack)
        obj['book'] = book
        obj['no'] = tstem
        src_trc = PROVS.get((s_letter, s_stem))
        prov = src_trc['prov'].clone() if (src_trc and src_trc.get('prov')) else ChordProv(obj.get('systems') or [], 'reuse')
        low_voice = list(src_trc.get('low_voice') or []) if src_trc else []
        extra_src = set(src_trc.get('extra_src') or []) if src_trc else set()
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
                    # 低声部行不挂和弦
                    for si in low_voice:
                        if 0 <= si < len(sy_t):
                            sy_t[si].pop('chords', None)
                    prov.sync(sy_t, _vj_tag(tstem, vj_t))
            except Exception:
                pass
        PROVS[(letter, tstem)] = {'prov': prov, 'low_voice': low_voice, 'extra_src': extra_src,
                                  'layout': (src_trc or {}).get('layout')}
        packs[tstem] = obj
        n_reused += 1

    # 同调借和弦：本身白版无谱面/未印和弦，而白版注明「调同前首」或与另一首同调时，
    # 以同调且白版和弦完整的已打包曲为基准（apply_vector_chords 按音高对齐平铺）。
    n_tune_ref = 0
    for (fl, fk), (rl, rk) in TUNE_REF_SONGS.items():
        if fl != letter:
            continue
        tgt = packs.get(fk)
        src = packs.get(rk) if rl == letter else None
        if not tgt or not src:
            continue
        tsys = tgt.get('systems') or []
        rsys = src.get('systems') or []
        if not tsys or not rsys or not any(s.get('chords') for s in rsys):
            continue
        if all(s.get('chords') for s in tsys if s.get('notes')):
            continue
        t_rec = PROVS.get((letter, fk))
        if not t_rec:
            t_rec = {'prov': ChordProv(tsys, 'tune-ref'), 'low_voice': [], 'extra_src': set()}
        tp = t_rec['prov']
        src_trc = PROVS.get((rl, rk)) if rl == letter else None
        res = apply_vector_chords(tsys, rsys)
        supplement_chords_from_white(tsys, rsys)
        fill_empty_chord_systems(tsys)
        if any(s.get('chords') for s in tsys):
            tp.sync(tsys, 'tune-ref')
            tp.fill_inherit(tsys)
            if src_trc:
                t_rec['extra_src'] |= set(src_trc.get('extra_src') or [])
                if src_trc.get('prov'):
                    t_rec['extra_src'] |= set(src_trc['prov'].src_list())
                t_rec['extra_src'].discard('tune-ref')
            PROVS[(letter, fk)] = t_rec
            n_tune_ref += 1
            print('        同调借用和弦：%s <- %s（%s，覆盖 %.2f）'
                  % (fk, rk, res.get('mode'), res.get('coverage') or 0))

    # 条目覆盖自检：songs 条目 stem 应全部有包（缺的 = 蓝白均不可渲染的曲，
    # 运行时 fetch 失败/404 → 简谱入口隐藏，保持 PDF 视图）
    entries = entry_stems(book)
    estems = set(entries)
    missing = sorted(estems - set(packs))
    orphan = sorted(set(packs) - estems)

    # 暂存内存，由 main() 统一写出按书合集（跨分类复用需跨书读取，不能边建边删）
    BUILT_PACKS[letter] = packs
    raw_total = 0
    for stem in sorted(packs):
        raw_total += len(json.dumps(packs[stem], ensure_ascii=False,
                                    separators=(',', ':')).encode('utf-8'))

    print('  [%s] %s: 打包 %d 曲（蓝基底 %d，白版为主 %d，白版和弦合入 %d，白版谱面逐节复用 %d；仅蓝 %d / 仅白 %d）；'
          '跳过 蓝NO_SYS %d、白NO_SYS %d'
          % (letter, book, len(packs), n_both + n_blue_only, n_white_primary, chorded, n_expand,
             n_blue_only, n_white_only, b_skip, w_skip)
          + ('；扫描整谱兜底 %d 首' % n_white_vec if n_white_vec else ''))
    if n_reused:
        print('        同内容复用 %d 曲（来自 _reuse.json）' % n_reused)
    if n_tune_ref:
        print('        同调借用和弦 %d 曲' % n_tune_ref)
    if w_notime:
        print('        无拍号 %d 首（渲染器按 4/4 回退）' % w_notime)
    print('        条目缺包 %d（= 蓝白均不可渲染曲，简谱按钮将隐藏）；孤儿包 %d'
          % (len(missing), len(orphan)))
    if orphan:
        print('        ⚠ 孤儿：%s' % ', '.join(orphan[:10]))
    print('        直链目录 %.2f MB' % (raw_total / 1048576))
    return {'letter': letter, 'book': book, 'count': len(packs),
            'bytes': raw_total, 'stems': sorted(packs)}


def complete_layout(song, rec):
    """按已对齐的原谱补齐整联，同步复制和弦来源和低声部行号，返回训练用的原始谱行。"""
    if not rec or not rec.get('layout'):
        return None
    key, lyrics, white_size, blue_ref = rec['layout']
    rows = song['systems']
    # 模型训练不应因同一旋律多印几联而增加权重。仅需保留旧行序和分组，音符不变。
    before = [r.copy() for r in rows]
    if white_size:
        before = before[:9 * white_size]
    else:
        repair_ninth_stanza(rows)
    # 半行反复、续页与整联复用不同，不能只按整行复制和弦来源。
    if (blue_ref and rec['prov'].src_list() == ['white'] and
            jianpu_stanzas.restore_passage(key, song, blue_ref, pitch_seq)):
        rec['prov'].reset(song['systems'], 'white')
        rec['low_voice'] = [i for i, r in enumerate(song['systems']) if not r.get('chords') and not r.get('syls')]
        return before
    indexed = lyrics_verse_texts(lyrics) or []
    parts, choruses = split_verse_choruses(indexed)
    if (key == 'q/257' and rec['prov'].src_list() == ['white'] and not rec['low_voice'] and
            jianpu_stanzas.split_at_rests(song, parts)):
        rec['prov'].reset(song['systems'], 'white')
        return before
    origins = jianpu_stanzas.complete_stanzas(key, song, parts, choruses)
    if origins:
        rec['low_voice'] = [i for i, src in enumerate(origins) if src in rec['low_voice']]
        chords = _eff_chord_map(rows)
        prov = rec['prov']
        prov.ev = {(i, n): prov.ev[src, n] for i, src in enumerate(origins) for n in chords[src]}
    if origins or white_size or any(a.get('verse') != b.get('verse') for a, b in zip(before, rows)):
        return before
    return None


def proofread_lyrics(song, rec):
    """最后校勘：复用谱用源曲版本核对音位，但各用自己的和弦和来源。"""
    if not rec or not rec.get('layout'):
        return None
    key, lyrics = rec['layout'][:2]
    letter = key.split('/')[0]
    before = song['systems']
    if letter in ('xuanji', 'biye'):
        def parse(text):
            return split_verse_choruses(lyrics_verse_texts(text) or [])
        origins = jianpu_legacy_lyrics.apply(key, song, lyrics, parse)
        if origins is None:
            origins = jianpu_misc_lyrics.apply(key, song, lyrics)
    elif letter in ('d', 'q'):
        origins = jianpu_blue_lyrics.apply(key, song, lyrics)
        if origins is None and letter == 'q':
            origins = jianpu_q_lyrics.apply(key, song, lyrics)
    elif letter == 'e':
        origins = jianpu_children_lyrics.apply(key, song, lyrics)
    elif letter in ('b', 'x', 'c'):
        origins = jianpu_book_lyrics.apply(key, song, lyrics)
    else:
        return None
    # 同一曲的多册版本先各自补音、校字，再按共同的唱序选房。分两次同步，
    # 避免用第二次裁剪的事件编号去索引补音以前的和弦。
    corrected = song['systems']
    reprise = jianpu_reprises.apply(key, song)
    if reprise is not None:
        if origins is not None:
            rec['prov'].remap(before, corrected, origins)
            rec['low_voice'] = [i for i, src in enumerate(origins) if src in rec['low_voice']]
        origins = reprise
    else:
        corrected = before
    if origins is None:
        return None
    rows = song['systems']
    low = {i for i, src in enumerate(origins) if src in rec['low_voice']}
    # 这两首页头标明「前奏」，不是上一行的下声部。
    if key in ('x/045', 'x/118'):
        low.clear()
    # 低声部可以另唱应答词，但不能重复挂上方谱行的和弦。
    low.update(jianpu_children_lyrics.LOW_VOICES.get(key, ()))
    low.update(i for i, row in enumerate(rows) if row.get('lowVoice'))
    if key == 'c/052':
        low.update(range(1, len(rows), 2))
    if key == 'q/127':
        low.update(i for i in range(len(rows)) if i % 9 in (5, 6))
    for i in low:
        rows[i].pop('chords', None)
        rows[i]['lowVoice'] = True
    rec['low_voice'] = sorted(low)
    rec['prov'].remap(corrected, rows, origins)
    # d/457 末句原来同音的两枚和弦拆开，必须先按原顺序继承来源，再按新音序排列。
    if key == 'd/457':
        for row in rows[3::4]:
            if row.get('chords'):
                row['chords'] = sorted(row['chords'], key=lambda c: c['i'])
    return before


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    print('=== pack-jianpu.py — 简谱 JSON 打包（v4 单版本：白版为主+蓝版逐联编排，随 App 打包）===\n')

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
            src_pack = BUILT_PACKS.get(s_letter, {}).get(s_stem)
            if not src_pack:
                rest.append((letter, tstem, ref))
                continue
            if tstem in BUILT_PACKS.get(letter, {}):
                continue
            book = LETTER_MAP[letter]
            obj = copy.deepcopy(src_pack)
            obj['book'] = book
            obj['no'] = tstem
            src_trc = PROVS.get((s_letter, s_stem))
            prov = src_trc['prov'].clone() if (src_trc and src_trc.get('prov')) else ChordProv(obj.get('systems') or [], 'reuse')
            low_voice = list(src_trc.get('low_voice') or []) if src_trc else []
            extra_src = set(src_trc.get('extra_src') or []) if src_trc else set()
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
                        for si in low_voice:
                            if 0 <= si < len(sy_t):
                                sy_t[si].pop('chords', None)
                        prov.sync(sy_t, _vj_source_tag(vj_t.get('source')))
                except Exception:
                    pass
            PROVS[(letter, tstem)] = {'prov': prov, 'low_voice': low_voice, 'extra_src': extra_src,
                                      'layout': (src_trc or {}).get('layout')}
            BUILT_PACKS.setdefault(letter, {})[tstem] = obj
            st = stats_by_letter.get(letter)
            if st:
                data = json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
                st['count'] += 1
                st['bytes'] += len(data)
                st['stems'] = sorted(set(st['stems']) | {tstem})
            progressed = True
        pending = rest
        if not pending or not progressed:
            break
    for letter, tstem, ref in pending:
        print('  ⚠ 延迟复用源缺失：%s/%s <- %s' % (LETTER_MAP[letter], tstem, ref))

    # 同曲借和弦（歌词匹配）：无原谱和弦的曲目按歌词匹配到同曲带和弦版本
    # （_chord_ref.json，由 tools/match-lyrics.py 生成并经旋律音高流对齐验证），
    # 借入其和弦；与「同调借和弦」共用 tune-ref 来源标签，并继承源曲来源集合。
    n_chord_ref = 0
    for tkey, ref in sorted(chord_ref_map().items()):
        if '/' not in tkey or '/' not in (ref or ''):
            continue
        tl, ts = tkey.split('/', 1)
        sl, ss = ref.split('/', 1)
        tgt = BUILT_PACKS.get(tl, {}).get(ts)
        src = BUILT_PACKS.get(sl, {}).get(ss)
        if not tgt or not src:
            continue
        tsys = tgt.get('systems') or []
        rsys = src.get('systems') or []
        if not any(s.get('notes') for s in tsys) or not any(s.get('chords') for s in rsys):
            continue
        if any(s.get('chords') for s in tsys):
            continue  # 已有原谱和弦：不覆盖
        work = copy.deepcopy(tsys)
        res = apply_vector_chords(work, rsys)
        supplement_chords_from_white(work, rsys)
        fill_empty_chord_systems(work)
        cov = float(res.get('coverage') or 0.0)
        mapped = sum(len(s.get('chords') or []) for s in work)
        if cov < 0.85 or mapped < 4:
            continue
        tgt['systems'] = work
        t_rec = PROVS.get((tl, ts))
        if not t_rec:
            t_rec = {'prov': ChordProv([], 'tune-ref'), 'low_voice': [], 'extra_src': set()}
        t_rec['prov'].sync(work, 'tune-ref')
        t_rec['prov'].fill_inherit(work)
        src_trc = PROVS.get((sl, ss))
        if src_trc:
            if src_trc.get('prov'):
                t_rec['extra_src'] |= set(src_trc['prov'].src_list())
            t_rec['extra_src'] |= set(src_trc.get('extra_src') or set())
            t_rec['extra_src'].discard('tune-ref')
        PROVS[(tl, ts)] = t_rec
        n_chord_ref += 1
    if n_chord_ref:
        print('        同曲借和弦（歌词匹配）%d 曲（来自 _chord_ref.json）' % n_chord_ref)

    # 后处理：脚本生成和弦 + 来源/标识/疑似信息（chord_gen.attach_all）
    import chord_gen as CG
    traces = {}
    corrected = collections.Counter()
    for letter in BUILT_PACKS:
        for stem, song in BUILT_PACKS[letter].items():
            rec = PROVS.get((letter, stem))
            training = complete_layout(song, rec)
            training_meta = song.get('meta')
            original = proofread_lyrics(song, rec)
            if original is not None:
                corrected[letter] += 1
                if training is None:
                    training = original
            if rec and rec.get('prov'):
                p = rec['prov']
                base = p.src_list()
                extra = sorted(set(rec.get('extra_src') or set()) - set(base))
                srcs = base + extra
                lv = list(rec.get('low_voice') or [])
            else:
                srcs = ['white'] if any(s.get('chords') for s in (song.get('systems') or [])) else []
                lv = []
            traces[(letter, stem)] = {'src': srcs, 'low_voice': lv,
                                      'training': training, 'training_meta': training_meta,
                                      'src_counts': dict(rec['prov'].labels_counts()) if (rec and rec.get('prov')) else None}
    print('        原页歌词校勘 %d 份（含复用）：%s' % (sum(corrected.values()), dict(corrected)))
    CG.attach_all(BUILT_PACKS, traces)

    # 挂载 chordInfo/chordGen 后重算各书统计与合计（修正旧统计在挂字段前计算）
    for s in stats:
        packs_s = BUILT_PACKS.get(s['letter'], {})
        s['stems'] = sorted(packs_s)
        s['count'] = len(packs_s)
        s['bytes'] = sum(len(json.dumps(packs_s[k], ensure_ascii=False,
                                         separators=(',', ':')).encode('utf-8')) for k in packs_s)
    total = sum(s['count'] for s in stats)
    total_b = sum(s['bytes'] for s in stats)
    # 写出按书合集（紧凑 UTF-8 无 BOM；与 songs/*.json 同仓库同发布通道）
    bundle_total = 0
    for s in stats:
        letter = s['letter']
        packs = BUILT_PACKS.get(letter, {})
        parts = []
        for stem in sorted(packs):
            parts.append(json.dumps(stem, ensure_ascii=False).encode('utf-8') + b':' +
                         json.dumps(packs[stem], ensure_ascii=False, separators=(',', ':')).encode('utf-8'))
        bundle = (b'{"v":4,"letter":' + json.dumps(letter).encode('ascii') +
                  b',"book":' + json.dumps(s['book'], ensure_ascii=False).encode('utf-8') +
                  b',"songs":{' + b','.join(parts) + b'}}')
        (OUT_DIR / (letter + '.json')).write_bytes(bundle)
        bundle_total += len(bundle)
    # 可用性索引：运行时 song-app 同步判定（免 404 探测）
    # v4 单版本：books[letter] = {all:[有简谱数据的 stem]}
    idx = {'v': 2, 'books': {s['letter']: {'all': s['stems']} for s in stats}}
    (OUT_DIR / 'index.json').write_bytes(
        json.dumps(idx, ensure_ascii=False, separators=(',', ':')).encode('utf-8'))
    print('\n=== 汇总 ===')
    for s in stats:
        print('  [%s] %s — %.2f MB（%d 曲 → %s.json）'
              % (s['letter'], s['book'], s['bytes'] / 1048576, s['count'], s['letter']))
    print('共 %d 曲，内容 %.1f MB（合集 %.1f MB）→ src/static/jianpu/（随 App 静态打包）'
          % (total, total_b / 1048576, bundle_total / 1048576))


if __name__ == '__main__':
    main()
