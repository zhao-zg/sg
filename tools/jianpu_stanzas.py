"""按已印歌词的音符位置补齐简谱各联。只复用核对过的旋律，不按音符数猜歌词。"""
import copy
import difflib
import itertools
import json
import re
from collections import Counter
from hashlib import sha256

_VARIANTS = str.maketrans('祢祂著藉', '你他着借')


def _plain(text):
    return re.sub(r'[^\u4e00-\u9fffA-Za-z0-9]', '', text or '')


def _matches(printed, text):
    # 只在核对文本时合并异体字，写回时保留原谱的用字。
    a, b = printed.translate(_VARIANTS), text.translate(_VARIANTS)
    return bool(a) and (a == b or (abs(len(a) - len(b)) <= 2 and
            difflib.SequenceMatcher(None, a, b, autojunk=False).ratio() >= .90))


def _anchors(rows):
    return [(si, y['i'], y['c']) for si, row in enumerate(rows)
            for y in sorted(row.get('syls', []), key=lambda y: y['i'])]


def _text(anchors):
    return ''.join(c for _, _, c in anchors)


def _parts(verses, choruses):
    return [(_plain(v['text']), _plain(choruses[v['chorus']]) if 'chorus' in v else '')
            for v in verses]


def _save_cards(song, parts):
    """只更新本来就有的歌词卡，不给整库重复存储一份已经对位的歌词。"""
    if 'verseTexts' not in song:
        return
    verses, choruses = [], []
    for number, (verse, chorus) in enumerate(parts, 1):
        item = {'verse': number, 'text': verse}
        if chorus:
            if chorus not in choruses:
                choruses.append(chorus)
            item['chorus'] = choruses.index(chorus)
        verses.append(item)
    song['verseTexts'] = verses
    if choruses:
        song['choruses'] = choruses
    else:
        song.pop('choruses', None)


# 反复记号位于一行的中间，不能简单复制整联：(插入处, 白版起音, 结束音，右端不含)。
_REPRISES = {'b/135': (27, 2, 24), 'x/036': (27, 2, 24), 'b/128': (76, 37, 71),
             'b/313': (43, 0, 39), 'x/062': (112, 0, 58)}
BLUE_REFERENCE = set(_REPRISES) | {'b/468', 'b/607', 'b/527', 'b/810', 'b/122', 'b/131', 'b/325'}


def score_signature(rows):
    """锁定校勘时的音符、原词、字位和唱序；不同册借用的和弦不影响识别。"""
    fields = ('notes', 'syls', 'bars', 'marks', 'slurs', 'verse', 'chorus')
    data = [[r.get(f) for f in fields] for r in rows]
    return sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()[:16]


def insert_notes(row, at, *notes, before_bar=False):
    """补回漏解的数字，同步移动事件。小节线 at 表示线左侧的音数，边界由原页决定。"""
    row['notes'][at:at] = notes
    for field, keys in (('bars', ('at',)), ('chords', ('i',)), ('syls', ('i',)),
                        ('marks', ('i',)), ('slurs', ('f', 't'))):
        for event in row.get(field, []):
            for key in keys:
                if event[key] > at or (event[key] == at and (field != 'bars' or before_bar)):
                    event[key] += len(notes)


def _slice(rows, start, stop):
    """以全曲音符下标裁剪连续谱段，保留行内时值、和弦、小节线与连音符的相对位置。"""
    out, base = [], 0
    for row in rows:
        a, b = max(0, start - base), min(len(row['notes']), stop - base)
        base += len(row['notes'])
        if b <= a:
            continue
        dest = {'notes': copy.deepcopy(row['notes'][a:b])}
        for field in ('syls', 'chords', 'marks'):
            items = [dict(y, i=y['i'] - a) for y in row.get(field, []) if a <= y['i'] < b]
            if items:
                dest[field] = items
        bars = [dict(y, at=y['at'] - a) for y in row.get('bars', []) if a < y['at'] <= b]
        if bars:
            dest['bars'] = bars
        if not bars or bars[-1]['at'] < b - a:
            dest['openEnd'] = True
        slurs = [dict(y, f=y['f'] - a, t=y['t'] - a) for y in row.get('slurs', [])
                 if a <= y['f'] <= y['t'] < b]
        if slurs:
            dest['slurs'] = slurs
        out.append(dest)
    return out


def passage(row, *spans, ending=None, close=None):
    """按本遍唱序选取一行内的半开区间，跳过另一遍的结尾。只用于最后校勘。"""
    result = {k: row[k] for k in ('verse', 'chorus', 'lowVoice') if k in row}
    result['notes'] = []
    events = []
    for start, stop in spans:
        if not 0 <= start < stop <= len(row['notes']):
            raise ValueError(f'原谱片段越界：{start}:{stop}')
        part = _slice([row], start, stop)[0]
        offset = len(result['notes'])
        result['notes'].extend(part['notes'])
        # 裁掉的音和跨越断口的弧不再出现；同名和弦也能按原事件序号准确追溯。
        events.extend(j for j, chord in enumerate(row.get('chords', [])) if start <= chord['i'] < stop)
        for field, keys in (('syls', ('i',)), ('chords', ('i',)), ('marks', ('i',)),
                            ('bars', ('at',)), ('slurs', ('f', 't'))):
            for item in part.get(field, []):
                for key in keys:
                    item[key] += offset
                result.setdefault(field, []).append(item)
    if events and events != list(range(len(row['chords']))):
        result['_chordOrigins'] = events
    # 已展开的反复房不能再显示成要跳回去的反复号。保留延长号等独立记号。
    for note in result['notes']:
        if 'mk' in note:
            keep = [g for g in note.pop('mk') if not g.startswith('end')]
            if keep:
                note['mk'] = keep
    if ending:
        pos, number = ending
        result['notes'][pos].setdefault('mk', []).append('end' + str(number))
    if 'marks' in result:
        symbols = [m for m in result.pop('marks') if m['g'] not in ('one', 'two', 'x', 'X', 'UNK_0x20', 'bracketleft')
                   and not m['g'].startswith('struct')]
        if symbols:
            result['marks'] = symbols
    bars = result.get('bars', [])
    for bar in bars:
        if bar.get('t') in ('rstart', 'rend'):
            bar['t'] = 'bar'
    size = len(result['notes'])
    if close:
        result['bars'] = [b for b in bars if b['at'] != size] + [{'at': size, 't': close}]
    elif not bars or bars[-1]['at'] < size:
        result['openEnd'] = True
    return result


def spring_endings(rows):
    """《繁茂复活的春天》两本同版。首房的弱起「挥」已经印在第二联首行。"""
    rows[2] = passage(rows[2], (0, 19), ending=(18, 1), close='bar')
    last = copy.deepcopy(rows[9])
    last['syls'][-1]['i'] = 20  # 「慰」在第二房的长音上，不在第一房的弱起上
    rows[9] = passage(last, (0, 18), (20, 21), ending=(18, 2), close='bar')
    for i, beats in ((2, 3), (9, 4)):
        note = rows[i]['notes'][-1]
        note.update(d=beats, hold=beats - 1)
        note.pop('dot', None)
        rows[i]['slurs'] = [{'f': 9, 't': 10, 'dir': 'up'}]


