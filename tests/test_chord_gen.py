# -*- coding: utf-8 -*-
"""chord_gen.py 单测 + 打包数据不变量
运行：python -X utf8 tests/test_chord_gen.py
"""
import importlib.util
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for p in (ROOT / 'tools', ROOT / '.temp' / 'pylibs'):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

import chord_gen as CG


def load_pack_module():
    spec = importlib.util.spec_from_file_location('pack_jianpu', ROOT / 'tools' / 'pack-jianpu.py')
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def mk_note(n, d=1.0, o=0):
    x = {'n': n, 'd': d}
    if o:
        x['o'] = o
    return x


def mk_system(degrees, d=1.0, bars_every=4, chords=None):
    notes = [mk_note(x, d) for x in degrees]
    sysd = {'notes': notes}
    if bars_every:
        ats = list(range(bars_every, len(notes) + 1, bars_every))
        if ats and ats[-1] == len(notes):
            ats = ats[:-1]
        sysd['bars'] = [{'at': a, 't': 'bar'} for a in ats]
    if chords:
        sysd['chords'] = [{'c': c, 'i': i} for i, c in chords]
    return sysd


class TestNotationAndChords(unittest.TestCase):
    def test_note_rel_pc_readings(self):
        # 大调 do 式：1..7 → 0,2,4,5,7,9,11
        self.assertEqual([CG.note_rel_pc({'n': d}, CG.MAJ) for d in range(1, 8)], CG.MAJ)
        # 小调 la 式（1=关系大调，6=小调主音）：[3,5,7,8,10,0,2]
        self.assertEqual([CG.note_rel_pc({'n': d}, CG.LA) for d in range(1, 8)], CG.LA)
        # d/130（G 小调）末音 6 = 主音 0
        self.assertEqual(CG.note_rel_pc({'n': 6}, CG.LA), 0)
        self.assertEqual(CG.note_rel_pc({'n': 1, 'acc': '#'}, CG.MAJ), 1)
        self.assertEqual(CG.note_rel_pc({'n': 7, 'acc': 'b'}, CG.MAJ), 10)
        self.assertIsNone(CG.note_rel_pc({'n': 0}, CG.MAJ))

    def test_parse_chord_token(self):
        self.assertEqual(CG.parse_chord_token('C'), (0, ''))
        self.assertEqual(CG.parse_chord_token('Am7'), (9, 'm7'))
        self.assertEqual(CG.parse_chord_token('F/A'), (5, ''))       # 转位取根
        self.assertEqual(CG.parse_chord_token('C(7)'), (0, ''))      # 括号取主体
        self.assertEqual(CG.parse_chord_token('AmD7'), (9, 'm'))     # 串联取首个
        self.assertEqual(CG.parse_chord_token('Cb'), (11, ''))       # 合法等音不判噪
        self.assertEqual(CG.parse_chord_token('Fb'), (4, ''))
        self.assertEqual(CG.parse_chord_token('E#'), (5, ''))
        self.assertEqual(CG.parse_chord_token('B#'), (0, ''))
        self.assertEqual(CG.parse_chord_token('Gsus'), (7, 'sus'))
        self.assertEqual(CG.parse_chord_token('D77'), (2, '77'))
        for noise in ('', '4/4', 'Fine', '7', 'm', '(E)', '#', None):
            self.assertIsNone(CG.parse_chord_token(noise), noise)

    def test_canon_quality(self):
        self.assertEqual(CG.canon_quality(''), 'M')
        self.assertEqual(CG.canon_quality('m'), 'm')
        self.assertEqual(CG.canon_quality('m7'), 'm7')
        self.assertEqual(CG.canon_quality('maj7'), 'maj7')
        self.assertEqual(CG.canon_quality('m7b5'), 'm7')  # 归并小七
        self.assertEqual(CG.canon_quality('sus4'), 'sus4')
        self.assertEqual(CG.canon_quality('sus'), 'sus4')
        self.assertEqual(CG.canon_quality('7sus4'), '7sus4')
        self.assertEqual(CG.canon_quality('aug'), 'aug')
        self.assertEqual(CG.canon_quality('+'), 'aug')
        self.assertEqual(CG.canon_quality('add9'), 'M')
        self.assertEqual(CG.canon_quality('9'), '7')
        self.assertEqual(CG.canon_quality('m9'), 'm7')
        self.assertEqual(CG.canon_quality('6'), '6')
        self.assertEqual(CG.canon_quality('m6'), 'm6')
        self.assertEqual(CG.canon_quality('dim7'), 'dim7')

    def test_chord_tones_complete(self):
        self.assertEqual(CG.chord_tones(0, 'M'), {0, 4, 7})
        self.assertEqual(CG.chord_tones(0, 'm'), {0, 3, 7})
        self.assertEqual(CG.chord_tones(0, '7'), {0, 4, 7, 10})
        self.assertEqual(CG.chord_tones(0, 'm7'), {0, 3, 7, 10})
        self.assertEqual(CG.chord_tones(0, 'maj7'), {0, 4, 7, 11})
        self.assertEqual(CG.chord_tones(0, '6'), {0, 4, 7, 9})
        self.assertEqual(CG.chord_tones(0, 'm6'), {0, 3, 7, 9})
        self.assertEqual(CG.chord_tones(0, 'sus4'), {0, 5, 7})
        self.assertEqual(CG.chord_tones(0, 'sus2'), {0, 2, 7})
        self.assertEqual(CG.chord_tones(0, '7sus4'), {0, 5, 7, 10})
        self.assertEqual(CG.chord_tones(0, 'aug'), {0, 4, 8})
        self.assertEqual(CG.chord_tones(0, 'dim7'), {0, 3, 6, 9})

    def test_key_spelling(self):
        self.assertEqual(CG.canon_key('降E'), 'bE')
        self.assertEqual(CG.canon_key('Eb'), 'bE')
        self.assertEqual(CG.key_pc_of('bE'), 3)
        self.assertEqual(CG.key_pc_of('#C'), 1)
        self.assertTrue(CG.key_flatness('bE', 3))
        self.assertFalse(CG.key_flatness('E', 4))
        self.assertEqual(CG.chord_name(3, 'M', True), 'Eb')
        self.assertEqual(CG.chord_name(1, 'm', True), 'Dbm')
        self.assertEqual(CG.chord_name(1, 'M', False), 'C#')
        self.assertEqual(CG.chord_name(7, '7', False), 'G7')
        self.assertEqual(CG.chord_name(10, 'sus4', True), 'Bbsus4')
        self.assertEqual(CG.key_name_from_pc(3), 'bE')
        self.assertEqual(CG.key_name_from_pc(1), 'bD')
        self.assertEqual(CG.key_name_from_pc(2), 'D')
        # 小调按关系大调选升降：C# 小调 → #C；G 小调 → G（降号表）
        self.assertEqual(CG.key_name_from_pc(1, '小调'), '#C')
        self.assertEqual(CG.key_name_from_pc(7, '小调'), 'G')
        self.assertTrue(CG.key_flatness('G', 7, '小调'))   # 关系大调 Bb → 降号表
        self.assertFalse(CG.key_flatness('E', 4, '小调'))  # 关系大调 G → 升号表
        self.assertTrue(CG.key_flatness('D', 2, '小调'))   # 关系大调 F → 降号表
        self.assertTrue(CG.key_flatness('C', 0, '小调'))    # 关系大调 Eb → 降号表


