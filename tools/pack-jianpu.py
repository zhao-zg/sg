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

  瘦身规则：
    - 丢弃 src/pages/qc/edition 等调试字段
    - system 丢弃 page/order/dh/y（流式重排不需要原 PDF 坐标）
    - note 丢弃 x（坐标）/d0（附点前原始时值）；o/u/dot/hold 为 0 时省略
    - 时值统一归一到四分音符单位：d × 4/time[1]（用**合并后**的拍号；
      白版三连音 d 已含 ×2/3，不再重复处理）

  依赖：pip install zhconv --target .temp/pylibs（繁简转换，本地化安装）

  用法：python -X utf8 tools/pack-jianpu.py
"""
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
              'q': '青年诗歌', 'e': '儿童诗歌', 'c': '唱诗人'}
# 白版参与合并的全部书（实际生效由 decodable 过滤决定：
# d/e/q/c 的白版多为扫描/矢量绘图页，天然回落蓝版基底）
WHITE_LETTERS = {'d', 'b', 'x', 'q', 'e', 'c'}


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
            ns['syls'] = [{'c': t2s(y['c']), 'i': y['i']} for y in s['syls']]
        for k in ('slurs', 'marks', 'chords'):
            if s.get(k):
                ns[k] = s[k]
        systems.append(ns)
    return systems


def slim_verse_texts(j):
    """多节歌词文本瘦身 + 简体化（跳过空文本）"""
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
    return out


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


def build_letter(letter):
    book = LETTER_MAP[letter]
    blue_dir = SRC / '蓝版' / book
    white_dir = SRC / '白版' / book
    if not blue_dir.exists() and not white_dir.exists():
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

    # 歌曲索引（title 权威字段：补全 meta 歌名；author/scripture 有则带上）
    songs_meta = {}
    sp = SONGS_DIR / (book + '.json')
    if sp.exists():
        for e in (load_json(sp).get('songs') or []):
            songs_meta[Path(e['path']).stem] = e

    packs = {}
    n_both = n_blue_only = n_white_only = b_skip = w_skip = w_notime = 0
    chorded = 0
    keys = sorted(set(blue) | set(white))
    for key in keys:
        bj = wj = None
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
            continue
        # v4 单版本（最多最详细）：蓝版逐节展开为基底（更全的歌词/音符），
        # 合并白版的和弦（音符序列对齐映射到蓝版）、多节词 verseTexts、出处 ref；
        # 蓝版缺失（扫描件）时以白版单独成谱。meta 为合并结果。
        meta = merge_meta(bj, wj)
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
                cmap = align_chords(systems, slim_systems(wj, tm))
                if cmap:
                    for bi, lst in cmap.items():
                        systems[bi]['chords'] = lst
                    chorded += 1
                wvts = slim_verse_texts(wj)
                if wvts:
                    verse_texts = wvts
            if bj.get('repeatPages'):
                repeat_pages = bj['repeatPages']
            if not verse_texts:
                bvts = slim_verse_texts(bj)
                if bvts:
                    verse_texts = bvts
            if wj:
                n_both += 1
            else:
                n_blue_only += 1
        else:
            systems = slim_systems(wj, tm)
            verse_texts = slim_verse_texts(wj) or None
            n_white_only += 1
        obj = {'v': 4, 'book': book, 'no': key, 'meta': meta, 'systems': systems}
        if verse_texts:
            obj['verseTexts'] = verse_texts
        if repeat_pages:
            obj['repeatPages'] = repeat_pages
        if not meta.get('time'):
            w_notime += 1
        packs[key] = obj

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

    print('  [%s] %s: 打包 %d 曲（蓝基底 %d，其中白版和弦合入 %d；仅蓝 %d / 仅白 %d）；'
          '跳过 蓝NO_SYS %d、白NO_SYS %d'
          % (letter, book, len(packs), n_both + n_blue_only, chorded, n_blue_only, n_white_only, b_skip, w_skip))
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
