"""毕业诗歌、唱诗人选辑：按蓝版 PDF 逐行核对的歌词订正。"""
from copy import deepcopy

from jianpu_stanzas import insert_notes, passage, score_signature, witness_pickup


# 锁定校对时的音符、原文、字位与行序，避免新提取结果或异版误用旧坐标。
# 和弦可能由别册提供，不参与识别；补音时按原顺序移动锚点。
_BASE = {
    'biye/001': '33082564a3200905',
    'biye/005': 'a17dae4a91e8ccf4', 'biye/013': '501f2f5576141c8c',
    'biye/024': 'a808c0e4ef86e134', 'biye/025': '6fcc8e521ef08fa1',
    'biye/028': '9d97eccdf7495e73', 'biye/040': 'c9a29586883db59e',
    'biye/058': 'bf2b0fd3812ffb70', 'biye/084': '86bf31073e487621',
    'xuanji/1_06': '3999a92db98e6e65', 'xuanji/1_08': '9bc6b82b7f69633e',
    'xuanji/1_09': '2b9612a91c87d937', 'xuanji/2_03': '6641923c3cdbe8e0',
    'xuanji/2_11': '3b581296a24fe8c1', 'xuanji/3_03': 'd82e432585d5709f',
    'xuanji/3_09': '72855b9b33b53236',
}


def _place(row, positions, text=None):
    if text is None:
        text = ''.join(s['c'] for s in row['syls'])
    row['syls'] = [{'c': c, 'i': i} for c, i in zip(text, positions, strict=True)]


def _two_passes(rows):
    # 040 第 1 页第一行是前奏；第 2、4 页副歌各有两排词。
    # 反复起点在「主耶稣」之后；第一房末三个音才是第二遍的「主耶稣」。
    rows[0].pop('syls')
    expanded, origins = [], []
    for verse, (first, start) in enumerate(((0, 5), (8, 12)), 1):
        rows[start - 1]['syls'][5]['i'] = 7  # 「被」「都」在休止之后的 7
        for j in range(first, start):
            rows[j]['verse'] = verse
            expanded.append(rows[j])
            origins.append(j)
        for second in (0, 1):
            a, b, end = deepcopy(rows[start:start + 3])
            a['chorus'] = True
            a['syls'] = ([] if second else a['syls'][:3]) + a['syls'][3 + second::2]
            b['syls'] = b['syls'][second::2]
            a = witness_pickup(a, second)
            # 原扫描的长弧是反复房的横线；只有「证」连到下一个高音 1。
            end['slurs'] = [{'f': 7, 't': 8, 'dir': 'up'}]
            end = passage(end, (12, 20) if second else (0, 12), ending=(0, second + 1))
            for r in (a, b, end):
                r['verse'] = verse
            expanded.extend((a, b, end))
            origins.extend(range(start, start + 3))
    rows[:] = expanded
    return origins