class TestSlots(unittest.TestCase):
    def test_segments_and_slots_actual_duration(self):
        meta = {'time': [4, 4]}
        # 8 个四分音符，bar at 4 → 两小节各 4 拍 → 每小节 2 槽，共 4 槽
        sysd = mk_system([1] * 8, bars_every=4)
        slots = CG.build_system_slots(sysd, 0, meta, CG.MAJ)
        self.assertEqual([s['anchor'] for s in slots], [0, 2, 4, 6])
        # 3/4 小节（实际 3 拍）→ 单槽
        sysd = mk_system([1] * 6, bars_every=3)
        slots = CG.build_system_slots(sysd, 0, {'time': [3, 4]}, CG.MAJ)
        self.assertEqual(len(slots), 2)
        # 8 拍大区段 → 4 槽
        sysd = mk_system([1] * 8, bars_every=0)
        sysd['bars'] = [{'at': 8}]
        slots = CG.build_system_slots(sysd, 0, meta, CG.MAJ)
        self.assertEqual(len(slots), 4)
        # 隐式尾段：bars 只有 at=4，后面 4 个音符仍成段
        sysd = {'notes': [mk_note(1, 1.0) for _ in range(8)], 'bars': [{'at': 4}]}
        self.assertEqual(len(CG.system_segments(sysd, meta)), 2)
        # 无 bars 且有拍号 → 按时长切
        sysd = {'notes': [mk_note(1, 1.0) for _ in range(12)]}
        self.assertEqual(len(CG.system_segments(sysd, meta)), 3)

    def test_long_note_not_counted_in_both_slots(self):
        meta = {'time': [4, 4]}
        sysd = {'notes': [mk_note(1, 3.0), mk_note(2, 1.0)], 'bars': [{'at': 2}]}
        slots = CG.build_system_slots(sysd, 0, meta, CG.MAJ)
        self.assertEqual(len(slots), 2)
        self.assertEqual(slots[0]['anchor'], 0)
        self.assertEqual(slots[1]['anchor'], 1)
        # 长音只计入起始槽（pc 0），第二槽只有音级 2（pc 2）
        self.assertEqual([f[0] for f in slots[0]['feats']], [0])
        self.assertEqual([f[0] for f in slots[1]['feats']], [2])
        self.assertAlmostEqual(slots[0]['W'], 3.0 * 1.2)
        self.assertAlmostEqual(slots[1]['W'], 1.0 * 0.6)

    def test_unpitched_system(self):
        sysd = {'notes': [mk_note(0, 4.0)], 'bars': [{'at': 4}]}
        slots = CG.build_system_slots(sysd, 0, {'time': [4, 4]}, CG.MAJ)
        self.assertTrue(slots)
        self.assertTrue(all(not s['has_pitch'] for s in slots))
        song = {'meta': {'time': [4, 4]}, 'systems': [sysd]}
        groups, per_sys = CG.build_analysis_units(song, {'reading': CG.MAJ, 'maps': [], 'eff_kp': None})
        self.assertEqual(groups, [])


