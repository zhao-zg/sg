"""青年白版人工校表的回归，不依赖当前静态曲集是否已经打包。"""
from copy import deepcopy
import sys
from pathlib import Path
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import jianpu_q_lyrics as q


class YouthPositionsTest(unittest.TestCase):
    def fixture(self, key):
        record = deepcopy(q._positions()[key])
        rows = [line for verse in record['verses']
                for line in verse.split() + record.get('chorus', '').split()]
        if key == 'q/151':
            rows = rows[:4]
        if key == 'q/149':
            del rows[8:10]
        if key == 'q/127':
            rows = [('.' * 23 if line == '_' else line) for line in rows]
        song = {'systems': [{'notes': [{'n': 1, 'd': 0.5} for _ in row],
                             'bars': [{'at': len(row)}]} for row in rows]}
        return record, song

    def test_ocr_and_stale_protection(self):
        key = 'q/127'
        record, song = self.fixture(key)
        note = song['systems'][2]['notes'][3]
        note.update(n=0, o=-1)
        record['signature'] = q._signature(song, '词')
        with patch.object(q, '_positions', return_value={key: record}):
            old = deepcopy(song)
            self.assertIsNone(q.apply(key, song, '新词'))
            self.assertEqual(song, old)
            note['n'] = 5
            self.assertIsNone(q.apply(key, song, '词'))
            note['n'] = 0
            self.assertEqual(q.apply(key, song, '词'), list(range(36)))
            self.assertEqual(note['n'], 0)
            self.assertEqual(song['systems'][2]['notes'][3], {'n': 6, 'd': 0.5, 'o': -1})
            self.assertEqual(song['systems'][4]['syls'][0], {'i': 1, 'c': '锡'})
            for i in (5, 6):
                self.assertNotIn('syls', song['systems'][i])
                self.assertEqual(sum(n.get('trip', 0) for n in song['systems'][i]['notes']), 9)
            self.assertIsNone(q.apply(key, song, '词'))

    def test_repeats(self):
        for key, order in [('q/151', list(range(4)) * 2),
                           ('q/149', list(range(8)) + [4, 5, 8, 9])]:
            record, song = self.fixture(key)
            record['signature'] = q._signature(song, '词')
            with patch.object(q, '_positions', return_value={key: record}):
                self.assertEqual(q.apply(key, song, '词'), order)
            rows = song['systems']
            text = ''.join(x['c'] for r in rows for x in r['syls'])
            if key == 'q/151':
                self.assertEqual(rows[4]['verse'], 2)
                self.assertIn('与喜乐的人要同乐', text)
            else:
                self.assertEqual(text.count('耶和华求你听我祷告'), 2)
                self.assertNotIn('耶和耶和', text)

    def test_page_anchors(self):
        records = q._positions()
        self.assertEqual(len(records), 28)
        self.assertTrue(records['q/205']['verses'][0].startswith('一位耶..稣'))
        self.assertTrue(records['q/119']['verses'][0].split()[-1].startswith('愧'))
        for verse in records['q/141']['verses']:
            self.assertTrue(verse.endswith('.同在片刻情深的时'))
        self.assertIn('永恒的真理哦耶稣我爱你', records['q/152']['verses'][0])
        self.assertIn('单单事奉神', records['q/259']['verses'][0])
