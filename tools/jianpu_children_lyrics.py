"""《儿童诗歌》逐行校勘。坐标来自蓝版原页，缺音另对照白版；不按字数摊词。"""
from copy import deepcopy
import hashlib
import json
import re

from jianpu_stanzas import insert_notes, passage


# 两版均以一个词行共用上下谱；809 的前两行是独唱。
LOW_VOICES = {'e/008': (6,), 'e/119': (4, 6, 8), 'e/121': (1, 3, 5, 7, 9, 11),
              'e/606': (1, 3, 5, 7), 'e/809': (3, 5)}


# 键为展开后的行号（从零开始）。一格一音，_ 为休止或延音，括号内为持音上的念白。
# 同时唱不同词的声部按原页上下顺序分别挂词，共用一行词的二声部仅挂主声部。
_ROWS = {
    '001': {0: '神说_要有光(就有光)白昼和黑夜分开了'},
    '007': {0: '是_谁造天空是_谁造_陆地', 1: '是谁造小_花是谁造_小鸟___',
            2: '是_谁造了你是_谁造_了我', 3: '是谁造万_物是谁造_一切___'},
    '008': {1: '洋陆地绮_丽世界春夏_秋冬分_明又', 2: '_啊___又',
            3: '造_花草树木菜_蔬果实丰盈虫', 4: '造花草树木花草树木菜蔬和果实丰盈虫'},
    '011': {0: '___瞧我是人__对我是', 1: '_____有神形象并有神样式___',
            2: '人__神造了我_身份崇', 3: '_有神形象并有神样式____神造了我__',
            4: '高要我成为祂的器皿装祂将祂表明_', 5: '_身份崇高_要我成为祂的器皿装祂将祂表明_'},
    '012': {0: '_日月星辰_浩瀚银河_这伟大宇宙_是谁创造', 1: '_绿野青山_弯弯流水_这美丽世界_是谁照顾',
            2: '_是主真神_全能的主_大能的', 3: '____是我主我神_全能造物主_',
            4: '手_创造这宇宙', 5: '大能主的手创造这宇宙',
            6: '_是主真神_全能的主_大能的', 7: '____是我主我神_全能造物主_',
            8: '手_照顾这世界', 9: '大能主的手照顾这世界'},
    '119': {2: '行过死荫幽谷_祂的同在布满一生途径_'},
    '121': {1: '', 3: '', 7: '', 9: ''},
    '439': {0: '我有耶稣真快乐(快乐)我是爱祂真快乐(快乐)', 1: '祂是我诗歌祂是我喜乐我有耶稣真快乐(快乐)'},
    '442': {6: ''},
    '510': {0: '歌唱愁云散赞美代忧伤你要唱再唱再唱唱', 1: '到愁云消散_',
            2: '喜乐消重担受压得释放常常喜乐喜乐喜乐', 3: '喜乐消重担_祷告消试探引诱全消散_'},
    '606': {1: '', 3: '', 5: ''},
    '708': {0: '我与主同行天天随主行', 1: '我与救主同行我与救主同行天天随主行',
            2: '一路随主行我与主同行', 3: '一路随主行我与救主同行我与救主同行',
            4: '与救主耶稣同行', 5: '与救主耶稣同行'},
    '715': {2: '青草地溪水旁黄昏时_有主与我同行', 3: '__死荫幽谷__高山峻岭__黄昏时有主与我同行',
            4: '黑暗夜路崎岖一步一_步随主行', 5: '__死荫幽谷__高山峻岭__一步一步随主行'},
    '718': {1: '众山怎样围绕耶路撒冷主也这样_围绕_祂'},
    '809': {0: '小_朋友你知道耶稣_也曾像你作孩童_', 3: ''},
    '834': {0: '清早起来就晨兴亲近主全家一同来过健康生活'},
    # 902 原稿十个零为朗读节拍；907 同理，嘿及拍手是真实应答。421、1219 无需改动。
    '902': {2: '召会真可爱满有主同在'},
    '907': {1: '×××节拍清脆又响_亮小朋友嘿嘿嘿', 2: '一同来尽情享受享受这×××活泼又温暖的家'},
    '914': {0: '各样都齐备_请来赴席看恩门今为你开启'},
    '1003': {3: '我们来受死真奇妙真奇妙神伟大的爱'},
    '1012': {2: '不至灭_亡反得永_生'},
    '1014': {0: '除了耶稣以外除了耶稣以外'},
    '1019': {1: '孩哦耶稣喜爱你(嘿)抬起头儿来_'},
    '1026': {0: '朋友耶稣爱你__朋友耶稣爱你__祂爱就是', 1: '为你为我钉在十架上_朋友耶稣爱你__',
             2: '朋友耶稣爱你__祂爱就是为你为我', 3: '甘愿受苦难_这爱竟然临及我我当更爱',
             4: '祂我当更爱祂我当更爱祂'},
    '1029': {3: '这是我主耶稣对祂你如何_'},
    '1032': {3: '过去现今更好的进来居住当我相信主'},
    '1036': {4: '爱你祂欢喜你来就近祂'},
    '1038': {1: '愿意信耶稣说阿们你若相信主耶稣你就', 2: '阿_们', 3: '必得着拯救你若愿意信耶稣说阿们', 4: '阿们'},
    '1101': {3: '我是世上明光纯净明亮'},
    '1118': {3: '为要得着基督__', 7: '为要得着基督___'},
    '1221': {2: '耶稣从桑树下经过抬头看见他在那里(撒该你下来)'},
    '1231': {0: '亚伯兰在黑暗之地荣耀的神向他显现', 1: '你要离开本地亲族往我指示你的地方去_',
             2: '我必叫你成为大国赐福给你叫你为大', 3: '你也要叫别人得福地上万族都因你得福_'},
}

