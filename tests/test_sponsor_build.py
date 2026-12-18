# -*- coding: utf-8 -*-
"""顾念微工配置注入与 version.json 字段兼容性测试"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

# 被测函数会打印 ✓ 等符号；Windows GBK 控制台会抛 UnicodeEncodeError
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding='utf-8')
    except Exception:
        pass

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import main  # noqa: E402
from generate_version import generate_version_file  # noqa: E402


class TestVersionFields(unittest.TestCase):
    def test_sponsor_fields_and_legacy_field_removed(self):
        with tempfile.TemporaryDirectory() as tmp:
            schedule = main.normalize_sponsor_schedule({
                'enabled': True,
                'allow_start': 8,
                'allow_end': 18,
            })
            info = generate_version_file(
                output_dir=tmp,
                app_version='1.2.3',
                sponsor_enabled=False,
                sponsor_schedule=schedule,
            )
            with open(os.path.join(tmp, 'version.json'), encoding='utf-8') as f:
                data = json.load(f)
            self.assertFalse(data['sponsor_enabled'])
            self.assertEqual(data['sponsor_schedule'], schedule)
            self.assertNotIn('sponsor', data)
            self.assertNotIn('usage_stats', data)
            self.assertEqual(info, data)

    def test_sponsor_enabled_defaults_true_without_schedule(self):
        with tempfile.TemporaryDirectory() as tmp:
            info = generate_version_file(output_dir=tmp, app_version='1.2.3')
            self.assertTrue(info['sponsor_enabled'])
            self.assertNotIn('sponsor_schedule', info)
            self.assertNotIn('sponsor', info)

    def test_usage_stats_field_is_forwarded(self):
        with tempfile.TemporaryDirectory() as tmp:
            usage = {'enabled': True, 'endpoint': 'https://usage.test/v1/report'}
            info = generate_version_file(output_dir=tmp, app_version='1.2.3', usage_stats=usage)
            self.assertEqual(info['usage_stats'], usage)


class TestRemoteConfig(unittest.TestCase):
    def test_sponsor_remote_config_protocol(self):
        cfg = main.sponsor_remote_config({
            'sponsor_enabled': True,
            'sponsor_show_minutes': '7',
            'sponsor_links': [
                {'text': '软件维护合辑', 'url': 'https://apk.one.test/'},
                {'text': '软件维护合辑', 'url': 'https://apk.two.test/'},
            ],
            'sponsor_images': {'wx': 'image/zanzhu-wx.png', 'zfb': 'image/zanzhu-zfb.jpg'},
            'sponsor_schedule': {'enabled': True, 'allow_start': 8, 'allow_end': 18},
        })
        self.assertEqual(set(cfg), {
            'sponsorEnabled', 'sponsorShowMinutes', 'sponsorLinks',
            'sponsorImages', 'sponsorSchedule',
        })
        self.assertTrue(cfg['sponsorEnabled'])
        self.assertEqual(cfg['sponsorShowMinutes'], 7)
        self.assertEqual(len(cfg['sponsorLinks']), 2)
        self.assertEqual(cfg['sponsorImages']['wx'], 'image/zanzhu-wx.png')
        self.assertTrue(cfg['sponsorSchedule']['enabled'])
        self.assertEqual(cfg['sponsorSchedule']['allow_start'], 8)


class TestServerInjection(unittest.TestCase):
    def test_inject_camel_case_fields_and_drop_legacy_sponsor(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            out = root / 'output'
            out.mkdir()
            cfg = {
                'servers': {'appPages': ['https://sg.test/']},
                'sponsor_enabled': True,
                'sponsor_show_minutes': 5,
                'sponsor_links': [{'text': '软件维护合辑', 'url': 'https://apk.one.test/'}],
                'sponsor_images': {'wx': 'image/zanzhu-wx.png', 'zfb': 'image/zanzhu-zfb.jpg'},
                'sponsor_schedule': {'enabled': False},
            }
            (root / 'config.yaml').write_text(json.dumps(cfg), encoding='utf-8')
            (out / 'index.html').write_text(
                '<script>/* CX_SERVERS_INJECT */</script>', encoding='utf-8'
            )
            orig_root, orig_output = main.ROOT, main.OUTPUT
            try:
                main.ROOT = root
                main.OUTPUT = out
                main.inject_servers(usage_stats={})
                html = (out / 'index.html').read_text(encoding='utf-8')
            finally:
                main.ROOT, main.OUTPUT = orig_root, orig_output

            self.assertIn('window.CX_SERVERS.sponsorEnabled = true;', html)
            self.assertIn('window.CX_SERVERS.sponsorShowMinutes = 5;', html)
            self.assertIn('window.CX_SERVERS.sponsorLinks = [', html)
            self.assertIn('window.CX_SERVERS.sponsorImages = {', html)
            self.assertIn('window.CX_SERVERS.sponsorSchedule = ', html)
            self.assertIn('window.CX_SERVERS.usageStats = ', html)
            self.assertNotIn('window.CX_SERVERS.sponsor =', html)
            self.assertNotIn('/* CX_SERVERS_INJECT */', html)


if __name__ == '__main__':
    unittest.main()
