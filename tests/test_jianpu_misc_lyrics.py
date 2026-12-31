"""按蓝版提取文件回放校对；无需 PDF、旧版安装包或第三方转换库。"""
import json
import runpy
import sys
import unittest
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import jianpu_misc_lyrics as misc


def text(row):
    return ''.join(x['c'] for x in row.get('syls', []))


class TestMiscLyrics(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # 这批蓝谱仅有两种需要转简的字；其余瘦身逻辑沿用打包器。
        conv = SimpleNamespace(convert=lambda s, lang: s.translate(str.maketrans('祕聲', '秘声')))
        with patch.dict(sys.modules, zhconv=conv):
            slim = runpy.run_path(str(ROOT / 'tools/pack-jianpu.py'))['slim_systems']
        cls.scores = {}
        for key in misc._BASE:
            category, stem = key.split('/')
            book = '毕业诗歌' if category == 'biye' else '唱诗人选辑'
            path = ROOT / 'resource/jianpu-json/蓝版' / book / (stem + '.json')
            source = json.loads(path.read_text(encoding='utf-8'))
            rows = slim(source, source['meta']['time'])
            if stem == '013':  # 原打包器按页补联号
                for i, row in enumerate(rows):
                    row['verse'] = i // 6 + 1
            cls.scores[key] = {'systems': rows}

    def fixed(self, key):
        song = deepcopy(self.scores[key])
        origins = misc.apply(key, song, '')
        self.assertIsNotNone(origins, key)
        return song['systems']

    def test_all_old_scores_and_idempotence(self):
        self.assertEqual(len(self.scores), 16)
        self.assertEqual(text(self.fixed('biye/001')[16]), '同作肢体相互提携爱里同建造灵中共勉励')
        for key, source in self.scores.items():
            with self.subTest(key=key):
                rows = self.fixed(key)
                for row in rows:
                    ids = [s['i'] for s in row.get('syls', [])]
                    self.assertEqual(ids, sorted(set(ids)))
                    for i in ids:
                        self.assertGreaterEqual(i, 0)
                        self.assertNotEqual(row['notes'][i]['n'], 0)
                song = {'systems': deepcopy(rows)}
                self.assertIsNone(misc.apply(key, song, ''))
                self.assertEqual(song['systems'], rows)
                other = deepcopy(source)
                other['systems'][-1]['syls'][0]['c'] = '改'
                before = deepcopy(other)
                self.assertIsNone(misc.apply(key, other, ''))
                self.assertEqual(other, before)

    def test_040_repeat_and_voltas(self):
        key = 'biye/040'
        song = deepcopy(self.scores[key])
        origins = misc.apply(key, song, '')
        self.assertEqual(origins, [*range(8), 5, 6, 7, *range(8, 15), 12, 13, 14])
        rows = song['systems']
        self.assertFalse(text(rows[0]))
        for j in (5, 15):
            self.assertTrue(text(rows[j]).startswith('主耶稣我愿让你'))
            self.assertIn('复活的生命', text(rows[j + 1]))
            self.assertEqual(text(rows[j + 2]), '全地作耶稣的见证主耶稣')
            self.assertTrue(text(rows[j + 3]).startswith('我们是你新妇'))
            self.assertIn('复活的能力', text(rows[j + 4]))
            self.assertEqual(text(rows[j + 5]), '今时代完成神经纶')
            self.assertEqual(rows[j + 5]['syls'][0]['i'], 0)
            self.assertEqual(len(rows[j + 5]['notes']), 8)
            self.assertEqual(rows[j + 3]['syls'][0]['i'], 0)
            self.assertEqual(rows[j]['notes'][11]['n'], 0)
            self.assertEqual(rows[j + 3]['notes'][8]['n'], 0)
            self.assertEqual(sum(n['d'] for n in rows[j]['notes'][9:18]), 4)

    def test_058_stanzas(self):
        rows = self.fixed('biye/058')
        self.assertEqual([r['verse'] for r in rows], [v for v in range(1, 5) for _ in range(6)])
        self.assertEqual([i for i, r in enumerate(rows) if r.get('chorus')], [3, 9, 15, 21])
        self.assertTrue(text(rows[0]).startswith('时局递迁'))
        self.assertTrue(text(rows[6]).endswith('新人创造成于十架妙哉'))
        self.assertTrue(text(rows[-1]).endswith('迎你荣耀归回'))

    def test_labels_and_footers(self):
        self.assertEqual(text(self.fixed('xuanji/2_03')[3]), '没有己意没有猜忌必得祝福无量丰富')
        self.assertEqual(text(self.fixed('xuanji/2_11')[-1]), '我们可经历尽享祂的自己')
        self.assertEqual(text(self.fixed('xuanji/3_03')[8]), '全献给你愿一生全献给你')
        self.assertTrue(text(self.fixed('biye/025')[18]).startswith('望断一切'))
        self.assertTrue(text(self.fixed('biye/084')[-1]).startswith('定睛于你'))
        song = deepcopy(self.scores['xuanji/1_06'])
        self.assertEqual(misc.apply('xuanji/1_06', song, ''), [i for i in range(28) if i % 7])
        self.assertEqual([row['verse'] for row in song['systems']], [i // 6 + 1 for i in range(24)])
        self.assertTrue(all(map(text, song['systems'])))

    def test_missing_notes_and_anchors(self):
        for key, j, pos, duration, bars in (
            ('biye/024', 4, 2, 2, [2, 6, 8, 12, 14]),
            ('biye/028', 5, 15, 1, [3, 7, 10, 14, 16]),
            ('xuanji/1_08', 4, 4, 0.5, [2, 9, 15]),
            ('xuanji/1_08', 5, 13, 0.5, [2, 10]),
            ('xuanji/1_09', 3, 11, 3, [3, 7, 11, 15, 16]),
        ):
            song = deepcopy(self.scores[key])
            old = song['systems'][j]
            old['chords'] = [{'c': 'G', 'i': 0}, {'c': 'D', 'i': len(old['notes']) - 1}]
            misc.apply(key, song, '')
            row = song['systems'][j]
            note = row['notes'][pos]
            self.assertEqual((note['n'], note['o'], note['d']), (5, 1, duration))
            self.assertEqual([b['at'] for b in row['bars']], bars)
            self.assertEqual(text(old), text(row))
            self.assertEqual(row['chords'], [{'c': 'G', 'i': 0},
                                             {'c': 'D', 'i': len(row['notes']) - 1 - (key == 'biye/028')}])
        self.assertEqual([m['i'] for m in self.fixed('biye/024')[4]['marks']], [4, 10])
        song = deepcopy(self.scores['xuanji/3_03'])
        song['systems'][3]['chords'] = [{'c': 'Bb', 'i': 16}, {'c': 'Eb', 'i': 16}]
        misc.apply('xuanji/3_03', song, '')
        row = song['systems'][3]
        self.assertEqual(row['syls'][-1], {'i': 17, 'c': '益'})
        self.assertEqual(row['chords'], [{'c': 'Bb', 'i': 16}, {'c': 'Eb', 'i': 17}])
        self.assertEqual(row['slurs'], [{'f': 17, 't': 18, 'dir': 'up'}])