def witness_pickup(row, second):
    """青年 215、毕业 040 两版副歌共用：三连音、十六分休止和第二遍的弱起。"""
    # 345「主耶稣」已在第一房末端唱出。后面的 55 0 54 中，0 单独占十六分之一。
    row = passage(row, (3 if second else 0, len(row['notes'])))
    start = 0 if second else 3
    for n in row['notes'][start:start + 3]:
        n.update(trip=1, d=0.667)
    insert_notes(row, start + 8, {'n': 0, 'r': 1, 'd': 0.25, 'u': 2})
    # 三连音上方的线不是连音线；「留／你」为一字两音，毕业版还跨到「己」。
    row['slurs'] = [{'f': start + 11, 't': start + 12, 'dir': 'up'}]
    if len(row['notes']) == start + 24:
        row['slurs'].append({'f': start + 22, 't': start + 23, 'dir': 'up'})
    return row


def _copy_words(target, source, start):
    """两版的断行不同，按同一段音符流的绝对位置拷贝对位。"""
    off = list(itertools.accumulate([0] + [len(r['notes']) for r in source]))
    positions = [(off[si] + i, c) for si, i, c in _anchors(source)]
    for row in target:
        end = start + len(row['notes'])
        row['syls'] = [{'i': i - start, 'c': c} for i, c in positions if start <= i < end]
        start = end


def check_stanza_words(white, blue, indexed, choruses, pitch_seq):
    """避免整行锁定副歌或跨页节词错位后，后几联仍唱第一联。只对齐歌词，不改谱和和弦。"""
    parts = _parts(indexed, choruses)
    if len(parts) < 2 or [v['verse'] for v in indexed] != list(range(1, len(parts) + 1)):
        return
    def groups(rows):
        return [list(g) for _, g in itertools.groupby(rows, lambda r: r.get('verse'))]

    wg, bg = groups(white), groups(blue)
    if len(wg) != len(parts) or len(bg) != len(parts):
        return
    # 每一联都须有索引与蓝版两份独立证据，防止同名异曲或两个版本用词不同。
    fixes = []
    for w, b, (v, c) in zip(wg, bg, parts):
        expected = v + c
        original = _text(_anchors(b))
        if not _matches(expected, original):
            return
        actual = _text(_anchors(w))
        if _matches(expected, actual):
            continue
        wp, bp = pitch_seq(w), pitch_seq(b)
        if (not wp or len(wp) != len(bp) or sum(x == y for x, y in zip(wp, bp)) < len(wp) * .98
                or any((x[0] == 0) != (y[0] == 0) for x, y in zip(wp, bp))):
            return
        fixes.append((w, b))
    for w, b in fixes:
        _copy_words(w, b, 0)


def _unfold_ends(key, white, blue, cards, pitch_seq):
    """两联各有叠印的起句或末句。蓝版核对每联字集，白版取实际演唱顺序及反复段。"""
    size, intro, ending = {'b/122': (7, 0, 36), 'b/131': (6, 36, 36), 'b/325': (7, 0, 10)}[key]
    if len(white) != size * 2 or len(cards) != 3:
        return None
    groups = [list(g) for _, g in itertools.groupby(blue, lambda r: r.get('verse'))]
    if len(groups) != 2:
        return None
    result = []
    for j, b in enumerate(groups):
        text = cards[j] + (cards[2] if j else '')
        if Counter(_text(_anchors(b)).translate(_VARIANTS)) != Counter(text.translate(_VARIANTS)):
            return None
        w = copy.deepcopy(white[size * j:size * (j + 1)])
        wp, bp = pitch_seq([r for r in w if r.get('chords')]), pitch_seq(b)
        if key == 'b/122' and wp[:36] == wp[36:72]:
            wp = wp[36:]  # 白版已印两遍开头，蓝版两遍叠印。
        if len(wp) != len(bp) or sum(x != y for x, y in zip(wp, bp)) > 2:
            return None
        n = len(pitch_seq(w))
        phrase = (_slice(w, 0, intro) if intro else []) + w
        if j:
            phrase += _slice(w, n - ending, n)
        # 这三首主声部每个非休止音恰好一字；不在低声部写词。
        positions = [(row, i) for row in phrase if row.get('chords')
                     for i, note in enumerate(row['notes']) if note['n']]
        if len(positions) != len(text):
            return None
        for row in phrase:
            row['verse'] = j + 1
            row.pop('syls', None)
        for (row, i), ch in zip(positions, text):
            row.setdefault('syls', []).append({'i': i, 'c': ch})
        result.extend(phrase)
    return result


def restore_passage(key, song, blue, pitch_seq):
    """蓝版确有对应的完整演唱顺序时，补上白版未逐遍印出的反复段或缺页。"""
    white = song['systems']
    wp, bp = pitch_seq(white), pitch_seq(blue)
    cards = [v['text'] for v in song.get('verseTexts', [])]
    if not cards or not bp:
        return False
    if key in ('b/122', 'b/131', 'b/325'):
        rows = _unfold_ends(key, white, blue, cards, pitch_seq)
        if not rows:
            return False
        parts = [(cards[0], ''), (cards[1] + cards[2], '')]
    elif key in _REPRISES:
        at, start, stop = _REPRISES[key]
        if len(cards) != 2 or wp[:at] + wp[start:stop] + wp[at:] != bp:
            return False
        head = _slice(white, 0, at)
        repeated = _slice(white, start, stop)
        tail = _slice(white, at, len(wp))
        extra = cards[1]
        if key == 'x/062' and extra.startswith('二') and _text(_anchors(head)).startswith('一'):
            head[0]['syls'].pop(0)
            repeated[0]['syls'].pop(0)
            extra = extra[1:].removesuffix('新歌颂咏')
        if key == 'b/313':
            extra = extra.removesuffix('二')
        if len(_anchors(repeated)) != len(extra):
            return False
        for y, c in zip((y for row in repeated for y in row.get('syls', [])), extra):
            y['c'] = c
        rows = head + repeated + tail
        if not _matches(_text(_anchors(rows)), _text(_anchors(blue))):
            return False
        if key in ('b/313', 'x/062'):
            for i, row in enumerate(rows):
                row['verse'] = 1 if i < len(head) else 2
            parts = [(_text(_anchors(group)), '') for group in (head, repeated + tail)]
        else:
            parts = [(_text(_anchors(rows)), '')]
    elif key == 'b/607' and wp == bp and len(white) == 4 and not white[1].get('syls'):
        # 第二行实为延续的主旋律，不是低声部。直接沿用蓝版逐音验证过的九个字位。
        rows = copy.deepcopy(white)
        left = len(white[0]['notes'])
        _copy_words(rows[1:2], blue, left)
        if len(cards) != 2 or _text(_anchors(rows[1:2])) != cards[1]:
            return False
        parts = [(_text(_anchors(rows)), '')]
    elif key == 'b/468' and len(wp) == 141 and len(bp) == 271:
        # 白版只提取到「甘心受破碎」；续页用蓝版，不能把首段的和弦照抄到完全不同的旋律。
        if (sum(x == y for x, y in zip(wp, bp)) < 139 or
                not _text(_anchors(blue)).startswith(_text(_anchors(white)) + '以散发复活馨香')):
            return False
        rows = white + _slice(blue, len(wp), len(bp))
        parts = [(_text(_anchors(rows)), '')]
    elif key == 'b/810' and wp == bp[:-7] and cards[1:] == ['荣耀阿利路亚']:
        if not _matches(_text(_anchors(blue)), cards[0] + cards[1] + '标'):
            return False
        # 一、二房的末音都是「标」，蓝版最后一行保留了两种结尾和反复记号。
        rows = white + _slice(blue, len(wp), len(bp))
        parts = [(''.join(cards), '')]
    elif key == 'b/527' and len(wp) == 166 and len(bp) == 220:
        # 一、二房共用同音高的反复段，末尾「证」分别占各自的结尾。
        if ([p[0] for p in wp[:164] + wp[108:164]] != [p[0] for p in bp]
                or cards[1:] != ['恢复' * 6]):
            return False
        repeated = _slice(white, 108, 164)
        _copy_words(repeated, blue, 164)
        last = len(repeated[-1]['notes'])
        repeated[-1]['bars'] = [b for b in repeated[-1].get('bars', []) if b['at'] < last] + [{'at': last, 't': 'end'}]
        repeated[-1].pop('openEnd', None)
        rows = _slice(white, 0, 164) + repeated
        if not _matches(_text(_anchors(rows)), _text(_anchors(blue))):
            return False
        parts = [(_text(_anchors(rows)), '')]
    else:
        return False
    song['systems'] = rows
    _save_cards(song, parts)
    return True


