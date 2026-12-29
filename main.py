#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
诗歌 App 构建脚本
将 src/static/ 复制到 output/，生成 sw.js、manifest.json、version.json，扫描诗歌索引，混淆 JS。
"""
import os
import re
import shutil
import subprocess
import sys
import hashlib
from pathlib import Path

ROOT = Path(__file__).parent
SRC_STATIC = ROOT / 'src' / 'static'
TEMPLATES = ROOT / 'src' / 'templates'
OUTPUT = ROOT / 'output'

# ── 从 package.json 读取版本号（唯一真实来源）──────────────────────────────
import json as _json
_pkg_path = ROOT / 'package.json'
_pkg = _json.loads(_pkg_path.read_text('utf-8')) if _pkg_path.exists() else {}
APP_VERSION = _pkg.get('version', '0.0.0')
APP_NAME    = _pkg.get('app_name', '诗歌')
APP_ID      = _pkg.get('app_id',   'com.hymn.offline')

# 顾念微工：配置归一化 / 中间件生成的通用实现位于项目根目录 sponsor_schedule.py
# （与 cx / books / bible 共用同一份源码，项目差异仅通过参数传入）
from sponsor_schedule import (
    normalize_sponsor_schedule,
    sponsor_images_from_config,
    sync_middleware,
)

DEFAULT_USAGE_STATS_ENDPOINT = 'https://usage.1189.dpdns.org/v1/report'
DEFAULT_USAGE_STATS_ENDPOINTS = [
    DEFAULT_USAGE_STATS_ENDPOINT,
    'https://usage.zhaozg.dpdns.org/v1/report',
]
MAX_USAGE_STATS_ENDPOINTS = 8


def _normalize_usage_stats_endpoint(value):
    """校验单个上报地址；非法时返回空字符串。"""
    if not isinstance(value, str):
        return ''
    endpoint = value.strip()
    if (not endpoint or len(endpoint) > 500
            or not (endpoint.startswith('http://') or endpoint.startswith('https://'))
            or any(ch.isspace() for ch in endpoint)):
        return ''
    return endpoint


def normalize_usage_stats_config(config):
    """归一化 config.yaml 的 usage_stats 配置。"""
    raw = (config or {}).get('usage_stats') or {}
    if not isinstance(raw, dict):
        raw = {}
    enabled_raw = raw.get('enabled', False)
    if isinstance(enabled_raw, str):
        enabled = enabled_raw.strip().lower() in ('1', 'true', 'yes', 'on')
    else:
        enabled = bool(enabled_raw)

    endpoints = []

    def add_endpoint(value):
        endpoint_value = _normalize_usage_stats_endpoint(value)
        if (endpoint_value and len(endpoints) < MAX_USAGE_STATS_ENDPOINTS
                and endpoint_value not in endpoints):
            endpoints.append(endpoint_value)

    raw_endpoint = raw.get('endpoint')
    if isinstance(raw_endpoint, (list, tuple)):
        for item in raw_endpoint:
            add_endpoint(item)
        raw_endpoint = raw_endpoint[0] if raw_endpoint else None
    raw_endpoints = raw.get('endpoints')
    if isinstance(raw_endpoints, (list, tuple)):
        for item in raw_endpoints:
            add_endpoint(item)
    elif raw_endpoints is not None:
        add_endpoint(raw_endpoints)

    endpoint = _normalize_usage_stats_endpoint(raw_endpoint)
    if not endpoint and endpoints:
        endpoint = endpoints[0]
    if not endpoint:
        endpoint = DEFAULT_USAGE_STATS_ENDPOINT
    if not endpoints:
        endpoints = list(DEFAULT_USAGE_STATS_ENDPOINTS)
    if endpoint not in endpoints:
        endpoints.insert(0, endpoint)
        endpoints = endpoints[:MAX_USAGE_STATS_ENDPOINTS]
    try:
        interval_days = int(raw.get('interval_days', 1))
    except (TypeError, ValueError):
        interval_days = 1
    interval_days = max(1, min(30, interval_days))
    try:
        timezone_offset = int(raw.get('timezone_offset', 8))
    except (TypeError, ValueError):
        timezone_offset = 8
    timezone_offset = max(-12, min(14, timezone_offset))
    return {
        'enabled': enabled,
        'endpoint': endpoint,
        'endpoints': endpoints,
        'interval_days': interval_days,
        'timezone_offset': timezone_offset,
    }


def usage_stats_remote_config(usage_cfg):
    """转成运行时注入/version 配置使用的 camelCase 结构。"""
    return {
        'enabled': bool(usage_cfg.get('enabled', False)),
        'endpoint': usage_cfg.get('endpoint', DEFAULT_USAGE_STATS_ENDPOINT),
        'endpoints': list(usage_cfg.get('endpoints') or DEFAULT_USAGE_STATS_ENDPOINTS),
        'intervalDays': usage_cfg.get('interval_days', 1),
        'timezoneOffset': usage_cfg.get('timezone_offset', 8),
    }


def sponsor_remote_config(config):
    """将 config.yaml 的赞助配置转换为运行时注入使用的 camelCase 结构。"""
    show_minutes = 5
    if isinstance(config.get('sponsor_show_minutes'), (int, float, str)):
        try:
            show_minutes = max(0, int(config.get('sponsor_show_minutes')))
        except (TypeError, ValueError):
            show_minutes = 5

    links = []
    raw_links = config.get('sponsor_links') or []
    if isinstance(raw_links, list):
        for item in raw_links:
            if not isinstance(item, dict):
                continue
            links.append({
                'text': item.get('text', '') if isinstance(item.get('text'), str) else '',
                'url': item.get('url', '') if isinstance(item.get('url'), str) else '',
            })

    images = {}
    raw_images = config.get('sponsor_images') or {}
    if isinstance(raw_images, dict):
        for key, value in raw_images.items():
            if isinstance(value, str) and value.strip():
                images[str(key)] = value.strip()

    return {
        'sponsorEnabled': config.get('sponsor_enabled', True) is not False,
        'sponsorShowMinutes': show_minutes,
        'sponsorLinks': links,
        'sponsorImages': images,
        'sponsorSchedule': normalize_sponsor_schedule(config.get('sponsor_schedule')),
    }


def generate_sponsor_middleware(config, project_root='.', output_dir=None):
    """根据 sponsor_schedule 生成 Pages Functions 的 _middleware.js。

    时间窗只作用于「顾念微工」二维码图片，站点其它请求（含 version.json 等检查更新接口）一律放行。
    文件名前缀使用 sg 的 zanzhu-，图片路径前缀使用 /image/。
    """
    schedule = normalize_sponsor_schedule(config.get('sponsor_schedule'))
    paths = [os.path.join(str(project_root), 'functions', '_middleware.js')]
    if output_dir:
        paths.append(os.path.join(str(output_dir), 'functions', '_middleware.js'))
    return sync_middleware(
        schedule,
        paths,
        image_prefix='/image/',
        image_names=sponsor_images_from_config(config),
        name_prefix='zanzhu-',
        sponsor_enabled=config.get('sponsor_enabled', True) is not False,
    )


def generate_app_config():
    """从 package.json 生成 output/app_config.json（浏览器运行时读取）"""
    OUTPUT.mkdir(exist_ok=True)
    cfg = {'app_name': APP_NAME, 'app_id': APP_ID, 'version': APP_VERSION}
    out = OUTPUT / 'app_config.json'
    out.write_text(_json.dumps(cfg, ensure_ascii=False, indent=2) + '\n', 'utf-8')
    print(f'✓ output/app_config.json → {APP_VERSION}')


def copy_static():
    """复制 src/static/ 到 output/（不删除 output/ 中已有的生成目录）"""
    OUTPUT.mkdir(exist_ok=True)
    # jianpu/ 为 pack-jianpu.py 整体重建产物：先清 output/jianpu，避免旧版按曲文件残留被一起部署
    jp_out = OUTPUT / 'jianpu'
    if jp_out.exists():
        shutil.rmtree(jp_out)
    # icons/ 仅来自 src/static/icons：清空后再复制，避免旧版大图标残留（如已删除的 icon.png）
    icons_out = OUTPUT / 'icons'
    if icons_out.exists():
        shutil.rmtree(icons_out)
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


def copy_changelog():
    """将根目录 changelog.json 复制到 output/（供 App/PWA 检查更新时拉取更新内容）。
    与 src/static 不同，changelog.json 位于仓库根目录，需单独复制。"""
    src = ROOT / 'changelog.json'
    if not src.exists():
        print('⚠ 根目录 changelog.json 不存在，跳过复制')
        return
    shutil.copy2(src, OUTPUT / 'changelog.json')
    print('✓ changelog.json 已复制到 output/')


def copy_functions():
    """输出 functions/（Pages Function 服务端伪装拦截）到 output/functions/，
    wrangler pages deploy output 会自动识别部署目录内的 functions 目录。"""
    fn_src = ROOT / 'functions'
    fn_dst = OUTPUT / 'functions'
    if not fn_src.exists():
        return
    # 先清空旧副本防残留；_middleware.js 由 generate_sponsor_middleware 单独生成/清理
    if fn_dst.exists():
        shutil.rmtree(fn_dst)
    shutil.copytree(fn_src, fn_dst, ignore=shutil.ignore_patterns('_middleware.js'))
    print(f'✓ functions/ → output/functions/')


def copy_pdfjs():
    """从 node_modules/pdfjs-dist 复制 PDF.js 到 output/vendor/pdfjs/

    必须使用 legacy 构建：现代构建使用了私有类字段（#x）等 ES2022 语法，
    iOS 13 / Safari 13.1 解析即报 SyntaxError（白屏）。
    legacy 构建已转译为 ES2018 语法，兼容旧版 Safari。"""
    pdfjs_src = ROOT / 'node_modules' / 'pdfjs-dist' / 'legacy' / 'build'
    pdfjs_dst = OUTPUT / 'vendor' / 'pdfjs'

    if not pdfjs_src.exists():
        print('⚠ node_modules/pdfjs-dist/legacy/build 不存在，保留 src/static 中的 PDF.js')
        return

    pdfjs_dst.mkdir(parents=True, exist_ok=True)
    copied = 0
    for fname in ['pdf.min.js', 'pdf.worker.min.js']:
        src = pdfjs_src / fname
        if src.exists():
            shutil.copy2(src, pdfjs_dst / fname)
            copied += 1
    print(f'✓ pdfjs(legacy) 已复制（{copied} 个文件）')


def copy_templates():
    """复制 src/templates/ 的模板到 output/"""
    sw_src = TEMPLATES / 'main_sw.js'
    manifest_src = TEMPLATES / 'main_manifest.json'
    headers_src = TEMPLATES / '_headers'

    if sw_src.exists():
        sw_content = sw_src.read_text('utf-8')
        sw_content = sw_content.replace('{{APP_VERSION}}', APP_VERSION)
        (OUTPUT / 'sw.js').write_text(sw_content, 'utf-8')
        print(f'✓ sw.js 已生成 (v{APP_VERSION})')
    else:
        print('⚠ src/templates/main_sw.js 不存在')

    if manifest_src.exists():
        shutil.copy2(manifest_src, OUTPUT / 'manifest.json')
        print('✓ manifest.json 已生成')
    else:
        print('⚠ src/templates/main_manifest.json 不存在')

    if headers_src.exists():
        shutil.copy2(headers_src, OUTPUT / '_headers')
        print('✓ _headers 已生成')


def scan_songs(rescan=False):
    """合并 raw/*.txt 富数据到 output/songs/；仅当 rescan=True 时重新扫描 PDF 文件系统。

    - rescan=False（默认）：跳过 scan，直接用 copy_static 已复制的预提交 JSON，只做 merge
    - rescan=True（--rescan）：完整 scan → merge → 同步回 src/static/songs/
    """
    resource_dir = ROOT / 'resource'
    raw_dir = resource_dir / 'raw'

    if rescan:
        # 检测是否有诗歌 PDF 目录（排除 raw/、white/、MP3/）
        pdf_cats = []
        if resource_dir.exists():
            for d in resource_dir.iterdir():
                if d.is_dir() and d.name not in ('raw', 'white', 'MP3'):
                    pdf_cats.append(d.name)
        if pdf_cats:
            res = subprocess.run(
                ['node', 'tools/scan-songs.js'],
                cwd=str(ROOT),
                capture_output=False
            )
            if res.returncode != 0:
                print('⚠ scan-songs.js 失败（退出码 %d）' % res.returncode)
                return
            print('✓ 诗歌索引扫描完成')
            # scan-tehui.js 独立扫描特会标语诗歌/毕业诗歌（scan-songs.js 跳过这两个分类）
            res_tehui = subprocess.run(
                ['node', 'tools/scan-tehui.js'],
                cwd=str(ROOT),
                capture_output=False
            )
            if res_tehui.returncode != 0:
                print('⚠ scan-tehui.js 失败（退出码 %d）' % res_tehui.returncode)
            else:
                print('✓ 特会/毕业索引扫描完成')
        else:
            print('⚠ --rescan 指定但未找到 PDF 目录，跳过 scan')
    else:
        print('ℹ 跳过 PDF 扫描（使用预提交 JSON；如需重建索引请加 --rescan）')

    # 合并 raw/*.txt 富数据（无论是否有 PDF 均执行，以便 raw txt 改动生效）
    if not raw_dir.exists():
        print('⚠ resource/raw/ 不存在，跳过富数据合并')
        return
    res2 = subprocess.run(
        ['node', 'tools/merge-hymn-info.js'],
        cwd=str(ROOT),
        capture_output=False
    )
    if res2.returncode != 0:
        print('⚠ merge-hymn-info.js 失败（退出码 %d）' % res2.returncode)
        return
    print('✓ 富数据合并完成（作者/歌词/背景/经节/简谱）')

    # 同步回 src/static/songs/（方便提交到仓库，供下次构建使用）
    out_songs = OUTPUT / 'songs'
    src_songs = ROOT / 'src' / 'static' / 'songs'
    if out_songs.exists():
        src_songs.mkdir(parents=True, exist_ok=True)
        for f in out_songs.iterdir():
            if f.suffix == '.json':
                shutil.copy2(f, src_songs / f.name)
        print('✓ output/songs/ → src/static/songs/ 已同步')


def extract_core_urls(html):
    """从 index.html 提取 window.__cxCoreUrls = [ ... ] 数组里的 URL 字符串。"""
    m = re.search(r'window\.__cxCoreUrls\s*=\s*\[(.*?)\]\s*;', html, re.S)
    if not m:
        return []
    urls = re.findall(r"'([^']*)'", m.group(1))
    return [u for u in urls if u]


def generate_core_urls():
    """导出 output/core-urls.json（PWA 更新时跳过缓存拉取新版核心资源列表，避免旧页面清单漏新文件）。"""
    index_path = OUTPUT / 'index.html'
    if not index_path.exists():
        print('⚠ output/index.html 不存在，跳过 core-urls.json')
        return []
    urls = extract_core_urls(index_path.read_text('utf-8'))
    if not urls:
        print('⚠ 未从 index.html 提取到 __cxCoreUrls，跳过 core-urls.json')
        return []
    (OUTPUT / 'core-urls.json').write_text(
        _json.dumps(urls, ensure_ascii=False, indent=2) + '\n', 'utf-8')
    print(f'✓ core-urls.json 已生成（{len(urls)} 个核心资源）')
    return urls


def compute_data_version():
    """对内容数据（歌曲/简谱 JSON + 核心资源清单）计算确定性短哈希。

    版本号未变但数据重新部署时，PWA 据此判断资源列表有变化并重新缓存。"""
    h = hashlib.sha256()
    files = []
    core = OUTPUT / 'core-urls.json'
    if core.exists():
        files.append(core)
    for sub in ('songs', 'jianpu'):
        d = OUTPUT / sub
        if d.is_dir():
            files.extend(p for p in d.rglob('*.json') if p.is_file())
    for f in sorted(files, key=lambda p: p.relative_to(OUTPUT).as_posix()):
        rel = f.relative_to(OUTPUT).as_posix()
        h.update(rel.encode('utf-8'))
        h.update(b'\0')
        h.update(f.read_bytes())
        h.update(b'\0')
    return h.hexdigest()[:16]


def generate_version(sponsor_enabled=True, sponsor_schedule=None, usage_stats=None, data_version=None):
    """生成 output/version.json"""
    try:
        from generate_version import generate_version_file
        generate_version_file(
            str(OUTPUT),
            sponsor_enabled=sponsor_enabled,
            sponsor_schedule=sponsor_schedule,
            usage_stats=usage_stats,
            data_version=data_version,
        )
    except Exception as e:
        print(f'⚠ generate_version 失败: {e}')


def inject_servers(usage_stats=None):
    """将 config.yaml 中的 servers 配置注入到 output/index.html"""
    import json
    try:
        import yaml
    except ImportError:
        print('⚠ 缺少 pyyaml，请执行 pip install pyyaml')
        return
    config_path = ROOT / 'config.yaml'
    index_path = OUTPUT / 'index.html'
    if not config_path.exists() or not index_path.exists():
        return
    with open(config_path, 'r', encoding='utf-8') as f:
        config = yaml.safe_load(f) or {}
    servers = config.get('servers', {})
    # 生成 CX_SERVERS 赋值语句
    lines = ['window.CX_SERVERS = window.CX_SERVERS || {};']
    for key, val in servers.items():
        lines.append('window.CX_SERVERS.%s = %s;' % (key, json.dumps(val, ensure_ascii=False)))
    cloudflare = servers.get('cloudflare') or servers.get('appPages') or []
    if cloudflare:
        lines.append('window.CX_SERVERS.cloudflare = %s;' % json.dumps(cloudflare, ensure_ascii=False))
    if usage_stats is None:
        usage_stats = normalize_usage_stats_config(config)
    lines.append(
        'window.CX_SERVERS.usageStats = %s;'
        % json.dumps(usage_stats_remote_config(usage_stats), ensure_ascii=False)
    )
    sponsor_cfg = sponsor_remote_config(config)
    for key in ('sponsorEnabled', 'sponsorShowMinutes', 'sponsorLinks',
                'sponsorImages', 'sponsorSchedule'):
        lines.append(
            'window.CX_SERVERS.%s = %s;'
            % (key, json.dumps(sponsor_cfg[key], ensure_ascii=False))
        )
    # 开发版通道地址配置：BASE64(JSON) 写入 CX_SERVERS.devCfg（不在明文地址中暴露）
    try:
        import base64 as _base64
        _root = str(ROOT)
        if _root not in sys.path:
            sys.path.insert(0, _root)
        from scripts.dev_channel import dev_channel_config_enc
        _dev_mirrors = servers.get('githubMirrors') or servers.get('github_mirrors') or []
        dev_payload = dev_channel_config_enc('sg', _dev_mirrors)
        lines.append('window.CX_SERVERS.devCfg = %s;' % json.dumps(dev_payload))
    except Exception as e:
        print(f'⚠ 开发版通道配置生成失败（已跳过）: {e}')
    # 所有服务器地址统一写入 js/remote-config.js（index.html 仅以 <script src> 引用）；
    # devCfg 为 RC4+BASE64 加密串，构建后由 obfuscate_js() 对 remote-config.js 做混淆。
    script_content = ' '.join(lines)
    js_dir = OUTPUT / 'js'
    js_dir.mkdir(parents=True, exist_ok=True)
    js_path = js_dir / 'remote-config.js'
    with open(js_path, 'w', encoding='utf-8') as f:
        f.write('/* 自动生成：服务器地址集合（构建期生成；CI 混淆） */\n' + script_content + '\n')
    print('✓ js/remote-config.js 已生成（地址集合 + devCfg 加密配置）')


