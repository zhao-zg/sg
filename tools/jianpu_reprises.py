"""按两版原页的反复起点、选房及 D.C./D.S. 展开唱序。各册先校音校字，再做此步。"""
from jianpu_stanzas import passage, score_signature


# 同曲不同本的调号、和弦和断行可能不同。仅在音符、校勘后的原词与结构全匹配时使用行号。
_SOURCE = {
    'b/341': '6ed7d8f89b7e6d8b', 'q/093': 'b827ae2bbd8ad2c1',
    'c/010': '7e58f571429c0c09', 'xuanji/3_03': '7e58f571429c0c09',
    'b/810': 'e1676db768aa9db5', 'b/833': '3dd27aad3681935a',
    'c/042': '17132a5d71394cb6', 'q/064': 'd6132e214b0ef6f7',
    'c/120': 'fec980a87f51bfeb', 'q/239': '56c73ff78df5683c',
    'd/068': 'd60a287cbec312c5', 'e/1211': '95daa8f4cd7ca9dc',
}


def _triplet(row, start):
    # 三枚四分音符共占两拍；保留印刷字号和减时线，不重复绘制连音弧。
    for note in row['notes'][start:start + 3]:
        note.update(trip=1, d=0.667)


def _words(rows):
    return ''.join(s['c'] for row in rows for s in row.get('syls', []))


def apply(key, song):
    source = song.get('systems', [])
    if key not in _SOURCE or score_signature(source) != _SOURCE[key]:
        return None
    rows, origins = [], []

    def add(i, *spans, **opts):
        row = source[i]
        part = passage(row, *(spans or [(0, len(row['notes']))]), **opts)
        rows.append(part)
        origins.append(i)
        return part

    if key in ('b/341', 'c/010', 'q/093', 'xuanji/3_03'):
        # 《愿一生爱你》第一房的末三音已唱出第二遍「愿一生」，反复从「爱」起。
        for i in range(7):
            add(i)
        if key == 'q/093':
            # 蓝版误印「我只罪」，青年白版第二行、同曲另外三本及歌词索引均作「我知罪」。
            rows[1]['syls'][6]['c'] = '知'
        for second in (False, True):
            body = add(7)
            body.pop('slurs', None)
            for start in (2, 8):
                _triplet(body, start)
            tail = add(8, (11, 17) if second else (0, 11), ending=(0, 2 if second else 1))
            tail['slurs'] = [{'f': j, 't': j + 2, 'dir': 'up'} for j in ((0,) if second else (0, 5))]
            # 降 E 调白谱的两枚和弦供两房共用。青年版有独立的 D / D7 / D，沿用其音位。
            if source[8].get('chords') == [{'c': 'Bb', 'i': 0}, {'c': 'Eb', 'i': 3}]:
                tail['chords'] = [{'c': 'Bb', 'i': 0}, {'c': 'Eb', 'i': 5 if second else 4}]
        if song.get('verseTexts'):
            song['choruses'] = [_words([rows[6]])[-3:] + _words(rows[7:])]
    elif key in ('q/064', 'c/042'):
        # 《我要飞翔》第一房以「主／我」收尾；第二房「彰／出」后才进入副歌。
        for base in (0, 6):
            _triplet(add(base), 5)
            for second in (False, True):
                add(base + 1, (13 if second else 0, 20))
                middle = add(base + 2)
                if key == 'q/064':
                    middle['bars'].insert(2, {'at': 8, 't': 'bar'})
                if second:
                    add(base + 3, (0, 8), (10, 19), ending=(8, 2))
                else:
                    add(base + 3, (0, 10), ending=(8, 1)).pop('chorus', None)
            add(base + 4)
            add(base + 5)
    elif key == 'd/068':
        # 每联只反复「颂赞主尊名…归主尊名」；第一房的「主尊名」不能与第二房连读。
        for base in range(0, len(source), 5):
            add(base)
            add(base + 1)
            add(base + 2, (0, 14), ending=(10, 1))
            add(base + 1, (14, 19)).pop('chorus', None)
            add(base + 2, (0, 10), (14, 18), ending=(10, 2))
            add(base + 3)
            add(base + 4)
    elif key == 'q/239':
        for second in (False, True):
            add(0)
            _triplet(add(1), 14)
            add(2)
            add(3)
            if second:
                tail = add(4, (0, 1), (6, 11), ending=(1, 2))
            else:
                tail = add(4, (0, 6), ending=(1, 1))
                tail['notes'][-1].update(d=4.0, hold=3)
                tail['notes'][-1].pop('dot', None)
            tail.pop('slurs', None)  # 房线不是连音弧
    elif key == 'e/1211':
        # 两个「月亮星宿」各接一次「我观看…」，第二遍才唱「便说」。
        add(0)
        add(1, (0, 4), ending=(0, 1)).pop('slurs', None)
        add(0)
        add(1, (4, 19), ending=(0, 2)).pop('slurs', None)
        add(2)['slurs'] = [{'f': 6, 't': 7, 'dir': 'up'}]
        add(3)
    elif key == 'b/810':
        # 第一遍「标」一拍，接六个八分音符「荣耀阿利路亚」；第二遍才是四拍长音。
        for second in (False, True):
            start = add(0)
            add(1)
            add(2)
            last = add(3, ending=(13, 2 if second else 1))
            if second:
                start['reprise'] = True
            else:
                last['notes'][-1].pop('hold', None)
                last['notes'][-1]['d'] = 1.0
                last['bars'].pop()
                last['openEnd'] = True
                add(4, (0, 6)).pop('slurs', None)
    elif key == 'b/833':
        # 一、二联唱完才唱副歌，D.C.(一) 只回到第一联的 Fine。
        for i in (0, 1, 2, 6, 7, 8, 9, 10, 11):
            add(i)
        add(0)['reprise'] = True
        add(1)
        add(2, close='end')
        if song.get('verseTexts'):
            song['verseTexts'][0].pop('chorus', None)
    elif key == 'c/120':
        # 第四联后 D.S. 回第三联，第二房多唱一次「祝福是生命的满溢」后终止。
        for i in range(7):
            add(i)
        add(7, (0, 9), ending=(8, 1))
        add(8)
        add(9)
        add(5)['reprise'] = True
        add(6)
        add(7, (0, 8), (9, 19), ending=(8, 2))
    song['systems'] = rows
    song.pop('repeatPages', None)
    return origins
