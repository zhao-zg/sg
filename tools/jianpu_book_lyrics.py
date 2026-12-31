"""补充本、唱诗人、新歌颂咏的原谱复核结果；不在打包时重读 PDF。"""
import copy
import hashlib
import itertools
import json
from functools import lru_cache
from pathlib import Path

import jianpu_stanzas
from jianpu_stanzas import passage


@lru_cache(maxsize=1)
def _positions():
    path = Path(__file__).resolve().parents[1] / 'resource/jianpu-json/_book_lyric_positions.json'
    return json.loads(path.read_text(encoding='utf-8'))


def _fingerprint(rows, lyrics):
    # 忽略独立生成的和弦；节号、音符（含时值）、旧字位和歌词索引必须仍与复核时一致。
    data = [(r.get('verse'), bool(r.get('chorus')), r['notes'], r.get('syls', [])) for r in rows]
    source = json.dumps([data, lyrics], sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(source.encode('utf-8')).hexdigest()[:20]


def _sync_cards(song, cut):
    parts = []
    for _, rows in itertools.groupby(song['systems'], lambda r: r.get('verse')):
        lines = [''.join(s['c'] for s in r.get('syls', [])) + r.get('response', '') for r in rows]
        if cut == 'echo' and not parts:
            # 237：低声部的「赞美主」应在上声部休止处唱，先于拖长的「哦」。
            lines[-2:] = [lines[-2][:-1], lines[-1], lines[-2][-1:]]
        if cut == 'duet':
            # 815、857：上声部两次领唱各四字，下声部应答，第二句末三字跨行。
            # 第二组的两部唱相同的词，末组共用一行词，卡片只记一遍。
            a, b, c, d, e, _ = lines
            parts.append((a[:4] + b[:9] + a[4:] + b[9:] + d[:3] + c + e, ''))
            continue
        text = ''.join(lines)
        stop = cut[len(parts)] if isinstance(cut, list) else cut
        parts.append((text[:stop], text[stop:]) if isinstance(stop, int) and stop else (text, ''))
    jianpu_stanzas._save_cards(song, parts)


def _restore_c010(rows):
    # 蓝谱第一页末尾的延音和竖线另存为一段，漏提了 |1---|1 。
    # 白谱及借和弦来源 b/341 均证实第二节「益」在此起唱，末拍接下一行的 3 4 5。
    row = rows[3]
    if (row.get('bars') != [{'at': i, 't': 'bar'} for i in (2, 8, 11, 14)] or
            row.get('slurs') or not row.get('openEnd') or
            row.get('chords', [])[-2:] != [{'c': 'Bb', 'i': 16}, {'c': 'Eb', 'i': 16}]):
        return None
    # 保留原行列表供和弦训练；只在新副本上改音符、歌词及事件下标。
    result = copy.deepcopy(rows)
    row = result[3]
    row['notes'].extend([{'n': 1, 'd': 4.0, 'hold': 3}, {'n': 1, 'd': 1.0}])
    row['bars'].extend({'at': i, 't': 'bar'} for i in (16, 17, 18))
    row['slurs'] = [{'f': 17, 't': 18, 'dir': 'up'}]
    row['chords'][-1]['i'] = 17
    return result


def _endings(key, rows):
    """以原页行号选房，须在删去不唱的副歌行之前执行。"""
    if key == 'b/308':
        # 主歌「班」与「伴／底」互斥，副歌仅第二、三联唱，末句也各走一房。
        rows[3] = passage(rows[3], (0, 1), ending=(0, 1), close='bar')
        for i in (10, 17):
            rows[i] = passage(rows[i], (1, 7), ending=(0, rows[i]['verse']))
        rows[13] = passage(rows[13], (0, 5), ending=(4, 2))
        rows[20] = passage(rows[20], (0, 4), (5, 11), ending=(4, 3))
    elif key == 'b/336':
        # 「何处」最后一字：一、三联落在 1，其余联落在 3。第三联不唱副歌。
        rows[2] = passage(rows[2], (0, 2), (3, 11), ending=(1, 1))
        rows[2]['bars'].insert(1, {'at': 2, 't': 'bar'})
        rows[12] = passage(rows[12], (0, 2), ending=(1, 3), close='bar')
        for i in (7, 17, 22, 27):
            rows[i] = passage(rows[i], (0, 1), (2, 11), ending=(1, rows[i]['verse']))
    elif key == 'b/412':
        rows[2] = passage(rows[2], (0, 12), ending=(8, 1), close='bar')
        rows[5] = passage(rows[5], (0, 8), (12, 17), ending=(8, 2))
    elif key == 'b/423':
        # 「为」共用。前三联唱短尾，第四联只唱末行的长尾。
        for i in (3, 8, 13):
            rows[i] = passage(rows[i], (0, 16), ending=(9, rows[i]['verse']))
        rows[18] = passage(rows[18], (0, 9))
        rows[19] = passage(rows[19], (0, 8), ending=(0, 4))
        rows[19]['slurs'] = [{'f': 4, 't': 6, 'dir': 'up'}]
    elif key == 'b/513':
        rows[3] = passage(rows[3], (0, 11), ending=(10, 1), close='bar')
        rows[7] = passage(rows[7], (0, 10), (11, 14), ending=(10, 2))
    elif key == 'x/043':
        rows[5] = passage(rows[5], (0, 10), ending=(4, 1), close='bar')
        rows[11] = passage(rows[11], (0, 4), (10, 15), ending=(4, 2))
    elif key == 'x/052':
        # 第二联末尾 D.C. 的弱起 5（我）已在第三联首行，不能再唱一个无字的 5。
        rows[3] = passage(rows[3], (0, 13), ending=(4, 1))
        rows[5] = passage(rows[5], (0, 12), close='bar')
        rows[6]['slurs'] = [s for s in rows[6]['slurs'] if s['f'] != 13]
        rows[9] = passage(rows[9], (0, 4), (13, 21), ending=(4, 2))
        for i in (0, 6):
            rows[i] = copy.deepcopy(rows[i])
            for j in (6, 7):
                rows[i]['notes'][j].update(d=0.5, u=1)
    elif key == 'x/146':
        jianpu_stanzas.spring_endings(rows)


def _reprise(key, rows):
    """反复从行中开始时，每一遍都随原音同步移动歌词、和弦、连弧和小节线。"""
    result, origins = [], []

    def add(i, *spans, **kwargs):
        origins.append(i)
        result.append(passage(rows[i], *spans, **kwargs) if spans else rows[i].copy())

    if key == 'b/337':
        # 「我」是上一行的末拍；第二次从「们」起，不是「甜我甜」。
        for i in range(5):
            add(i)
        add(5, (0, 14))
        add(6, (0, 14), ending=(11, 1), close='bar')
        add(5, (0, 14))
        add(6, (0, 11), (14, 15), ending=(11, 2))
        return result, origins

    # 《神与我》从「外／灵」起；两本《第一声呼求》从「主」起，白谱断行不同。
    size, start, at = {'x/042': (6, 4, 7), 'x/045': (6, 3, 8), 'b/841': (5, 2, 8)}[key]
    for base in range(0, len(rows), size):
        j = base + start
        # 新歌颂咏 045 的前奏只印在页首，不随第二、三联重奏。
        for i in range(base + int(key == 'x/045' and base != 0), j):
            add(i)
        n = len(rows[j]['notes'])
        add(j, (0, n))
        bars = result[-1]['bars']
        bars.append({'at': at, 't': 'bar'})
        bars.sort(key=lambda b: b['at'])
        if key == 'x/042':
            add(j + 1, (0, 10), ending=(5, 1), close='bar')
            add(j, (at, n))
            add(j + 1, (0, 5), (10, 14), ending=(5, 2))
        elif key == 'x/045':
            add(j + 1, (0, 22), ending=(14, 1), close='bar')
            add(j, (at, n))
            add(j + 1, (0, 14))
            add(j + 2, (0, 8), ending=(0, 2))
        else:
            add(j + 1)
            add(j + 2, (0, 8), ending=(0, 1), close='bar')
            add(j, (at, n))
            add(j + 1)
            add(j + 2, (8, 16), ending=(0, 2))
    return result, origins


def _repeat_b864(rows):
    """每联从「来／去」起反复；第一房的末拍「主／我」引出第二遍，不能连唱两个结尾。"""
    result, origins = [], []
    for base in (0, 8):
        start, end = rows[base + 2], rows[base + 4]
        if ([b['at'] for b in start['bars']] != [4, 10, 14] or
                [b['at'] for b in end['bars']] != [6, 11, 14] or end.get('slurs')):
            return None, None
        start['bars'].insert(1, {'at': 6, 't': 'bar'})
        first = passage(end, (0, 13), ending=(11, 1), close='bar')
        again = passage(start, (6, 14))
        last = passage(end, (0, 11), (13, 14), ending=(11, 2))
        result.extend(rows[base:base + 4] + [first, again, rows[base + 3].copy(), last] +
                      rows[base + 5:base + 8])
        origins.extend(base + i for i in (0, 1, 2, 3, 4, 2, 3, 4, 5, 6, 7))
    return result, origins


def _restore_notes(key, i, row):
    """这些行的蓝谱数字使用了另一种字体。先补音，再依据原页字位表覆盖整行。"""
    insert = jianpu_stanzas.insert_notes
    if key == 'b/017' and i == 12:
        # 第五联两处「地方」分别是 33 和 44，不用其余联的连音。
        row.pop('slurs', None)
        for start in (9, 0):
            note = row['notes'][start]
            note.update(u=1, d=0.5)
            insert(row, start + 1, note.copy())
    elif key == 'x/150' and i in (0, 6):
        insert(row, 9, {'n': 2, 'o': -1, 'u': 1, 'd': 0.5})
    elif key == 'x/155' and i % 4 == 0:
        # 首行末小节 33 2#1 2-；升号误挂末尾的二分音符。
        row['notes'][20].pop('acc', None)
        insert(row, 20, {'n': 2, 'o': -1, 'u': 1, 'd': 0.5},
               {'n': 1, 'o': -1, 'u': 1, 'd': 0.5, 'acc': '#'})
    elif key == 'c/028' and i % 7 in (4, 5):
        insert(row, 4 if i % 7 == 4 else 13, {'n': 5, 'o': 1, 'd': 0.5, 'u': 1})
    elif key == 'c/042' and i in (0, 6):
        # 两个 5-- 后各有一拍低音 1；两个跨小节连音均与前面的小弧相互独立。
        for at in (14, 9):
            insert(row, at, {'n': 1, 'o': -1, 'd': 1.0}, before_bar=True)
        row['slurs'] = [{'f': f, 't': f + 1, 'dir': 'up'} for f in (11, 13, 17, 19)]
    elif key == 'c/042' and i in (1, 7):
        insert(row, 5, {'n': 2, 'o': -1, 'd': 0.5, 'u': 1})
    elif key == 'c/048' and i == 2:
        # 「变、代」所在小节为 5 + 3532（四个十六分音符）。
        insert(row, 5, {'n': 5, 'o': 1, 'd': 1.0})
        insert(row, 7, {'n': 5, 'o': 1, 'd': 0.25, 'u': 2})
    elif key == 'c/103' and i == 0:
        insert(row, 10, {'n': 2, 'o': -1, 'd': 0.5, 'u': 1})


def apply(key, song, lyrics):
    """按原行号补字，返回保留下来的原行下标；不匹配或已应用时不动原谱。"""
    patch = _positions().get(key)
    rows = song.get('systems', [])
    if not patch or _fingerprint(rows, lyrics) != patch['check']:
        return None
    if key == 'c/010':
        rows = _restore_c010(rows)
        if rows is None:
            return None
    else:
        # 在新行上校勘，失败不污染输入，也不改变打包器保留的原谱训练样本。
        rows = [r.copy() for r in rows]
    if key == 'b/225':
        # 每页后四行为本联副歌，而非四行独立无联号的歌词。
        for i, row in enumerate(rows):
            row['verse'] = 1 + i // 8
    elif key == 'b/237':
        # 下声部的三个低音 5 在两个休止拍上应答，不是下一句。
        rows[4].update(lowVoice=True, voiceAt=10, voiceSpan=2)
        rows[4].pop('openEnd', None)
    elif key == 'b/325':
        # 原页的小字（5 4）在「心／处」的长音下方，不能独立居中排在两句之间。
        for row in (rows[5], rows[12]):
            row.update(lowVoice=True, voiceAt=5, voiceSpan=1)
            row.pop('openEnd', None)
    elif key == 'b/926':
        # 序曲只唱一遍，随第一联保留在首张歌词卡，末联副歌另有尾声。
        for row in rows[:4]:
            row['verse'] = 1
    elif key == 'b/444':
        # 原页下声部「祂洗」为两个低八度八分音；低音点原被同时归给了 7。
        row = rows[8] = copy.deepcopy(rows[8])
        if row.get('bars') != [{'at': 13, 't': 'bar'}]:
            return None
        row['notes'][7].update(o=-1, u=1, d=0.5)
        row['notes'][8]['o'] = -1
        row['bars'].insert(0, {'at': 6, 't': 'bar'})

    # 逐行复核白谱的连音、反复和上下声部；蓝谱按每页正文排除不同颜色或基线的脚注。
    # 每个字符占一个音符，点是空位（包括休止、延音），末尾空位省略。
    # 原稿明确同格排多个字时（如 c/036 的「自己」），改用逐格字符串数组。
    for index, response in patch.get('response', {}).items():
        rows[int(index)]['response'] = response
    updates = {}
    for index, line in patch['rows'].items():
        j = int(index)
        if key in ('b/017', 'x/150', 'x/155', 'c/028', 'c/042', 'c/048', 'c/103'):
            rows[j] = copy.deepcopy(rows[j])
            _restore_notes(key, j, rows[j])
        notes = rows[j]['notes']
        if len(line) > len(notes) or any(not notes[i]['n'] for i, c in enumerate(line) if c != '.'):
            return None
        updates[j] = [{'c': c, 'i': i} for i, c in enumerate(line) if c != '.']

    # 不唱副歌的联或互斥的反复房，只省去在其余联仍完整保留的重复谱行。
    omit = patch.get('omit', [])
    for j in omit:
        if key == 'c/007':
            # 每页右上角的红色 4/4 拍号误成独立音符行，两个字均来自下一行。
            r = rows[j]
            if (r.get('chords') or r.get('bars') or r.get('slurs') or
                    [n['n'] for n in r['notes']] != [4, 4] or
                    [s['c'] for s in r['syls']] != [s['c'] for s in rows[j + 1]['syls'][-2:]]):
                return None
            continue
        if not any(all(r.get(k) == rows[j].get(k) for k in ('notes', 'bars', 'chords'))
                   for i, r in enumerate(rows) if i not in omit and r.get('verse') != rows[j].get('verse')):
            return None
    origins = [j for j in range(len(rows)) if j not in omit]
    for j, syls in updates.items():
        rows[j]['syls'] = syls
    _endings(key, rows)
    rows = [rows[j] for j in origins]
    if key == 'b/864':
        rows, origins = _repeat_b864(copy.deepcopy(rows))
        if not origins:
            return None
    elif key in ('b/337', 'b/841', 'x/042', 'x/045'):
        rows, origins = _reprise(key, rows)

    cut = patch.get('cut')
    if isinstance(cut, (int, list)) and cut:
        # 副歌可在一行中间起唱。逐联切点可不同，0 表示该联不唱（如 308 首联）。
        for j, (_, group) in enumerate(itertools.groupby(rows, lambda r: r.get('verse'))):
            stop = cut[j] if isinstance(cut, list) else cut
            offset = 0
            for r in group:
                r.pop('chorus', None)
                end = offset + len(r.get('syls', []))
                if stop and offset <= stop < end:
                    r['chorus'] = True
                offset = end
    result = dict(song, systems=rows)
    if cut is not None:
        _sync_cards(result, cut)
    if result == song:
        return None
    song.clear()
    song.update(result)
    return origins
