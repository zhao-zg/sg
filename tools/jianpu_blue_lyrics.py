"""大本、青年诗歌蓝版原谱的逐行校勘。打包时不读 PDF，也不需要字库。

位置表按 resource/<书>/<百位>/<曲号>.pdf 的谱行及歌词基线校读，取每字
中心对应蓝版 notes.x 的音序（从零起，36 进制一位一音）。只保存需改的
行：[原行号, 音序串, 可选的新词]；无新词时只改位置。空串代表误识的
前奏、拍号等无词行。反复的第二次另列于 repeat，接在该段原行之后。
重校时先核对原页和打包前行序，再更新 signature，不能只刷新摘要。
"""
import hashlib
import json
from copy import deepcopy
from functools import lru_cache
from pathlib import Path

from jianpu_stanzas import _save_cards, passage, spring_endings, witness_pickup


@lru_cache(maxsize=1)
def _positions():
    path = Path(__file__).resolve().parents[1] / 'resource/jianpu-json/_blue_lyric_positions.json'
    return json.loads(path.read_text(encoding='utf-8'))


def signature(song, lyrics):
    """音符、原词、联号和索引版本均须匹配；与另行挂载的和弦无关。"""
    rows = [[s['notes'], s.get('syls'), s.get('verse'), s.get('chorus'),
             s.get('bars'), s.get('marks'), s.get('slurs')]
            for s in song['systems']]
    payload = [rows, song.get('verseTexts'), song.get('choruses'), lyrics]
    data = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(',', ':'))
    return hashlib.sha256(data.encode('utf-8')).hexdigest()[:20]


def _place(system, indices, words=None):
    if words is None:
        words = ''.join(s['c'] for s in system.get('syls', []))
    positions = [int(c, 36) for c in indices]
    if (len(words) != len(positions) or positions != sorted(set(positions))
            or any(i >= len(system['notes']) or not system['notes'][i]['n'] for i in positions)):
        raise ValueError('蓝版校勘表音位错误：' + words)
    system['syls'] = [{'c': c, 'i': i} for c, i in zip(words, positions)]


# Q234 蓝版两页混排的仿宋、MinionPro 数字不在专用简谱字体中，被漏掉。
# 每行分别记：在原音序之前插入的高八度音级（0 是休止）、补后的小节线、
# 三连音标记中心。连着两个小节线落在同一旧下标，不能仅按偏移量搬移。
_Q234 = {
    3: ({11: '5'}, [2, 7, 12, 18, 19], []),
    4: ({7: '65'}, [5, 6, 10, 14, 18, 19], [8, 16]),
    5: ({0: '0', 9: '5566'}, [6, 7, 11, 14], []),
    6: ({0: '65', 1: '5'}, [3, 5, 8, 11, 15, 16], [1]),
    7: ({3: '5566', 4: '65', 5: '5'}, [4, 7, 11, 13, 17, 18], [9, 15]),
    8: ({10: '5566'}, [6, 7, 11, 14], []),
    9: ({0: '65', 1: '555'}, [3, 7, 10, 14, 18, 19], [1]),
}


def _restore_notes(original, insertions, octave, bars, triples):
    row = deepcopy(original)
    notes, moved = [], []
    for i, note in enumerate(row['notes']):
        for digit in insertions.get(i, ''):
            notes.append({'n': int(digit), **({'o': octave} if octave else {}), 'd': 1.0} if digit != '0'
                         else {'n': 0, 'r': 1, 'd': 1.0})
        moved.append(len(notes))
        notes.append(note)
    row['notes'] = notes
    for chord in row.get('chords', []):
        chord['i'] = moved[chord['i']]
    for mark, center in zip(row.get('marks', []), triples, strict=True):
        mark['i'] = center
    for bar, at in zip(row['bars'], bars, strict=True):
        bar['at'] = at
    for slur in row.get('slurs', []):
        slur['f'], slur['t'] = moved[slur['f']], moved[slur['t']]
    return row


def _eighth(note):
    note.update(d=0.5, u=1)


