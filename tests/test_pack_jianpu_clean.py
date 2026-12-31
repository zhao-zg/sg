# -*- coding: utf-8 -*-
"""pack-jianpu.py：verseTexts 清洗 / 按节合并 / 副歌拆分的回归测试
运行：python -X utf8 tests/test_pack_jianpu_clean.py
"""
import copy
import importlib.util
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load_pack():
    spec = importlib.util.spec_from_file_location('pack_jianpu', ROOT / 'tools' / 'pack-jianpu.py')
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


PACK = load_pack()


_BUNDLES = {}


def load_bundle(letter):
    if letter not in _BUNDLES:
        p = ROOT / 'src' / 'static' / 'jianpu' / (letter + '.json')
        _BUNDLES[letter] = json.loads(p.read_text(encoding='utf-8')).get('songs') or {}
    return _BUNDLES[letter]


def load_pack(letter, stem):
    """从按书合集 src/static/jianpu/<letter>.json 取单曲对象"""
    return load_bundle(letter)[stem]


class TestCleanVerseTexts(unittest.TestCase):
    def test_去噪声并按页合并为一节(self):
        raw = [
            {'page': 1, 'text': '主，我心愿更贞洁'},   # 与歌名重复的首行 → 丢
            {'page': 1, 'text': '大调'},              # 调号噪声 → 丢
            {'page': 1, 'text': '第一行，'},           # 与下一页合并
            {'page': 1, 'text': '第二行。'},
            {'page': 1, 'text': '（'},                # 括号噪声 → 丢
            {'page': 1, 'text': '副副歌一句'},
            {'page': 1, 'text': '）'},
            {'page': 3, 'text': '大调'},
            {'page': 3, 'text': '另一节，'},
            {'page': 3, 'text': '（'},
            {'page': 3, 'text': '）'},
            {'page': 3, 'text': ''},
            {'page': 3, 'text': '副副歌一句'},        # 同一副歌
        ]
        out = PACK.clean_verse_texts(raw, title='主，我心愿更贞洁')
        self.assertEqual(len(out), 2)
        # 按页重编号为 1..N；不再展示「页x」
        self.assertEqual([v['verse'] for v in out], [1, 2])
        self.assertEqual([v['page'] for v in out], [1, 3])
        self.assertEqual(out[0]['text'], '第一行，第二行。副副歌一句')
        self.assertEqual(out[1]['text'], '另一节，副副歌一句')

        cleaned, choruses = PACK.split_verse_choruses(out)
        self.assertEqual(choruses, ['副歌一句'])
        self.assertEqual(cleaned[0]['text'], '第一行，第二行。')
        self.assertEqual(cleaned[1]['text'], '另一节，')
        self.assertEqual([v.get('chorus') for v in cleaned], [0, 0])

    def test_verse_保留不变(self):
        raw = [
            {'verse': 1, 'text': '第一节'},
            {'verse': 2, 'text': '第二节'},
        ]
        out = PACK.clean_verse_texts(raw, title='')
        self.assertEqual(out, [{'verse': 1, 'text': '第一节'}, {'verse': 2, 'text': '第二节'}])

    def test_真实数据_c017_清洗后五节一首副歌(self):
        p = ROOT / 'resource' / 'jianpu-json' / '蓝版' / '唱诗人' / '017.json'
        j = json.loads(p.read_text(encoding='utf-8'))
        vts = PACK.slim_verse_texts(j, '主，我心愿更贞洁')
        self.assertEqual(len(vts), 5)
        self.assertEqual([v['verse'] for v in vts], [1, 2, 3, 4, 5])
        self.assertTrue(all(v['text'] for v in vts))
        for v in vts:
            self.assertNotIn('大调', v['text'])
            self.assertNotIn('（', v['text'])
        vts2, chor = PACK.split_verse_choruses(vts)
        self.assertEqual(chor, ['哦主我已奉献给你哦主我已献给你，'])
        self.assertTrue(all(v.get('chorus') == 0 for v in vts2))


