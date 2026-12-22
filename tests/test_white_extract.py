# -*- coding: utf-8 -*-
"""白版提取 v2 单测：和弦语法 + 对齐（整首/分节/部分）。运行：python -X utf8 tests/test_white_extract.py"""
import importlib.util
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for p in (ROOT / 'tools', ROOT / '.temp' / 'pylibs'):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from white_extract import chord_grammar as G


def _load_pack():
    spec = importlib.util.spec_from_file_location('pack_jianpu', ROOT / 'tools' / 'pack-jianpu.py')
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


P = _load_pack()


def _sys(notes, chords=None, **kw):
    s = {'notes': [{'n': n, 'o': o} for n, o in notes], **kw}
    if chords:
        s['chords'] = chords
    return s


class TestChordGrammar(unittest.TestCase):
    def test_valid(self):
        good = ['A', 'Am', 'A7', 'Am7', 'Asus4', 'A7sus4', 'Aadd9', 'Am7b5', 'C/E', 'C#m7',
                'Cmaj7#11', 'C6', 'C9', 'C5', 'Cdim7', 'F#m', 'Ab7', 'Bb', 'Dm', 'G7']
        for c in good:
            self.assertTrue(G.valid_chord(c), c)

    def test_invalid_noise(self):
        bad = ['Dmmm', 'G7m7', 'G7m71', 'eM', 'd', 'A1', '#', 'AmD', 'G7m', 'EMm']
        for c in bad:
            self.assertFalse(G.valid_chord(c), c)

    def test_parse_token(self):
        self.assertEqual(G.parse_token('bB')[0]['c'], 'Bb')
        self.assertEqual(G.parse_token('A♭7')[0]['c'], 'Ab7')
        items = G.parse_token('C(A)')
        self.assertEqual((items[0]['c'], items[0].get('alt')), ('C', 'A'))
        chain = G.parse_token('Asus4-C7-')
        self.assertEqual([x['c'] for x in chain], ['Asus4', 'C7'])
        self.assertAlmostEqual(chain[0]['pos'], 0.25)
        self.assertAlmostEqual(chain[1]['pos'], 0.75)
        self.assertEqual(G.parse_token('N.C.'), [])
        self.assertEqual(G.parse_token('Fine'), [])
        # 字体把降号映射成 ° 时，D°m 应按 Dbm 识别
        self.assertEqual(G.parse_token('D°m')[0]['c'], 'Dbm')
        self.assertTrue(G.valid_chord('C°'))
        # 括号双和弦/括号补充：整体显示不能丢括号内容
        self.assertEqual(G.parse_token('D(C)')[0]['disp'], 'D(C)')
        self.assertEqual(G.parse_token('Em(Dm)')[0]['disp'], 'Em(Dm)')
        self.assertEqual(G.parse_token('F6(Dm)')[0]['disp'], 'F6(Dm)')
        self.assertEqual(G.parse_token('A(7)')[0]['disp'], 'A(7)')
        self.assertEqual(G.parse_token('B(7)')[0]['disp'], 'B(7)')
        self.assertEqual(G.parse_token('C（A）')[0]['disp'], 'C(A)')
        self.assertEqual(G.parse_token('(E)')[0]['c'], '(E)')

    def test_text_split_concatenated_chords(self):
        """PDF 字距过紧导致和弦连写（FmCm）时应能按字符位置拆开。"""
        from white_extract import text as T
        self.assertEqual(T._split_concatenated('FmCm'), [('Fm', 0, 2), ('Cm', 2, 4)])
        self.assertEqual(T._split_concatenated('FmCmFm'), [('Fm', 0, 2), ('Cm', 2, 4), ('Fm', 4, 6)])
        self.assertEqual(T._split_concatenated('Am7'), [])


