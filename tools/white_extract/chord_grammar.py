# -*- coding: utf-8 -*-
"""和弦语法：规范化、合法性校验、token 拆解（双记谱/连字符链/非和弦标记）。"""
import re

CHORD_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789#/+-()'

# 严格但覆盖常见流行和弦写法：A / Am / A7 / Am7 / Asus4 / A7sus4 / Aadd9 / Am7b5 / C/E / C#m7
_ROOT = r'[A-G][#b]?'
_QUAL = r'(?:maj|min|dim|aug|sus2|sus4|sus|m|M|\+|°)?'
## 数字只允许常见和弦音级：5/6/7/9/11/13，避免把 OCR 噪声 1/2/3/4/8 当成合法和弦
_NUM = r'(?:13|11|[5679])?'
## 修饰符：sus4 / add9 / no3 / b5 / #11 等；不重复出现 m（防 Dmmm / G7m7 之类的串字）
_MOD = r'(?:(?:sus2|sus4|add\d{1,2}|no\d|[b#]\d{1,2})){0,3}'
_BASS = r'(?:/[A-G][#b]?)?'
CHORD_OK_RE = re.compile(r'^' + _ROOT + _QUAL + _NUM + _MOD + _BASS + r'$')

_MARK_RE = re.compile(r'^(?:N\.?C\.?|Fine\.?|D\.?[SC]\.?|To\s*Coda|Coda|%)$', re.I)


def _norm(s):
    s = (s or '').strip().replace('\u266d', 'b').replace('\u266f', '#')
    # 部分 PDF 字体把降号映射成 °；D°m 实际是 Dbm（D° 仍保留为减和弦）
    s = s.replace('\u00b0m', 'bm').replace('\u00b0M', 'bM')
    s = s.replace('\uff0d', '-').replace('\u2014', '-').replace(' ', '')
    s = s.replace('\uff08', '(').replace('\uff09', ')')
    if not s:
        return ''
    # 前缀降/升号：bB → Bb；#F → F#（根音必须是大写 A-G，小写字母多为 OCR 噪声）
    if len(s) >= 2 and s[0] in 'b#' and s[1] in 'ABCDEFG':
        s = s[1] + s[0] + s[2:]
    # 等音异名：E#/B# 在和弦谱中按 F#/C 处理
    if s.startswith('E#'):
        s = 'F#' + s[2:]
    elif s.startswith('B#'):
        s = 'C' + s[2:]
    for a, b in (('Maj', 'maj'), ('Min', 'min'), ('Dim', 'dim'), ('Aug', 'aug'),
                 ('Sus', 'sus'), ('Add', 'add'), ('No', 'no')):
        s = s.replace(a, b)
    return s


def is_mark(raw):
    s = (raw or '').strip()
    return bool(_MARK_RE.match(s))


def valid_chord(s):
    if not s:
        return False
    s = _norm(s)
    if not s or s[0] not in 'ABCDEFG':
        return False
    return bool(CHORD_OK_RE.match(s))


def normalize(raw):
    """返回规范化和弦（无效返回 None）。"""
    s = _norm(raw)
    if valid_chord(s):
        return s
    return None


def parse_token(raw):
    """解析一个和弦 token（可能含双记谱/连字符链）→ [{c, alt?, raw, pos}]；pos∈(0,1) 为链内位置。"""
    raw = (raw or '').strip().replace('\uff08', '(').replace('\uff09', ')')
    if not raw or is_mark(raw):
        return []
    alt = None
    inner_raw = None
    m = re.match(r'^([^()]*)\(([^()]*)\)(.*)$', raw)
    if m:
        inner_raw = m.group(2).strip()
        head = (m.group(1) + m.group(3)).strip()
        cand = _norm(inner_raw)
        alt = cand if valid_chord(cand) else None
    else:
        head = raw
    head = _norm(head)
    if not head:
        # 纯括号和弦如 (E)：保留括号写法，供双记谱/续行备用和弦显示
        if inner_raw is not None:
            cand = _norm(inner_raw)
            if valid_chord(cand):
                return [{'c': '(' + cand + ')', 'raw': raw, 'pos': 0.5}]
        return []
    # 连字符链：Asus4-C7- → ['Asus4','C7']；前缀 '-' 忽略
    segs = [x for x in re.split(r'-+', head) if x]
    if len(segs) <= 1:
        segs = [head]
    out = []
    n = len(segs)
    for k, seg in enumerate(segs):
        s = _norm(seg)
        if not valid_chord(s):
            continue
        item = {'c': s, 'raw': seg, 'pos': round((k + 0.5) / n, 4)}
        if alt:
            item['alt'] = alt
        if inner_raw is not None and n == 1:
            # 双和弦/括号补充写法（D(C)、A(7)、F6(Dm)、B(7)）：disp 保留括号原样用于显示，
            # 不能只保留主体和弦导致括号内容丢失
            inner_disp = alt or _norm(inner_raw) or inner_raw
            item['disp'] = s + '(' + inner_disp + ')'
        out.append(item)
    return out