def _sync_cards(song, groups, source, cards):
    """白版按页提取的附加歌词常跨页、漏联或夹有节号。仅在各联与索引逐一核对后按谱面重分。"""
    if not cards:
        return
    # 部分白版把「一、二、…」直接印进正文。须每一联均和去号后的文字吻合，避免误删正文的「一」。
    numbers = '一二三四五六七八九十'
    if 1 < len(cards) == len(groups) <= len(numbers) and all(
            v.startswith(n) and v[1:] and v[1:] + c == _text(_anchors(group))
            for n, (v, c), group in zip(numbers, cards, groups)):
        _save_cards(song, [(v[1:], c) for v, c in cards])
        return
    if len(groups) != len(source) or not source:
        return
    parts = []
    for group, (verse, chorus) in zip(groups, source):
        actual = _text(_anchors(group))
        if not _matches(actual, verse + chorus):
            return
        if len(actual) != len(verse + chorus) and (chorus or len(actual) < len(verse)):
            return
        head, tail = (actual[:len(verse)], actual[len(verse):]) if chorus else (actual, '')
        if chorus and not _matches(tail, chorus):
            return
        parts.append((head, tail))
    if parts != cards:
        _save_cards(song, parts)


def _restore_verse_ends(groups, parts):
    """副歌标记可能提前一至两行，锁定之后会把首联末句复制到后几联。只替换核对过的主歌尾句。"""
    if len(groups) < 2 or len(groups) != len(parts) or not parts[0][1]:
        return
    first = _text(_anchors(groups[0]))
    if not _matches(first, ''.join(parts[0])):
        return
    for group, (verse, chorus) in zip(groups[1:], parts[1:]):
        at = next((i for i, row in enumerate(group) if row.get('chorus')), None)
        if at is None or not chorus or len(verse) != len(parts[0][0]):
            continue
        prefix = _text(_anchors(group[:at]))
        line = [s for row in group[at:] for s in sorted(row.get('syls', []), key=lambda y: y['i'])]
        n = len(verse) - len(prefix)
        if not 0 < n < len(line) or not _matches(prefix, verse[:len(prefix)]):
            continue
        tail = ''.join(s['c'] for s in line)
        if tail == first[len(prefix):] and _matches(tail[n:], chorus):
            for syl, c in zip(line[:n], verse[-n:]):
                syl['c'] = c
            # 变更副歌标记时同样核对首联，不能把副字标在仍然全是主歌的行上。
            for stanza in (groups[0], group):
                slots = _anchors(stanza)
                if len(stanza) != len(group) or len(slots) <= len(verse):
                    continue
                start = slots[len(verse)][0]
                if at < start and stanza[at].get('chorus'):
                    stanza[at].pop('chorus')
                    stanza[start]['chorus'] = True


def _strip_overlaps(groups, parts):
    """页脚说明或相邻行叠进某一联：另一联的同谱同音位和索引必须能逐字互证。"""
    if len(groups) < 2 or len(groups) != len(parts):
        return
    for group, (verse, chorus) in zip(groups, parts):
        text = verse + chorus
        if len(text) < 12 or sum(len(r.get('syls', [])) for r in group) <= len(text):
            continue
        printed = Counter(_anchors(group))
        for other in groups:
            if len(other) != len(group) or any(a['notes'] != b['notes'] for a, b in zip(group, other)):
                continue
            slots = _anchors(other)
            if len(slots) != len(text):
                continue
            keep = [(si, i, c) for (si, i, _), c in zip(slots, text)]
            if Counter(keep) - printed:
                continue
            for row in group:
                row.pop('syls', None)
            for si, i, c in keep:
                group[si].setdefault('syls', []).append({'i': i, 'c': c})
            break


def _label_existing(rows, parts):
    """已逐联印完，但提取器把多联合为同一页号：只补行首标号，不重铺音符。"""
    if len(rows) < len(parts):
        return False
    lines = [_text(_anchors([row])) for row in rows]
    starts = []
    at = 0
    for number, (verse, chorus) in enumerate(parts, 1):
        for part, fu in ((verse, False), (chorus, True)):
            if not part:
                continue
            # 有的曲子两联合唱一次副歌，索引却为每联补全副歌。以实际谱行的起句为准。
            if fu and number < len(parts) and at < len(rows) and lines[at] and (
                    parts[number][0].startswith(lines[at]) and not part.startswith(lines[at])):
                continue
            start = at
            text = ''
            while at < len(rows) and len(text) < len(part) - 2:
                text += lines[at]
                at += 1
            if not _matches(text, part):
                return False
            starts.append((start, at, number, fu))
    if at != len(rows):
        return False
    has_chorus = any(f for _, _, _, f in starts)
    for start, end, number, fu in starts:
        for row in rows[start:end]:
            row['verse'] = number
            if has_chorus:
                row.pop('chorus', None)
        if fu:
            rows[start]['chorus'] = True
    return True


def _label_by_openings(rows, source):
    """整曲已顺序排好，但印刷版有反复句、尾声或变词副歌，按各联唯一的起句补联号。"""
    if len(source) < 2 or len(rows) < len(source):
        return
    lines = [_text(_anchors([row])).translate(_VARIANTS) for row in rows]
    starts = []
    for v, _ in source:
        v = v.translate(_VARIANTS)
        hits = [i for i, line in enumerate(lines) if len(line) >= 8 and _matches(line[:16], v[:min(len(line), 16)])]
        if len(hits) != 1 or (starts and hits[0] <= starts[-1]):
            return
        starts.append(hits[0])
    if starts[0] != 0:
        return
    for i, (v, _) in enumerate(source):
        end = starts[i + 1] if i + 1 < len(starts) else len(rows)
        part = ''.join(lines[starts[i]:end])
        if difflib.SequenceMatcher(None, v.translate(_VARIANTS), part[:len(v)], autojunk=False).ratio() < .9:
            return
    for number, (start, end) in enumerate(zip(starts, starts[1:] + [len(rows)]), 1):
        for row in rows[start:end]:
            row['verse'] = number