class TestAlign(unittest.TestCase):
    def test_global_full_song_over_stanzas(self):
        """白版一页印整首（两节），蓝版逐节展开 → 整首对齐应覆盖到两节。"""
        stanza1 = [(1, 0), (2, 0), (3, 0), (1, 0)]
        stanza2 = [(1, 0), (2, 0), (3, 0), (2, 0)]
        systems = [_sys(stanza1, verse=1), _sys(stanza2, verse=2)]
        wnotes = [{'n': n, 'o': o, 'conf': 0.95} for n, o in stanza1 + stanza2]
        vsys = [{'notes': wnotes, 'chords': [
            {'c': 'C', 'i': 0}, {'c': 'G', 'i': 2},
            {'c': 'F', 'i': 4}, {'c': 'G7', 'i': 6}]}]
        info = P.apply_vector_chords(systems, vsys)
        self.assertEqual(info['mode'], 'global')
        self.assertEqual([c['c'] for c in systems[0]['chords']], ['C', 'G'])
        self.assertEqual([c['c'] for c in systems[1]['chords']], ['F', 'G7'])

    def test_stanza_replication(self):
        """白版只有单节，蓝版两节等音高 → 分节回退 + 两节都挂和弦。"""
        s = [(1, 0), (2, 0), (3, 0), (2, 0)]
        systems = [_sys(s, verse=1), _sys(s, verse=2)]
        wnotes = [{'n': n, 'o': o, 'conf': 0.95} for n, o in s]
        vsys = [{'notes': wnotes, 'chords': [{'c': 'C', 'i': 0}, {'c': 'G7', 'i': 2}]}]
        info = P.apply_vector_chords(systems, vsys)
        self.assertIn(info['mode'], ('stanza', 'global'))
        for sy in systems:
            self.assertEqual([c['c'] for c in sy.get('chords', [])], ['C', 'G7'])

    def test_low_confidence_mask(self):
        """一处低置信误识别不应把整首对齐拉垮。"""
        s = [(1, 0), (2, 0), (3, 0), (4, 0), (5, 0), (6, 0)]
        systems = [_sys(s)]
        wnotes = [{'n': n, 'o': o, 'conf': 0.95} for n, o in s]
        wnotes[3] = {'n': 7, 'o': 0, 'conf': 0.2}   # OCR 低置信错字
        vsys = [{'notes': wnotes, 'chords': [{'c': 'C', 'i': 0}, {'c': 'Am', 'i': 2}, {'c': 'F', 'i': 5}]}]
        info = P.apply_vector_chords(systems, vsys)
        self.assertEqual(info['mode'], 'global')
        cs = [c['c'] for c in systems[0]['chords']]
        self.assertIn('C', cs)
        self.assertIn('Am', cs)

    def test_no_symbolic_mapping(self):
        systems = [_sys([(1, 0), (2, 0), (3, 0)])]
        vsys = [{'notes': [{'n': 6, 'o': 0, 'conf': 0.9}], 'chords': [{'c': 'C', 'i': 0}]}]
        info = P.apply_vector_chords(systems, vsys)
        self.assertEqual(info['mode'], 'none')

    def test_octave_mismatch_fallback(self):
        """白版八度点漏检（o 全 0，蓝版全 -1）：(音级,八度) 对齐覆盖 0，应回退只用音级的对齐并挂上和弦。"""
        s = [(1, -1), (2, -1), (3, -1), (2, -1), (1, -1), (5, -1), (6, -1), (5, -1)]
        systems = [_sys(s)]
        wnotes = [{'n': n, 'o': 0, 'conf': 0.95} for n, _ in s]
        vsys = [{'notes': wnotes, 'chords': [{'c': 'C', 'i': 0}, {'c': 'G7', 'i': 4}]}]
        info = P.apply_vector_chords(systems, vsys)
        self.assertEqual(info['mode'], 'global')
        self.assertEqual([(c['i'], c['c']) for c in systems[0]['chords']], [(0, 'C'), (4, 'G7')])

    def test_chord_on_extra_white_note_adsorbs(self):
        """白版多出一个蓝版没有的音符（对齐为 insert），其上的和弦应吸附到最近的有映射邻居而非丢弃。"""
        s = [(1, 0), (2, 0), (3, 0), (4, 0), (5, 0)]
        systems = [_sys(s)]
        wnotes = [{'n': n, 'o': o, 'conf': 0.95} for n, o in s]
        wnotes.insert(2, {'n': 7, 'o': 0, 'conf': 0.95})   # 白版多出的 7
        vsys = [{'notes': wnotes, 'chords': [{'c': 'F', 'i': 2}]}]
        info = P.apply_vector_chords(systems, vsys)
        self.assertEqual(info['mode'], 'global')
        self.assertEqual([(c['i'], c['c']) for c in systems[0].get('chords') or []], [(1, 'F')])


class TestVectorChordTemplates(unittest.TestCase):
    def test_q197_compressed_chord_glyphs(self):
        """矢量页和弦字形被横向压窄且升号上标：压缩模板+中心排序应读对 F#m 等和弦。"""
        pdf = ROOT / 'resource' / 'white' / 'split' / 'q' / '197.pdf'
        if not pdf.exists():
            self.skipTest('missing 197.pdf')
        from white_extract import vector
        out = vector.extract_page(pdf)
        syss = out['systems']
        self.assertGreaterEqual(len(syss), 5)
        self.assertEqual([c['c'] for c in syss[0].get('chords', [])],
                         ['D', 'A', 'Bm', 'F#m', 'G', 'D', 'Em', 'A'])
        self.assertEqual([c['c'] for c in syss[4].get('chords', [])],
                         ['D', 'Bm', 'F#m', 'G', 'D'])


if __name__ == '__main__':
    unittest.main(verbosity=2)