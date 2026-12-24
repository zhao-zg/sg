# -*- coding: utf-8 -*-
"""PWA 资源清单（core-urls.json）与数据版本（data_version）测试"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding='utf-8')
    except Exception:
        pass

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import main  # noqa: E402
from generate_version import generate_version_file  # noqa: E402


class TestCoreUrls(unittest.TestCase):
    def test_extract_core_urls_from_real_index(self):
        html = (main.SRC_STATIC / 'index.html').read_text(encoding='utf-8')
        urls = main.extract_core_urls(html)
        self.assertIn('./', urls)
        self.assertIn('./songs/index.json', urls)
        self.assertIn('./jianpu/index.json', urls)
        self.assertIn('./js/jianpu-renderer.js', urls)
        self.assertIn('./js/app-update.js', urls)
        self.assertEqual(len(urls), len(set(urls)))

    def test_generate_core_urls_writes_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            (out / 'index.html').write_text(
                "<script>window.__cxCoreUrls = ['./','./js/app-update.js'];</script>",
                encoding='utf-8',
            )
            orig_output = main.OUTPUT
            try:
                main.OUTPUT = out
                urls = main.generate_core_urls()
            finally:
                main.OUTPUT = orig_output
            self.assertEqual(urls, ['./', './js/app-update.js'])
            saved = json.loads((out / 'core-urls.json').read_text(encoding='utf-8'))
            self.assertEqual(saved, ['./', './js/app-update.js'])


class TestDataVersion(unittest.TestCase):
    def _make_output(self, tmp, jianpu_text='{"v":1}'):
        out = Path(tmp)
        (out / 'songs').mkdir()
        (out / 'jianpu').mkdir()
        (out / 'songs' / 'index.json').write_text('{"categories":[]}', encoding='utf-8')
        (out / 'jianpu' / 'index.json').write_text(jianpu_text, encoding='utf-8')
        (out / 'core-urls.json').write_text('["./"]', encoding='utf-8')
        return out

    def test_deterministic_and_changes_with_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = self._make_output(tmp)
            orig_output = main.OUTPUT
            try:
                main.OUTPUT = out
                v1 = main.compute_data_version()
                v2 = main.compute_data_version()
                self.assertEqual(v1, v2)
                self.assertRegex(v1, r'^[0-9a-f]{16}$')
                (out / 'jianpu' / 'index.json').write_text('{"v":2}', encoding='utf-8')
                v3 = main.compute_data_version()
                self.assertNotEqual(v1, v3)
            finally:
                main.OUTPUT = orig_output

    def test_data_version_written_to_version_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            info = generate_version_file(output_dir=tmp, app_version='1.2.3', data_version='abcdef0123456789')
            with open(os.path.join(tmp, 'version.json'), encoding='utf-8') as f:
                data = json.load(f)
            self.assertEqual(info['data_version'], 'abcdef0123456789')
            self.assertEqual(data['data_version'], 'abcdef0123456789')

    def test_data_version_omitted_when_not_provided(self):
        with tempfile.TemporaryDirectory() as tmp:
            info = generate_version_file(output_dir=tmp, app_version='1.2.3')
            self.assertNotIn('data_version', info)


if __name__ == '__main__':
    unittest.main()