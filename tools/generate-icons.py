# -*- coding: utf-8 -*-
"""
generate-icons.py — 从源图片生成 App 所需全部规格图标

用法:
    python tools/generate-icons.py <源图片路径>

例如:
    python tools/generate-icons.py android_icons/source-icon.png

生成目标:
    - Android mipmap 图标 (android_icons/)
    - PWA Web 图标 (src/static/icons/)
"""

import sys
import os
from pathlib import Path
from PIL import Image

# ── Android 图标规格 ──────────────────────────────────────────────
# 每个 mipmap 目录对应的图标尺寸
ANDROID_SPECS = {
    'mipmap-mdpi':    48,
    'mipmap-hdpi':    72,
    'mipmap-xhdpi':   96,
    'mipmap-xxhdpi':  144,
    'mipmap-xxxhdpi': 192,
}

# ── PWA / Web 图标规格 ────────────────────────────────────────────
PWA_SPECS = [16, 32, 120, 152, 167, 180, 192, 512]

# ── 根目录 ────────────────────────────────────────────────────────
ROOT = Path(__file__).parent.parent


def make_icon(src: Image.Image, size: int, round_corners: bool = False) -> Image.Image:
    """将源图按原始比例缩放（contain），居中放在透明正方形画布上，保留透明通道。
    若 round_corners=True 则额外裁成圆形（用于 _round 变体）。
    """
    img = src.convert('RGBA')
    w, h = img.size

    # 保持宽高比，按短边 contain 到 size
    ratio = min(size / w, size / h)
    new_w = round(w * ratio)
    new_h = round(h * ratio)
    resized = img.resize((new_w, new_h), Image.LANCZOS)

    # 居中贴到透明正方形画布
    icon = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    offset_x = (size - new_w) // 2
    offset_y = (size - new_h) // 2
    icon.paste(resized, (offset_x, offset_y), resized)

    if round_corners:
        import math
        mask = Image.new('L', (size, size), 0)
        from PIL import ImageDraw
        draw = ImageDraw.Draw(mask)
        draw.ellipse((0, 0, size - 1, size - 1), fill=255)
        result = Image.new('RGBA', (size, size), (0, 0, 0, 0))
        result.paste(icon, mask=mask)
        return result

    return icon


def generate_android(src: Image.Image, android_icons_dir: Path) -> None:
    """生成 Android mipmap 图标（方形 + 圆形）"""
    for folder, size in ANDROID_SPECS.items():
        out_dir = android_icons_dir / folder
        out_dir.mkdir(parents=True, exist_ok=True)

        # 方形图标
        square = make_icon(src, size, round_corners=False)
        square.save(out_dir / 'ic_launcher.png', 'PNG')

        # 圆形图标
        circle = make_icon(src, size, round_corners=True)
        circle.save(out_dir / 'ic_launcher_round.png', 'PNG')

        print(f'  [{size}x{size}] {folder}/ic_launcher.png + ic_launcher_round.png')


def generate_pwa(src: Image.Image, icons_dir: Path) -> None:
    """生成 PWA/Web 图标"""
    for size in PWA_SPECS:
        icon = make_icon(src, size)
        out_path = icons_dir / f'icon-{size}.png'
        icon.save(out_path, 'PNG')
        print(f'  [{size}x{size}] icons/icon-{size}.png')

    # 同时更新 sg-icon.png（使用 512 尺寸作为高清源）
    src_512 = make_icon(src, 512)
    src_512.save(icons_dir / 'sg-icon.png', 'PNG')
    print(f'  [512x512] icons/sg-icon.png')


def main():
    if len(sys.argv) < 2:
        print('用法: python tools/generate-icons.py <源图片路径>')
        print('例如: python tools/generate-icons.py android_icons/source-icon.png')
        sys.exit(1)

    src_path = Path(sys.argv[1])
    if not src_path.is_absolute():
        src_path = ROOT / src_path

    if not src_path.exists():
        print(f'错误: 找不到源图片 "{src_path}"')
        sys.exit(1)

    print(f'源图片: {src_path}')
    src_img = Image.open(src_path)
    print(f'原始尺寸: {src_img.size[0]}x{src_img.size[1]}, 模式: {src_img.mode}')
    print()

    # 生成 Android 图标
    android_dir = ROOT / 'android_icons'
    print('── 生成 Android 图标 ──')
    generate_android(src_img, android_dir)
    print()

    # 生成 PWA 图标
    pwa_dir = ROOT / 'src' / 'static' / 'icons'
    print('── 生成 PWA/Web 图标 ──')
    generate_pwa(src_img, pwa_dir)
    print()

    print('✓ 全部图标生成完成！')
    print()
    print('后续步骤:')
    print('  1. python main.py          — 重新构建 output/')
    print('  2. npm run cap:sync        — 同步到 Android 项目')


if __name__ == '__main__':
    main()