class TestLyricsVerseTexts(unittest.TestCase):
    def test_分节与副歌拆分(self):
        lyrics = '一、能否再爱你？我真无能力。\n二、能否再跟随？我真无把握。\n(副)哦，我主，求再施怜悯。\n三、羡慕你同在。'
        vts = PACK.lyrics_verse_texts(lyrics)
        self.assertEqual([v['verse'] for v in vts], [1, 2, 3])
        self.assertEqual(vts[0]['text'], '能否再爱你我真无能力')
        self.assertEqual(vts[1]['text'], '能否再跟随我真无把握副哦我主求再施怜悯')
        cleaned, choruses = PACK.split_verse_choruses(vts)
        self.assertEqual(choruses, ['哦我主求再施怜悯'])
        self.assertEqual([v.get('chorus') for v in cleaned], [0, 0, 0])

    def test_无节号单节与说明行跳过(self):
        lyrics = '（向家人、父老）\n我今切愿奉献自己做活祭。\n主，我心全然无畏惧。'
        vts = PACK.lyrics_verse_texts(lyrics)
        self.assertEqual(vts, [{'verse': 1, 'text': '我今切愿奉献自己做活祭主我心全然无畏惧'}])

    def test_空歌词返回None(self):
        self.assertIsNone(PACK.lyrics_verse_texts(''))
        self.assertIsNone(PACK.lyrics_verse_texts(None))

    def test_真实数据_q114_歌词对位后内嵌syls逐联展开(self):
        # 第二轮歌词对位后：114 三节全对位 → 内嵌 syls 逐联展开（3 联 × 4 系统），
        # 不再需要 songs 歌词兜底卡（对位 q/100 形态）
        x = load_pack('q', '114')
        self.assertEqual(len(x['systems']), 12)
        self.assertTrue(all(s.get('syls') for s in x['systems']))
        self.assertEqual(sorted({s['verse'] for s in x['systems']}), [1, 2, 3])
        self.assertNotIn('verseTexts', x)
        v1_txt = ''.join(y['c'] for s in x['systems'][:4] for y in s['syls'])
        self.assertTrue(v1_txt.startswith('能否再爱你'))


