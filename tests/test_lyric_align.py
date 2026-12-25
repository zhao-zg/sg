# -*- coding: utf-8 -*-
"""tools/lyric_align.py 歌词字对位纯函数测试
运行：python -X utf8 tests/test_lyric_align.py
"""
import importlib.util
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load_mod():
    import sys
    for p in (ROOT / 'tools', ROOT / '.temp' / 'pylibs'):
        if str(p) not in sys.path:
            sys.path.insert(0, str(p))
    spec = importlib.util.spec_from_file_location('lyric_align',
                                                  ROOT / 'tools' / 'lyric_align.py')
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


LA = load_mod()


def row(off, slots=1, sy=1000):
    return {'y0': sy + off, 'y1': sy + off + 50, 'x0': 0, 'x1': 100,
            'glyphs': [{'cx': 10.0 * i, 'x0': 10.0 * i - 5, 'x1': 10.0 * i + 5,
                        'w': 10.0} for i in range(slots)],
            '_sy': float(sy)}


class TestParseStanzas(unittest.TestCase):
    def sk(self, lyrics):
        return [(s['kind'], s['no'], ''.join(s['chars'])) for s in
                LA.parse_stanzas(lyrics)]

    def test_节标独占行(self):
        # biye/021 版式：节标独占一行，下一行起归新节
        self.assertEqual(self.sk('一\n如火云彩\n二\n号角吹响'),
                         [('v', 1, '如火云彩'), ('v', 2, '号角吹响')])

    def test_节标独占行带分隔符(self):
        self.assertEqual(self.sk('一.\n甲乙\n二、\n丙丁'),
                         [('v', 1, '甲乙'), ('v', 2, '丙丁')])

    def test_内联节标(self):
        self.assertEqual(self.sk('一、主是平安\n二、主是喜乐'),
                         [('v', 1, '主是平安'), ('v', 2, '主是喜乐')])

    def test_数字节标(self):
        self.assertEqual(self.sk('1. 第一句\n2. 第二句'),
                         [('v', 1, '第一句'), ('v', 2, '第二句')])

    def test_副歌独立块与编号(self):
        st = LA.parse_stanzas('一、甲乙\n(副)副歌甲\n二、丙\n（副歌）副歌乙')
        self.assertEqual([(s['kind'], s['no'], ''.join(s['chars'])) for s in st],
                         [('v', 1, '甲乙'), ('c', 1, '副歌甲'),
                          ('v', 2, '丙'), ('c', 2, '副歌乙')])

    def test_注终止解析(self):
        # 021 末尾「注：」+ 注记行：注记不得并入歌词节（节号跟随「三、」标号）
        st = LA.parse_stanzas('三、听主升天晓谕\n注：\n此诗乃全时间训练学员而写')
        self.assertEqual([(s['kind'], s['no']) for s in st], [('v', 3)])
        self.assertEqual(''.join(st[0]['chars']), '听主升天晓谕')

    def test_无标记续行并入当前节(self):
        self.assertEqual(self.sk('一、甲\n乙续行'),
                         [('v', 1, '甲乙续行')])

    def test_副歌前缀形式(self):
        self.assertEqual(self.sk('一、甲乙\n副歌：副歌丙'),
                         [('v', 1, '甲乙'), ('c', 1, '副歌丙')])

    def test_舞台指示前缀剔除(self):
        self.assertEqual(self.sk('一、（齐唱）甲乙'),
                         [('v', 1, '甲乙')])

    def test_歌词以注字开头不误伤(self):
        # 「注目望耶稣」是歌词行，不得按注记终止
        st = LA.parse_stanzas('一、注目望耶稣')
        self.assertEqual(''.join(st[0]['chars']), '注目望耶稣')


class TestLevelsOf(unittest.TestCase):
    def test_干净两层(self):
        rp = [ [row(90), row(175)], [row(90), row(175)] ]
        centers, lv = LA.levels_of(rp, [0, 1])
        self.assertEqual(len(centers), 2)
        self.assertEqual(lv, [[0, 1], [0, 1]])

    def test_层内散布不拆碎(self):
        # 210 风格：层内系统间散布 2px、层距 84px，旧中位数阈值会拆碎
        rp = [ [row(86), row(172), row(258), row(344)],
               [row(88), row(174), row(260), row(346)] ]
        centers, lv = LA.levels_of(rp, [0, 1])
        self.assertEqual(len(centers), 4)
        self.assertEqual(lv, [[0, 1, 2, 3], [0, 1, 2, 3]])

    def test_全同层合并(self):
        # 合辑页风格：所有行偏移几乎一致 → 1 层
        rp = [ [row(73)], [row(74)], [row(74)] ]
        centers, lv = LA.levels_of(rp, [0, 1, 2])
        self.assertEqual(len(centers), 1)
        self.assertEqual(lv, [[0], [0], [0]])

    def test_文本页pt尺度(self):
        rp = [ [row(13.5), row(28.0)], [row(13.7), row(28.2)] ]
        centers, lv = LA.levels_of(rp, [0, 1])
        self.assertEqual(len(centers), 2)
        self.assertEqual(lv, [[0, 1], [0, 1]])