def inject_app_version():
    """将 APP_VERSION 注入到 output/index.html 的 CX_APP_VERSION_INJECT 占位符"""
    index_path = OUTPUT / 'index.html'
    if not index_path.exists():
        return
    with open(index_path, 'r', encoding='utf-8') as f:
        html = f.read()
    placeholder = '/* CX_APP_VERSION_INJECT */'
    if placeholder not in html:
        print('⚠ index.html 中未找到 CX_APP_VERSION_INJECT 占位符，跳过注入')
        return
    inject_script = "window.CX_APP_VERSION = '%s';" % APP_VERSION
    html = html.replace(placeholder, inject_script)
    # 同时回填 meta app-version，反馈/外部脚本直接读 meta 也能拿到版本
    html = re.sub(
        r'(<meta\s+name=["\']app-version["\']\s+content=["\'])([^"\']*)(["\'])',
        lambda m: m.group(1) + APP_VERSION + m.group(3),
        html,
        count=1,
        flags=re.IGNORECASE,
    )
    with open(index_path, 'w', encoding='utf-8') as f:
        f.write(html)
    print('✓ CX_APP_VERSION=%s 已注入 index.html（含 meta app-version）' % APP_VERSION)


def inject_hot_config():
    """将统一热更配置注入到 output/index.html 的 CX_HOT_INJECT 占位符"""
    index_path = OUTPUT / 'index.html'
    if not index_path.exists():
        return
    with open(index_path, 'r', encoding='utf-8') as f:
        html = f.read()
    placeholder = '/* CX_HOT_INJECT */'
    if placeholder not in html:
        print('⚠ index.html 中未找到 CX_HOT_INJECT 占位符，跳过注入')
        return
    parts = APP_VERSION.split('.')
    base_line = '.'.join(parts[:2]) if len(parts) >= 2 else APP_VERSION
    cfg = {
        'app': 'sg',
        'version': APP_VERSION,
        'baseLine': base_line,
        'autoCheckDefault': True,
        'releasePath': 'hot/release.json',
    }
    inject_script = 'window.__CX_HOT__ = %s;' % _json.dumps(cfg, ensure_ascii=False)
    html = html.replace(placeholder, inject_script)
    with open(index_path, 'w', encoding='utf-8') as f:
        f.write(html)
    print('✓ 统一热更配置已注入 index.html')