class TestStanzaLayout(unittest.TestCase):
    @staticmethod
    def words(rows):
        return ''.join(y['c'] for row in rows for y in sorted(row.get('syls', []), key=lambda y: y['i']))

    def test_独占行节号与正文副字(self):
        raw = '一\n穿戴全副军装。\n副\n仍要站立\n二、都已全副武装\n注：另有唱法'
        verses, choruses = PACK.split_verse_choruses(PACK.lyrics_verse_texts(raw))
        self.assertEqual([v['text'] for v in verses], ['穿戴全副军装', '都已全副武装'])
        self.assertEqual(choruses, ['仍要站立'])
        self.assertEqual([v['chorus'] for v in verses], [0, 0])

    def test_以印刷第二联作模板_保留拖音休止和低声部(self):
        song = {'systems': [
            {'notes': [{'n': n} for n in [3, 5, 0, 1]], 'slurs': [{'f': 0, 't': 1}],
             'chords': [{'i': 0, 'c': 'C'}], 'syls': [{'i': 0, 'c': '颂'}, {'i': 3, 'c': '扬'}]},
            {'notes': [{'n': 1}, {'n': 3}]},
        ]}
        indexed = PACK.lyrics_verse_texts('一、赞美\n二、颂扬\n三、欢唱')
        origins = PACK.jianpu_stanzas.complete_stanzas('test', song, indexed, [])
        self.assertEqual(origins, [0, 1] * 3)
        rows = song['systems']
        self.assertEqual(self.words(rows), '赞美颂扬欢唱')
        self.assertEqual([r['verse'] for r in rows], [1, 1, 2, 2, 3, 3])
        for row in rows[::2]:
            self.assertEqual([y['i'] for y in row['syls']], [0, 3])
            self.assertEqual(row['slurs'], [{'f': 0, 't': 1}])
            self.assertEqual(row['chords'], [{'i': 0, 'c': 'C'}])
        self.assertFalse(any(r.get('syls') or r.get('chords') for r in rows[1::2]))
        self.assertIsNot(rows[0]['notes'], rows[2]['notes'])
        before = copy.deepcopy(song)
        PACK.jianpu_stanzas.complete_stanzas('test', song, indexed, [])
        self.assertEqual(song, before, '再次处理已展开的谱面不能重复复制')

    def test_异曲缺字或无锚点不臆造音位(self):
        for printed, extra in [('不同', '欢唱'), ('颂扬', '来欢唱'), ('', '欢唱')]:
            indexed = PACK.lyrics_verse_texts('一、颂扬\n二、' + extra)
            song = {'systems': [{'notes': [{'n': 3}, {'n': 5}],
                                 'syls': [{'c': c, 'i': i} for i, c in enumerate(printed)]}],
                    'verseTexts': indexed}
            before = copy.deepcopy(song)
            self.assertIsNone(PACK.jianpu_stanzas.complete_stanzas('test', song, indexed, []))
            self.assertEqual(song, before)

    def test_第九联后按旋律恢复联号_不能误拆尾声(self):
        for letter, stem, count, size in [('d', '152', 26, 2), ('b', '257', 16, 4)]:
            rows = load_pack(letter, stem)['systems']
            self.assertEqual([r['verse'] for r in rows], [v for v in range(1, count + 1) for _ in range(size)])
            self.assertEqual(len(set(self.words(rows[i:i + size]) for i in range(0, len(rows), size))), count)
        rows = [{'verse': min(i, 9), 'notes': [{'n': 1 if i < 10 else 5}]} for i in range(1, 11)]
        PACK.repair_ninth_stanza(rows)
        self.assertEqual(rows[-1]['verse'], 9)

    def test_不同旋律的末联和复用谱同步保留(self):
        a = load_pack('q', '209')['systems']
        self.assertEqual([r['verse'] for r in a], [v for v in range(1, 6) for _ in range(4)])
        self.assertEqual([len(self.words(a[i:i + 4])) for i in range(0, 20, 4)], [55, 54, 55, 55, 53])
        self.assertEqual(PACK.pitch_seq(a[:4]), PACK.pitch_seq(a[12:16]))
        self.assertNotEqual(PACK.pitch_seq(a[:4]), PACK.pitch_seq(a[-4:]))
        self.assertEqual(self.words(a), self.words(load_pack('q', '-13')['systems']))
        self.assertIn('上成为神但无分于神格', self.words(load_pack('q', '257')['systems']))

    def test_副歌共行不覆盖主歌尾字_末联变词不丢(self):
        r = load_pack('b', '466')['systems']
        self.assertEqual([self.words(r[i:i + 6]).split('新的黎明')[0][-2:] for i in range(0, len(r), 6)],
                         ['遁形', '荣华', '历史', '归神', '主前'])
        self.assertEqual([i for i, row in enumerate(load_pack('b', '109')['systems']) if row.get('chorus')],
                         [3, 10, 17])
        q = load_pack('q', '263')
        self.assertEqual([v['chorus'] for v in q['verseTexts']], [0, 0, 0, 1])
        self.assertTrue(self.words(q['systems'][3:9]).startswith('你愿否选择'))
        self.assertTrue(self.words(q['systems'][-6:]).startswith('主我今选择'))
        self.assertEqual([r['verse'] for r in load_pack('q', '145')['systems'] if r.get('chorus')], [3, 5])

    def test_反复起点在行中_两房各唱一次且按原册配和弦(self):
        chorus = '愿一生爱你愿与你更亲密愿将生命和一切全献给你'
        for key in ('b/341', 'c/010', 'q/093', 'xuanji/3_03'):
            rows = load_pack(*key.split('/'))['systems']
            self.assertIn('我知罪我自责', self.words(rows), key)
            self.assertTrue(self.words(rows).endswith(chorus * 2), key)
            self.assertEqual([g for row in rows for n in row['notes'] for g in n.get('mk', [])
                              if g.startswith('end')], ['end1', 'end2'], key)
            self.assertEqual([sum(bool(n.get('trip')) for n in rows[j]['notes']) for j in (7, 9)], [6, 6])
        for book, stem, expected in [('b', '341', [['Bb', 'Eb'], ['Bb', 'Eb']]),
                                     ('q', '093', [['D', 'D7'], ['D']])]:
            rows = load_pack(book, stem)['systems']
            self.assertEqual([[c['c'] for c in rows[j]['chords']] for j in (8, 10)], expected)
        for key in ('q/064', 'c/042'):
            rows = load_pack(*key.split('/'))['systems']
            for i, line in enumerate(('主来是真光', '我去是奴仆')):
                words = self.words(rows[i * 9:i * 9 + 9])
                self.assertEqual(words.count(line), 2, key)
                self.assertEqual(words.count('永远的话成肉身'), 1, key)
        for key in ('q/239', 'xuanji/8_04'):
            rows = load_pack(*key.split('/'))['systems']
            self.assertEqual(self.words(rows[:4]), self.words(rows[5:9]))
            self.assertEqual([self.words([rows[j]]) for j in (4, 9)], ['主你无处不在', '主你一直都在'])
        self.assertEqual(self.words(load_pack('d', '068')['systems']).count('颂赞主尊名'), 20)
        self.assertEqual(self.words(load_pack('e', '1211')['systems']).count('我观看你指头所造的天'), 2)

    def test_回唱止于指定段落_不把两种结尾塞到同一联(self):
        rows = load_pack('b', '833')['systems']
        self.assertEqual([r['verse'] for r in rows], [1] * 3 + [2] * 6 + [1] * 3)
        self.assertTrue(rows[9]['reprise'])
        self.assertEqual(self.words(rows[:3]), self.words(rows[9:]))
        self.assertEqual(self.words(rows).count('你能够经历人生奇妙大改变'), 1)
        rows = load_pack('b', '810')['systems']
        self.assertEqual(self.words(rows[:4]), self.words(rows[5:]))
        self.assertEqual(self.words(rows[4:5]), '荣耀阿利路亚')
        self.assertEqual([rows[i]['notes'][-1]['d'] for i in (3, 8)], [1, 4])
        for key in ('c/120', 'tehui/053'):
            rows = load_pack(*key.split('/'))['systems']
            self.assertEqual([r['verse'] for r in rows[5:]], [3, 3, 3, 4, 4, 3, 3, 3])
            self.assertTrue(rows[10]['reprise'])
            self.assertEqual([self.words([rows[i]]) for i in (7, 12)], ['祝福是生命的满溢' * n for n in (1, 2)])

    def test_全曲库歌词不能只剩首联且所有字位有效(self):
        for letter in PACK.LETTER_MAP:
            for stem, song in load_bundle(letter).items():
                key = letter + '/' + stem
                rows, cards = song['systems'], song.get('verseTexts', [])
                labels = list(dict.fromkeys(row['verse'] for row in rows if 'verse' in row))
                self.assertEqual(labels, list(range(1, len(labels) + 1)), key)
                self.assertTrue(any(row.get('syls') for row in rows), key + ' 不能退回纯歌词卡')
                self.assertLessEqual(len(cards), max(len(labels), 1), key)
                self.assertEqual(len(song['chordGen']['s']), len(rows), key)
                for v in cards:
                    if 'chorus' in v:
                        self.assertTrue(0 <= v['chorus'] < len(song['choruses']), key)
                for row in rows:
                    for field in ('syls', 'chords', 'marks'):
                        self.assertTrue(all(0 <= y['i'] < len(row['notes']) for y in row.get(field, [])), key)
                    indices = [s['i'] for s in row.get('syls', [])]
                    self.assertEqual(indices, sorted(set(indices)), key + ' 歌词错序或重复占位')
                    # 原页有朗读、口号及拍手节奏的零不作普通休止符处理。
                    if key not in ('e/421', 'e/902', 'e/907', 'e/1219'):
                        self.assertTrue(all(row['notes'][i]['n'] for i in indices), key)
                    if row.get('lowVoice'):
                        self.assertFalse(row.get('chords'), key)
                    bars = [b['at'] for b in row.get('bars', [])]
                    self.assertEqual(bars, sorted(bars), key + ' 小节线错序')
                    self.assertTrue(all(0 <= at <= len(row['notes']) for at in bars), key)
                    self.assertNotIn('_chordOrigins', row, key)
                    self.assertTrue(all(0 <= a['f'] < a['t'] < len(row['notes']) for a in row.get('slurs', [])), key)

    def test_旧式白版各联逐字还原_副歌反复房不混唱(self):
        for key in PACK.jianpu_legacy_lyrics._positions():
            song = load_pack(*key.split('/'))
            for v in song['verseTexts']:
                lines = [r for r in song['systems'] if r['verse'] == v['verse']]
                printed = ''.join(r.get('leadLyric', '') + self.words([r]) for r in lines)
                expected = v['text'] + (song['choruses'][v['chorus']] if 'chorus' in v else '')
                self.assertEqual(printed, expected, (key, v['verse']))
        x = load_pack('xuanji', '10_03')['systems'][4]
        self.assertEqual(x['syls'][10], {'c': '有祂', 'i': 10})
        self.assertEqual(x['syls'][16], {'c': '忧', 'i': 16})
        self.assertEqual(len(load_pack('biye', '066')['choruses']), 2)
        self.assertEqual(load_pack('xuanji', '7_06')['systems'][0]['syls'][0], {'c': '不', 'i': 0})