def _stacked(anchors, parts):
    """同一音下叠印两行主歌。提取顺序可能逐音颠倒，须按两联的对应字校验。"""
    first, second = (v.translate(_VARIANTS) for v, _ in parts[:2])
    n = len(first)
    if not n or len(second) != n or len(anchors) < n * 2:
        return None
    a, b = [], []
    for i, (x, y) in enumerate(zip(anchors[:2*n:2], anchors[1:2*n:2])):
        if x[:2] != y[:2]:
            return None
        u, v = x[2].translate(_VARIANTS), y[2].translate(_VARIANTS)
        if (u == second[i]) + (v == first[i]) > (u == first[i]) + (v == second[i]):
            x, y = y, x
        a.append(x)
        b.append(y)
    if not (_matches(_text(a), first) and _matches(_text(b), second)):
        return None
    tail = anchors[2*n:]
    if any(c != parts[0][1] for _, c in parts):
        return None
    if (tail or parts[0][1]) and not _matches(_text(tail), parts[0][1]):
        return None
    return a + tail, [(_text(a), _text(tail)), (_text(b), _text(tail))] + [
        (verse, _text(tail) or chorus) for verse, chorus in parts[2:]]


def _expand(song, plan):
    """按联复制整行（含和弦、弧线、低声部），返回每行对应的原行号。整首校验通过才替换。"""
    rows, origins = [], []
    for number, (indices, anchors, verse, chorus) in enumerate(plan, 1):
        if (not verse or len(anchors) != len(verse + chorus) or
                any(i < 0 or i >= len(song['systems']) for i in indices)):
            return None
        group = [copy.deepcopy(song['systems'][i]) for i in indices]
        for row in group:
            row['verse'] = number
            row.pop('syls', None)
            if chorus:
                row.pop('chorus', None)
        for pos, ((si, i, _), c) in enumerate(zip(anchors, verse + chorus)):
            if not 0 <= si < len(group) or not 0 <= i < len(group[si]['notes']):
                return None
            if pos == len(verse):
                group[si]['chorus'] = True
            group[si].setdefault('syls', []).append({'c': c, 'i': i})
        origins.extend(indices)
        rows.extend(group)
    song['systems'] = rows
    _save_cards(song, [(v, c) for _, _, v, c in plan])
    return origins


def _chorus_first(song, groups, source):
    """先唱副歌再唱各联。印刷提示「接副歌下同」不是歌词，也不能锁定整遍主歌。"""
    if not source or len(groups) != len(source) or not source[0][1]:
        return False
    chorus = source[0][1]
    updates = []
    for group, (verse, fu) in zip(groups, source):
        if not group[0].get('chorus') or fu != chorus or len(verse) != len(source[0][0]):
            return False
        pos = _anchors(group)
        head = _text(pos[:len(chorus)])
        body = pos[len(chorus):len(chorus) + len(verse)]
        if not _matches(head, chorus) or not _matches(_text(body), source[0][0]):
            return False
        if _text(pos[len(head) + len(body):]) not in ('接歌下', '下同', '接歌下同'):
            return False
        updates.append((group, pos[:len(head)] + body, head, verse))
    for group, anchors, head, verse in updates:
        for row in group:
            row.pop('chorus', None)
            row.pop('syls', None)
        group[0]['chorus'] = True
        for (si, i, _), c in zip(anchors, head + verse):
            group[si].setdefault('syls', []).append({'i': i, 'c': c})
    _save_cards(song, [(v, h) for _, _, h, v in updates])
    return True


def _overprinted(groups, source):
    """同一联相邻谱行被重复提取：保留每个音下能与该联逐字吻合的那一层。"""
    if len(groups) != len(source) or not source:
        return None
    start, plan = 0, []
    for group, (verse, chorus) in zip(groups, source):
        all_pos = _anchors(group)
        pos = [next(g) for _, g in itertools.groupby(all_pos, lambda a: a[:2])]
        if len(pos) == 73 and len(group) == 5 and len(verse) in (60, 74):
            # 大本 081 实谱末句唱两次，最后一个音有两个字；以实谱的「荣耀」为准。
            end = _text(_anchors(group[-1:]))
            if len(end) != 14 or not verse[46:].startswith(end[:7]):
                return None
            verse = verse[:46].replace('锁链', '锁炼') + end * 2
            pos.append(all_pos[-1])
        if (len(pos) != len(verse + chorus) or len(all_pos) <= len(pos) or
                any((si, i, c) not in all_pos for (si, i, _), c in zip(pos, verse + chorus))):
            return None
        plan.append((range(start, start + len(group)), pos, verse, chorus))
        start += len(group)
    return plan


def _repeat_missing(song, groups, source):
    """前几联已完整、缺末联：只有逐联同谱且节词按顺序命中才补，保留各遍自己的和弦。"""
    size = len(groups[0])
    plan = []
    for i, (verse, chorus) in enumerate(source):
        which = min(i, len(groups) - 1)
        group = groups[which]
        if len(group) != size or any(a['notes'] != b['notes'] for a, b in zip(group, groups[0])):
            return None
        slots = _anchors(group)
        line = _text(slots)
        if i < len(groups):
            if not _matches(line, verse + chorus):
                return None
            verse, chorus = line[:len(verse)], line[len(verse):]
        elif chorus and chorus == source[which][1]:
            chorus = plan[which][3]
        plan.append((range(which * size, (which + 1) * size), slots, verse, chorus))
    return _expand(song, plan)


def split_at_rests(song, parts):
    """青年 257（含复用）：一、二和三、四联交界分别在行中，第二联末句被调号覆盖。"""
    rows = song['systems']
    if len(rows) != 18 or len(parts) != 4 or _text(_anchors(rows[7:8])) != '大调':
        return False
    words = [_plain(v['text']) for v in parts]
    # 末句有两条二音连线，按连线起音落字，不在休止符或连线的第二个音挂字。
    if ([(s['f'], s['t']) for s in rows[7].get('slurs', [])] != [(0, 1), (5, 6)] or
            [i for i, n in enumerate(rows[7]['notes']) if n.get('n')] != list(range(12)) or
            len(words[1]) != 53 or not words[1].endswith('上成为神但无分于神格')):
        return False
    result = []
    for i, row in enumerate(rows):
        if i in (3, 12):
            cut = 10 if i == 3 else 12
            if [n.get('n') for n in row['notes'][cut - 3:cut]] != [0, 0, 0] or row.get('slurs'):
                return False
            result.extend(_slice([row], 0, cut) + _slice([row], cut, len(row['notes'])))
        else:
            result.append(row.copy())
    result[8]['syls'] = [{'i': i, 'c': c} for i, c in zip((0, 2, 3, 4, 5, 7, 8, 9, 10, 11), words[1][-10:])]
    if not _label_existing(result, [(v, '') for v in words]):
        return False
    song['systems'] = result
    return True


