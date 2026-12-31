"""旧白版逐字校勘：字形中心提供音位，歌曲索引提供字，不从乱码猜歌词。

打包只读已核对的音位表。原谱可用时，在 sg/ 执行
python -X utf8 tools/jianpu_legacy_lyrics.py --check-pdf .temp/legacy-pdfs
重新从 PDF 字框、路径与数字模板复核音位（36 进制，从零计）。
"""
import copy
import hashlib
import json
from functools import lru_cache
from pathlib import Path

from jianpu_stanzas import _parts, _save_cards, passage


@lru_cache(maxsize=1)
def _positions():
    path = Path(__file__).resolve().parents[1] / 'resource/jianpu-json/_legacy_lyric_positions.json'
    return json.loads(path.read_text(encoding='utf-8'))


def signature(song, lyrics):
    # 同曲复用目标可能另有和弦、标题，旋律、原词与版本则必须一致。
    data = [[{k: v for k, v in row.items() if k != 'chords'} for row in song['systems']],
            song.get('verseTexts'), song.get('choruses'), lyrics]
    raw = json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(',', ':'))
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()[:20]


def _pdf_indices(key, i, notes, line):
    if key in ('xuanji/8_08', 'biye/036'):
        line = [g for g in line if g[2] is not None]  # 矢量圈号②③，非歌词
    if (key, i) in (('xuanji/11_10', 2), ('xuanji/8_06', 3)):
        line = [g for g in line if g[2] != 2649]  # 行中「副」
    if (key, i) == ('xuanji/8_06', 7):
        line = [g for g in line if g[2] not in (20506, 28856)]  # （尾声）
    if (key, i) == ('xuanji/12_10', 2):
        line = line[:10] + line[11:]  # 转曲的行中副标
    if (key, i) == ('xuanji/10_09', 1):
        notes = notes[:3] + [{'n': 2, 'cx': 182}] + notes[3:]
    indices = []
    for x, _, _ in line:
        delta, j = min((abs(n['cx'] - x), j) for j, n in enumerate(notes))
        if delta > 7 or not notes[j]['n'] or (indices and j <= indices[-1]):
            raise ValueError(f'{key} 第 {i + 1} 行 x={x:.1f}，音位需复核')
        indices.append(j)
    return ''.join('0123456789abcdefghijklmnopqrstuvwxyz'[j] for j in indices)


def read_pdf(key, path, converter, templates):
    systems = converter.extract_pdf(path, templates, with_positions=True)
    indices = []
    with converter.pymupdf.open(path) as doc:
        for page in doc:
            rows = [s for s in systems if s['page'] == page.number + 1]
            for row, lines in zip(rows, converter.lyric_baselines(page, rows), strict=True):
                i = len(indices)
                indices.append(_pdf_indices(key, i, row['notes'], lines[0]))
                if key == 'biye/066' and i >= 5:
                    # 两套副歌上下叠印，只有最后一行走不同的反复房。
                    lower = _pdf_indices(key, i, row['notes'], lines[1])
                    if lower != (indices[-1] if i < 7 else '01289abc'):
                        raise ValueError('毕业 066 下排副歌音位不符')
    return indices


def _restore_notes(key, rows):
    # 「归回故土」的 2（另见毕业 051）与「主啊，快」的 2 被旧模板漏识。
    if key in ('xuanji/10_09', 'xuanji/7_03'):
        if key == 'xuanji/10_09':
            row, at, hold = rows[1], 3, 2
        else:
            row, at, hold = rows[5], 1, 1
            row['notes'][0] = {'n': 5, 'd': 1.0}
        row['notes'].insert(at, {'n': 2, 'd': 1.0 + hold, 'hold': hold})
        for ch in row.get('chords', []):
            if ch['i'] >= at:
                ch['i'] += 1
        for j, bar in enumerate(row['bars']):
            if bar['at'] > at or (bar['at'] == at and j > 0):
                bar['at'] += 1
    if key == 'xuanji/9_05':
        # 文本层把升号拆成了另一个「1」。从右向左移除，保留后音与原和弦。
        for i, at in ((1, 13), (3, 9), (4, 11), (4, 7)):
            row = rows[i]
            del row['notes'][at]
            row['notes'][at]['acc'] = '#'
            for ch in row.get('chords', []):
                if ch['i'] > at:
                    ch['i'] -= 1
            for bar in row['bars']:
                if bar['at'] > at:
                    bar['at'] -= 1


_CONTINUOUS = ('xuanji/8_08', 'biye/036')


def _words(key, lyrics, parse):
    if key == 'biye/063':
        lyrics = lyrics.replace('(四)', '四')
    parts = _parts(*parse(lyrics))
    if key == 'biye/022':
        parts = [(text.removeprefix(label), '') for (text, _), label in
                 zip(parts, ('向家人父老', '向训练同伴', '向主'), strict=True)]
    elif key == 'xuanji/11_01':
        parts[2] = (parts[2][0].replace('安息一你自己', '安息你自己'), '')
    elif key == 'biye/066':
        parts[0] = (parts[0][0].replace('极美之地一应许', '极美之地应许'), parts[0][1])
    elif key == 'xuanji/11_09':
        parts[-1] = (parts[-1][0].replace('救恩已赐', '救恩既已赐'), '')
    elif key == 'xuanji/11_07':
        parts[1:] = [(v + v[-21:], '') for v, _ in parts[1:]]
    elif key == 'xuanji/8_12':
        parts = [(v, c or parts[0][1]) for v, c in parts]
    elif key == 'xuanji/9_05':
        # 末两行是尾声，不能跟着每一联的副歌重复。
        parts[:-1] = [(v, c[:-23]) for v, c in parts[:-1]]
    elif key == 'biye/076':
        # 「新妇，促你快临带进国度」在 1–3 房与第 4 房各印一次，每联只唱一遍。
        parts = [(v, c.removesuffix('新妇促你快临带进国度')) for v, c in parts]
    elif key == 'xuanji/8_08':
        full = parts[0][0].replace('带进基督身体的建造', '带进基督身体建造')
        parts = [(full[:60], ''), (full[60:118], ''), (full[118:], '')]
    return parts