class TestAlignChordsFallback(unittest.TestCase):
    def _sys(self, seq, chords=None, octave=0):
        return {'notes': [{'n': n, 'o': octave} for n in seq],
                'chords': [{'c': c, 'i': i} for i, c in (chords or [])]}

    def test_白版比蓝版多一个音仍能映射(self):
        blue = [self._sys([1, 2, 3, 4, 5])]
        white = [self._sys([1, 2, 3, 4, 5, 1], [(0, 'C'), (4, 'G'), (5, 'D')])]
        out = PACK.align_chords(blue, white)
        self.assertIsNotNone(out)
        self.assertEqual(out[0][0]['c'], 'C')
        self.assertEqual([x['c'] for x in out[0]], ['C', 'G'])
        self.assertEqual([x['i'] for x in out[0]], [0, 4])

    def test_八度记法整体错位时按音级回退(self):
        blue = [self._sys([3, 5, 1, 3, 2], octave=1)]
        white = [self._sys([3, 5, 1, 3, 2], [(0, 'G'), (2, 'D')], octave=0)]
        out = PACK.align_chords(blue, white)
        self.assertIsNotNone(out)
        self.assertEqual([(x['c'], x['i']) for x in out[0]], [('G', 0), ('D', 2)])

    def test_内容不匹配不硬挂和弦(self):
        blue = [self._sys([1, 2, 3, 4, 5, 6, 7, 1])]
        white = [self._sys([7, 6, 5, 4, 3, 2, 1, 7], [(0, 'C')])]
        self.assertIsNone(PACK.align_chords(blue, white))

    def test_真实数据_b005_白版多一音仍回填和弦(self):
        root = ROOT / 'resource' / 'jianpu-json'
        bj = json.loads((root / '蓝版' / '补充本' / '005.json').read_text(encoding='utf-8'))
        wj = json.loads((root / '白版' / '补充本' / '005.json').read_text(encoding='utf-8'))
        tm = PACK.merge_meta(bj, wj).get('time')
        bsys = PACK.slim_systems(bj, tm)
        wsys = PACK.slim_systems(wj, tm)
        self.assertEqual(len(PACK.pitch_seq(wsys)), len(PACK.pitch_seq(bsys)) + 1)
        out = PACK.align_chords(bsys, wsys)
        self.assertIsNotNone(out)
        self.assertGreater(sum(len(v) for v in out.values()), 0)

    def test_真实数据_x014_八度错位仍回填和弦(self):
        root = ROOT / 'resource' / 'jianpu-json'
        bj = json.loads((root / '蓝版' / '新歌颂咏' / '014.json').read_text(encoding='utf-8'))
        wj = json.loads((root / '白版' / '新歌颂咏' / '014.json').read_text(encoding='utf-8'))
        tm = PACK.merge_meta(bj, wj).get('time')
        out = PACK.align_chords(PACK.slim_systems(bj, tm), PACK.slim_systems(wj, tm))
        self.assertIsNotNone(out)
        self.assertGreater(sum(len(v) for v in out.values()), 0)

    def test_真实数据_x086_以白版为准且带和弦(self):
        root = ROOT / 'resource' / 'jianpu-json'
        white = json.loads((root / '白版' / '新歌颂咏' / '086.json').read_text(encoding='utf-8'))
        blue = json.loads((root / '蓝版' / '新歌颂咏' / '086.json').read_text(encoding='utf-8'))
        pack = load_pack('x', '086')
        self.assertIn('x/086', PACK.WHITE_BASE_SONGS)
        pack_pitch = PACK.pitch_seq(PACK.slim_systems(pack, [4, 4]))
        white_pitch = PACK.pitch_seq(PACK.slim_systems(white, [4, 4]))
        blue_pitch = PACK.pitch_seq(PACK.slim_systems(blue, [4, 4]))
        self.assertEqual(pack_pitch, white_pitch * 2)
        self.assertNotEqual(white_pitch, blue_pitch)
        # 两联分别使用白版的六个系统，不能借用同编号、不同曲的蓝版或索引歌词。
        self.assertEqual([s['verse'] for s in pack['systems']], [1] * 6 + [2] * 6)
        self.assertTrue(''.join(x['c'] for x in pack['systems'][6]['syls']).startswith('你这升天'))
        self.assertTrue(all(s.get('chords') for s in pack['systems']))
        self.assertEqual(''.join(x['c'] for x in pack['systems'][2]['syls']),
                         '内住同在亲爱无比时刻将你来供给')
        self.assertEqual(''.join(x['c'] for x in pack['systems'][5]['syls']),
                         '别无他名天下人间惟有耶稣施救援')
        self.assertEqual(len(pack.get('verseTexts') or []), 2)