def _separate_lines(key, rows, source):
    """部分蓝版的提取框同时读了下一行。按本行音位与下一行已印的文字做交叉校验。"""
    plan = []
    if key == 'q/241' and len(rows) == 20 and len(source) == 3:
        # 前奏行误读到下一行的整句，第二联末还夹进「间奏」字样。保留前奏和间奏旋律。
        for (v, _), start, end in zip(source, (0, 6, 14), (6, 14, 20)):
            pos = _anchors(rows[start:end])
            head = [p for p in pos if p[0] == 1]
            if len(head) != 21 or _text(head) != _text([p for p in pos if p[0] == 2]):
                return None
            kept = [p for p in pos if p[0] != 1 and p not in ((5, 0, '间'), (6, 0, '奏'))]
            if not _matches(_text(kept), v):
                return None
            plan.append((range(start, end), kept, _text(kept), ''))
    elif key in ('c/120', 'q/253') and len(source) == 4:
        # 标语诗歌分联已经各自起行，印刷联号与第一个字落在同一音位、末句有反复。
        ends = (2, 5, 8, 10) if key == 'c/120' else (3, 6, 9, 13)
        if len(rows) != ends[-1]:
            return None
        for (v, _), n, start, end in zip(source, '一二三四', (0,) + ends, ends):
            pos = _anchors(rows[start:end])
            if key == 'c/120':
                if len(pos) < 2 or pos[0][2] != n or pos[0][:2] != pos[1][:2]:
                    return None
                pos = pos[1:]
            text = _text(pos)
            check = text.replace('满溢溢祝福是生命的满溢', '满溢').replace('新耶路撒冷新耶路撒冷', '新耶路撒冷')
            if key == 'q/253' and start == 0:
                check = check.removesuffix('圣别洁净喜乐的生活')
            if not _matches(check, v):
                return None
            plan.append((range(start, end), pos, text, ''))
    elif key == 'q/258' and len(rows) == 24 and len(source) == 4:
        # 开头两句被同时抄到第一行，第二句本身已在下一行。末联用另一段副歌。
        for j, (v, c) in enumerate(source):
            indices = range(6 * j, 6 * j + 6)
            pos = _anchors(rows[indices.start:indices.stop])
            first = [next(g) for _, g in itertools.groupby(pos[:36], lambda a: a[:2])]
            if (len(first) != 18 or len(v) != 54 or _text(pos[36:72]) != v[18:] or
                    not all((si, i, ch) in pos for (si, i, _), ch in zip(first, v[:18])) or
                    not _matches(_text(pos[72:]), c or source[0][1])):
                return None
            plan.append((indices, first + pos[36:], v, _text(pos[72:])))
    elif key == 'q/267' and len(rows) == 32 and len(source) == 5:
        # 每联前四句长 16/17/16/17，末两联还有单独一拍休止。经节出处不入词。
        for (v, c), start, end in zip(source, (0, 6, 12, 18, 25), (6, 12, 18, 25, 32)):
            indices = range(start, end)
            pos = _anchors(rows[start:end])
            if not re.fullmatch(r'[弗来约腓民]\d+', v[66:]):
                return None
            keep = []
            for si, phrase in ((0, v[:16]), (2, v[33:49])):
                for i, ch in enumerate(phrase):
                    y = (si, i if i < 8 else i + 1, ch)
                    if y not in pos:
                        return None
                    keep.append(y)
            keep += [y for y in pos if y[0] == 1 or y[0] >= len(indices) - 3]
            keep.sort(key=lambda y: y[:2])
            if _text(keep) != v[:66] + c:
                return None
            plan.append((indices, keep, v[:66], c))
    elif key == 'q/268' and len(rows) == 31 and len(source) == 3:
        # 末联副歌带独立结尾，最后一行混有「注：歌中的……可以改为学业」。
        for j, (v, c) in enumerate(source):
            indices = range(j * 10, 31 if j == 2 else (j + 1) * 10)
            pos = _anchors([rows[i] for i in indices])
            first = [(0, i, ch) for i, ch in zip((*range(13), 14, 15, 16), v[:16])]
            if not all(y in pos for y in first):
                return None
            verse = first + [y for y in pos if 1 <= y[0] < 6]
            fu = [y for y in pos if 6 <= y[0] < 10 and y[2] not in '渐慢']
            if not _matches(_text(verse), v) or not _matches(_text(fu), (c or source[0][1])[:74]):
                return None
            if j == 2:
                last = [(10, i, ch) for i, ch in enumerate(_text(fu)[-24:])]
                if not all(y in pos for y in last):
                    return None
                fu.extend(last)
            plan.append((indices, verse + fu, _text(verse), _text(fu)))
    elif key == 'q/197' and len(rows) == 16 and len(source) == 3:
        # 第一、二联之后合唱一次副歌；末联再唱一次。
        for (v, c), start, end in zip(source, (0, 4, 10), (4, 10, 16)):
            pos = _anchors(rows[start:end])
            verse = [y for y in pos if y[0] < 4]
            if not _matches(_text(verse), v):
                return None
            fu = []
            if end - start == 6:
                fu = [(4, i, ch) for i, ch in enumerate(c[:14], 1)] + [y for y in pos if y[0] == 5]
                if not all(y in pos for y in fu) or _text(fu) != c:
                    return None
            plan.append((range(start, end), verse + fu, _text(verse), _text(fu)))
    elif key == 'q/255' and len(rows) == 8 and len(source) == 2:
        # 长短两个唱法交替排印，副歌只有末尾一遍。
        for j, (v, c) in enumerate(source):
            indices = [0, 2, 4] if not j else [1, 3, 5, 6, 7]
            pos = _anchors([rows[i] for i in indices])
            if j:
                v = v.removesuffix('到各地') + '到各处'
                verse = [(0, i, ch) for i, ch in zip((*range(7), *range(8, 13)), v[:12])]
                verse += [y for y in pos if 0 < y[0] < 3]
                fu = [y for y in pos if y[0] >= 3]
                if not _matches(_text(fu), c):
                    return None
            else:
                verse = [(si, i, ch) for si, text in enumerate((v[:23], v[23:45], v[45:]))
                         for i, ch in enumerate(text)]
                fu = []
            if not all(y in pos for y in verse) or _text(verse) != v:
                return None
            plan.append((indices, verse + fu, v, _text(fu)))
    return plan or None


