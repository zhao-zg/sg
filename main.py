#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
诗歌 App 构建脚本
将 src/static/ 复制到 output/，生成 sw.js、manifest.json、version.json，扫描诗歌索引，混淆 JS。
"""
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).parent
SRC_STATIC = ROOT / 'src' / 'static'
TEMPLATES = ROOT / 'src' / 'templates'
OUTPUT = ROOT / 'output'


def copy_static():
    """复制 src/static/ 到 output/（不删除 output/ 中已有的生成目录）"""
    OUTPUT.mkdir(exist_ok=True)
    for item in SRC_STATIC.rglob('*'):
        rel = item.relative_to(SRC_STATIC)
        dest = OUTPUT / rel
        if item.is_dir():
            dest.mkdir(parents=True, exist_ok=True)
        else:
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(item, dest)

    # js/vendor/ → vendor/（根目录），song-resources.js 引用 ./vendor/jszip.min.js
    js_vendor = OUTPUT / 'js' / 'vendor'
    out_vendor = OUTPUT / 'vendor'
    if js_vendor.exists():
        out_vendor.mkdir(exist_ok=True)
        for f in js_vendor.iterdir():
            if f.is_file():
                shutil.copy2(f, out_vendor / f.name)
        print(f'✓ js/vendor → vendor/ ({len(list(js_vendor.iterdir()))} 个文件)')

    print('✓ src/static → output/')


def copy_pdfjs():
    """从 node_modules/pdfjs-dist 复制 PDF.js 到 output/vendor/pdfjs/"""
    pdfjs_src = ROOT / 'node_modules' / 'pdfjs-dist' / 'build'
    pdfjs_dst = OUTPUT / 'vendor' / 'pdfjs'

    if not pdfjs_src.exists():
        print('⚠ node_modules/pdfjs-dist 不存在，跳过 pdfjs 复制')
        return

    pdfjs_dst.mkdir(parents=True, exist_ok=True)
    copied = 0
    for fname in ['pdf.min.mjs', 'pdf.worker.min.mjs']:
        src = pdfjs_src / fname
        if src.exists():
            shutil.copy2(src, pdfjs_dst / fname)
            copied += 1
    print(f'✓ pdfjs 已复制（{copied} 个文件）')


def copy_templates():
    """复制 src/templates/ 的模板到 output/"""
    sw_src = TEMPLATES / 'main_sw.js'
    manifest_src = TEMPLATES / 'main_manifest.json'

    if sw_src.exists():
        shutil.copy2(sw_src, OUTPUT / 'sw.js')
        print('✓ sw.js 已生成')
    else:
        print('⚠ src/templates/main_sw.js 不存在')

    if manifest_src.exists():
        shutil.copy2(manifest_src, OUTPUT / 'manifest.json')
        print('✓ manifest.json 已生成')
    else:
        print('⚠ src/templates/main_manifest.json 不存在')


def scan_songs():
    """运行 scan-songs.js 生成 output/songs/ 索引"""
    resource_dir = ROOT / 'resource'
    if not resource_dir.exists():
        print('⚠ resource/ 目录不存在，跳过诗歌扫描')
        return

    res = subprocess.run(
        ['node', 'tools/scan-songs.js'],
        cwd=str(ROOT),
        capture_output=False
    )
    if res.returncode == 0:
        print('✓ 诗歌索引扫描完成')
    else:
        print('⚠ scan-songs.js 失败（退出码 %d）' % res.returncode)


def generate_version():
    """生成 output/version.json"""
    try:
        from generate_version import generate_version_file
        generate_version_file(str(OUTPUT))
    except Exception as e:
        print(f'⚠ generate_version 失败: {e}')


def obfuscate_js():
    """用 javascript-obfuscator 混淆指定 JS 文件"""
    targets = ['app-update.js', 'theme-toggle.js']
    for fname in targets:
        path = OUTPUT / 'js' / fname
        if not path.exists():
            print(f'⚠ output/js/{fname} 不存在，跳过混淆')
            continue
        res = subprocess.run(
            ['npx', 'javascript-obfuscator', str(path), '--output', str(path)],
            capture_output=True,
            text=True
        )
        if res.returncode == 0:
            print(f'✓ {fname} 混淆完成')
        else:
            print(f'⚠ {fname} 混淆失败: {res.stderr[:300]}')


if __name__ == '__main__':
    print('🔨 开始构建诗歌 App...')
    copy_static()
    copy_pdfjs()
    copy_templates()
    scan_songs()
    generate_version()
    obfuscate_js()
    print('\n✅ 构建完成')