def _repair(key, i, original):
    if key == 'd/056' and i % 6 == 2:
        # 两处「43」皆一字两音，第一处在原文字层缺失。
        row = _restore_notes(original, {2: '43'}, 0, [5, 9, 14, 17], [])
        for j in (2, 3):
            _eighth(row['notes'][j])
        return row
    if key == 'd/081' and i % 5 == 4:
        row = deepcopy(original)
        row['notes'][-1:] = [{'n': 2, 'o': 1, 'u': 1, 'd': 0.5},
                             {'n': 1, 'o': 1, 'd': 2.0, 'hold': 1}]
        row['bars'][-1]['at'] = 15
        row['slurs'] = [{'f': 6, 't': 7, 'dir': 'up'}]
        return row
    if key == 'd/210' and i % 4 == 0:
        row = _restore_notes(original, {11: '2'}, -1, [2, 6, 10, 14], [])
        _eighth(row['notes'][11])
        return row
    if key == 'd/442' and i % 4 == 3:
        row = _restore_notes(original, {11: '5'}, 1, [3, 7, 11, 15, 16], [])
        row['notes'][10] = {'n': 1, 'o': 1, 'd': 1.0}
        row['notes'][11].update(d=3.0, hold=2)
        for chord in row.get('chords', []):
            if chord['i'] == 10:
                chord['i'] = 11
        return row
    if key == 'd/457' and i % 4 == 3:
        # 末行第二个阿利路亚跨小节：高音 5 附点八分、5 十六分、5 四分。
        row = _restore_notes(original, {13: '555'}, 1, [2, 8, 11, 15, 19, 23, 24], [])
        row['notes'][12] = {'n': 3, 'o': 1, 'd': 2.0, 'hold': 1}
        row['notes'][13].update(d=0.75, dot=1, u=1)
        row['notes'][14].update(d=0.25, u=2)
        for chord in row.get('chords', []):
            if chord == {'c': 'Eb', 'i': 16}:
                chord['i'] = 15
        return row
    if key == 'd/550' and i % 4 == 3:
        # 保持该曲按八分拍折算的 d 单位；附点在「来」，不在「前」。
        row = _restore_notes(original, {1: '5'}, 1, [6, 9, 15, 17], [])
        row['notes'][0] = {'n': 3, 'o': 1, 'd': 0.5}
        row['notes'][1].update(d=0.375, dot=1, u=1)
        return row
    if key in ('q/-1', 'q/225', 'd/667') and i % 4 == 0:
        # 三曲每页首行末均为低音 3 3 2 #1 2–。婚礼颂缺末三音，
        # 新路之声缺 2 #1，升号被误读在末音 2 上。
        row = deepcopy(original)
        row['notes'][19:] = [{'n': 3, 'o': -1, 'd': 0.5, 'u': 1}]
        row['notes'].extend([{'n': 2, 'o': -1, 'd': 0.5, 'u': 1},
                             {'n': 1, 'o': -1, 'd': 0.5, 'u': 1, 'acc': '#'},
                             {'n': 2, 'o': -1, 'd': 2.0, 'hold': 1}])
        row['bars'][-1]['at'] = len(row['notes'])
        for chord in row.get('chords', []):
            if key in ('q/225', 'd/667') and chord['i'] == 20:
                chord['i'] = 22
            elif key == 'q/-1' and (chord['i'], chord['c']) in ((17, 'B'), (19, 'E')):
                chord['i'] = 18 if chord['c'] == 'B' else 22
        return row
    if key == 'q/005' and i % 5 == 4:
        # 末两小节「日出、的泉水、界全新」高音 5–1–|1––。
        row = _restore_notes(original, {15: '5'}, 1, [6, 10, 15, 17, 18], [])
        row['notes'][14] = {'n': 2, 'o': 1, 'd': 1.0}
        row['notes'][15].update(d=2.0, hold=1)
        return row
    if key == 'q/007' and i in (0, 6):
        row = _restore_notes(original, {17: '2'}, -1, [2, 8, 11, 16, 19], [])
        _eighth(row['notes'][17])
        return row
    if key == 'q/007' and i in (1, 7):
        row = _restore_notes(original, {0: '2', 3: '2'}, -1, [3, 6, 11, 14, 20], [])
        for j in (0, 4):
            _eighth(row['notes'][j])
        return row
    if key == 'q/012' and i % 5 == 0:
        row = _restore_notes(original, {10: '2'}, -1, [2, 4, 7, 9, 12, 14], [])
        _eighth(row['notes'][10])
        return row
    if key == 'q/014' and i in (2, 6, 10, 14):
        # 高音 6–5 和 5 4 5；首两联的 4–3 连唱，后两联分唱。
        row = _restore_notes(original, {2: '65', 7: '5', 8: '5'}, 1,
                             [2, 4, 6, 7, 9, 12, 13, 14], [])
        row['notes'][1] = {'n': 6, 'd': 1.0}
        row['notes'][2].update(d=2.0, hold=1)
        return row
    if key == 'q/015' and i % 5 == 0:
        # 前奏高音 5 延长两拍，弧线实际属于下一行「彩、恩、河」。
        row = _restore_notes(original, {4: '5'}, 1, [4, 6, 8, 9], [])
        row['notes'][3] = {'n': 3, 'o': 1, 'd': 1.0}
        row['notes'][4].update(d=3.0, hold=2)
        row.pop('slurs', None)
        return row
    if key == 'q/015' and i % 5 == 1:
        return dict(original, slurs=[{'f': 4, 't': 5, 'dir': 'up'}])
    if key == 'q/015' and i % 5 == 4:
        return _restore_notes(original, {0: '5'}, 1, [4, 8, 12, 13], [])
    if key == 'q/040' and i in (0, 5):
        row = _restore_notes(original, {7: '2', 16: '2'}, -1, [5, 10, 15, 20], [])
        for j in (7, 17):
            _eighth(row['notes'][j])
        row['notes'][15].update(d=1.5, dot=1)
        return row
    if key == 'q/064' and i in (0, 6):
        # 「就、振」和「怀、国」两处低音 1；原两组相邻短弧误并成长弧。
        row = _restore_notes(original, {9: '1', 14: '1'}, -1, [4, 8, 10, 14, 16, 20], [6])
        row['slurs'] = [{'f': j, 't': j + 1, 'dir': 'up'} for j in (11, 13, 17, 19)]
        return row
    if key == 'q/064' and i in (1, 7):
        # 「遍、就」低音 2，第二联另有「结」的一字两音；跳房子按两本白谱校读。
        row = _restore_notes(original, {5: '2'}, -1, [1, 4, 7, 11, 13, 17], [])
        _eighth(row['notes'][5])
        return row
    if key == 'q/073' and i % 5 == 1:
        # 每页第二行「调为一」等，低音附点 5 后漏十六分低音 3。
        row = _restore_notes(original, {11: '3'}, -1, [8, 15], [])
        row['notes'][11].update(u=2, d=0.25)
        return row
    if key == 'q/131' and i == 5:
        # 第 1 页末「在下一」跨小节，三枚低音来自独立字形。
        row = _restore_notes(original, {4: '323'}, -1, [1, 6, 11, 15, 20, 21], [])
        for j in (4, 5, 6):
            _eighth(row['notes'][j])
        return row
    if key == 'q/131' and i == 6:
        # 第 2 页首「凡事」「借着」「告」；前一音误吞了缺音后的延音线。
        row = _restore_notes(original, {11: '32', 12: '23', 13: '3'}, -1,
                             [2, 7, 12, 17, 20], [])
        notes = row['notes']
        notes[7] = {'n': 5, 'o': -1, 'd': 2.0, 'hold': 1}
        notes[10].pop('hold')
        notes[12].update(d=2.0, hold=1)
        for j in (10, 11, 14, 15):
            _eighth(notes[j])
        return row
    if key == 'q/133' and i in (0, 2, 8, 10):
        # 两个弱起都是 0、低音 3、6、7；低音 3 的字头、点、下划线分开印。
        row = _restore_notes(original, {1: '3', 11: '3'}, -1, [4, 10, 15, 21], [])
        for j in (1, 5, 6, 12):
            _eighth(row['notes'][j])
        # 原提取把第二处两条短弧连成了一条。
        row['slurs'][-1:] = [{'f': j, 't': j + 1, 'dir': 'up'} for j in (16, 19)]
        return row
    if key == 'q/173' and i % 5 == 3:
        # 「将自己给」的高音 5– 和三连音首音 5 均漏，延音误挂到 4。
        row = _restore_notes(original, {12: '55'}, 1, [4, 8, 12, 16, 18], [6, 14])
        row['notes'][11].pop('hold')
        row['notes'][11]['d'] = 0.25
        row['notes'][12].update(d=2.0, hold=1)
        return row
    if key == 'q/192' and i % 10 == 3:
        # 「后路烧」小节第一枚附点升 1 漏失，附点误并进前一小节。
        row = _restore_notes(original, {4: '1'}, 0, [3, 4, 7], [])
        row['notes'][3].pop('dot')
        row['notes'][3]['d'] = 4.0
        row['notes'][4] = {'n': 1, 'd': 1.5, 'dot': 1, 'acc': '#'}
        for chord in row.get('chords', []):
            if chord['i'] == 5 and chord['c'] == 'D':
                chord['i'] = 4
        return row
    if key == 'q/229' and i % 6 == 5:
        # 「你的职事」为高音 3 6 3 5·；5 前小字 56 为倚音，不另挂词。
        row = _restore_notes(original, {3: '6', 4: '5'}, 1, [8, 20, 26], [])
        notes = row['notes']
        notes[3].update(u=2, d=0.25)
        notes[4].pop('dot')
        notes[4]['d'] = 0.25
        notes[5].update(d=1.5, dot=1)
        row['slurs'].insert(0, {'f': 13, 't': 14, 'dir': 'up'})
        return row
    if key == 'q/234' and i in _Q234:
        insertions, bars, triples = _Q234[i]
        row = _restore_notes(original, insertions, 1, bars, triples)
        notes = row['notes']
        if i == 3:
            _eighth(notes[11])
        if i == 4:
            for j in (10, 11, 12):
                notes[j]['o'] = 1
            _eighth(notes[11])
        # 漏掉数字使紧随其后的延音线误并到前一音，现按原页归回。
        for j in {5: [9], 6: [2], 7: [2, 10], 8: [9], 9: [2]}.get(i, []):
            notes[j] = {'n': notes[j]['n'], 'o': 1, 'd': 1.0}
        for j in {5: [12], 6: [3], 7: [5, 11], 8: [12]}.get(i, []):
            notes[j].update(d=2.0, hold=1)
        if i == 9:
            notes[3].update(d=1.5, dot=1)
            _eighth(notes[4])
        return row
    return original.copy()


