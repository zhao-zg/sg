# -*- coding: utf-8 -*-
"""和弦推测（chord_infer）纯函数单测。运行：python -X utf8 tests/test_chord_infer.py"""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for p in (ROOT / 'tools', ROOT / '.temp' / 'pylibs'):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

import chord_infer as CI


class TestChordUtils(unittest.TestCase):
    def test_parse_and_quality(self):
        self.assertEqual(CI.parse_chord('Gm7'), (7, 'm7'))
        self.assertEqual(CI.qual(''), 'M')
        self.assertEqual(CI.qual('m'), 'm')
        self.assertEqual(CI.qual('7'), '7')
        self.assertEqual(CI.qual('m7'), 'm7')
        self.assertEqual(CI.qual('maj7'), 'maj7')
        self.assertEqual(CI.qual('m7b5'), 'm')      # 容错归小和弦
        self.assertEqual(CI.qual('7sus4'), '7sus4')
        self.assertEqual(CI.qual('E7'), '7')        # 噪声容错

    def test_label_spelling(self):
        self.assertEqual(CI.chord_label(10, 'M', True), 'Bb')
        self.assertEqual(CI.chord_label(10, 'M', False), 'A#')
        self.assertEqual(CI.chord_label(7, '7', False), 'G7')
        self.assertEqual(CI.chord_label(9, 'm', True), 'Am')

    def test_chord_tones(self):
        self.assertEqual(sorted(CI.chord_tones(0, 'M')), [0, 4, 7])
        self.assertEqual(sorted(CI.chord_tones(0, 'm')), [0, 3, 7])
        self.assertEqual(sorted(CI.chord_tones(7, '7')), [2, 5, 7, 11])
        self.assertEqual(sorted(CI.chord_tones(11, 'dim')), [2, 5, 11])

    def test_key_pc(self):
        self.assertEqual(CI.key_pc('bE'), 3)
        self.assertEqual(CI.key_pc('G'), 7)
        self.assertEqual(CI.key_pc('Bb'), 10)


def _note(n=1, d=1.0):
    return {'n': n, 'd': d}


class TestBars(unittest.TestCase):
    def test_bars_from_at(self):
        song = {'meta': {'time': [4, 4]},
                'systems': [{'notes': [_note(1, 1.0)] * 8,
                             'bars': [{'at': 4, 't': 'bar'}, {'at': 8, 't': 'bar'}]}]}
        out, bl = CI.bars_of(song)
        self.assertEqual(bl, 4.0)
        self.assertEqual([(a, b, g) for _, a, b, g in out], [(0, 4, True), (4, 8, True)])

    def test_grid_fallback(self):
        song = {'meta': {'time': [3, 4]},
                'systems': [{'notes': [_note(1, 1.0)] * 6, 'bars': []}]}
        out, bl = CI.bars_of(song)
        self.assertEqual(bl, 3.0)
        self.assertTrue(all(g for *_, g in out))
        self.assertEqual(len(out), 2)
        self.assertEqual([(a, b) for _, a, b, _ in out], [(0, 3), (3, 6)])


class TestEffectiveKey(unittest.TestCase):
    def test_key_from_progression(self):
        song = {'meta': {'time': [4, 4], 'key': 'D', 'mode': '大调'},
                'systems': [{'notes': [_note(1, 1.0)] * 8,
                             'bars': [{'at': 4, 't': 'bar'}],
                             'chords': [{'c': 'C', 'i': 0}, {'c': 'G', 'i': 4}, {'c': 'C', 'i': 8}]}]}
        # 旋律/印刷和弦实际都在 C 大调（C→G→C），meta.key D 是历史脏数据 → 应估计出 C 大调
        info = CI.song_bar_seq(song)
        self.assertEqual(info['key'], 0)
        self.assertEqual(info['mode'], '大调')
        self.assertTrue(info['clean'])


if __name__ == '__main__':
    unittest.main(verbosity=2)