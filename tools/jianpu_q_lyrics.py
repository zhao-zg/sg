"""青年白版逐字校谱。只消费校对表，打包不读 PDF 或调用 OCR。

表中每个字符串是一联，空格分谱行，点占一个没有新字的音符，_ 表示
整行无词（前奏或另一个声部）。副歌只存一遍；跨行反复和混合行按原页
保留在主歌末行。扫描页对照 split/q 的音符中心和连线人工校正；文本页
按 xs_split/q（不存在时 split/q）汉字中心而非左边缘与音符中心对照。
"""
import hashlib
import json
from copy import deepcopy
from functools import lru_cache
from pathlib import Path

from jianpu_stanzas import _save_cards, passage

_TABLE = Path(__file__).resolve().parents[1] / 'resource/jianpu-json/_q_lyric_positions.json'


@lru_cache(maxsize=1)
def _positions():
    return json.loads(_TABLE.read_text(encoding='utf-8'))


def _signature(song, lyrics):
    # 不含会在打包前后变化的和弦及来源；任一音、旧挂词、节序或索引歌词
    # 变化则需重新核对。换行方式不影响字位。
    rows = [[s.get(k) for k in ('notes', 'verse', 'chorus', 'syls')]
            for s in song.get('systems', [])]
    data = [rows, ''.join((lyrics or '').split())]
    raw = json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(',', ':'))
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()[:24]


def _restore_119(row, j):
    """原页 F 大调 4/4。扫描未识别大部分附点、延长线和跨小节的一字两音。"""
    line = j % 6
    notes = row['notes']
    for i in ((17, 22), (16,), (5, 11, 16, 18, 20), (4, 10, 15), (13,), ())[line]:
        notes[i].update(d=1.5, dot=1)
    for i in ((11,), (10, 18), (), (), (), ())[line]:
        notes[i].update(d=2.0, hold=1)
    if line < 5:
        arcs = ((8, 10), (7, 9), (3,), (2, 16, 18), (17,))[line]
        row['slurs'] = [{'f': i, 't': i + 1, 'dir': 'up'} for i in arcs]
        return row
    # 「愧」后面的 05 是再起，已经放在下联首行。「摇」及其尾声只应在第二联出现。
    for i in (0, 3, 6):
        notes[i].update(d=3.0, hold=2)
    notes[13].pop('o', None)
    notes[13]['mk'] = ['ferm']
    for i in (17, 18):
        notes[i]['acc'] = 'b'
    notes[19].update(d=4.0, hold=3)
    if j == 5:
        return passage(row, (0, 1), ending=(0, 1), close='bar')
    return passage(row, (3, 20), ending=(0, 2), close='end')


def _restore_127(row, line):
    """扫描件把部分 6 读作 0、延长号读作高音点，三声部同一行的词只对主旋律。"""
    notes = row['notes']
    for i in {2: (3, 13), 3: (14,), 4: (9, 14, 18), 5: (14, 18), 7: (18,), 8: (7,)}.get(line, ()):
        if notes[i]['n'] == 0:
            notes[i]['n'] = 6
            notes[i].pop('r', None)
    if line in (0, 1):
        row['slurs'] = [{'f': 6, 't': 7, 'dir': 'up'}]
    if line in (1, 3):
        notes[-1].pop('o', None)
        notes[-1]['mk'] = ['ferm']
    if line in (1, 2, 3, 7, 8):
        notes[-1].update(d=3.0, hold=2)
    shared = line in (4, 5, 6)
    if shared:
        row['slurs'] = [{'f': 16, 't': 17, 'dir': 'up'}]
    if shared or line == 8:
        for start in ((3, 9, 13) if shared else (3, 9, 15, 19)):
            for n in notes[start:start + 3]:
                n.update(trip=1, d=0.667)
    for i in {0: (15,), 1: (15,), 2: (2, 4, 8, 12, 16), 3: (4, 8)}.get(line, (19,) if shared else ()):
        notes[i].update(dot=1, d=1.5)


def apply(key, song, lyrics):
    """命中旧谱才整体替换，返回新谱行对应的旧行号；不命中不改动。"""
    if not key.startswith('q/'):
        return None
    record = _positions().get(key)
    if not record or record['signature'] != _signature(song, lyrics):
        return None
    original = song['systems']
    order = list(range(len(original)))
    if key == 'q/151':  # 原页每行另有第二节，歌词索引仅收第一节
        order *= 2
    if key == 'q/149':  # 副一、二共用前两行，第二次「耶和」已在反复记号前
        order[8:8] = [4, 5]
    chorus = record.get('chorus', '').split()
    texts = [text for verse in record['verses'] for text in verse.split() + chorus]
    if len(texts) != len(order):
        return None
    result = []
    for j, (source, text) in enumerate(zip(order, texts)):
        row = deepcopy(original[source])
        if key == 'q/151':
            row['verse'] = 1 + j // 4
        if key == 'q/149' and j in (4, 8):
            row['chorus'] = True
        if key == 'q/141' and j % 5 in (2, 3):
            row.pop('chorus', None)
            if j % 5 == 2:  # 副歌从第三行中间「同在片刻」开始
                row['chorus'] = True
        notes = row['notes']
        if text == '_':
            text = '.' * len(notes)
        if len(text) != len(notes):
            return None
        if key == 'q/127':
            _restore_127(row, j % 9)
        row.pop('syls', None)
        for i, c in enumerate(text):
            if c == '.':
                continue
            if not '\u3400' <= c <= '\u9fff' or notes[i]['n'] == 0:
                return None
            row.setdefault('syls', []).append({'c': c, 'i': i})
        result.append(_restore_119(row, j) if key == 'q/119' else row)
    if result == original:
        return None
    song['systems'] = result
    if key == 'q/119':
        song['meta'] = dict(song.get('meta') or {}, key='F', mode='大调', time=[4, 4])
    if key == 'q/127':
        # 原页左上方标明 D 大调、右上方标明 4/4 拍。
        song['meta'] = dict(song.get('meta') or {}, key='D', mode='大调', time=[4, 4])
    if key in ('q/144', 'q/209'):
        # 这两首已逐页复核主歌；歌词卡仍是旧索引里的「俱」「地级」等错字。
        _save_cards(song, [(''.join(v.split()).replace('.', ''), '') for v in record['verses']])
    return order