def _ending(key, i, row, second):
    """反复房横线不是连弧；相同谱行的各遍只显示本遍要唱的音符。"""
    if key == 'd/735' and i % 5 == 4:
        row = passage(row, (5, 10) if second else (0, 5), ending=(0, 2 if second else 1))
        row['notes'][4]['d'] = 0.75
        row['slurs'] = [{'f': 3, 't': 4, 'dir': 'up'}]
    elif key == 'd/735' and i % 5 == 3:
        row = passage(row, (0, len(row['notes'])))
    elif key == 'q/215':
        if i % 10 == 6:
            row = witness_pickup(row, second)
        elif i % 10 == 8:
            row.pop('slurs', None)
            row = passage(row, (0, 7)) if second else passage(row, (0, 14), ending=(7, 1))
        elif i % 10 == 9:
            row['slurs'] = [{'f': 0, 't': 1, 'dir': 'up'}]
            row = passage(row, (5, 13), ending=(0, 2)) if second else passage(row, (0, 5))
    elif key == 'q/058' and i == 4:
        row = passage(row, (0, 13), ending=(8, 1), close='bar')
    elif key == 'q/058' and i == 9:
        row = passage(row, (0, 8), (13, 18), ending=(8, 2), close='end')
        row['slurs'] = [{'f': j, 't': j + 1, 'dir': 'up'} for j in (0, 10)]
    return row