def _printed_layout(key, rows, cards, source):
    """已核对的特殊版面：只记录行范围和落字差异，不另存一份歌谱/歌词。

    行号从 0 起算。原始数据改变时先退回普通匹配，不按曲号强制套版。
    """
    def slots(indices):
        return _anchors([rows[i] for i in indices])

    whole = range(len(rows))
    words = [v for v, _ in cards]
    verses = [v for v, _ in source]
    if key in ('c/120', 'q/197', 'q/241', 'q/253', 'q/255', 'q/267', 'q/268'):
        return _separate_lines(key, rows, source)

    if key == 'b/211' and len(rows) == 20 and len(source) == 5:
        # 页间错行把第 4 联的下半句接到了第 5 联；每联末的经节出处不是要唱的字。
        plan = []
        for j, (v, c) in enumerate(source):
            indices = range(4 * j, 4 * j + 4)
            pos = slots(indices)
            unique = [next(g) for _, g in itertools.groupby(pos, lambda y: y[:2])]
            if (len(v[:26]) != 26 or not re.fullmatch(r'(太四|约六|耶十五|弗六|弗五)\d+', v[26:]) or
                    not _matches(_text(unique[:13]), v[:13]) or _text(unique[26:]) != c or
                    not any(v[13:26].translate(_VARIANTS) in t.translate(_VARIANTS) for t in words)):
                return None
            plan.append((indices, unique, v[:26], c))
        return plan

    if key == 'x/061' and len(rows) == 13 and len(words) == 3:
        # 两遍主旋律之后才印两遍各自的下半段；按词页和演唱顺序交叉恢复。
        order = [[0, 1, 2, 6, 7], [3, 4, 5, 8, 9], [10, 11, 12]]
        actual = [_text(slots(indices)) for indices in order]
        if (all(_matches(t, w) for t, w in zip(actual, [words[0][1:], words[1],
                words[2][1:].removesuffix('新歌颂咏')])) and _matches(''.join(actual), ''.join(verses))):
            return [(indices, slots(indices), text, '') for indices, text in zip(order, actual)]

    if key == 'q/250' and len(rows) == 18 and len(source) == 4:
        plan = []
        for i, (start, end) in enumerate(((0, 4), (4, 8), (8, 14), (14, 18))):
            indices = range(start, end)
            pos = slots(indices)
            if i == 2:
                line = [(3, n, c) for n, c in zip((1, 2, 3, 4, 5, 6, 7, 9), '脱离肉体与神和好')]
                if not all(y in pos for y in line):
                    return None
                pos = [y for y in pos if y[0] < 3] + line + [y for y in pos if y[0] > 3]
            text = _text(pos)
            if not _matches(text, verses[i]) and not (i == 3 and _matches(text.replace('一个团体的人一个团体的人', '一个团体的人'), verses[i])):
                return None
            plan.append((indices, pos, text, ''))
        return plan

    if key == 'q/230' and len(rows) == 4 and len(verses) == 10:
        # 两套谱行分别叠印 1/2、6/7 联；按印出的四个分句对位，短句保留各自的拖音。
        lengths = ((11, 12, 12, 11), (11, 12, 11, 11), (11, 13, 11, 11), (12, 12, 11, 12),
                   (11, 12, 11, 12), (11, 12, 11, 11), (11, 13, 11, 11), (11, 12, 11, 11),
                   (11, 12, 11, 11), (12, 12, 12, 11))
        plan = []
        for j, (verse, sizes) in enumerate(zip(verses, lengths)):
            base = 0 if j < 5 else 2
            indices = range(base, base + 2)
            pos = []
            for (si, start, stop, hold), size in zip(((0, 0, 12, 9 if j == 0 else 1),
                    (0, 12, 25, 13), (1, 0, 12, 1), (1, 12, 24, 13)), sizes):
                pos.extend((si, i, '') for i in range(start, stop) if size == stop - start or i != hold)
            if j in (0, 1, 5, 6):
                printed = slots(indices)
                if any((si, i, c) not in printed for (si, i, _), c in zip(pos, verse)):
                    return None
            plan.append((indices, pos, verse, ''))
        return plan

    if key == 'q/216' and len(rows) == 5 and list(map(len, verses)) == [41, 40, 40]:
        # 前两行分别叠印两联，第三行起副歌含重复印刷的尾句。
        head, tail = slots(range(2)), slots(range(2, 5))
        first = [next(g) for _, g in itertools.groupby(head, lambda a: a[:2])]
        if len(first) == 41 and _text(first) == verses[0] and len(tail) == 99:
            second, third = first[:30] + first[31:], first[:9] + first[10:]
            if any((si, i, c) not in head for (si, i, _), c in zip(second, verses[1])):
                return None
            fu = slots(whole)[len(head):]
            # 以核对过的副歌首句为准，尾句两遍均采用实谱用字「盼」。
            pos = [(2, i, '') for i in range(19)] + fu[39:79:2] + fu[79:]
            chorus = source[0][1][:19] + _text(pos[19:])
            if _matches(chorus, source[0][1]) and all(any(x[2] == c and x[:2] == (2, i)
                    for x in fu) for i, c in enumerate(chorus[:19])):
                return [(whole, a + pos, v, chorus) for a, v in zip((first, second, third), verses)]

    if key in ('q/088', 'x/146') and len(rows) == 7 and list(map(len, verses)) == [52, 52]:
        # 最后一对字分别拖到相邻两音，不能当成同一音两个字。
        pos = slots(whole)
        if len(pos) == 168 and pos[102:104] == [(2, 18, '熟'), (2, 19, '慰')]:
            both = _stacked(pos[:103] + [(2, 18, '慰')] + pos[104:], source)
            if both:
                a, parts = both
                return [(whole, a, *parts[0]), (whole, a[:51] + [pos[103]] + a[52:], *parts[1])]

    if key == 'e/009' and len(verses) == 2:
        # 「滴答」有多处 OCR 误作「滴着」，须与另一联联合校验。
        pos = slots(whole)
        if len(pos) == 54 and _text(pos[::2]).replace('滴着', '滴答') == verses[0] and _text(pos[1::2]) == verses[1]:
            return [(whole, pos[i::2], v, '') for i, v in enumerate(verses)]

    if key == 'e/1021' and len(rows) == 7 and list(map(len, verses)) == [80, 80]:
        # 两联各自的问句夹在相同的两行起句中间，索引把起句连在了一起。
        pos = slots(whole)
        unique = [next(g) for _, g in itertools.groupby(pos, lambda a: a[:2])]
        order = [v[:35] + v[42:46] + v[35:42] + v[46:] for v in verses]
        # 印刷版第一联用「信息」，索引用「消息」。
        order[0] = order[0].replace('传这消息给人听', '传这信息给人听')
        if all((si, i, c) in pos for v in order for (si, i, _), c in zip(unique, v)):
            return [(whole, unique, v, '') for v in order]

    if key in ('b/107', 'b/710') and verses and all(len(v) == 55 for v in verses):
        # 轮唱时低声部迟四拍唱相同的句子。提取器把两个声部的字压在了主旋律上。
        size = 6 if key == 'b/107' else 8
        if len(rows) != size * len(verses):
            return None
        plan = []
        for j, v in enumerate(verses):
            indices = range(j * size, (j + 1) * size)
            group = [rows[i] for i in indices]
            if (v[:7] * 3 != v[:21] or not any(w.startswith(v[:25]) for w in words) or
                    [len(r['notes']) for r in group] != ([16, 22, 16, 22, 15, 16] if size == 6 else
                                                       [16, 22, 16, 22, 15, 18, 16, 17])):
                return None
            pos = [(0, i, '') for i in range(16) if i not in (7, 15)]
            pos += [(2, i, '') for i in range(12) if i != 7]
            pos += [(si, i, '') for si in (4, size - 2 if size == 8 else 5) for i in range(15)]
            plan.append((indices, pos, v, ''))
        return plan

    if key == 'b/316' and len(rows) == 8 and list(map(len, words)) == [56, 56]:
        # 每联主歌在同一对谱行上下排了两遍，再接副歌；不是一个音同时唱两个字。
        plan = []
        for base, (v, c) in zip((0, 4), cards):
            run = [base, base + 1]
            both = _stacked(slots(run), [(v[:28], ''), (v[28:], '')])
            if not both or not _matches(_text(slots([base + 2, base + 3])), c):
                return None
            pos = both[0] + [(si + 2, i, y) for si, i, y in both[0] + slots(range(base, base + 4))[56:]]
            plan.append((run + run + [base + 2, base + 3], pos, v, c))
        return plan

    if key == 'b/412' and len(rows) == 3 and list(map(len, words)) == [39, 42]:
        pos = slots(whole)
        if _text(pos) == words[0] and ''.join(words) == ''.join(verses) and words[1].endswith('不退后'):
            return [(whole, pos, words[0], ''), (whole, pos + [(2, i, '') for i in (12, 13, 14)], words[1], '')]

    if key in ('b/421', 'b/814') and len(words) == 2 and len(verses) == 1:
        stop = 3 if key == 'b/421' else 4
        if (stop < len(rows) and _text(slots(whole)) == words[0] and
                _matches(''.join(words)[:len(verses[0])], verses[0]) and
                len(words[1]) == len(slots(range(stop)))):
            return [(whole, slots(whole), words[0], ''), (range(stop), slots(range(stop)), words[1], '')]

    if key == 'q/209' and len(rows) == 8 and list(map(len, words)) == [55, 54, 55, 55, 53]:
        # 前四联同谱，末联另谱；第二联第二句「与众弟兄侍立」少一字，保留句尾长音。
        first, last = slots(range(4)), slots(range(4, 8))
        if _text(first) == words[0] and _text(last) == words[4]:
            return [(range(4), first[:20] + first[21:] if i == 1 else first, v, '')
                    for i, v in enumerate(words[:4])] + [(range(4, 8), last, words[4], '')]

    if key == 'q/145' and len(rows) == 12 and list(map(len, verses)) == [41] * 5:
        # 两个不同的副歌只在第三、五联后唱。「紧接第…节」是演唱提示，不能入词。
        plan = []
        for base, start, end in ((0, 0, 3), (6, 3, 5)):
            head = slots(range(base, base + 2))[:41]
            full = head + [(si + 2, i, c) for si, i, c in slots(range(base + 2, base + 6))]
            if not _matches(_text(full), verses[start] + source[end - 1][1]):
                return None
            for i in range(start, end):
                fu = i == end - 1
                plan.append((range(base, base + (6 if fu else 2)), full if fu else head,
                             _text(head) if i == start else verses[i], _text(full[41:]) if fu else ''))
        return plan

    if key == 'xuanji/8_12' and len(source) == 4 and len(cards) == 4:
        # 合辑把前、末两种副歌连存为一条；第二、三联沿用第一次的副歌。
        first, last = source[0][1], source[-1][1]
        pos = slots(whole)
        if (verses == words and first and last and cards[0][1] == first + '副' + last
                and _text(pos) == words[0] + first):
            return [(whole, pos, v, last if i == 3 else first) for i, v in enumerate(verses)]

    if key == 'biye/056' and list(map(len, words)) == [96, 52, 52]:
        # 各联前 30 字为主歌，副歌起句各异，最后 44 字同唱。
        pos = slots(whole)
        if _text(pos) == words[0] and [v[:30] for v in words[1:]] == verses[1:]:
            return [(whole, pos, v[:30], v[30:52] + words[0][52:]) for v in words]

    if key == 'x/052' and len(rows) == 6 and list(map(len, verses)) == [47, 25, 47]:
        # A-B-A：第二段末音还印了第三段的起字，不是第二段的歌词。
        a, b = slots(range(4))[1:], slots(range(4, 6))[1:-2]
        if (_matches(_text(a), verses[0]) and _text(b) == verses[1]
                and len(words) == 2 and words[0].endswith('三' + verses[2][0]) and words[1] == verses[2][1:]):
            return [(range(4), a, _text(a), ''), (range(4, 6), b, _text(b), ''),
                    (range(4), a, verses[2], '')]

    if key == 'b/873' and len(rows) == 7 and list(map(len, verses)) == [56, 56, 56]:
        # 第四、五行是互斥的两个结尾，最后两行才是共用副歌。
        if (len(words) == 3 and _text(slots(whole)) == words[0] and
                words[1][1:] == verses[1] and words[2][1:] + _text(slots([4])) == verses[2]):
            plan = []
            for i, (v, c) in enumerate(source):
                indices = [0, 1, 2, 4 if i == 2 else 3, 5, 6]
                pos = slots(indices)[1:]
                if not _matches(_text(pos)[42:], (verses[0] if i == 1 else v)[42:] + c):
                    return None
                plan.append((indices, pos, v, c))
            return plan

    if key == 'b/833' and len(rows) == 6 and list(map(len, words)) == [88, 43]:
        pos = slots(whole)[1:]
        if _text(pos) == words[0][1:] and words[1].startswith('二'):
            return [(whole, pos, v[1:43], words[0][43:]) for v in words]

    if key == 'b/513' and len(rows) == 4 and list(map(len, words)) == [47, 48]:
        # 索引第二联漏「座」；保留白版 48 字，末句比第一联多占一个音。
        pos = slots(whole)
        if _text(pos) == words[0] and words[1].startswith('坐宝座') and pos[-1][:2] == (3, 10):
            return [(whole, pos, words[0], ''), (whole, pos + [(3, 11, '')], words[1], '')]

    if key == 'xuanji/11_05' and len(rows) == 5 and list(map(len, words)) == [84] * 4:
        # 第一联「藉」占两音，后续各联此处是两个字。
        pos = slots(whole)
        if len(pos) == 83 and pos[53] == (3, 3, '藉') and _matches(_text(pos), words[0]):
            full = pos[:54] + [(3, 4, '')] + pos[54:]
            return [(whole, pos, _text(pos), '')] + [(whole, full, v, '') for v in words[1:]]

    if key == 'xuanji/9_01' and len(rows) == 9 and list(map(len, words)) == [127, 128]:
        pos = slots(whole)
        if len(pos) == 129 and pos[91] == (6, 8, '着') and _matches(_text(pos), words[0]):
            return [(whole, pos, _text(pos), ''), (whole, pos[:91] + pos[92:], words[1], '')]

    # 小段反复的起止行已经在索引逐字核实；共用尾段只接在最后一联，不能重复全谱。
    repeated = {'b/752': (4, 6), 'x/018': (4, 6),
                'b/826': (0, 2), 'b/827': (0, 2), 'b/829': (0, 1)}
    if key in repeated and len(verses) == 1 and len(words) > 1:
        start, stop = repeated[key]
        if stop > len(rows):
            return None
        cut = len(slots(range(stop)))
        parts = [words[0][:cut]] + words[1:]
        parts[-1] += words[0][cut:]
        if _text(slots(whole)) == words[0] and _matches(''.join(parts), verses[0]):
            ranges = [range(start if i else 0, len(rows) if i == len(parts) - 1 else stop)
                      for i in range(len(parts))]
            return [(indices, slots(indices), v, '') for indices, v in zip(ranges, parts)]
    return None


