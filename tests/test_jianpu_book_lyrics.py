"""三册复识字位的回归，不要求本机有原始 PDF、旧版合集或可选解码库。"""
import copy
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import jianpu_book_lyrics as book


def _row(verse, notes, text=''):
    return {'verse': verse, 'notes': [{'n': int(n)} for n in notes],
            'syls': [{'c': c, 'i': i} for i, c in enumerate(text)]}


class TestBookLyrics(unittest.TestCase):
    def setUp(self):
        self.song = {'systems': [_row(1, '321', '甲乙'), _row(1, '015', '旧'),
                                 _row(2, '321', '甲乙'), _row(2, '015', '旧')],
                     'verseTexts': [], 'choruses': ['旧']}
        self.fix = {'check': book._fingerprint(self.song['systems'], '原词'),
                    'rows': {'0': '甲.乙', '1': '.副歌', '2': '丙.丁'},
                    'omit': [3], 'cut': 2}
        ctx = patch.object(book, '_positions', return_value={'b/test': self.fix})
        ctx.start()
        self.addCleanup(ctx.stop)

    def test_positions_and_origin_mapping(self):
        before = copy.deepcopy(self.song)
        self.assertEqual(book.apply('b/test', self.song, '原词'), [0, 1, 2])
        rows = self.song['systems']
        self.assertEqual(rows[1]['syls'], [{'c': '副', 'i': 1}, {'c': '歌', 'i': 2}])
        self.assertTrue(rows[1]['chorus'])
        self.assertEqual(self.song['verseTexts'], [{'verse': 1, 'text': '甲乙', 'chorus': 0},
                                                   {'verse': 2, 'text': '丙丁'}])
        self.assertEqual(self.song['choruses'], ['副歌'])
        self.assertEqual([r['notes'] for r in rows], [r['notes'] for r in before['systems'][:3]])
        self.assertIsNone(book.apply('b/test', self.song, '原词'))

    def test_no_partial_update(self):
        for change in ('lyrics', 'note', 'syls', 'chord', 'rest'):
            with self.subTest(change=change):
                song = copy.deepcopy(self.song)
                last = song['systems'][-1]
                if change == 'note':
                    last['notes'][1]['n'] = 2
                if change == 'syls':
                    last['syls'][0]['c'] = '新'
                if change == 'chord':
                    last['chords'] = [{'i': 1, 'c': 'C'}]
                if change == 'rest':
                    self.fix['rows']['1'] = '副歌'
                original = copy.deepcopy(song)
                self.assertIsNone(book.apply('b/test', song, '新词' if change == 'lyrics' else '原词'))
                self.assertEqual(original, song)


class TestBookPositions(unittest.TestCase):
    def test_meter_header_and_echo(self):
        rows = [_row(j // 7 + 1, '1' * 19, '知足') for j in range(28)]
        for j in range(0, 28, 7):
            rows[j] = _row(rows[j]['verse'], '44', '知足')
        song = {'systems': rows}
        with patch.object(book, '_fingerprint', return_value=book._positions()['c/007']['check']):
            rows[0]['chords'] = [{'c': 'D', 'i': 0}]
            self.assertIsNone(book.apply('c/007', song, ''))
            del rows[0]['chords']
            self.assertEqual(book.apply('c/007', song, ''), [j for j in range(28) if j % 7])
            self.assertEqual(len(song['systems']), 24)
        song = {'systems': [_row(1, '555005', '赞美主哦'), _row(1, '555', '赞美主'),
                            _row(2, '133', '荣耀归')], 'verseTexts': []}
        book._sync_cards(song, 'echo')
        self.assertEqual([v['text'] for v in song['verseTexts']], ['赞美主赞美主哦', '荣耀归'])

    def test_c010_tied_ending(self):
        rows = [_row(1, '3') for _ in range(9)]
        rows[3] = _row(2, '35021611343232122')
        rows[3].update(openEnd=True, bars=[{'at': i, 't': 'bar'} for i in (2, 8, 11, 14)],
                       chords=[{'c': 'Bb', 'i': 16}, {'c': 'Eb', 'i': 16}])
        rows[8] = _row(3, '32213555345322171')
        song = {'systems': rows}
        before = copy.deepcopy(rows)
        with patch.object(book, '_fingerprint', return_value=book._positions()['c/010']['check']):
            self.assertEqual(book.apply('c/010', song, ''), list(range(9)))
            self.assertIsNone(book.apply('c/010', song, ''))
        self.assertEqual(rows, before)
        row = song['systems'][3]
        self.assertEqual(row['notes'][17:], [{'n': 1, 'd': 4, 'hold': 3}, {'n': 1, 'd': 1}])
        self.assertEqual([b['at'] for b in row['bars']], [2, 8, 11, 14, 16, 17, 18])
        self.assertEqual(row['slurs'], [{'f': 17, 't': 18, 'dir': 'up'}])
        self.assertEqual(row['chords'], [{'c': 'Bb', 'i': 16}, {'c': 'Eb', 'i': 17}])
        self.assertEqual(row['syls'][-2:], [{'c': '无', 'i': 16}, {'c': '益', 'i': 17}])

    def test_printed_examples(self):
        data = book._positions()
        self.assertNotIn('x/086', data)
        self.assertNotIn('c/034', data)
        self.assertEqual(data['c/052']['rows']['0'], '应当宣扬..尽力宣扬')
        self.assertEqual(data['b/857']['rows']['1'], '....宣扬主话使国度来临....宣扬主话直到')
        self.assertEqual(data['b/820']['rows']['0'], '哦.你今在何处天天奔波又忙碌却是虚空虚空')
        self.assertEqual(data['x/014']['rows']['3'], '呼喊主名得救恩享自.由')
        self.assertEqual(data['x/118']['rows']['7'], '主里来相聚.神人同安居')
        self.assertIn('知识果子不能随意吃', data['b/251']['rows']['6'])
        self.assertIn('第一声呼', data['x/045']['rows']['2'])
        self.assertNotIn('译自', ''.join(''.join(line) for x in data.values() for line in x['rows'].values()))


if __name__ == '__main__':
    unittest.main()