class TestWhitePrimary(unittest.TestCase):
    """白版为主：白版歌词/歌谱为内容主体，蓝版只保留逐联展开与每联副歌编排"""

    def test_白版歌词修正蓝版错字_并逐联展开(self):
        j = load_pack('b', '017')
        ss = [s for s in j['systems'] if s.get('notes')]
        self.assertEqual(len(ss), 15)  # 5 联 × 3 行（蓝版逐联编排）
        self.assertEqual(sorted({s['verse'] for s in ss}), [1, 2, 3, 4, 5])
        syl_all = ''.join(''.join(y['c'] for y in (s.get('syls') or [])) for s in ss)
        self.assertIn('教会一地一地出现', syl_all)   # 白版作「教会」
        self.assertNotIn('召会一地', syl_all)

    def test_白版为主_单联蓝版错字与异音以白版为准(self):
        w = json.loads((ROOT / 'resource' / 'jianpu-json' / '白版' / '补充本' / '421.json')
                       .read_text(encoding='utf-8'))
        j = load_pack('b', '421')
        wp = PACK.pitch_seq(PACK.slim_systems(w, [4, 4]))
        jp = PACK.pitch_seq([s for s in j['systems'] if s.get('notes')])
        # 第二联仅反复前 3 行，不能再唱一遍第一联的尾声。
        self.assertEqual(jp, wp + PACK.pitch_seq(PACK.slim_systems(w, [4, 4])[:3]))
        self.assertEqual([s['verse'] for s in j['systems']], [1] * 5 + [2] * 3)
        self.assertTrue(''.join(y['c'] for y in j['systems'][0]['syls'])
                        .startswith('我只有一个心志'))

    def test_白版和弦行漏识与双声部低声部无和弦(self):
        # b/135：第 2 行后接半行起唱的反复段；原 6 行与新增 2 行都要保留和弦。
        b135 = load_pack('b', '135')
        ss = [s for s in b135['systems'] if s.get('notes')]
        self.assertEqual(len(ss), 8)
        white = json.loads((ROOT / 'resource' / 'jianpu-json' / '白版' / '补充本' / '135.json')
                           .read_text(encoding='utf-8'))
        melody = PACK.pitch_seq(PACK.slim_systems(white, [4, 4]))
        self.assertEqual(PACK.pitch_seq(ss), melody[:27] + melody[2:24] + melody[27:])
        self.assertTrue(all(s.get('chords') for s in ss))
        self.assertEqual([c['c'] for c in ss[1]['chords']], ['G', 'Am', 'G', 'Am'])
        # b/815：前两组低声部有独立的应答词，末组共用词；和弦只挂在主旋律上。
        b815 = load_pack('b', '815')
        ss = [s for s in b815['systems'] if s.get('notes')]
        self.assertEqual(len(ss), 30)  # 5 联 × 6 声部行
        for i, s in enumerate(ss[:6]):
            if i % 2 == 0:
                self.assertTrue(s.get('chords'), 'b/815 主旋律行 %d 应有和弦' % i)
                self.assertTrue(s.get('syls'))
            else:
                self.assertFalse(s.get('chords'), 'b/815 低声部行 %d 不应有和弦' % i)
                self.assertTrue(s.get('lowVoice'))
                self.assertEqual(bool(s.get('syls')), i in (1, 3))
        self.assertTrue(''.join(y['c'] for y in ss[1]['syls']).startswith('我是这个宇宙的意义'))

    def test_和弦token不粘连且重复文字层去重(self):
        # 白版相邻和弦字距可小于 12pt（旧按字距拼接会并成 DG/FmBm/AmD7）
        b019 = load_pack('b', '019')
        self.assertEqual([c['c'] for c in b019['systems'][3]['chords']],
                         ['G', 'D', 'G', 'D', 'G'])
        b461 = load_pack('b', '461')
        ch0 = [c['c'] for c in b461['systems'][0]['chords']]
        self.assertIn('F#m', ch0)
        self.assertIn('Bm', ch0)
        self.assertNotIn('FmBm', ch0)
        self.assertNotIn('Fm', ch0)
        # 白版 PDF 重复叠放的和弦文字层（b/467）不应产生 Dmm/重复和弦
        b467 = load_pack('b', '467')
        self.assertEqual([c['c'] for c in b467['systems'][0]['chords']],
                         ['Dm', 'C', 'Dm', 'A7'])
        # rit. 等速度文字不应被当成和弦 token
        b004 = load_pack('b', '004')
        all_ch = [c['c'] for s in b004['systems'] for c in (s.get('chords') or [])]
        self.assertFalse(any('rit' in c or c == '>' for c in all_ch))

    def test_大本连续页白版和弦补齐(self):
        # 旧白版大本 split 只取起始页，续页和弦缺失；从整编本连续页提取后
        # d/181、d/293、d/439 等 27 首补完，全大本 789 首每行都有和弦
        for stem, n_sys in [('181', 24), ('293', 30), ('439', 24)]:
            j = load_pack('d', stem)
            ss = [s for s in j['systems'] if s.get('notes')]
            self.assertEqual(len(ss), n_sys, stem)
            self.assertTrue(all(s.get('chords') for s in ss), 'd/%s 仍有缺和弦行' % stem)
        vf = json.loads((ROOT / 'resource' / 'jianpu-json' / '白版-矢量' / '大本' / '181.json')
                        .read_text(encoding='utf-8'))
        self.assertTrue(all(s.get('chords') for s in vf['systems']))

    def test_新歌颂咏044等白版和弦补全(self):
        # x.pdf 144 页? 实际歌曲 044：旧提取把结尾号伪行当系统、上标 7/m 脱落，
        # 导致第 5 行 C7/G7/Em 错误、第 7 行 C/F/C 整行丢失；修复后全谱有和弦
        x044 = load_pack('x', '044')
        ss = [s for s in x044['systems'] if s.get('notes')]
        self.assertEqual(len(ss), 16)  # 2 联 × 8 行
        self.assertEqual([c['c'] for c in ss[4]['chords']],
                         ['C', 'F', 'C', 'C7', 'G7', 'Em'])
        self.assertEqual([c['c'] for c in ss[6]['chords']], ['C', 'F', 'C'])
        self.assertTrue(''.join(y['c'] for y in ss[6]['syls']).startswith('你怎能唱尽爱'))
        # x/007、x/138 旧提取把同一行拆成多个系统导致空歌词/空和弦，重整后完整
        for stem in ('007', '138'):
            j = load_pack('x', stem)
            ss = [s for s in j['systems'] if s.get('notes')]
            self.assertTrue(all(s.get('chords') for s in ss), 'x/%s 仍有缺和弦行' % stem)
            self.assertTrue(all(s.get('syls') for s in ss), 'x/%s 仍有空歌词行' % stem)

    def test_蓝基回落曲按系统级音高匹配回填白版和弦(self):
        # 白版行数与蓝版不同（逐联反复）时，旧整首前缀对齐会错位漏和弦；
        # b/341、b/824、b/926 等回落曲应全部系统补齐白版和弦
        for letter, stem in [('b', '341'), ('b', '824'), ('b', '926')]:
            j = load_pack(letter, stem)
            ss = [s for s in j['systems'] if s.get('notes')]
            self.assertTrue(all(s.get('chords') for s in ss),
                            '%s/%s 仍有缺和弦系统' % (letter, stem))

    def test_b308_白版正确识别且按三联展开(self):
        """b/308 白版单行多 span（长号/反复）曾被旧提取器错行；修复后应以白版为准"""
        j = load_pack('b', '308')
        ss = [s for s in j['systems'] if s.get('notes')]
        self.assertEqual(len(ss), 18)  # 首联 4 行直接反复，第二、三联各 7 行
        self.assertEqual([c['c'] for c in ss[0]['chords']], ['C', 'F', 'C', 'Dm', 'G'])
        self.assertEqual(''.join(y['c'] for y in ss[0]['syls']),
                         '主每代你有一人如朋友亚伯')
        # 反复尾句按联分给：1 联「班」、2 联「伴无所不谈」、3 联「底坚定不移」
        self.assertEqual(''.join(y['c'] for y in ss[3]['syls']), '班')
        self.assertEqual(''.join(y['c'] for y in ss[7]['syls']), '伴无所不谈')
        self.assertEqual(''.join(y['c'] for y in ss[14]['syls']), '底坚定不移')
        self.assertEqual([len(ss[i]['notes']) for i in (3, 7, 14)], [1, 6, 6])
        # 原谱副歌末尾只有 2、3 房，不能给首联再添一遍，也不能连唱两房。
        self.assertEqual([i for i, s in enumerate(ss) if s.get('chorus')], [8, 15])
        self.assertTrue(all(ss[i].get('chords') for i in (8, 15)))
        self.assertEqual([len(ss[i]['notes']) for i in (10, 17)], [5, 10])
        self.assertEqual([y['i'] for y in ss[17]['syls']], [0, 1, 2, 3, 4, 6, 7, 8, 9])
        self.assertEqual([c['i'] for c in ss[17]['chords']], [2, 4, 9])
        self.assertEqual(ss[17]['slurs'], [{'f': 4, 't': 5, 'dir': 'up'}])
        vts = {v['verse']: v['text'] for v in j.get('verseTexts') or []}
        self.assertIn('伴无所不谈', vts[2])
        self.assertNotIn('底坚定不移', vts[2])
        self.assertIn('底坚定不移', vts[3])
        self.assertNotIn('chorus', j['verseTexts'][0])
        self.assertEqual([v['chorus'] for v in j['verseTexts'][1:]], [0, 1])
        self.assertTrue(j['choruses'][0].endswith('愿此情不移'))
        self.assertEqual(j['choruses'][1], j['choruses'][0] + '坚定不移')

    def test_有副歌时每一联都有副歌(self):
        for letter, stem in [('b', '019'), ('b', '020'), ('b', '015')]:
            j = load_pack(letter, stem)
            ss = [s for s in j['systems'] if s.get('notes')]
            verses = {}
            for s in ss:
                verses.setdefault(s.get('verse'), []).append(s)
            self.assertGreaterEqual(len(verses), 2, stem)
            for v, lst in verses.items():
                self.assertTrue(any(s.get('chorus') for s in lst),
                                '%s 第 %s 联缺副歌' % (stem, v))
        # 白版歌词与白版和弦：b/019 每联副歌文字来自白版、和弦随各联重复
        b19 = load_pack('b', '019')
        chorus_lines = [s for s in b19['systems'] if s.get('chorus')]
        self.assertEqual(len(chorus_lines), 5)
        self.assertTrue(all(s.get('chords') for s in chorus_lines))
        self.assertEqual(len(b19.get('choruses') or []), 1)