def _make_model():
    """小语料模型：I–IV–V7–I 进行（含主/下属/属七状态，供合成旋律生成测试）"""
    examples = []
    for _ in range(30):
        slots = []
        for k, (gt, pc) in enumerate([((0, 'M'), 0), ((5, 'M'), 5), ((7, '7'), 7), ((0, 'M'), 0)]):
            slots.append({
                'gt': gt, 'feats': [(pc, True, 1.0)], 'W': 1.0,
                'is_group_start': k == 0, 'is_group_end': k == 3,
                'is_sys_start': k == 0, 'si': 0, 'seg': 0, 'anchor': k,
            })
        examples.append({'mode': '大调', 'slots': slots})
    return CG.Model(examples)


class TestGeneration(unittest.TestCase):
    def test_model_includes_tonic_dominant_and_cadence(self):
        m = _make_model()
        self.assertIn((0, 'M'), m.states['大调'])
        self.assertIn((7, '7'), m.states['大调'])
        self.assertIn((5, 'M'), m.states['大调'])
        slots = []
        pcs = [0, 0, 5, 5, 7, 7, 7, 0]
        for k, pc in enumerate(pcs):
            slots.append({
                'feats': [(pc, True, 1.2)], 'W': 1.2,
                'is_group_start': k == 0, 'is_group_end': k == len(pcs) - 1,
                'is_sys_start': k in (0, 4),
            })
        states, conf = m.infer_group('大调', slots)
        self.assertEqual(states[-1][0] % 12, 0, '联末应落主和弦')
        self.assertIn((7, '7'), states, '应出现属七')
        self.assertGreater(conf, 0.0)

    def test_generate_c_major_song(self):
        m = _make_model()
        # 4 小节 C 大调旋律：1 3 1 3 | 2 4 2 4 | 5 7 5 7 | 1 1 1 1，4/4
        degs = [1, 3, 1, 3, 2, 4, 2, 4, 5, 7, 5, 7, 1, 1, 1, 1]
        song = {'meta': {'key': 'C', 'mode': '大调', 'time': [4, 4]},
                'systems': [mk_system(degs, bars_every=4, chords=[])]}
        cg, fb = CG.generate_song(song, m)
        self.assertFalse(fb)
        self.assertEqual(cg['key'], 'C')
        self.assertEqual(cg['mode'], '大调')
        self.assertEqual(cg['keySrc'], 'meta')
        self.assertEqual(len(cg['s']), 1)
        ev = CG.parse_gen_events(cg['s'][0])
        self.assertTrue(ev)
        self.assertEqual(ev[0][0], 0)
        self.assertEqual(ev[-1][1], 'C', '末槽应为主和弦 C')
        self.assertIn('G7', [c for _i, c in ev])
        idxs = [i for i, _c in ev]
        self.assertEqual(idxs, sorted(set(idxs)))

    def test_generate_untrusted_print_uses_meta_and_spelling(self):
        m = CG.Model([])  # 仅主和弦状态兜底
        # 无原谱、缺调 → 默认 C 大调（晚末音级 1，modeSrc melody）
        song = {'meta': {'time': [4, 4]},
                'systems': [mk_system([1, 3, 5, 1], bars_every=4)]}
        cg, fb = CG.generate_song(song, m)
        self.assertFalse(fb)
        self.assertEqual(cg['key'], 'C')
        self.assertEqual(cg['keySrc'], 'default')
        self.assertEqual(cg['mode'], '大调')
        self.assertEqual(cg['modeSrc'], 'melody')
        self.assertEqual(CG.parse_gen_events(cg['s'][0])[0][1], 'C')
        # 降 E 调拼写
        song2 = {'meta': {'key': 'bE', 'mode': '大调', 'time': [4, 4]},
                 'systems': [mk_system([1, 3, 5, 1], bars_every=4)]}
        cg2, _ = CG.generate_song(song2, m)
        self.assertEqual(cg2['key'], 'bE')
        self.assertEqual(CG.parse_gen_events(cg2['s'][0])[0][1], 'Eb')
        # 小调 la 记谱（末音 6）缺 mode → 小调，主和弦 Cm
        song3 = {'meta': {'key': 'C', 'time': [4, 4]},
                 'systems': [mk_system([6, 1, 2, 6], bars_every=4)]}
        cg3, _ = CG.generate_song(song3, m)
        self.assertEqual(cg3['mode'], '小调')
        self.assertEqual(cg3['modeSrc'], 'melody')
        self.assertEqual(CG.parse_gen_events(cg3['s'][0])[0][1], 'Cm')
        # 缺 key 的 la 式小调：按 1=C 记写 → 主音 A，生成 Am，降号表（Bb/F）
        song3b = {'meta': {'time': [4, 4]},
                  'systems': [mk_system([6, 1, 2, 6], bars_every=4)]}
        cg3b, _ = CG.generate_song(song3b, m)
        self.assertEqual(cg3b['mode'], '小调')
        self.assertEqual(cg3b['mode'], '小调')
        self.assertEqual(cg3b['key'], 'A')
        self.assertEqual(cg3b['keySrc'], 'default')
        self.assertEqual(CG.parse_gen_events(cg3b['s'][0])[0][1], 'Am')
        # 空休止行 → ""
        song4 = {'meta': {'key': 'C', 'mode': '大调', 'time': [4, 4]},
                 'systems': [mk_system([1, 1, 1, 1], bars_every=4),
                             {'notes': [mk_note(0, 4.0)], 'bars': [{'at': 4}]}]}
        cg4, _ = CG.generate_song(song4, m)
        self.assertEqual(len(cg4['s']), 2)
        self.assertTrue(cg4['s'][0])
        self.assertEqual(cg4['s'][1], '')

    def test_repeated_verses_get_same_chords(self):
        m = _make_model()
        degs = [1, 3, 1, 3, 2, 4, 2, 4, 5, 7, 5, 7, 1, 1, 1, 1]
        s1 = mk_system(degs, bars_every=4)
        s1['verse'] = 1
        s2 = mk_system(degs, bars_every=4)
        s2['verse'] = 2
        song = {'meta': {'key': 'C', 'mode': '大调', 'time': [4, 4]}, 'systems': [s1, s2]}
        cg, _ = CG.generate_song(song, m)
        self.assertEqual(cg['s'][0], cg['s'][1], '逐节重复旋律应解出相同和弦')

    def test_fallback_on_error(self):
        # 崩溃兜底不应抛错（模型 states 空时 infer 返回主和弦路径；人为传坏模型触发 fallback）
        class BadModel:
            def infer_group(self, *_a):
                raise RuntimeError('boom')
        song = {'meta': {'key': 'G', 'mode': '大调', 'time': [4, 4]},
                'systems': [mk_system([1, 2, 3, 1], bars_every=4)]}
        cg, fb = CG.generate_song(song, BadModel(), {'has_print': False, 'maps': [], 'reading': CG.MAJ})
        self.assertTrue(fb)
        self.assertEqual(cg['key'], 'G')
        self.assertEqual(CG.parse_gen_events(cg['s'][0])[0][1], 'G')


