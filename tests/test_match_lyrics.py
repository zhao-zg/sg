# -*- coding: utf-8 -*-
"""tools/match-lyrics.py 歌词匹配同曲（不用歌名）纯函数与产物测试
运行：python -X utf8 tests/test_match_lyrics.py
"""
import importlib.util
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load_mod():
    import sys
    for p in (ROOT / 'tools', ROOT / '.temp' / 'pylibs'):
        if str(p) not in sys.path:
            sys.path.insert(0, str(p))
    spec = importlib.util.spec_from_file_location('match_lyrics', ROOT / 'tools' / 'match-lyrics.py')
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


ML = load_mod()


class TestLyricMatchPure(unittest.TestCase):
    def test_歌词归一(self):
        a = ML.norm_lyrics('一、主，我心愿更貞潔；\n（副）祂是我的救主！')
        self.assertEqual(a, '一主我心愿更贞洁副他是我的救主')

    def test_同曲判定(self):
        base = '主要建造荣耀召会作祂生机的身体需要新约独一工作带进身体的实际'
        short = '主要建造荣耀召会作祂生机的身体'
        other = '我们也晓得神的儿子已经来到且将悟性赐给我们使我们可以认识那位真实的'
        a = ML.norm_lyrics(base)
        b = ML.norm_lyrics(short)
        c = ML.norm_lyrics(other)
        # 少节/半首歌词（包容）仍判同曲
        self.assertTrue(ML.is_same_hymn(ML.lyric_metrics(a, b)))
        # 不同诗歌不判同曲（即使都含宗教常用词）
        self.assertFalse(ML.is_same_hymn(ML.lyric_metrics(a, c)))

    def test_二段歌词少一节仍同曲(self):
        a = ML.norm_lyrics('平凡如我竟遇见荣耀之神一再显现正当前路茫茫不知何往你话将我脚前点亮')
        b = ML.norm_lyrics('平凡如我竟遇见荣耀之神一再显现正当前路茫茫不知何往你话将我脚前点亮'
                           '凭信心不凭眼见你的同在引我向前祭坛与帐棚作我生活表记亲密交通中渐识你心意')
        self.assertTrue(ML.is_same_hymn(ML.lyric_metrics(a, b)))


class TestLyricMatchArtifacts(unittest.TestCase):
    def test_复用映射含歌词匹配(self):
        p = ROOT / 'resource' / 'jianpu-json' / '_reuse.json'
        d = json.loads(p.read_text(encoding='utf-8'))
        self.assertEqual(d['毕业诗歌']['042'], 'xuanji/9_05')
        self.assertEqual(d['毕业诗歌']['059'], 'biye/055')
        self.assertEqual(d['毕业诗歌']['064'], 'xuanji/12_02')

    def test_借和弦映射排除低对齐与可疑源(self):
        p = ROOT / 'resource' / 'jianpu-json' / '_chord_ref.json'
        d = json.loads(p.read_text(encoding='utf-8'))
        self.assertGreater(len(d), 100)
        # 毕业诗歌 022 与 青年诗歌/-10 歌词几乎一致，但旋律音高流对齐仅 0.47 → 不借
        self.assertNotIn('biye/022', d)
        # 唱诗人选辑 2_12 对齐仅 0.40 → 不借
        self.assertNotIn('xuanji/2_12', d)
        # 歌词+对齐均命中的典型曲
        self.assertEqual(d['q/195'], 'b/871')


if __name__ == '__main__':
    unittest.main()