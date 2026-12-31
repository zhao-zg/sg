"""儿童简谱校勘：可在旧版或重新打包后的曲库上运行。"""
import copy
import json
from pathlib import Path
import re
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import jianpu_children_lyrics as children


def text(row):
    return ''.join(x['c'] for x in row.get('syls', []))


class ChildrenLyricsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        static = ROOT / 'src/static'
        cls.songs = json.loads((static / 'jianpu/e.json').read_bytes())['songs']
        index = json.loads((static / 'songs/儿童诗歌.json').read_bytes())['songs']
        cls.lyrics = {x['noStr']: x.get('lyrics', '') for x in index}
        for k in children._ROWS:
            children.apply('e/' + k, cls.songs[k], cls.lyrics[k])

    def test_positions(self):
        self.assertEqual(set(children._SOURCE), set(children._ROWS))
        for k, lines in children._ROWS.items():
            rows = self.songs[k]['systems']
            for i, line in lines.items():
                with self.subTest(k=k, i=i):
                    row = rows[i]
                    self.assertEqual(text(row), line.replace('_', ''))
                    cells = {x['i']: x['c'] for x in row.get('syls', [])}
                    self.assertEqual(len(cells), len(row.get('syls', [])))
                    actual = ''.join(cells.get(j, '_') for j in range(len(row['notes'])))
                    self.assertEqual(actual, line or '_' * len(row['notes']))
                    if k not in ('902', '907'):
                        self.assertTrue(all(row['notes'][j]['n'] for j in cells))

    def test_repeats_and_voices(self):
        for k in ('510', '1231', '1026', '121', '606', '809'):
            printed = ''.join(map(text, self.songs[k]['systems']))
            lyrics = re.sub(r'^\(.*?节\)', '', self.lyrics[k])
            self.assertEqual(printed, re.sub('[^一-龥]', '', lyrics), k)
        self.assertEqual([r['verse'] for r in self.songs['1231']['systems']], [1, 1, 2, 2])
        self.assertEqual(text(self.songs['011']['systems'][1]), '有神形象并有神样式')
        self.assertEqual(text(self.songs['902']['systems'][2]), '召会真可爱满有主同在')

    def test_restored_notes(self):
        for k, i, pitches in [('718', 1, '3121617653312553221'), ('834', 0, '34531211772342717655'),
                              ('907', 2, '54566547240004765231'), ('914', 0, '555650322116711765'),
                              ('1029', 3, '164653262511'), ('1032', 3, '1332362335232311'),
                              ('1101', 3, '5512354321')]:
            r = self.songs[k]['systems'][i]
            self.assertEqual(''.join(str(n['n']) for n in r['notes']), pitches)
            self.assertTrue(all(c['i'] < len(pitches) for c in r.get('chords', [])))
            self.assertTrue(all(s['f'] < s['t'] < len(pitches) for s in r.get('slurs', [])))
        tail = self.songs['1101']['systems'][-1]
        self.assertEqual([b['at'] for b in tail['bars']], [7, 10])
        self.assertEqual(sum(n['d'] for n in tail['notes']), 8)

    def test_shared_lyrics_and_meter(self):
        for key, low in children.LOW_VOICES.items():
            rows = self.songs[key[2:]]['systems']
            for i in low:
                self.assertTrue(text(rows[i - 1]))
                self.assertFalse(text(rows[i]))
                self.assertEqual(sum(n['d'] for n in rows[i]['notes']),
                                 sum(n['d'] for n in rows[i - 1]['notes']))
        for i in (5, 9):
            row = self.songs['121']['systems'][i]
            a, b = [x['at'] for x in row['bars'][:2]]
            self.assertEqual(sum(n['d'] for n in row['notes'][a:b]), 4)
            self.assertEqual(row['notes'][b - 1], {'n': 4, 'o': -1, 'd': 2.0, 'hold': 1})
        row = self.songs['809']['systems'][0]
        self.assertEqual(row['notes'][10], {'n': 2, 'o': -1, 'u': 1, 'd': .5})
        self.assertEqual(sum(n['d'] for n in row['notes'][8:12]), 4)
        self.assertEqual([s['i'] for s in row['syls'] if s['c'] == '也'], [10])

    def test_guard_and_partial_reprise(self):
        # 从展开版还原反复段，独立验证来源映射及旧谱/歌词保护，无需 git 历史。
        song = {'systems': copy.deepcopy(self.songs['510']['systems'][2:])}
        original = copy.deepcopy(song)
        lyrics = self.lyrics['510']
        with patch.dict(children._SOURCE, {'510': children._fingerprint(song['systems'], lyrics)}):
            self.assertIsNone(children.apply('e/510', song, lyrics + '新词'))
            self.assertIsNone(children.apply('q/510', song, lyrics))
            self.assertEqual(song, original)
            self.assertEqual(children.apply('e/510', song, lyrics), [0, 1, 0, 1, 2, 3])
            self.assertIsNone(children.apply('e/510', song, lyrics))
        self.assertEqual(song['systems'][1]['notes'], original['systems'][1]['notes'][:6])
        self.assertEqual(song['systems'][1]['chords'], original['systems'][1]['chords'][:2])
        self.assertEqual(song['systems'][3]['chords'], original['systems'][1]['chords'])