class TestAnalysisAndSuspect(unittest.TestCase):
    def test_suspect_reasons_thresholds(self):
        self.assertEqual(CG.suspect_reasons(0.2, 1.0, 1.0, 0.8, 20, 20), ['noisyToken'])
        self.assertEqual(CG.suspect_reasons(0.0, 0.5, 0.3, 0.8, 20, 20), ['lowDiatonic'])
        self.assertEqual(CG.suspect_reasons(0.0, 0.5, 0.7, 0.8, 20, 20), [])  # 性质吻合不判调外
        self.assertEqual(CG.suspect_reasons(0.0, 1.0, 1.0, 0.2, 20, 20), ['weakMelody'])
        self.assertEqual(CG.suspect_reasons(0.0, 1.0, 1.0, 0.8, 20, 2), ['sparse'])
        self.assertEqual(CG.suspect_reasons(0.0, 1.0, 1.0, 0.8, 7, 1), [])  # 小节太少不判稀疏
        self.assertEqual(CG.suspect_reasons(0.2, 0.4, 0.2, 0.2, 20, 1),
                         ['noisyToken', 'lowDiatonic', 'weakMelody', 'sparse'])

    def test_effective_chord_map_first_entry_wins_even_if_invalid(self):
        sysd = {'notes': [mk_note(1), mk_note(2)],
                'chords': [{'c': '#', 'i': 0}, {'c': 'F#m', 'i': 0}, {'c': 'Bm', 'i': 1}]}
        maps = CG.effective_chord_maps([sysd])
        # 首条 '#' 占用 i=0（渲染器首条生效）；不可解析 → i=0 无有效和弦，不回退取 F#m
        self.assertNotIn(0, maps[0])
        self.assertEqual(maps[0][1][0], 11)

    def test_analyze_major_clean(self):
        # C 大调：1 3 5 3 | ... 配 C 与 G，旋律主音落 1，无噪点
        degs = [1, 3, 5, 3, 1, 3, 5, 3]
        sysd = mk_system(degs, bars_every=4, chords=[(0, 'C'), (4, 'G')])
        song = {'meta': {'key': 'C', 'mode': '大调', 'time': [4, 4]}, 'systems': [sysd]}
        it = CG.analyze_printed(song)
        self.assertTrue(it['has_print'])
        self.assertEqual(it['eff_kp'], 0)
        self.assertEqual(it['eff_mode'], '大调')
        self.assertEqual(it['suspect'], [])
        self.assertGreater(it['fit'], 0.6)
        self.assertEqual(it['diat'], 1.0)

    def test_analyze_detects_weak_melody(self):
        # 旋律只有音级 2（相对主音 +2），和弦根音遍历 8 个相邻半音的大三和弦：
        # 任何有效调下最多 3/8 和弦含该音 → fit < 0.45 → weakMelody
        degs = [2] * 32
        chords = [(i * 4, CG.chord_name(i, 'M', False)) for i in range(8)]
        sysd = mk_system(degs, bars_every=4, chords=chords)
        song = {'meta': {'key': 'C', 'mode': '大调', 'time': [4, 4]}, 'systems': [sysd]}
        it = CG.analyze_printed(song)
        self.assertIn('weakMelody', it['suspect'])
        self.assertLess(it['fit'], CG.SUSPECT_WEAK_FIT)

    def test_加联不改变原谱判调和疑点(self):
        # 两联使用完全相同的旋律；原页只有一遍。首尾和弦权重应与单遍一致。
        path = ROOT / 'src/static/jianpu/xuanji.json'
        song = json.loads(path.read_text(encoding='utf-8'))['songs']['12_05']
        first = [r for r in song['systems'] if r['verse'] == 1]
        single = CG.analyze_printed(dict(song, systems=first))
        whole = CG.analyze_printed(song, first)
        for k in ('eff_kp', 'eff_mode', 'diat', 'fit', 'suspect'):
            self.assertEqual(single[k], whole[k], k)
        self.assertIn('weakMelody', whole['suspect'])
        self.assertEqual(whole['chords'], single['chords'] * 2)
        self.assertEqual(whole['bars'], single['bars'] * 2)
        self.assertEqual(len(whole['maps']), len(song['systems']))
        # 真正不同的第二遍不能被忽略。
        song['systems'][-1]['chords'] = [{'c': 'F', 'i': 0}]
        self.assertEqual(CG.analyze_printed(song, first), CG.analyze_printed(song))

    def test_make_chord_info_defaults(self):
        sysd1 = mk_system([1, 3, 5, 1], bars_every=4)
        sysd2 = mk_system([0, 0, 0, 0], bars_every=4)
        song = {'meta': {'time': [4, 4]}, 'systems': [sysd1, sysd2]}
        it = CG.analyze_printed(song)
        info = CG.make_chord_info(song, it, trace={'src': [], 'low_voice': []})
        self.assertEqual(info['src'], [])
        self.assertEqual(info['tags'], [])
        self.assertEqual(info['suspect'], [])
        self.assertEqual(info['stats']['cov'], 0.0)
        self.assertIn('diat', info['stats'])
        self.assertIn('lowVoice', info['stats'])

    def test_make_chord_info_tags_and_partial(self):
        sysd1 = mk_system([1, 3, 5, 1], bars_every=4, chords=[(0, 'C'), (4, 'G')])
        sysd2 = mk_system([1, 3, 2, 1], bars_every=4, chords=[])
        sysd3 = mk_system([1, 3, 2, 1], bars_every=4, chords=[])  # 低声部
        song = {'meta': {'key': 'C', 'mode': '大调', 'time': [4, 4]}, 'systems': [sysd1, sysd2, sysd3]}
        it = CG.analyze_printed(song)
        info = CG.make_chord_info(song, it, trace={'src': ['vj-scan', 'vj-vector'], 'low_voice': [2]})
        self.assertEqual(info['src'], ['vj-scan', 'vj-vector'])
        self.assertEqual(info['tags'], ['scan', 'vector', 'partial'])
        # 排除低声部后：cov = 1/2
        self.assertEqual(info['stats']['cov'], 0.5)
        self.assertEqual(info['stats']['lowVoice'], 1)


