# -*- coding: utf-8 -*-
"""《新詩_新歌》真文本白版 / 《唱诗人合辑》提取相关纯函数单测。
运行：python -X utf8 tests/test_xinshi_text.py
"""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for p in (ROOT / 'tools', ROOT / '.temp' / 'pylibs'):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from white_extract import jianpu_text as JT
import xinshi_extract as X
import csr_extract as C


class TestJianpuMarks(unittest.TestCase):
    """JianPu 字体伴随符号 → (octave, underline, dot, acc, fermata)。"""

    def m(self, mods):
        return JT._decode_marks(list(mods))[:4]

    def test_underline_levels(self):
        self.assertEqual(self.m('x'), (0, 1, 0, None))
        self.assertEqual(self.m('cx'), (0, 1, 0, None))
        self.assertEqual(self.m('b'), (0, 2, 0, None))      # 十六分：双层减时线
        self.assertEqual(self.m('nb'), (0, 2, 0, None))
        self.assertEqual(self.m('cxLb'), (0, 2, 0, None))   # x 与 b 共存取最大层数

    def test_octave_and_combos(self):
        self.assertEqual(self.m('r'), (1, 0, 0, None))
        self.assertEqual(self.m('rx'), (1, 1, 0, None))
        self.assertEqual(self.m('z'), (-1, 0, 0, None))
        self.assertEqual(self.m('v'), (-1, 1, 0, None))     # 低八度点 + 单层减时线
        self.assertEqual(self.m('m'), (-1, 2, 0, None))
        self.assertEqual(self.m('l'), (0, 0, 1, None))
        self.assertEqual(self.m('q'), (0, 0, 0, '#'))
        self.assertEqual(self.m('w'), (0, 0, 0, 'b'))
        self.assertEqual(self.m('e'), (0, 0, 0, 'n'))
        # 连线弧 / 桥接符号不改变时值与八度
        self.assertEqual(self.m('ctux'), (0, 1, 0, None))

    def test_digit_table(self):
        self.assertEqual(JT.DIGITS, {'a': 1, 's': 2, 'd': 3, 'f': 4, 'g': 5, 'h': 6, 'j': 7, 'k': 0})


class TestTitleNumberDecode(unittest.TestCase):
    def test_ascii(self):
        self.assertEqual(X.dec_title_num('003 祂來過 '), '003')
        self.assertEqual(X.dec_title_num('301e Wherever'), '301e')

    def test_garbled_control_codes(self):
        # DFLiSong 子集把数字编码成 chr(9+d)
        self.assertEqual(X.dec_title_num('\t\t\n\x01їݽ«\x01'), '001')
        self.assertEqual(X.dec_title_num('\t\t\x0b\x01ղ܇āղ܇\x01'), '002')
        self.assertEqual(X.dec_title_num('\t\n\t\x01'), '010')
        self.assertEqual(X.dec_title_num('  \t\x0b\t\x01abc'), '020')


class TestTranspose(unittest.TestCase):
    def test_keys(self):
        self.assertEqual(X.canon_key('bE'), 'bE')
        self.assertEqual(X.canon_key('Bb'), 'bB')
        self.assertEqual(X.key_pc('bE'), 3)
        self.assertEqual(X.key_pc('bB'), 10)

    def test_chords(self):
        self.assertEqual(X.transpose_chord('F', 2, flat=False), 'G')
        self.assertEqual(X.transpose_chord('C7', 2, flat=True), 'D7')
        self.assertEqual(X.transpose_chord('Am', 3), 'Cm')
        self.assertEqual(X.transpose_chord('Bb', 1), 'B')
        self.assertEqual(X.transpose_chord('C/E', 2, flat=False), 'D/F#')
        self.assertEqual(X.transpose_chord('Gm', -2, flat=True), 'Fm')
        self.assertEqual(X.transpose_chord('', 2), '')


class TestCsrHelpers(unittest.TestCase):
    def test_norm_nfkc_then_simplified(self):
        # 康熙部首 ⼈/⽣ 先 NFKC 归一再繁转简
        self.assertEqual(C.norm('⽣命—成功神旨之路'), '生命成功神旨之路')
        self.assertEqual(C.norm('唱诗⼈第⼀卷'), '唱诗人第一卷')

    def test_find_toc_no(self):
        raw = C.norm('14 爱里与主同工（唱诗⼈第五卷第三期）15 恩爱不渝（唱诗⼈第五卷第四期）')
        self.assertEqual(C.find_toc_no(raw, '爱里与主同工'), '14')
        self.assertEqual(C.find_toc_no(raw, '恩爱不渝'), '15')
        self.assertIsNone(C.find_toc_no(raw, '不存在的标题'))


class TestHeaderParse(unittest.TestCase):
    def _pdf(self, lines, guitars=()):
        import pymupdf
        doc = pymupdf.open()
        pg = doc.new_page(width=595, height=842)
        y = 40
        for l in lines:
            pg.insert_text((60, y), l, fontsize=18)
            y += 24
        for g in guitars:
            pg.insert_text((60, y), g, fontsize=12)
            y += 16
        return pg

    def test_capo_shape_key(self):
        pg = self._pdf(['F (D)  4/4'], ['(Guitar: Capo 3)'])
        h = JT._parse_header(pg)
        self.assertEqual((h['key'], h['shapeKey'], h['capo'], h['time']), ('F', 'D', True, [4, 4]))

    def test_plain_key(self):
        pg = self._pdf(['G  3/4'])
        h = JT._parse_header(pg)
        self.assertEqual((h['key'], h['shapeKey'], h['capo'], h['time']), ('G', None, False, [3, 4]))


if __name__ == '__main__':
    unittest.main(verbosity=2)