def obfuscate_js():
    """用 javascript-obfuscator 混淆指定 JS 文件（仅本地已安装时执行）"""
    # 只用本地安装版本，避免 npx 联网下载卡住
    bin_name = 'javascript-obfuscator.cmd' if sys.platform == 'win32' else 'javascript-obfuscator'
    obfuscator_bin = ROOT / 'node_modules' / '.bin' / bin_name
    if not obfuscator_bin.exists():
        print('⚠ javascript-obfuscator 未安装，跳过混淆（npm install javascript-obfuscator --save-dev）')
        return

    targets = ['remote-config.js', 'app-update.js', 'theme-toggle.js']
    for fname in targets:
        path = OUTPUT / 'js' / fname
        if not path.exists():
            print(f'⚠ output/js/{fname} 不存在，跳过混淆')
            continue
        cmd = [str(obfuscator_bin), str(path), '--output', str(path), '--seed', '20241225']
        if fname == 'remote-config.js':
            # 地址集合文件：RC4 字符串数组 + 控制流 + 标识符十六进制等强混淆（与 cx/books 同级别）
            cmd += [
                '--compact', 'true',
                '--string-array', 'true',
                '--string-array-encoding', 'rc4',
                '--string-array-threshold', '1',
                '--string-array-wrappers-count', '3',
                '--string-array-wrappers-chained-calls', 'true',
                '--string-array-calls-transform', 'true',
                '--control-flow-flattening', 'true',
                '--dead-code-injection', 'true',
                '--identifier-names-generator', 'hexadecimal',
                '--identifiers-prefix', '_0x',
                '--self-defending', 'true',
                '--simplify', 'true',
            ]
        res = subprocess.run(cmd, capture_output=True, text=True)
        if res.returncode == 0:
            print(f'✓ {fname} 混淆完成')
        else:
            print(f'⚠ {fname} 混淆失败: {res.stderr[:300]}')


