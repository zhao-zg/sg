#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
split_white_pdfs.py
将白版大 PDF（resource/white/*.pdf）按歌曲切割成逐页小 PDF。

数据来源：直接解析 resource/raw/a*.txt（UTF-8），提取 序号 + 白版 字段，
不依赖 songs JSON 中的 whitePage 字段。

输出目录：resource/white/split/{letter}/{NNN}.pdf
  例：resource/white/split/b/001.pdf  ← 补充本第1首
      resource/white/split/d/001.pdf  ← 大本第1首

命名规则：歌曲编号（no）补零至3位。
运行一次即可；已存在的文件自动跳过（支持增量更新）。
"""

import re
import sys
import io
from pathlib import Path

# Windows GBK 控制台兼容：强制 UTF-8 输出，避免 ✓/✗ 等字符编码报错
if sys.stdout.encoding and sys.stdout.encoding.lower() != 'utf-8':
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
    sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8', errors='replace')

ROOT = Path(__file__).parent.parent
RAW_DIR   = ROOT / 'resource' / 'raw'
WHITE_DIR = ROOT / 'resource' / 'white'
SPLIT_DIR = WHITE_DIR / 'split'

# 单首最多合并的页数（防止异常页码跨度把附录/空白页卷进来）
MAX_PAGES = 6

# 前缀 → 白版大 PDF 文件名（letter）
PREFIX_MAP = {
    'D': 'd',
    'B': 'b',
    'C': 'c',
    'X': 'x',
    'Q': 'q',
    'E': 'e',
}

try:
    import pymupdf as fitz  # PyMuPDF 1.24+
except ImportError:
    try:
        import fitz           # PyMuPDF 旧版兼容名
    except ImportError:
        print('❌ 请安装 PyMuPDF: pip install pymupdf')
        sys.exit(1)


def parse_raw_files():
    """
    解析 resource/raw/a*.txt，返回 [(letter, no, whitePage), ...] 列表。
    a*.txt 是 UTF-8 编码，以 "序号：" 行起始每首。
    """
    tasks = []
    for txt_path in sorted(RAW_DIR.glob('a*.txt')):
        try:
            text = txt_path.read_text(encoding='utf-8')
        except UnicodeDecodeError:
            text = txt_path.read_text(encoding='gbk', errors='replace')

        # 按 "序号：" 切分为各首条目
        blocks = re.split(r'\n(?=序号：)', text)
        for block in blocks:
            no_m    = re.search(r'序号：([A-Z])(-?\d+)', block)
            white_m = re.search(r'白版：(\d+)', block)
            if not no_m or not white_m:
                continue
            prefix     = no_m.group(1)
            no_raw     = int(no_m.group(2))          # 附歌为负数，如 -1
            no         = abs(no_raw)
            white_page = int(white_m.group(1))
            letter     = PREFIX_MAP.get(prefix)
            # 附歌输出文件名带负号：Q-1 → white/split/q/-001.pdf
            name       = ('-' + str(no).zfill(3)) if no_raw < 0 else str(no).zfill(3)
            if letter and white_page > 0:
                tasks.append((letter, name, white_page))
    return tasks


def _is_blank_page(page):
    """判断页面是否完全空白（无文字、无矢量、无图片）。"""
    if page.get_text().strip():
        return False
    if page.get_drawings():
        return False
    if page.get_images(full=True):
        return False
    return True


def main():
    # ── 1. 从 raw/*.txt 收集切割任务 ─────────────────────────────────────────
    tasks = parse_raw_files()
    if not tasks:
        print('⚠ 未找到任何白版条目（resource/raw/a*.txt 中无 白版：字段）')
        sys.exit(1)

    print(f'共 {len(tasks)} 首歌曲有白版，开始切割...\n')

    # ── 2. 按 letter 分组，批量处理 ──────────────────────────────────────────
    by_letter: dict = {}
    for letter, no, white_page in tasks:
        by_letter.setdefault(letter, []).append((no, white_page))

    total_done = 0
    total_skip = 0

    for letter, entries in sorted(by_letter.items()):
        src_path = WHITE_DIR / f'{letter}.pdf'
        if not src_path.exists():
            print(f'⚠ 源文件不存在，跳过：{src_path}')
            continue

        out_dir = SPLIT_DIR / letter
        out_dir.mkdir(parents=True, exist_ok=True)

        print(f'处理 {src_path.name}（{len(entries)} 首）...')
        doc = fitz.open(str(src_path))
        page_count = doc.page_count

        done = skip = 0
        # 按白版页码排序，便于用下一首的起始页推断本首的续页范围
        # 去重：同一首歌（含 148/148-2 这类同页附歌）解析出相同输出名与页码时只保留一条
        seen = set()
        uniq_entries = []
        for name, wp in sorted(entries, key=lambda x: (x[1], x[0])):
            if (name, wp) in seen:
                continue
            seen.add((name, wp))
            uniq_entries.append((name, wp))
        entries_sorted = uniq_entries
        # 所有起始页，用于查找“严格大于当前页”的下一首起始页
        page_starts = sorted({wp for _, wp in entries_sorted})
        for idx, (name, white_page) in enumerate(entries_sorted):
            out_path = out_dir / f'{name}.pdf'

            # 本页范围：从 white_page 到下一个严格更大的起始页前一页；末首只取 1 页
            later = [p for p in page_starts if p > white_page]
            next_page = later[0] if later else white_page + 1
            end_page = min(next_page - 1, white_page + MAX_PAGES - 1)

            page_indices = []
            for p in range(white_page - 1, end_page):
                if p < 0 or p >= page_count:
                    continue
                if _is_blank_page(doc[p]):
                    continue
                page_indices.append(p)
            if not page_indices:
                print(f'  ⚠ 页码越界或空白：{letter}.pdf 第{white_page}页（共{page_count}页），跳过 name={name}')
                continue

            # 已存在且页数一致则跳过；页数不足（旧版只切首页）则覆盖补齐续页
            if out_path.exists():
                try:
                    old_doc = fitz.open(str(out_path))
                    old_pages = old_doc.page_count
                    old_doc.close()
                except Exception:
                    old_pages = -1
                if old_pages == len(page_indices):
                    skip += 1
                    continue

            out_doc = fitz.open()
            for p in page_indices:
                out_doc.insert_pdf(doc, from_page=p, to_page=p)
            out_doc.save(str(out_path), deflate=True, garbage=4)
            out_doc.close()
            done += 1

        doc.close()
        print(f'  ✓ 新增 {done} 个，跳过已有 {skip} 个')
        total_done += done
        total_skip += skip

    print(f'\n✅ 切割完成：新增 {total_done} 个，跳过已有 {total_skip} 个')
    print(f'   输出目录：{SPLIT_DIR}')

if __name__ == '__main__':
    main()