# 只核对校勘所依赖的谱行和索引，排除打包后才生成的 chordInfo、chordGen。
def _fingerprint(rows, lyrics):
    raw = json.dumps([rows, lyrics], ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()[:16]


_SOURCE = {
    '001': '8b55d19fa9ad5496', '007': '1cd0fccf78aa1e5c', '008': 'c109a25ef956d0da',
    '011': 'f8d1021848c52dba', '012': '77b70b4eca8d0c09', '119': '5649b93d97960514',
    '121': 'c3990f093d2586cb', '439': 'e77be6c23efdbf81', '510': 'e0db48c0526e26cb',
    '442': '63cb65e0274daa90', '606': '10f696585a00ca5f', '708': 'e73ad9c486e2364e',
    '715': '1204a20312e2009c',
    '718': '449f18929fb202b7', '809': '5779b31be4942862', '834': '11d5e12a775a2995',
    '902': 'e49ef259c8e30877', '907': 'f43aba9694e1d6ff', '914': 'db8df9e668f28bea',
    '1003': '7fbfba38f634aac0', '1012': '3ab3caedf0d5d044', '1014': 'f065a6f7f856d349',
    '1019': '01c6cd4dc8be5f36', '1026': 'edc3e0404ed0d232', '1029': 'f5ac9e74b9991979',
    '1032': '8a0fa7ba7ee053bd',
    '1036': '7ce121f8dca85cac', '1038': '5d19ccebbd6d939f', '1101': 'bb677c027b90e8b9',
    '1118': '7162ff9122292da7', '1221': 'ed5fecc6613d243a', '1231': '356736fa90595dd1',
}


def _restore_notes(stem, rows):
    if stem == '008':
        # 「啊，又」在「明，又」的四拍下方；后面的两行则是完整的二声部。
        rows[2].update(lowVoice=True, voiceAt=15, voiceSpan=2)
        rows[4]['lowVoice'] = True
        rows[3]['slurs'] = [{'f': i, 't': i + 1, 'dir': 'up'} for i in (0, 6)]
    elif stem == '011':
        # 下声部上方的长线实际属于主旋律「人」，白谱第二次「人」还有一拍延长线。
        for i in (1, 3, 5):
            rows[i]['lowVoice'] = True
        rows[0]['slurs'] = [{'f': i, 't': i + 1, 'dir': 'up'} for i in (6, 7)]
        rows[1]['slurs'] = [{'f': 13, 't': 14, 'dir': 'up'}]
        rows[2]['slurs'] = [{'f': i, 't': i + 1, 'dir': 'up'} for i in (0, 1, 6)]
        rows[2]['notes'][1].update(d=2.0, hold=1)
        rows[2]['notes'][10]['acc'] = 'b'
        rows[2].pop('marks', None)
        rows[4]['slurs'] = [{'f': 14, 't': 15, 'dir': 'up'}]
    elif stem == '708':
        for i in (1, 3, 5):
            rows[i]['lowVoice'] = True
        # 白谱第三组 Ab / Db 原误挂到低声部；不能随重复和弦一起丢掉。
        if rows[3].get('chords') == [{'c': 'Ab', 'i': 4}, {'c': 'Db', 'i': 5}]:
            rows[2]['chords'].extend([{'c': 'Ab', 'i': 5}, {'c': 'Db', 'i': 8}])
            rows[2]['_chordOrigins'] = [0, (3, 0), (3, 1)]
    elif stem == '715':
        for i in (3, 5):
            rows[i]['lowVoice'] = True
    elif stem == '121':
        # 第 3、5 组下声部第二小节：4 下方的低音点误识别为附点，两版均为两拍。
        for i, n in ((5, 11), (9, 7)):
            rows[i]['notes'][n] = {'n': 4, 'o': -1, 'd': 2.0, 'hold': 1}
        # 原稿「自己的」后两音与「益」四音各有独立连线，不跨小节。
        rows[5]['slurs'][1:2] = [{'f': 5, 't': 6, 'dir': 'up'}, {'f': 7, 't': 10, 'dir': 'up'}]
    elif stem == '718':
        row = rows[1]
        insert_notes(row, 13, {'n': 5, 'o': 1, 'd': 1.0}, before_bar=True)
        insert_notes(row, 14, {'n': 5, 'o': 1, 'u': 1, 'd': .5})
        row['slurs'].insert(0, {'f': 13, 't': 14, 'dir': 'up'})
    elif stem == '809':
        insert_notes(rows[0], 10, {'n': 2, 'o': -1, 'u': 1, 'd': .5}, before_bar=True)
    elif stem == '834':
        insert_notes(rows[0], 10, {'n': 2, 'o': -1, 'u': 1, 'd': .5}, before_bar=True)
    elif stem == '907':
        insert_notes(rows[2], 5, {'n': 5, 'u': 1, 'd': .5}, before_bar=True)
    elif stem == '914':
        row = rows[0]
        row['notes'][12] = {'n': 7, 'o': -1, 'u': 2, 'd': .25}
        insert_notes(row, 13, {'n': 1, 'o': -1, 'u': 1, 'd': .75, 'dot': 1},
                     {'n': 1, 'o': -1, 'u': 2, 'd': .25}, before_bar=True)
    elif stem == '442':
        # 末五音与上一行「我最爱耶稣」同唱；下声部从「我」才进入。
        rows[6].update(lowVoice=True, voiceAt=3)
    elif stem == '1029':
        insert_notes(rows[3], 9, {'n': 5, 'u': 1, 'd': .25}, before_bar=True)
    elif stem == '1032':
        insert_notes(rows[3], 8, {'n': 5, 'o': -1, 'd': 1.0}, before_bar=True)
        insert_notes(rows[3], 5, {'n': 6, 'o': -1, 'd': 1.0}, before_bar=True)
    elif stem == '1101':
        row = rows[3]
        row['notes'][6] = {'n': 4, 'u': 1, 'd': .5}
        row['notes'].extend([{'n': 3, 'd': 1.0}, {'n': 2, 'd': 1.0}, {'n': 1, 'd': 2.0, 'hold': 1}])
        row['bars'][-1]['at'] = 10


def apply(key, song, lyrics):
    """只在旧谱、歌词均匹配时应用；返回每个新行对应的原行，供和弦来源同步。"""
    stem = key.removeprefix('e/')
    if not key.startswith('e/') or stem not in _ROWS:
        return None
    source = song.get('systems', [])
    if _fingerprint(source, lyrics) != _SOURCE.get(stem):
        return None
    rows = deepcopy(source)
    _restore_notes(stem, rows)
    origin = list(range(len(rows)))
    if stem == '012':
        # 从「是主真神」开始两声部一起反复。上声部共用「手」，下声部共用「大能主的」。
        rows[3].pop('slurs', None)  # 框住复唱歌词的括号不是音符之间的弧线
        rows[3]['lowVoice'] = rows[5]['lowVoice'] = True
        start = [passage(r, (0, len(r['notes']))) for r in rows[2:4]]
        hi, lo = rows[4:]
        rows = rows[:2] + start + [passage(hi, (0, 7), ending=(1, 1)), passage(lo, (0, 10))]
        rows += deepcopy(start) + [passage(hi, (0, 1), (7, 13), ending=(1, 2)),
                                   passage(lo, (0, 4), (10, 16))]
        origin += [2, 3, 4, 5]
    elif stem == '715':
        # 双声部后 D.C. 只回唱开头至「我是主羊」的 Fine，不再进应答。
        rows += deepcopy(rows[:2])
        rows[1]['bars'][-1]['t'] = 'bar'
        rows[6]['reprise'] = True
        origin += [0, 1]
    elif stem == '1118':
        # 末行「为」共用。第一房唱完回到开头，第二房用长音结尾，不是连唱两次尾句。
        last = rows[-1]
        last['slurs'] = [{'f': 5, 't': 6, 'dir': 'up'}, {'f': 12, 't': 14, 'dir': 'up'}]
        last['notes'][14].update(d=0.5, u=1)
        rows = rows[:-1] + [passage(last, (0, 8), ending=(1, 1))] + deepcopy(rows[:-1]) + [
            passage(last, (0, 1), (8, 16), ending=(1, 2))]
        origin *= 2
        for i, row in enumerate(rows):
            row['verse'] = 1 + i // 4
    if stem in ('007', '510', '1231'):
        # 第二行第六音后就是 510 的反复终止线，后半行只唱一次。
        first = deepcopy(rows[:2])
        if stem == '510':
            first[1] = passage(rows[1], (0, 6))
        rows = first + rows
        origin = [0, 1] + origin
        if stem in ('007', '510'):
            for row in rows[:4]:
                row['bars'] = [b for b in row['bars'] if b['t'] != 'rstart']
                for bar in row['bars']:
                    if bar['t'] == 'rend':
                        bar['t'] = 'bar'
        if stem == '1231':
            for i, row in enumerate(rows):
                row['verse'] = 1 + i // 2
    for i, line in _ROWS[stem].items():
        cells = re.findall(r'[^()](?:\([^()]+\))?', line)
        if line and len(cells) != len(rows[i]['notes']):
            raise ValueError(f'{key} 第 {i + 1} 行校勘字位与谱长不符')
        if cells:
            rows[i]['syls'] = [{'c': c, 'i': j} for j, c in enumerate(cells) if c != '_']
        else:
            rows[i].pop('syls', None)
    song['systems'] = rows
    return origin