def _passage(key, verse, last, size):
    """原页只印一次旋律；两套副歌、尾声和不同反复房按实际唱序取用。"""
    if key in _CONTINUOUS:
        return (range(4), range(3, 8), range(7, 12))[verse - 1]
    if key in ('xuanji/12_04', 'biye/061'):
        return [0, 1, 2, 3, 7, 8, 9] if last else range(7)
    if key in ('xuanji/8_06', 'xuanji/9_05') and not last:
        return range(size - 2)
    if key == 'biye/076':
        return [*range(9), 10 if last else 9]
    return range(size)


def _partial(key, i, verse, last, row, pos):
    start, end = 0, len(row['notes'])
    if key in _CONTINUOUS:
        # 第②③段在行中开始，两段衔接处不能整行重复。
        if (verse, i) == (1, 3):
            end = 11
        elif (verse, i) == (2, 3):
            start = 11
        elif (verse, i) == (2, 7):
            end = 10
        elif (verse, i) == (3, 7):
            start = 10
    elif key in ('xuanji/12_08', 'biye/060'):
        if last and i == 7:
            end = 14
        if i == 8:
            if last:
                start = 5
            else:
                end = 5
    elif key == 'biye/066' and i == 7:
        if last:
            # 前三音共用，其后两套结尾各五音，下面一套从第 9 音开始。
            return passage(row, (0, 3), (8, end)), pos
        end = 8
    if start or end < len(row['notes']):
        row = passage(row, (start, end))
        pos = [j - start for j in pos if start <= j < end]
    return row, pos


def apply(key, song, lyrics, parse):
    entry = _positions().get(key)
    if not entry or signature(song, lyrics) != entry['signature']:
        return None
    parts = _words(key, lyrics, parse)
    rows = copy.deepcopy(song['systems'])
    _restore_notes(key, rows)
    positions = [[int(c, 36) for c in line] for line in entry['anchors']]
    size = len(positions)
    if len(rows) not in (size, size * len(parts)):
        raise ValueError(f'{key} 原谱与字位表行数不一致')
    systems, origins = [], []
    for verse, (text, chorus) in enumerate(parts, 1):
        last = verse == len(parts)
        words, offset = text + chorus, 0
        for i in _passage(key, verse, last, size):
            # 三首旧转移曲已展开，逐联保留其各自的音符及和弦。
            source = i if len(rows) == size else (verse - 1) * size + i
            row, pos = _partial(key, i, verse, last, copy.deepcopy(rows[source]), positions[i])
            row.pop('chorus', None)
            row['verse'] = verse
            if key == 'xuanji/2_12':
                # 两份原件（含合辑 p238）行首各缺一个数字。保留字，不能猜音或挤到次音。
                row['leadLyric'] = words[offset]
                offset += 1
            double = key == 'xuanji/10_03' and verse == 2 and i == 0
            if key == 'xuanji/12_02' and verse == 3 and i == 1:
                pos = sorted(pos + [15])  # 「天然生命从此衰减」比首节多一字，用前句连音的后音
            if pos != sorted(set(pos)) or any(j >= len(row['notes']) or not row['notes'][j]['n'] for j in pos):
                raise ValueError(f'{key} 第 {verse} 联第 {i + 1} 行字位不符')
            end = offset + len(pos) + int(double)
            cells = list(words[offset:end])
            if double:
                # 二联多一字，「有祂」合为一格，后半句仍从「忧」对齐，不重复创建字位。
                cells[10:12] = [''.join(cells[10:12])]
            if chorus and offset <= len(text) < end:
                row['chorus'] = True
            row['syls'] = [{'c': c, 'i': j} for c, j in zip(cells, pos, strict=True)]
            offset = end
            systems.append(row)
            origins.append(source)
        if offset != len(words):
            raise ValueError(f'{key} 第 {verse} 联共 {len(words)} 字，原谱有 {offset} 个字位')
    if key == 'xuanji/2_12':
        song['meta'] = dict(song.get('meta') or {}, key='C', mode='大调')
    _save_cards(song, parts)
    song['systems'] = systems
    return origins


if __name__ == '__main__':
    import argparse
    import importlib
    parser = argparse.ArgumentParser(description='用旧版 PDF 核对歌词字位表，不改写打包数据')
    parser.add_argument('--check-pdf', type=Path, required=True)
    args = parser.parse_args()
    conv = importlib.import_module('convert-jianpu-legacy')
    tpl = conv.load_templates('xuanji')
    for name, item in _positions().items():
        letter, stem = name.split('/')
        book = {'xuanji': '唱诗人选辑', 'biye': '毕业诗歌'}[letter]
        actual = read_pdf(name, args.check_pdf / book / (stem + '.pdf'), conv, tpl)
        if actual != item['anchors']:
            raise ValueError(f'{name} 字位与原谱不符：{actual}')
    print(f'已从原页核对 {len(_positions())} 首旧式白版歌词音位')