class TestDualChordParens(unittest.TestCase):
    def test_双和弦括号写法保留(self):
        root = ROOT / 'src' / 'static' / 'jianpu'
        b246 = load_pack('b', '246')
        self.assertEqual([c['c'] for c in b246['systems'][0]['chords']], ['D(C)', 'Em(Dm)', 'A7(G7)'])
        self.assertIn('F#m(Em)', [c['c'] for c in b246['systems'][1]['chords']])
        b302 = load_pack('b', '302')
        self.assertIn('F6(Dm)', [c['c'] for c in b302['systems'][2]['chords']])
        b846 = load_pack('b', '846')
        self.assertIn('B(7)', [c['c'] for c in b846['systems'][2]['chords']])
        x039 = load_pack('x', '039')
        self.assertIn('(E)', [c['c'] for c in x039['systems'][2]['chords']])
        self.assertIn('G/B', [c['c'] for c in x039['systems'][0]['chords']])
        x139 = load_pack('x', '139')
        self.assertIn('A(7)', [c['c'] for c in x139['systems'][2]['chords']])


class TestTuneRefSongs(unittest.TestCase):
    def test_大本与补充本无整首缺和弦(self):
        bad = []
        for letter in ('d', 'b'):
            songs = load_bundle(letter)
            for stem, j in songs.items():
                ss = [s for s in j.get('systems') or [] if s.get('notes')]
                if not any(s.get('chords') for s in ss):
                    bad.append(stem)
        self.assertEqual(bad, [])

    def test_同调借用和弦曲目(self):
        self.assertIn(('d', '261'), PACK.TUNE_REF_SONGS)
        for letter, stem in [('d', '261'), ('d', '292'), ('d', '379'), ('d', '393'),
                             ('d', '388-2'), ('d', '485-2'), ('d', '717-2')]:
            j = load_pack(letter, stem)
            ss = [s for s in j.get('systems') or [] if s.get('notes')]
            self.assertTrue(any(s.get('chords') for s in ss), stem)
            self.assertTrue(all(s.get('chords') for s in ss), stem)


