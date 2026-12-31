"""蓝版校勘回归，不依赖旧版打包文件、PDF 或本地字体库。"""
from copy import deepcopy
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import jianpu_blue_lyrics as blue


def words(row):
    return ''.join(s['c'] for s in row['syls'])


class BlueTest(unittest.TestCase):
    def test_stale_and_idempotent(self):
        song = {'systems': [{'notes': [{'n': 5}, {'n': 0}, {'n': 2}],
                            'syls': [{'c': '同', 'i': 0}, {'c': '行', 'i': 1}]}]}
        entry = {'signature': blue.signature(song, '同行'), 'rows': [[0, '02']]}
        with patch.object(blue, '_positions', return_value={'d/test': entry}):
            for key, lyrics in [('q/001', '同行'), ('d/test', '不同版本')]:
                before = deepcopy(song)
                self.assertIsNone(blue.apply(key, song, lyrics))
                self.assertEqual(song, before)
            changed = deepcopy(song)
            changed['systems'][0]['notes'][0]['n'] = 1
            self.assertIsNone(blue.apply('d/test', changed, '同行'))
            self.assertEqual(blue.apply('d/test', song, '同行'), [0])
            self.assertEqual(song['systems'][0]['syls'][-1], {'c': '行', 'i': 2})
            self.assertIsNone(blue.apply('d/test', song, '同行'))

    def test_original_baselines(self):
        # 校对位置表本身：不是两行按 x 交错，也不能把有词低声部删去。
        for key, index, text in [('d/358', 1, '借恩得救何荣耀竟然能与祂一样'),
                                 ('q/261', 4, '有时四围干渴清凉何其难得'),
                                 ('q/244', 6, '是我家是神家'),
                                 ('q/244', 8, '活神召会赞美祂')]:
            record = next(row for row in blue._positions()[key]['rows'] if row[0] == index)
            self.assertEqual(record[2], text)
        for key in ['d/485', 'd/717', 'q/237', 'q/148', 'q/-4']:
            self.assertNotIn(key, blue._positions())

    def test_alternate_endings(self):
        key = 'd/735'
        song = {'systems': [{'notes': [{'n': 1} for _ in range(size)], 'chords': [{'c': 'C', 'i': 0}]}
                            for size in [19, 19, 19, 19, 10] * 3]}
        with patch.object(blue, 'signature', return_value=blue._positions()[key]['signature']):
            mapping = blue.apply(key, song, '')
        self.assertEqual(mapping[:7], [0, 1, 2, 3, 4, 3, 4])
        self.assertEqual(len(mapping), 21)
        rows = song['systems']
        self.assertEqual(words(rows[3]) + words(rows[4]), '爱救了我爱救了我当我在罪中落泊爱救了我')
        self.assertEqual(words(rows[5]) + words(rows[6]), '爱救了我爱救了我当我在世界活着爱救了我')
        self.assertEqual([s['i'] for s in rows[6]['syls']], [0, 1, 2, 3])
        for i in (4, 6):
            self.assertEqual(len(rows[i]['notes']), 5)
            self.assertEqual(rows[i]['slurs'], [{'f': 3, 't': 4, 'dir': 'up'}])
        self.assertIsNot(rows[3]['chords'], rows[5]['chords'])

    def test_missing_pickups(self):
        row = {'notes': [{'n': int(n)} for n in '06712327560671232755'],
               'bars': [{'at': i} for i in (3, 9, 13, 19)],
               'slurs': [{'f': 4, 't': 5}, {'f': 7, 't': 8}, {'f': 14, 't': 18}]}
        repaired = blue._repair('q/133', 0, row)
        self.assertEqual(len(row['notes']), 20)
        for i in [1, 12]:
            self.assertEqual(repaired['notes'][i], {'n': 3, 'o': -1, 'u': 1, 'd': 0.5})
        self.assertEqual([s['at'] for s in repaired['bars']], [4, 10, 15, 21])
        self.assertEqual([(s['f'], s['t']) for s in repaired['slurs']],
                         [(5, 6), (8, 9), (16, 17), (19, 20)])

    def test_mixed_font_notes(self):
        row = {'notes': [{'n': int(n)} for n in '55112305120'],
               'bars': [{'at': i} for i in (5, 6, 9, 9)],
               'chords': [{'c': 'F', 'i': 5}, {'c': 'C', 'i': 9}]}
        repaired = blue._repair('q/234', 5, row)
        entry = next(r for r in blue._positions()['q/234']['rows'] if r[0] == 5)
        blue._place(repaired, *entry[1:])
        self.assertEqual(words(repaired), '就在我们身上主啊使我更爱你')
        self.assertEqual(''.join(str(n['n']) for n in repaired['notes']), '0551123051556620')
        self.assertEqual(repaired['chords'], [{'c': 'F', 'i': 6}, {'c': 'C', 'i': 14}])
        self.assertEqual(row['chords'][1]['i'], 9)
        self.assertEqual([s['at'] for s in repaired['bars']], [6, 7, 11, 14])

    def test_cross_bar_low_notes(self):
        row = {'notes': [{'n': int(n)} for n in '3404456566667076766'],
               'bars': [{'at': i} for i in (1, 4, 8, 12, 17, 18)],
               'chords': [{'c': 'Bb', 'i': 4}],
               'slurs': [{'f': 5, 't': 6, 'dir': 'up'}]}
        repaired = blue._repair('q/131', 5, row)
        self.assertEqual([n['n'] for n in repaired['notes'][4:7]], [3, 2, 3])
        self.assertEqual(repaired['bars'][1]['at'], 6)
        self.assertEqual(repaired['chords'][0]['i'], 7)
        self.assertEqual(repaired['slurs'][0], {'f': 8, 't': 9, 'dir': 'up'})

    def test_wedding_refrain(self):
        key = 'q/-1'
        song = {'systems': [{'notes': [{'n': 3}] * size, 'bars': [{'at': size}],
                            'chords': [{'c': 'B', 'i': 17}, {'c': 'E', 'i': 19}]}
                            for size in [20, 23, 21, 21] * 4]}
        with patch.object(blue, 'signature', return_value=blue._positions()[key]['signature']):
            self.assertEqual(blue.apply(key, song, ''), list(range(16)))
        for i, ending in enumerate(['歌唱多快乐', '正是主祝福', '神甚为祝福', '心已被主夺']):
            first, _, chorus, last = song['systems'][4*i:4*i+4]
            self.assertEqual(words(first)[-5:], ending)
            self.assertEqual(first['notes'][-2]['acc'], '#')
            self.assertEqual(first['bars'][-1]['at'], 23)
            self.assertEqual([c['i'] for c in first['chords']], [18, 22])
            self.assertTrue(chorus['chorus'])
            self.assertEqual(words(last), '赞美吧姊妹欢呼吧弟兄良人佳偶相配神人都满足')

    def test_flying_and_new_way(self):
        def repair(key, i, digits, bars, text, marks=None):
            row = {'notes': [{'n': int(n)} for n in digits], 'bars': [{'at': j} for j in bars],
                   'marks': marks or [], 'syls': [{'c': c} for c in text]}
            fixed = blue._repair(key, i, row)
            record = next(r for r in blue._positions()[key]['rows'] if r[0] == i)
            blue._place(fixed, *record[1:])
            return fixed

        first = repair('q/064', 6, '0034567156715565455', [4, 8, 9, 13, 14, 18],
                       '我今有何等荣景怀抱雄心国度福音', [{'i': 6}])
        second = repair('q/064', 7, '3434234621751051205', [1, 4, 6, 10, 12, 16],
                        '如生命种子就要百倍结实我去是奴仆使')
        for row, i, c, n in ((first, 9, '怀', 1), (first, 15, '国', 1), (second, 5, '就', 2)):
            self.assertIn({'i': i, 'c': c}, row['syls'])
            self.assertEqual((row['notes'][i]['n'], row['notes'][i]['o']), (n, -1))
        self.assertIn('透出我出永远', blue._positions()['q/064']['rows'][-1][2])
        way = repair('q/225', 4, '555653111216555653332', [6, 12, 18, 21],
                     '召会生活乃是今日的伊甸园我们身在其中真欢乐无限')
        self.assertEqual(way['notes'][21]['acc'], '#')
        self.assertNotIn('acc', way['notes'][22])
        self.assertIn('新人都乐留下', blue._positions()['q/225']['rows'][2][2])

    def test_hymnal_missing_notes(self):
        for key, melody, bars, expected in [
                ('d/056', '232365323432365', [3, 7, 12, 15], '23432365323432365'),
                ('d/081', '51321721765172', [2, 6, 10, 14, 14], '513217217651721'),
                ('d/210', '55531653334543', [2, 6, 10, 13], '555316533342543'),
                ('d/442', '176535561113321', [3, 7, 11, 14, 15], '1765355611153321'),
                ('d/457', '712232123123344433321', [2, 8, 11, 13, 16, 20, 21], '712232123123355544433321'),
                ('d/550', '3431566432121710', [5, 8, 14, 16], '35431566432121710'),
                ('d/667', '555653111216555653332', [6, 12, 18, 21], '55565311121655565333212'),
                ('d/772', '1113153765710', [3, 7, 11, 13], '1113153765710')]:
            row = {'notes': [{'n': int(n)} for n in melody], 'bars': [{'at': j} for j in bars]}
            for i, indices in blue._positions()[key]['rows']:
                repaired = blue._repair(key, i, row)
                self.assertEqual(''.join(str(n['n']) for n in repaired['notes']), expected)
                blue._place(repaired, indices, '字' * len(indices))

    def test_detached_rests_and_meter(self):
        for key, count, dropped, targets in [
                ('q/056', 28, [0, 7, 14, 21], []),
                ('q/122', 24, [3, 9, 15, 21], [2, 8, 14, 20]),
                ('q/267', 32, [21, 28], [22, 29])]:
            bar = 1 if key == 'q/267' else 2
            rows = [{'notes': [{'n': 1}, {'n': 5}], 'bars': [{'at': bar}]} for _ in range(count)]
            for i in dropped:
                rows[i] = {'notes': [{'n': 4}] * 2 if not targets else [{'n': 0, 'r': 1}]}
            song = {'systems': rows}
            with patch.object(blue, 'signature', return_value=blue._positions()[key]['signature']):
                mapping = blue.apply(key, song, '')
            self.assertEqual(mapping, [i for i in range(count) if i not in dropped])
            for i in targets:
                row = song['systems'][mapping.index(i)]
                self.assertEqual([n['n'] for n in row['notes']], [1, 5, 0])
                self.assertEqual(row['bars'][0]['at'], 3 if key == 'q/122' else 1)


if __name__ == '__main__':
    unittest.main()