def build_hot_release_output():
    """统一热更（v3）：清理旧热更产物并生成 output/hot/。"""
    from scripts.build_hot_release import build_hot_release, cleanup_legacy_output
    removed = cleanup_legacy_output(str(ROOT), str(OUTPUT))
    if removed:
        print('✓ 已清理旧热更产物: %s' % ', '.join(removed))
    result = build_hot_release(str(ROOT), 'sg', str(OUTPUT))
    print('✓ 热更清单已生成: %s files=%d total=%.2fMB' % (
        result['version'], result['fileCount'], result['totalSize'] / (1024 * 1024)))


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description='诗歌 App 构建脚本')
    parser.add_argument('--rescan', action='store_true', help='重新扫描 PDF 文件系统并重建诗歌索引')
    args = parser.parse_args()

    print('🔨 开始构建诗歌 App...')
    config = {}
    try:
        import yaml as _yaml
        with open(ROOT / 'config.yaml', 'r', encoding='utf-8') as f:
            config = _yaml.safe_load(f) or {}
    except Exception:
        pass
    generate_app_config()
    copy_static()
    copy_changelog()
    copy_functions()
    generate_sponsor_middleware(config, project_root=ROOT, output_dir=OUTPUT)
    copy_pdfjs()
    copy_templates()
    scan_songs(rescan=args.rescan)
    generate_core_urls()
    data_version = ''
    try:
        data_version = compute_data_version()
    except Exception as e:
        print(f'⚠ 计算 data_version 失败: {e}')
    sponsor_schedule = (
        normalize_sponsor_schedule(config.get('sponsor_schedule'))
        if config.get('sponsor_schedule') else None
    )
    usage_stats = normalize_usage_stats_config(config) if config else None
    generate_version(
        sponsor_enabled=config.get('sponsor_enabled', True) is not False,
        sponsor_schedule=sponsor_schedule,
        usage_stats=usage_stats,
        data_version=data_version,
    )
    inject_servers(usage_stats=usage_stats)
    inject_app_version()
    inject_hot_config()
    obfuscate_js()
    build_hot_release_output()
    print('\n✅ 构建完成')