def apply(key, song, lyrics):
    """只改匹配的旧蓝谱；返回新行对应的原行号，供打包器同步和弦来源。"""
    if key not in _BASE or score_signature(song.get('systems', [])) != _BASE[key]:
        return None
    rows = deepcopy(song['systems'])
    origins = list(range(len(rows)))
    if key == 'biye/001':
        # 末联「灵中共勉励」，先前多识了一个「同」。
        _place(rows[16], range(18), '同作肢体相互提携爱里同建造灵中共勉励')
    elif key == 'biye/040':
        origins = _two_passes(rows)
    elif key == 'biye/058':
        # 每页第二行被重复采入第一行；第二页中段两排左右交错，不能隔字抽取。
        # 蓝谱印「时局」，不以索引的「世局」覆盖。
        for v, text in enumerate(('时局递迁末期已近谁能响应终极神圣呼召',
                                  '和平成就规条废除新人创造成于十架妙哉',
                                  '同喝一灵浸成身体心思更新天然旧人销毁',
                                  '福音白马全地奔腾世局兴起全为新人效力')):
            section = rows[v * 6:v * 6 + 6]
            _place(section[0], range(18), text)
            section[2].pop('chorus')
            section[3]['chorus'] = True
            for row in section:
                row['verse'] = v + 1
    elif key == 'biye/005':
        # 引号使「今日的」及后句横坐标偏右。
        _place(rows[0], range(19))
    elif key == 'biye/013':
        # 第三节「全地灯台照明」依前两节同一连音后的六音。
        _place(rows[13], [s['i'] for s in rows[1]['syls']])
    elif key == 'biye/025':
        # 末页红色竖排「结尾」跨两行；不是休止上的唱词。
        for j in (17, 18):
            rows[j]['syls'] = [s for s in rows[j]['syls'] if s['i'] != 0]
    elif key == 'biye/084':
        rows[21]['syls'] = rows[21]['syls'][2:]  # 绿色（尾声）
    elif key == 'xuanji/1_06':
        # 每页红色拍号 4/4 被识别为独立谱行，重复吸入真正首行的末两字。
        # 拍号已在页头，不能把它留下当成两个无词的音符。
        if any(row.get('chords') for row in rows[::7]):
            return None
        origins = [i for i in origins if i % 7]
        rows = [rows[i] for i in origins]
    elif key == 'xuanji/2_03':
        # 剔除两页底部「注:本诗歌词采自1989年…」；末两字间有 7–2 连音。
        for j, text in ((3, '没有己意没有猜忌必得祝福无量丰富'),
                        (7, '必得祝福无量丰富必定见祂工作成就')):
            _place(rows[j], [*range(15), 16], text)
    elif key in ('xuanji/2_11', 'xuanji/3_09', 'xuanji/3_03'):
        # 绿色页脚「译自」混入，正文其余字的音位不变。
        footer_rows = {'xuanji/2_11': range(4, 35, 5), 'xuanji/3_09': (5, 11, 15, 19),
                       'xuanji/3_03': (8,)}
        # 不能按单字删掉「自」，末联「尽享祂的自己」也是正文。
        footer = {'xuanji/2_11': (0, 1), 'xuanji/3_09': (1, 1), 'xuanji/3_03': (3, 3)}
        marks = set(zip(footer[key], '译自'))
        for j in footer_rows[key]:
            rows[j]['syls'] = [s for s in rows[j]['syls'] if (s['i'], s['c']) not in marks]
        if key == 'xuanji/3_03':
            # 第 1 页第二节末「益」为 1--- | 1，两个音之间有延音弧。
            row = rows[3]
            row['notes'].extend(({'n': 1, 'd': 4.0, 'hold': 3}, {'n': 1, 'd': 1.0}))
            row['bars'].extend({'at': i, 't': 'bar'} for i in (16, 17, 18))
            row['slurs'] = [{'f': 17, 't': 18, 'dir': 'up'}]
            row['syls'][-1]['i'] = 17
            if row.get('chords', [])[-2:] == [{'c': 'Bb', 'i': 16}, {'c': 'Eb', 'i': 16}]:
                row['chords'][-1]['i'] = 17
    elif key == 'biye/024':
        # 各页末行 3 4 | 5–5 4 3；延长线错归前一小节的十六分音符。
        for row in rows[4::5]:
            row['notes'][1].pop('hold')
            row['notes'][1]['d'] = 0.25
            insert_notes(row, 2, {'n': 5, 'o': 1, 'hold': 1, 'd': 2.0}, {'n': 5, 'o': 1, 'd': 1.0})
            for arc in row.get('slurs', []):
                if arc['f'] == 4 and arc['t'] == 5:
                    arc['f'] = 3
            _place(row, range(13))
    elif key == 'biye/028':
        # 副歌「心上」为高音 2–5–，本曲原始时值按八分音符归一。
        for row in rows[5::8]:
            row['notes'][-1].update(d=1.0, hold=1)
            row['notes'].append({'n': 5, 'o': 1, 'd': 1.0, 'hold': 1})
            row['bars'][-1]['at'] = 16
            row['syls'][-1]['i'] = 15
    elif key == 'xuanji/1_08':
        # 第五、六行各漏一个高音八分 5；第六行保留「前」的双音连线。
        for start in (4, 11, 18):
            for j, at in ((start, 4), (start + 1, 13)):
                insert_notes(rows[j], at, {'n': 5, 'o': 1, 'u': 1, 'd': 0.5})
            _place(rows[start], range(20))
            _place(rows[start + 1], [*range(6), *range(7, 16)])
    elif key == 'xuanji/1_09':
        # 「有 | 分」：原先高音 5 的延长线被移到了小节线前的 1。
        for row in rows[3::4]:
            row['notes'][10].pop('hold')
            row['notes'][10]['d'] = 1.0
            insert_notes(row, 11, {'n': 5, 'o': 1, 'hold': 2, 'd': 3.0})
            _place(row, range(16))
    song['systems'] = rows
    return origins
