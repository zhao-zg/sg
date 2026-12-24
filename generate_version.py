#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
生成版本信息文件
"""
import json
import os
from datetime import datetime

def generate_version_file(output_dir='output', app_version=None, apk_file=None, apk_size=None,
                          sponsor_enabled=True, sponsor_schedule=None, usage_stats=None,
                          data_version=None):
    """生成 version.json 文件

    data_version: 内容数据（歌曲/简谱 JSON + 核心资源清单）的确定性短哈希。
    版本号未变但数据有改动时，PWA 检查更新据此判断需要重新拉取资源列表。
    """
    
    # 从 package.json 读取版本号（唯一真实来源）
    if app_version is None:
        try:
            pkg_file = 'package.json'
            if os.path.exists(pkg_file):
                with open(pkg_file, 'r', encoding='utf-8') as f:
                    pkg = json.load(f)
                    app_version = pkg.get('version', '0.0.0')
                    print(f"✓ 从 package.json 读取版本: {app_version}")
            else:
                app_version = '0.0.0'
                print(f"⚠ 未找到 package.json，使用默认版本: {app_version}")
        except Exception as e:
            print(f"⚠ 无法读取 package.json: {e}")
            app_version = '0.0.0'
    
    # 默认APK文件名
    if apk_file is None:
        apk_file = f'Hymn-v{app_version}.apk'
    
    # 生成版本信息（只保留实际使用的字段）
    version_info = {
        'apk_version': app_version,  # APK版本
        'version': app_version,  # 备用版本号
        'apk_file': apk_file,  # APK文件名
    }
    
    # 添加APK大小（如果提供）
    if apk_size is not None:
        version_info['apk_size'] = apk_size

    # 内容数据版本（同版本号重新部署数据时用于触发 PWA 重新缓存资源）
    if data_version:
        version_info['data_version'] = data_version
    
    # 赞助开关：前端检查更新时据此动态隐藏/显示顾念微工入口
    version_info['sponsor_enabled'] = sponsor_enabled

    # 顾念微工定时开放：前端检查更新时覆盖本地 sponsorSchedule
    if isinstance(sponsor_schedule, dict):
        version_info['sponsor_schedule'] = sponsor_schedule

    # 添加使用统计配置（如果提供）
    if usage_stats is not None:
        version_info['usage_stats'] = usage_stats
    
    # 保存到文件
    version_file = os.path.join(output_dir, 'version.json')
    with open(version_file, 'w', encoding='utf-8') as f:
        json.dump(version_info, f, ensure_ascii=False, indent=2)
    
    print(f"✓ 版本文件已生成: {version_file}")
    print(f"  APK版本: {version_info['apk_version']}")
    print(f"  APK文件: {version_info['apk_file']}")
    
    return version_info

if __name__ == '__main__':
    generate_version_file()