class TestProvenanceInPack(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pack = load_pack_module()

    def test_vj_source_mapping(self):
        f = self.pack._vj_source_tag
        self.assertEqual(f('scan'), 'vj-scan')
        self.assertEqual(f('csr-scan'), 'vj-scan')
        self.assertEqual(f('csr-scan-fullscore'), 'vj-scan')
        self.assertEqual(f('vector'), 'vj-vector')
        self.assertEqual(f('csr-vector'), 'vj-vector')
        self.assertEqual(f(None, legacy=True), 'vj-vector')
        self.assertEqual(f(None), 'vj-vector')
        self.assertEqual(f('text'), 'vj-text')
        self.assertEqual(f('text-jianpu'), 'vj-text')
        self.assertEqual(f('csr-text'), 'vj-text')
        self.assertEqual(f('csr-text-fullscore'), 'vj-text')

    def test_chord_prov_first_wins_and_sync(self):
        CP = self.pack.ChordProv
        # 同 i 重复只按渲染器首条归因
        s = [{'chords': [{'c': 'C', 'i': 0}, {'c': 'F', 'i': 0}, {'c': 'G', 'i': 4}]}]
        p = CP(s, 'white')
        self.assertEqual(p.ev[(0, 0)], ('C', 'white'))
        self.assertNotIn((0, 1), p.ev)
        # 新增/变化事件归因为新来源；删除事件移除
        s[0]['chords'] = [{'c': 'C', 'i': 0}, {'c': 'Am', 'i': 2}]
        p.sync(s, 'vj-scan')
        self.assertEqual(p.ev[(0, 0)], ('C', 'white'))
        self.assertEqual(p.ev[(0, 2)], ('Am', 'vj-scan'))
        self.assertNotIn((0, 4), p.ev)
        self.assertEqual(p.src_list(), ['vj-scan', 'white'])
        # 追加的同 i 不同和弦不改变生效事件
        s[0]['chords'].append({'c': 'D', 'i': 2})
        before = dict(p.ev)
        p.sync(s, 'vj-vector')
        self.assertEqual(p.ev, before)
        # clone 独立
        c = p.clone()
        c.sync([{'chords': [{'c': 'C', 'i': 9}]}], 'tune-ref')
        self.assertNotEqual(c.ev, p.ev)

    def test_prov_fill_inherit_and_dominant(self):
        CP = self.pack.ChordProv
        s1 = [{'chords': [{'c': 'C', 'i': 0}]}, {'chords': []}]
        p = CP(s1, 'vj-text')
        s1[1]['chords'] = [{'c': 'C', 'i': 0}]
        p.fill_inherit(s1)
        self.assertEqual(p.src_list(), ['vj-text'])


class TestPackedData(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.packs = CG.load_bundles()
        cls.all = list(CG._iter_songs(cls.packs))

    def test_all_songs_have_generated_chords_and_valid_fields(self):
        self.assertEqual(len(self.all), 2428)
        self.assertEqual(CG.check_all(self.packs), [])
        for L, stem, song in self.all:
            self.assertIsInstance(song.get('chordGen'), dict, L + '/' + stem)
            self.assertIsInstance(song.get('chordInfo'), dict, L + '/' + stem)
            self.assertEqual(len(song['chordGen']['s']), len(song.get('systems') or []))
            info = song['chordInfo']
            for tag, lab in (('scan', 'vj-scan'), ('vector', 'vj-vector'), ('text', 'vj-text')):
                self.assertEqual(tag in (info.get('tags') or []), lab in (info.get('src') or []))

    def test_source_tags_and_fallbacks(self):
        # 矢量页来源标识（大本 314）
        s = self.packs['d']['314']
        self.assertIn('vj-vector', s['chordInfo']['src'])
        self.assertIn('vector', s['chordInfo']['tags'])
        self.assertNotIn('suspect', ''.join(s['chordInfo']['tags']))
        # 扫描页来源 + 部分行 + 可疑（q/139）
        q139 = self.packs['q']['139']
        self.assertIn('vj-scan', q139['chordInfo']['src'])
        self.assertIn('scan', q139['chordInfo']['tags'])
        self.assertIn('partial', q139['chordInfo']['tags'])
        self.assertIn('sparse', q139['chordInfo']['suspect'])
        # 无原谱和弦 → src=[] 且有生成事件（q/191 未匹配到带和弦同曲，仍走生成兜底）
        b1 = self.packs['q']['191']
        self.assertEqual(b1['chordInfo']['src'], [])
        self.assertEqual(b1['chordGen']['keySrc'], 'meta')
        self.assertGreater(sum(len(CG.parse_gen_events(x)) for x in b1['chordGen']['s']), 0)
        # 统计类别齐全
        sc = self.packs['x']['001']
        self.assertEqual(sc['chordInfo']['src'], ['white'])

    def test_scan_vector_counts(self):
        scan = vector = text = 0
        for _L, _stem, song in self.all:
            tags = song['chordInfo'].get('tags') or []
            scan += 'scan' in tags
            vector += 'vector' in tags
            text += 'text' in tags
        self.assertGreater(scan, 0)
        self.assertGreater(vector, 0)
        self.assertGreater(text, 0)

    def test_low_voice_rows_have_no_vj_chords(self):
        # 低声部也可能有独立的应答词；不能再用「无歌词」辨别声部。
        for L, stem in (('b', '219'), ('b', '518'), ('b', '710')):
            s = self.packs[L][stem]
            info = s['chordInfo']
            syss = [sy for sy in s['systems'] if sy.get('notes')]
            low = [sy for sy in syss if sy.get('lowVoice')]
            self.assertEqual(info['stats']['lowVoice'], len(low), L + '/' + stem)
            self.assertTrue(any(sy.get('syls') for sy in low))
            for sy in low:
                self.assertFalse(sy.get('chords'), L + '/' + stem + ' 低声部仍有和弦')
        # vj 未写低声部后：原本仅由低声部引入来源的曲目不再带该来源
        self.assertEqual(self.packs['b']['219']['chordInfo']['src'], ['white'])
        self.assertEqual(self.packs['b']['710']['chordInfo']['src'], ['white'])

    def test_minor_spelling_and_default_key(self):
        # G 小调（d/130）：降号调 → 生成和弦不得出现升号名（A# 应为 Bb）
        s = self.packs['d']['130']
        self.assertEqual(s['chordGen']['mode'], '小调')
        names = [c for row in s['chordGen']['s'] for _i, c in CG.parse_gen_events(row)]
        self.assertTrue(names)
        self.assertFalse(any('#' in c for c in names), '降号调不应生成升号和弦：' + ','.join(sorted(set(names))))
        self.assertIn('Gm', names)
        # q/-4 缺 key 的 la 式小调 → 按 1=C（A 小调）生成，主和弦 Am
        q4 = self.packs['q']['-4']
        self.assertEqual(q4['chordGen']['keySrc'], 'default')
        self.assertEqual(q4['chordGen']['mode'], '小调')
        self.assertEqual(q4['chordGen']['key'], 'A')
        first = CG.parse_gen_events(q4['chordGen']['s'][0])
        self.assertTrue(first)
        self.assertEqual(first[0][1], 'Am')

    def test_attach_does_not_mutate_systems(self):
        import copy
        song = copy.deepcopy(self.packs['q']['040'])
        orig = json.dumps(song.get('systems'), ensure_ascii=False, sort_keys=True)
        orig_meta = json.dumps(song.get('meta'), ensure_ascii=False, sort_keys=True)
        packs = {'q': {'040': song}}
        CG.attach_all(packs, {('q', '040'): {'src': ['vj-text'], 'low_voice': []}}, verbose=False)
        self.assertEqual(json.dumps(song.get('systems'), ensure_ascii=False, sort_keys=True), orig)
        self.assertEqual(json.dumps(song.get('meta'), ensure_ascii=False, sort_keys=True), orig_meta)
        self.assertEqual(song['chordGen']['key'], 'D')


class TestCheckAllNegative(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.base = CG.load_bundles()['q']['040']

    def _probs(self, mutate):
        import copy
        song = copy.deepcopy(self.base)
        mutate(song)
        return CG.check_all({'q': {'040': song}})

    def test_clean_song_passes(self):
        self.assertEqual(self._probs(lambda s: None), [])

    def test_reversed_events_detected(self):
        def m(s):
            parts = s['chordGen']['s'][0].split(',')
            s['chordGen']['s'][0] = ','.join(reversed(parts))
        ps = self._probs(m)
        self.assertTrue(any('升序' in x for x in ps), ps)

    def test_bad_fields_detected(self):
        cases = [
            (lambda s: s['chordGen'].__setitem__('key', 'H'), 'key 非法'),
            (lambda s: s['chordGen'].__setitem__('conf', 9), 'conf 非法'),
            (lambda s: s['chordInfo']['tags'].append('bogus'), 'tags 非法'),
            (lambda s: s['chordInfo'].__setitem__('src', []), '不一致'),
            (lambda s: s['chordGen'].__setitem__('mode', '中调'), 'mode 非法'),
        ]
        for fn, needle in cases:
            ps = self._probs(fn)
            self.assertTrue(any(needle in x for x in ps), (needle, ps))

    def test_rest_anchor_detected(self):
        def m(s):
            s['systems'][0]['notes'][0] = {'n': 0, 'd': 1.0}
        ps = self._probs(m)
        self.assertTrue(any('锚在无音高音符' in x for x in ps), ps)


if __name__ == '__main__':
    unittest.main(verbosity=2)
