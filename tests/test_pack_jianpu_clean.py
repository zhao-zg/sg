# -*- coding: utf-8 -*-
"""pack-jianpu.py：verseTexts 清洗 / 按节合并 / 副歌拆分的回归测试
运行：python -X utf8 tests/test_pack_jianpu_clean.py
"""
import importlib.util
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load_pack():
    spec = importlib.util.spec_from_file_location('pack_jianpu', ROOT / 'tools' / 'pack-jianpu.py')
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


PACK = load_pack()


class TestCleanVerseTexts(unittest.TestCase):
    def test_去噪声并按页合并为一节(self):
        raw = [
            {'page': 1, 'text': '主，我心愿更贞洁'},   # 与歌名重复的首行 → 丢
            {'page': 1, 'text': '大调'},              # 调号噪声 → 丢
            {'page': 1, 'text': '第一行，'},           # 与下一页合并
            {'page': 1, 'text': '第二行。'},
            {'page': 1, 'text': '（'},                # 括号噪声 → 丢
            {'page': 1, 'text': '副副歌一句'},
            {'page': 1, 'text': '）'},
            {'page': 3, 'text': '大调'},
            {'page': 3, 'text': '另一节，'},
            {'page': 3, 'text': '（'},
            {'page': 3, 'text': '）'},
            {'page': 3, 'text': ''},
            {'page': 3, 'text': '副副歌一句'},        # 同一副歌
        ]
        out = PACK.clean_verse_texts(raw, title='主，我心愿更贞洁')
        self.assertEqual(len(out), 2)
        # 按页重编号为 1..N；不再展示「页x」
        self.assertEqual([v['verse'] for v in out], [1, 2])
        self.assertEqual([v['page'] for v in out], [1, 3])
        self.assertEqual(out[0]['text'], '第一行，第二行。副副歌一句')
        self.assertEqual(out[1]['text'], '另一节，副副歌一句')

        cleaned, choruses = PACK.split_verse_choruses(out)
        self.assertEqual(choruses, ['副歌一句'])
        self.assertEqual(cleaned[0]['text'], '第一行，第二行。')
        self.assertEqual(cleaned[1]['text'], '另一节，')
        self.assertEqual([v.get('chorus') for v in cleaned], [0, 0])

    def test_verse_保留不变(self):
        raw = [
            {'verse': 1, 'text': '第一节'},
            {'verse': 2, 'text': '第二节'},
        ]
        out = PACK.clean_verse_texts(raw, title='')
        self.assertEqual(out, [{'verse': 1, 'text': '第一节'}, {'verse': 2, 'text': '第二节'}])

    def test_真实数据_c017_清洗后五节一首副歌(self):
        p = ROOT / 'resource' / 'jianpu-json' / '蓝版' / '唱诗人' / '017.json'
        j = json.loads(p.read_text(encoding='utf-8'))
        vts = PACK.slim_verse_texts(j, '主，我心愿更贞洁')
        self.assertEqual(len(vts), 5)
        self.assertEqual([v['verse'] for v in vts], [1, 2, 3, 4, 5])
        self.assertTrue(all(v['text'] for v in vts))
        for v in vts:
            self.assertNotIn('大调', v['text'])
            self.assertNotIn('（', v['text'])
        vts2, chor = PACK.split_verse_choruses(vts)
        self.assertEqual(chor, ['哦主我已奉献给你哦主我已献给你，'])
        self.assertTrue(all(v.get('chorus') == 0 for v in vts2))


if __name__ == '__main__':
    unittest.main()