class TestLyricMatch(unittest.TestCase):
    """tools/match-lyrics.py 歌词匹配（不用歌名）产物与借和弦回归。"""

    def test_复用映射包含歌词匹配补入曲目(self):
        reuse = json.loads((PACK.SRC / '_reuse.json').read_text(encoding='utf-8'))
        for stem in ('042', '059', '064'):
            self.assertIn(stem, reuse['毕业诗歌'])
            j = load_pack('biye', stem)
            self.assertTrue([s for s in j.get('systems') or [] if s.get('notes')], stem)

    def test_歌词匹配借和弦曲目(self):
        ref_p = PACK.SRC / '_chord_ref.json'
        if not ref_p.exists():
            self.skipTest('无 _chord_ref.json')
        refs = json.loads(ref_p.read_text(encoding='utf-8'))
        self.assertGreater(len(refs), 0)
        for tkey, ref in refs.items():
            tl, ts = tkey.split('/', 1)
            sl, ss = ref.split('/', 1)
            self.assertIn(sl, PACK.LETTER_MAP)
            j = load_pack(tl, ts)
            src = load_pack(sl, ss)
            ss_t = [s for s in j.get('systems') or [] if s.get('notes')]
            self.assertTrue(any(s.get('chords') for s in ss_t), tkey)
            self.assertTrue(any(s.get('chords') for s in src.get('systems') or []), ref)
            self.assertIn('tune-ref', j['chordInfo']['src'], tkey)
            self.assertEqual(j['chordInfo']['suspect'], [], tkey)

    def test_同曲借和弦不覆盖已有和弦(self):
        # q/003 已有原谱和弦（vj 来源），不在借和弦目标内
        refs = json.loads((PACK.SRC / '_chord_ref.json').read_text(encoding='utf-8'))
        self.assertNotIn('q/003', refs)
        self.assertNotIn('d/001', refs)


if __name__ == '__main__':
    unittest.main()