def apply(key, song, lyrics):
    """校勘歌词及有原页佐证的缺音，返回供和弦来源同步使用的新行→原行映射。"""
    entry = _positions().get(key)
    if entry is None or signature(song, lyrics) != entry['signature']:
        return None
    source = song['systems']
    edits = {i: args for i, *args in entry['rows']}
    # 先按整页音序挂词，再按各房实际唱序裁切。
    repeats = {group[-1][0]: group for group in entry.get('repeat', [])}
    # Q056 每页的 4/4 拍号被读成两个音，白谱首行已有完整 D A D D A。
    # Q122、Q267 则是独立字体的行末休止被拆为一行，应分别归前、后行。
    rests = {int(i): j for i, j in entry.get('restFrom', {}).items()}
    skip = set(entry.get('meterRows', [])) | set(rests.values())
    systems, mapping = [], []
    for i, original in enumerate(source):
        if i in skip:
            continue
        row = _repair(key, i, original)
        if i in rests:
            row = deepcopy(row)
            row['notes'].extend(deepcopy(source[rests[i]]['notes']))
            if row['bars'][-1]['at'] == len(original['notes']):
                row['bars'][-1]['at'] = len(row['notes'])
        if i in edits:
            _place(row, *edits[i])
        if str(i) in entry.get('response', {}):
            # 248 末行四组口号在休止拍上齐念，不是同音的四联歌词。
            # 念完才唱「神人同欢乐」；短上声部和下一行共词，不让口号把两行隔开。
            systems[-1]['response'] = entry['response'][str(i)]
            row.update(voiceAt=5, voiceAbove=True)
            row['slurs'] = row['slurs'][:1]
        if i in entry.get('unmark', []):
            row.pop('chorus', None)
        if i in entry.get('chorus', []):
            row['chorus'] = True
        systems.append(_ending(key, i, row, False))
        mapping.append(i)
        for j, *args in repeats.get(i, []):
            second = deepcopy(source[j])
            second.pop('chorus', None)
            _place(second, *args)
            systems.append(_ending(key, j, second, True))
            mapping.append(j)
    if key == 'q/088':
        spring_endings(systems)
    song['systems'] = systems
    if 'verseTexts' in entry:
        song['verseTexts'] = deepcopy(entry['verseTexts'])
    if key == 'q/248':
        song['verseTexts'] = []
        parts = []
        for start in (0, 7):
            lines = [''.join(y['c'] for y in r.get('syls', [])) + r.get('response', '')
                     for r in systems[start:start + 7]]
            parts.append((''.join(lines[:3]), ''.join(lines[3:])))
        _save_cards(song, parts)
    return mapping