class TestCapRows(unittest.TestCase):
    def test_按节数截断(self):
        rp = [ [row(1), row(2), row(3), row(4), row(5)] ]
        self.assertEqual([len(r) for r in LA.cap_rows(rp, 3)], [3])

    def test_row_caps与row_pick(self):
        rp = [ [row(1), row(2)], [row(1), row(2)], [row(1), row(2)] ]
        out = LA.cap_rows(rp, 2, {1: 1}, {2: [1]})
        self.assertEqual([len(r) for r in out], [2, 1, 1])
        self.assertEqual(out[2][0]['y0'] - out[2][0]['_sy'], 2)


class TestFindChorusSys(unittest.TestCase):
    def test_尾部连续匹配(self):
        rp = [ [row(1, 10)], [row(1, 10)], [row(1, 8)], [row(1, 12)] ]
        self.assertEqual(LA.find_chorus_sys(rp, 12, 4), [3])
        self.assertEqual(LA.find_chorus_sys(rp, 20, 4), [2, 3])

    def test_零行系统并入尾部段(self):
        # 127 风格：叠置声部系统 0 行，并入副歌段
        rp = [ [row(1, 10)], [row(1, 0)], [row(1, 10)] ]
        self.assertEqual(LA.find_chorus_sys(rp, 20, 3), [0, 1, 2])

    def test_不匹配返回空(self):
        rp = [ [row(1, 10)], [row(1, 10)] ]
        self.assertEqual(LA.find_chorus_sys(rp, 100, 2), [])


class TestBuildSystems(unittest.TestCase):
    def test_多节逐联展开(self):
        orig = [{'notes': [{'n': 1}]}, {'notes': [{'n': 2}]}]
        syls = {(1, 0): [{'c': '甲', 'i': 0}], (2, 0): [{'c': '乙', 'i': 0}],
                ('c', 1): [{'c': '副', 'i': 0}]}
        out = LA.build_systems(orig, [0, 1], syls, [1, 2], [1], True)
        self.assertEqual(len(out), 4)
        self.assertEqual([s['verse'] for s in out], [1, 1, 2, 2])
        self.assertEqual([s.get('chorus') for s in out],
                         [None, True, None, True])
        self.assertEqual([s.get('syls') for s in out],
                         [[{'c': '甲', 'i': 0}], [{'c': '副', 'i': 0}],
                          [{'c': '乙', 'i': 0}], [{'c': '副', 'i': 0}]])
        # 原系统对象不被污染
        self.assertNotIn('syls', orig[0])

    def test_单遍直出(self):
        orig = [{'notes': [{'n': 1}]}, {'notes': [{'n': 2}]}, {'notes': [{'n': 3}]}]
        syls = {(1, 0): [{'c': '甲', 'i': 0}], ('c', 1): [{'c': '副', 'i': 1}]}
        out = LA.build_systems(orig, [0, 1, 2], syls, [1], [1], False)
        self.assertEqual(len(out), 3)
        self.assertEqual(out[0]['syls'], [{'c': '甲', 'i': 0}])
        self.assertEqual(out[1].get('chorus'), True)
        self.assertNotIn('syls', out[2])


class TestDistributeAndDp(unittest.TestCase):
    def glyphs(self, xs, w=60):
        return [{'cx': x, 'x0': x - w / 2, 'x1': x + w / 2, 'w': float(w)}
                for x in xs]

    def test_布点与对位(self):
        pts = LA.distribute_chars(self.glyphs([100, 200, 300]), list('甲乙丙'))
        self.assertEqual([c for c, _ in pts], ['甲', '乙', '丙'])
        notes = [{'cx': 100.0, 'n': 1, '_i': 0},
                 {'cx': 200.0, 'n': 1, '_i': 1},
                 {'cx': 300.0, 'n': 1, '_i': 2}]
        out = LA.dp_assign(pts, notes)
        self.assertEqual(out, [{'c': '甲', 'i': 0}, {'c': '乙', 'i': 1},
                              {'c': '丙', 'i': 2}])

    def test_多字一音与单调性(self):
        pts = LA.distribute_chars(self.glyphs([100, 200]), list('甲乙丙丁戊'))
        notes = [{'cx': 100.0, 'n': 1, '_i': 0}, {'cx': 200.0, 'n': 1, '_i': 1}]
        out = LA.dp_assign(pts, notes)
        self.assertEqual(len(out), 5)
        idx = [y['i'] for y in out]
        self.assertEqual(idx, sorted(idx))

    def test_休止符避让(self):
        # 中间是休止符（n=0），两字应尽量落到两侧音符上
        pts = LA.distribute_chars(self.glyphs([100]), list('甲乙'))
        notes = [{'cx': 90.0, 'n': 1, '_i': 0}, {'cx': 100.0, 'n': 0, '_i': 1},
                 {'cx': 110.0, 'n': 1, '_i': 2}]
        out = LA.dp_assign(pts, notes)
        self.assertEqual([y['i'] for y in out], [0, 2])


if __name__ == '__main__':
    unittest.main()