def _doubled_verses(rows, source):
    """补充本 702 的三个跨页段落都从一、二重新编号。每联两遍主歌，上下叠印，再唱副歌。"""
    if len(rows) != 42 or len(source) != 6:
        return None
    plan = []
    for j, (v, c) in enumerate(source):
        base = 7 * j
        pos = _anchors(rows[base:base + 7])
        if len(v) != 90 or _text(pos[90:]) != c or not c:
            return None
        first, second = [], []
        for i, (a, b) in enumerate(zip(pos[:90:2], pos[1:90:2])):
            # 少数拖音落在相邻音，不能把下排的字强行挂回上排。
            if a[0] != b[0] or b[1] - a[1] not in (0, 1):
                return None
            if (a[2], b[2]) == (v[45 + i], v[i]):
                a, b = b, a
            first.append(a)
            second.append(b)
        verse = _text(first + second)
        if not _matches(verse, v):
            return None
        run = list(range(base, base + 3))
        slots = first + [(si + 3, i, ch) for si, i, ch in second + pos[90:]]
        plan.append((run + list(range(base, base + 7)), slots, verse, c))
    return plan


def complete_stanzas(key, song, indexed, index_choruses):
    """先核对已有整联与白版节词；仅当逐字位置可信时才用索引补漏。"""
    rows = song['systems']
    groups = [list(g) for _, g in itertools.groupby(rows, lambda s: s.get('verse'))]
    cards = _parts(song.get('verseTexts', []), song.get('choruses', []))
    source = _parts(indexed, index_choruses)
    if key == 'b/017' and len(groups) == len(cards) == 5 and len(groups[-1]) == 3:
        # 末联蓝版把两个一拍音各拆为两个半拍，白版同一拍需唱「地方」两字。
        row = groups[-1][0]
        pos = _anchors(groups[-1])
        if (len(pos) == 50 and pos[0] == (0, 0, '方') and pos[9] == (0, 9, '方') and
                '地' + _text(pos[:9]) + '地' + _text(pos[9:]) == cards[-1][0]):
            row['syls'] = [y for s in row['syls'] for y in
                           ([{'i': s['i'], 'c': '地'}, s] if s['i'] in (0, 9) else [s])]
    if key == 'b/317' and [len(g) for g in groups] == [2, 2, 4, 4] and len(source) == 4:
        # 开场先唱副歌，第一联末的「接上面副歌」指回开头；二、三联有各自的变词副歌。
        intro = _text(_anchors(groups[0]))
        first = _text(_anchors(groups[1]))
        if (intro == source[0][1] and source[1] == (first, '') and
                all(_text(_anchors(g)) == v + c for g, (v, c) in zip(groups[2:], source[2:]))):
            repeat = copy.deepcopy(groups[0])
            for row in repeat:
                row['verse'] = 1
            song['systems'] = rows[:4] + repeat + rows[4:]
            _save_cards(song, [(first, intro)] + source[2:])
            return [0, 1, 2, 3] + [0, 1] + list(range(4, len(rows)))
    if key == 'b/702' and [v['verse'] for v in indexed] == [1, 2] * 3:
        plan = _doubled_verses(rows, source)
        if plan:
            return _expand(song, plan)
    if (source and not source[0][0] and source[0][1] and
            [v['verse'] for v in indexed[1:]] == list(range(1, len(indexed)))):
        if _chorus_first(song, groups, source[1:]):
            return None
    if [v['verse'] for v in indexed] != list(range(1, len(indexed) + 1)):
        # 有些索引末尾重复列出第一联，不能把它再复制一次。
        source = []
    # 无联号不一定表示副歌，也可能整联都漏标。用真实联号数而非连续区段数判缺联。
    labels = {r.get('verse') for r in rows}
    if None in labels and 1 < len(labels) <= len(source):
        if key == 'q/258':
            plan = _separate_lines(key, rows, source)
            if plan:
                return _expand(song, plan)
        if not _label_existing(rows, source):
            _label_by_openings(rows, source)
        groups = [list(g) for _, g in itertools.groupby(rows, lambda s: s.get('verse'))]
        if key == 'q/224' and len(groups) == len(source) == 3:
            for group, (v, c), num in zip(groups, source, '一二三'):
                pos = _anchors(group)
                if (_text(pos) == num + v + c and len(pos) > 1 and pos[0][:2] == pos[1][:2] and
                        group[0].get('syls') and group[0]['syls'][0]['c'] == num):
                    group[0]['syls'].pop(0)
        if key == 'q/233' and len(rows) == 13 and rows[-2].get('syls') and (
                rows[-2]['syls'][0]['c'] == '慢' and
                _text(_anchors(rows[-2:-1])) == '慢' + _text(_anchors(rows[-1:]))):
            rows[-2]['syls'].pop(0)
        if key == 'q/269' and len(groups) == 5 and source[0][1] and all(len(g) == 4 and
                _text(_anchors(g[2:])).startswith(source[0][1][:10]) for g in groups):
            for g in groups:
                g[1].pop('chorus', None)
                g[2]['chorus'] = True
    _strip_overlaps(groups, source)
    _restore_verse_ends(groups, source)
    _sync_cards(song, groups, source, cards)
    if key in ('d/081', 'd/101'):
        plan = _overprinted(groups, source)
        if plan:
            return _expand(song, plan)
    if not rows or (len(groups) >= max(len(cards), len(indexed)) and key != 'b/316'):
        return None
    anchors = _anchors(rows)
    if key == 'xuanji/8_06' and _text(anchors) == '炷倚炸' and cards:
        for row in rows:
            row.pop('syls', None)
        return None
    if not anchors:
        return None
    if key == 'b/444' and len(cards) == 3 and cards[2][0] == '弟兄' and '姊妹' in cards[0][0]:
        # 两个声部合唱，不把「弟兄」另编一联；没有独立字位的声部保留全文可读。
        head, top = cards[0][0].split('姊妹', 1)
        if _text(anchors) == head + '妹' + top:
            rows[anchors[len(head)][0]]['syls'].pop(0)
            _save_cards(song, [(head + '（姊妹）' + top + '（弟兄）' + cards[1][0], '')])
            return None
    if key == 'b/204' and len(cards) == 3 and cards[1][0].startswith('可换唱') and cards[2][0].startswith('或'):
        _save_cards(song, [(cards[0][0] + '（' + cards[1][0] + '，' + cards[2][0] + '）', '')])
        return None
    plan = _printed_layout(key, rows, cards, source)
    if plan:
        return _expand(song, plan)
    if len(groups) < len(source) and _label_existing(rows, source):
        return None

    # 印了两联叠词、第三联另起一遍（如青年 221），只拆首遍，其余保留。
    if len(source) > len(groups):
        head = _anchors(groups[0])
        if _text(head[:2]) == '一二' and head[0][:2] == head[1][:2]:
            head = head[2:]
        stacked = _stacked(head, source)
        if stacked and (len(groups) == 1 or len(groups) + 1 == len(source)):
            slots, parts = stacked
            count = len(parts) if len(groups) == 1 else 2
            plan = [(range(len(groups[0])), slots, v, c) for v, c in parts[:count]]
            offset = len(groups[0])
            for group, (v, c) in zip(groups[1:], parts[2:]):
                actual = _anchors(group)
                if not _matches(_text(actual), v + c):
                    return None
                plan.append((range(offset, offset + len(group)), actual,
                             _text(actual)[:len(v)], _text(actual)[len(v):]))
                offset += len(group)
            return _expand(song, plan)

    if len(groups) != 1:
        if len(source) > len(groups) and not cards:
            return _repeat_missing(song, groups, source)
        return None
    printed = _text(anchors)
    for verses, choruses in ((song.get('verseTexts', []), song.get('choruses', [])), (indexed, index_choruses)):
        if len(verses) < 2 or [v.get('verse') for v in verses] != list(range(1, len(verses) + 1)):
            continue
        parts = _parts(verses, choruses)
        slots = anchors
        # 同一音下的「一」「二」是联号，不能视作歌词或删掉正文中的「一」。
        nums = '一二三四五六七八九十'
        if (len(parts) <= len(nums) and len(slots) > 1 and slots[0][:2] == slots[1][:2]
                and printed.startswith('一') and all(v.startswith(nums[i]) for i, (v, _) in enumerate(parts))):
            slots = slots[1:]
            parts = [(v[1:], c) for v, c in parts]
        line = _text(slots)
        if not all(v and len(v + c) == len(slots) for v, c in parts):
            continue
        # 谱面不一定印的是第一联（如唱诗人 017 只印第二联）。
        match = next((i for i, (v, c) in enumerate(parts) if _matches(line, v + c)), None)
        if match is None:
            continue
        cut = len(parts[match][0])
        parts[match] = line[:cut], line[cut:]
        return _expand(song, [(range(len(rows)), slots, v, c) for v, c in parts])
    _label_by_openings(rows, source)
    return None
