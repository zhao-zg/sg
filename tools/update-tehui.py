# -*- coding: utf-8 -*-
"""
update-tehui.py — 特会标语诗歌包 自动更新脚本（bibletool.online）

将 https://bibletool.online/hymns/sort.php?book=csr 下的特会标语诗歌同步到本地综合包：
  resource/综合包/特会标语诗歌/
    tehuibiaoyushige/{0-9}/*.pdf   歌谱 PDF（文件名 = T 序号）
    t/{0-9}/*.mp3                   MP3 音频（XX/DX/HC/QX 有音频；HY 无音频）
    res/a106.txt                   歌词数据（序号：/标题：/歌词：）
    res/load-t.txt                  包元数据（保持现状）

资源获取方式（已验证）：
  - 列表页  https://bibletool.online/hymns/list.php?per=500&sort=csr&sub={XX|DX|HY|HC|QX}
  - 音频    json.php?a=hymns/新诗分享/{分类}  → songdata[]（orig_type/orig_id/song_name/file_path）
  - 歌谱 PDF https://www.bibletool.online/data/hymns/pdf/{csrpu|bupro}/{id}.pdf
            （orig_type=csr → csrpu；orig_type=bu → bupro；404 时自动回退另一路径）
  - 歌词    详情页 https://www.bibletool.online/hymns/{csr|bu}-{id}（h1 后的正文）

匹配策略（本地 T 编号 ↔ 网站歌曲）：
  Round 1  同年代 + 标题规范化包含
  Round 2  同年代 + 歌词相似度（difflib，解决「主题名 vs 首句名」差异）
  Round 3  跨年代 + 标题包含（双向 norm 长度 ≥4 保护，防误匹配超短标题）

编号规则（沿用本地 T 规则）：
  T 后数字 = (年份-1990 两位) + 该年第几首（年内顺序：华语→夏训→冬训→华成→全训→FTTB）
  例：T011=1991年第1首；T353=2025年第3首；一年超过 9 首时序号自然进位（如 T2310）。
  FTTB（无年份）追加到最新年份末尾。

用法：
  python tools/update-tehui.py --dry-run        预览映射与新增编号，不下载
  python tools/update-tehui.py                  完整更新（PDF+MP3+歌词）
  python tools/update-tehui.py --pdf-only       只更新 PDF 与歌词
  python tools/update-tehui.py --mp3-only       只更新 MP3
  python tools/update-tehui.py --skip-existing  跳过本地已存在的文件

依赖：Python 3.8+ 标准库
"""

import re
import os
import sys
import json
import time
import difflib
import urllib.request
import urllib.parse
import ssl

BASE = "https://www.bibletool.online"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")
REFERER = BASE + "/hymnal/playnew.php"

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PKG_DIR = os.path.join(ROOT, "resource", "综合包", "特会标语诗歌")

# 分类定义：key → (json 路径, list sub, 是否有音频)
CATS = {
    "XX": ("hymns/新诗分享/夏季训练", "XX", True),
    "DX": ("hymns/新诗分享/冬季训练", "DX", True),
    "HY": (None, "HY", False),          # 华语特会无音频
    "HC": ("hymns/新诗分享/华语成全", "HC", True),
    "QX": ("hymns/新诗分享/全训诗歌", "QX", True),
}

# 年内排序：华语 → 夏训 → 冬训 → 华成 → 全训 → 其他
TYPE_ORDER = {"HY": 0, "XX": 1, "DX": 2, "HC": 3, "QX": 4}

SSL = ssl.create_default_context()
SSL.check_hostname = False
SSL.verify_mode = ssl.CERT_NONE

_lyrics_cache = {}   # (orig_id, orig_type) -> lyrics


def http_get(url, referer=None, timeout=40, retries=3):
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={
                "User-Agent": UA,
                "Accept": "*/*",
                "Accept-Language": "zh-CN,zh;q=0.9",
            })
            if referer:
                req.add_header("Referer", referer)
            with urllib.request.urlopen(req, timeout=timeout, context=SSL) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            # 404/403/410 等确定性失败不重试，直接抛出
            if e.code in (404, 403, 410):
                raise
            if attempt == retries - 1:
                raise
            time.sleep(1.2 * (attempt + 1))
        except Exception:
            if attempt == retries - 1:
                raise
            time.sleep(1.2 * (attempt + 1))
    return b""


# ── 抓取 ──────────────────────────────────────────────────────────────────

def fetch_json(cat_key):
    """json.php 音频列表 → [{cat, orig_id, orig_type, song_name, audio_url}]"""
    path = CATS[cat_key][0]
    if not path:
        return []
    url = BASE + "/hymnal/json.php?a=" + urllib.parse.quote(path, safe="/")
    raw = http_get(url, referer=REFERER)
    if not raw:
        return []
    try:
        data = json.loads(raw.decode("utf-8-sig"))
    except Exception:
        return []
    out = []
    for s in data.get("songdata", []):
        out.append({
            "cat": cat_key,
            "orig_id": str(s.get("orig_id") or "").strip(),
            "orig_type": str(s.get("orig_type") or "").strip(),
            "song_name": (s.get("song_name") or "").strip(),
            "audio_url": (BASE + s["file_path"]) if s.get("file_path") else None,
        })
    return out


def fetch_list_page(cat_key):
    """列表页 → [{label, href_id, title}]"""
    sub = CATS[cat_key][1]
    url = f"{BASE}/hymns/list.php?per=500&sort=csr&sub={sub}"
    html = http_get(url, referer=BASE + "/hymns/sort.php?book=csr").decode("utf-8", "ignore")
    items = []
    pat = re.compile(
        r"<div class='item-num'><span class='font1'>([^<]*)</span></div>\s*"
        r"<div class='item-title'><a class='content13 link-title' href='(csr-(\d+))'[^>]*>(.*?)</a>",
        re.S,
    )
    for m in pat.finditer(html):
        items.append({
            "cat": cat_key,
            "label": m.group(1).strip(),
            "orig_id": m.group(3),
            "orig_type": "csr",
            "song_name": re.sub(r"<[^>]+>", "", m.group(4)).strip(),
        })
    return items


def fetch_lyrics(orig_id, orig_type=""):
    """详情页歌词。orig_type 为 bu 时用 bu-{id} 详情页。"""
    if not orig_id:
        return ""
    prefix = "bu" if orig_type == "bu" else "csr"
    url = f"{BASE}/hymns/{prefix}-{orig_id}"
    try:
        raw = http_get(url, referer=BASE + "/hymns/")
    except Exception:
        return ""
    html = raw.decode("utf-8", "ignore")
    h1 = html.find("<h1")
    if h1 < 0:
        return ""
    seg = html[h1:]
    cut = seg.find("首页")
    if cut > 0:
        seg = seg[:cut]
    # 去掉 copytitle div（含「标语诗歌,<标题>」前缀）
    seg = re.sub(r"<div class=['\"]copytitle['\"][^>]*>.*?</div>", " ", seg, flags=re.S)
    seg = re.sub(r"<script[^>]*>.*?</script>", " ", seg, flags=re.S)
    seg = re.sub(r"<style[^>]*>.*?</style>", " ", seg, flags=re.S)
    seg = re.sub(r"<[^>]+>", "\n", seg)
    seg = seg.replace("&nbsp;", " ").replace("&amp;", "&").replace("&quot;", '"')
    lines = [l.strip() for l in seg.split("\n") if l.strip()]
    # 去掉首行标题（h1 文本，一般较短）
    if lines and len(lines[0]) < 80:
        lines = lines[1:]
    # 去掉可能残留的「标语诗歌,…」前缀行
    lines = [l for l in lines if not l.startswith("标语诗歌")]
    return "\n".join(lines).strip()


def get_lyrics_cached(w):
    key = (w.get("orig_id"), w.get("orig_type"))
    if key not in _lyrics_cache:
        _lyrics_cache[key] = fetch_lyrics(w.get("orig_id") or "", w.get("orig_type") or "")
        time.sleep(0.2)
    return _lyrics_cache[key]


# ================== 规范化 ==================

def norm(s):
    """标题规范化：去标点/年份/类型词/常见差异词"""
    s = s or ""
    s = re.sub(r"[\s\-–—─、:：,，.。;；!！?？()（）\[\]【】\"'「」『』•·]", "", s)
    s = re.sub(r"(19|20)\d{2}", "", s)
    s = re.sub(r"\d{2}(?=夏训|冬训|华语|华成|夏全|冬全|秋训|春训)", "", s)
    s = re.sub(r"(夏训|冬训|华语|华成|夏全|冬全|国际华语|全训|秋训|春训|国殇节|感恩节|成训)", "", s)
    s = s.replace("标语", "").replace("诗歌", "").replace("歌词", "").replace("读经", "")
    # 繁简 / 常见异写统一
    s = (s.replace("並", "并").replace("於", "于")
          .replace("帖前帖后", "帖前后")
          .replace("撒迦利亚", "撒加利亚")
          .replace("列王纪", "列王记")
          .replace("历史书", ""))
    s = re.sub(r"[Bb]\d{3,4}$", "", s)   # 尾部 B1001 类编码
    return s


def contains(a, b):
    if not a or not b:
        return False
    return a in b or b in a


# 繁→简（用 opencc，缺失时回退最小映射）
try:
    import opencc
    _CC = opencc.OpenCC("t2s")
    def to_simplified(s):
        return _CC.convert(s or "")
except Exception:
    _T2S_FALLBACK = {
        "經": "经", "綸": "纶", "裏": "里", "對": "对", "愛": "爱",
        "懲": "惩", "並": "并", "國": "国", "審": "审", "結": "结",
        "帶": "带", "進": "进", "與": "与", "顯": "显", "讚": "赞",
        "獻": "献", "榮": "荣", "耀": "耀", "聖": "圣", "別": "别",
        "顧": "顾", "慮": "虑", "體": "体", "驗": "验", "證": "证",
        "務": "务", "還": "还", "於": "于", "後": "后", "兩": "两",
        "應": "应", "當": "当", "盡": "尽", "極": "极", "濟": "济",
        "環": "环", "為": "为", "從": "从", "個": "个", "們": "们",
        "這": "这", "會": "会", "過": "过", "來": "来", "樣": "样",
        "記": "记", "紀": "纪", "錄": "录", "讀": "读", "書": "书",
        "話": "话", "語": "语", "說": "说", "詩": "诗", "歌": "歌",
        "頌": "颂", "詠": "咏", "職": "职", "賜": "赐", "樂": "乐",
        "歡": "欢", "滿": "满", "豐": "丰", "強": "强", "壯": "壮",
        "寧": "宁", "靜": "静", "穩": "稳", "適": "适", "聖": "圣",
        "靈": "灵", "義": "义", "誠": "诚", "實": "实", "願": "愿",
        "懷": "怀", "權": "权", "轄": "辖", "萬": "万", "創": "创",
        "屬": "属", "識": "识", "覺": "觉", "聽": "听", "觀": "观",
        "學": "学", "習": "习", "導": "导", "訓": "训", "練": "练",
        "長": "长", "開": "开", "關": "关", "閉": "闭", "離": "离",
        "內": "内", "間": "间", "舊": "旧", "歸": "归", "達": "达",
        "運": "运", "邊": "边", "側": "侧", "東": "东", "團": "团",
        "眾": "众", "隊": "队", "飛": "飞", "躍": "跃", "雙": "双",
        "單": "单", "獨": "独", "組": "组", "織": "织", "結": "结",
        "構": "构", "終": "终", "廣": "广", "闊": "阔", "態": "态",
        "異": "异", "變": "变", "驗": "验", "證": "证", "斷": "断",
        "續": "续", "連": "连", "麼": "么", "囑": "嘱", "猶": "犹",
        "郵": "邮", "隱": "隐", "響": "响", "類": "类", "馬": "马",
        "騎": "骑", "體": "体", "點": "点", "齊": "齐", "龍": "龙",
        "彙": "汇", "調": "调", "講": "讲", "譯": "译", "詞": "词",
        "試": "试", "詩": "诗", "誠": "诚", "論": "论", "設": "设",
        "許": "许", "訪": "访", "該": "该", "詳": "详", "認": "认",
        "誤": "误", "說": "说", "誰": "谁", "課": "课", "請": "请",
        "論": "论", "諸": "诸", "讀": "读", "變": "变", "讓": "让",
        "讚": "赞", "負": "负", "財": "财", "責": "责", "賣": "卖",
        "貫": "贯", "貨": "货", "貧": "贫", "貴": "贵", "買": "买",
        "費": "费", "賀": "贺", "資": "资", "賓": "宾", "賜": "赐",
        "賞": "赏", "賢": "贤", "賬": "账", "贈": "赠", "超": "超",
        "躍": "跃", "蹟": "迹", "躍": "跃", "身": "身", "車": "车",
        "軍": "军", "軒": "轩", "轉": "转", "軟": "软", "輕": "轻",
        "較": "较", "載": "载", "輔": "辅", "輩": "辈", "輪": "轮",
        "辭": "辞", "農": "农", "迎": "迎", "近": "近", "返": "返",
        "迴": "回", "迷": "迷", "退": "退", "送": "送", "逆": "逆",
        "透": "透", "逐": "逐", "途": "途", "通": "通", "逛": "逛",
        "逝": "逝", "速": "速", "造": "造", "連": "连", "進": "进",
        "逼": "逼", "遇": "遇", "遍": "遍", "過": "过", "道": "道",
        "達": "达", "違": "违", "遠": "远", "適": "适", "選": "选",
        "遺": "遗", "還": "还", "那": "那", "邦": "邦", "郵": "邮",
        "部": "部", "都": "都", "鄉": "乡", "鄙": "鄙", "釘": "钉",
        "針": "针", "釣": "钓", "鈞": "钧", "鈴": "铃", "鉛": "铅",
        "銀": "银", "鎖": "锁", "錯": "错", "錢": "钱", "鋼": "钢",
        "錄": "录", "錄": "录", "鎮": "镇", "鏡": "镜", "鐘": "钟",
        "長": "长", "門": "门", "閃": "闪", "閉": "闭", "問": "问",
        "間": "间", "閣": "阁", "閱": "阅", "闆": "阀", "關": "关",
        "闡": "阐", "隊": "队", "陽": "阳", "陰": "阴", "陣": "阵",
        "階": "阶", "隨": "随", "險": "险", "隱": "隐", "隸": "隶",
        "隻": "双", "雄": "雄", "雅": "雅", "雖": "虽", "雙": "双",
        "雜": "杂", "雞": "鸡", "離": "离", "難": "难", "雲": "云",
        "雷": "雷", "電": "电", "霧": "雾", "露": "露", "響": "响",
        "頁": "页", "頂": "顶", "項": "项", "順": "顺", "須": "须",
        "預": "预", "頑": "顽", "頓": "顿", "領": "领", "頭": "头",
        "頻": "频", "類": "类", "顧": "顾", "顫": "颤", "風": "风",
        "颳": "刮", "飛": "飞", "食": "食", "飯": "饭", "飲": "饮",
        "養": "养", "餓": "饿", "餘": "余", "餵": "喂", "香": "香",
        "馬": "马", "驅": "驱", "驗": "验", "驚": "惊", "骨": "骨",
        "體": "体", "高": "高", "髮": "发", "鬥": "斗", "鬧": "闹",
        "鬱": "郁", "魚": "鱼", "魯": "鲁", "鮮": "鲜", "鳥": "鸟",
        "鳳": "凤", "鳴": "鸣", "鴻": "鸿", "鵝": "鹅", "鶯": "莺",
        "鶴": "鹤", "鷹": "鹰", "麥": "麦", "黃": "黄", "黑": "黑",
        "點": "点", "黨": "党", "齊": "齐", "齋": "斋", "龍": "龙",
    }
    def to_simplified(s):
        return "".join(_T2S_FALLBACK.get(c, c) for c in (s or ""))

def lyric_key(s, n=60):
    """歌词比对 key：去行首序号（一、/1.）、括号内容、标点、空白，统一简繁，取前 n 字"""
    s = re.sub(r"(?m)^\s*[一二三四五六七八九十0-9]+[、,，.。]?\s*", "", s or "")
    s = re.sub(r"[（(][^（）()]*[）)]", "", s)   # 去括号内内容（如书名列举）
    s = re.sub(r"[\s\-–—─~、:：,，.。;；!！?？()（）\[\]【】\"'「」『』•·]", "", s)
    s = to_simplified(s)
    return s[:n]


def lyrics_similar(a, b):
    ka, kb = lyric_key(a), lyric_key(b)
    if len(ka) < 10 or len(kb) < 10:
        return False
    return difflib.SequenceMatcher(None, ka, kb).ratio() >= 0.5


# ================== 本地解析 ==================

def load_local():
    """读取 load-t.txt 与 a106.txt → (meta, {no: {title, lyrics}})"""
    res_dir = os.path.join(PKG_DIR, "res")
    meta = {}
    with open(os.path.join(res_dir, "load-t.txt"), "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if "=" in line:
                k, v = line.split("=", 1)
                meta[k.strip()] = v.strip()
    songs = {}
    msg = meta.get("msg", "a106.txt")
    with open(os.path.join(res_dir, msg), "r", encoding="utf-8") as f:
        text = f.read()
    blocks = re.split(r"(?m)^序号[：:]", text)
    for b in blocks:
        m = re.match(r"^\s*([A-Za-z]?\d+)\s*标题[：:]\s*(.+)$", b, re.M)
        if m:
            no = m.group(1).strip()
            title = m.group(2).strip()
            lm = re.search(r"歌词[：:]([\s\S]*)$", b)
            lyrics = lm.group(1).strip() if lm else ""
            songs[no] = {"title": title, "lyrics": lyrics}
    return meta, songs


def t_no_year(no):
    d = re.sub(r"[^0-9]", "", no)
    if len(d) >= 3:
        return 1990 + int(d[:2])
    return None


def t_no_seq(no):
    d = re.sub(r"[^0-9]", "", no)
    if len(d) >= 3:
        return int(d[2:])
    return None


def year_from_id(orig_id):
    m = re.match(r"^(\d{4})", orig_id or "")
    return int(m.group(1)) if m else None


def year_from_song_name(name):
    """'25夏全-…'→2025、'10华成-…'→2010、'FTTB-…'→None"""
    m = re.match(r"^(\d{2})(夏全|冬全|华成|华语|夏训|冬训|秋训|春训)", name or "")
    if m:
        yy = int(m.group(1))
        return 2000 + yy if yy <= 60 else 1900 + yy
    return None


def expand_title(name):
    """'91夏训-xxx'→'1991夏训-xxx'；'FTTB-xxx' 原样；HY 无前缀原样"""
    name = (name or "").strip()
    name = re.sub(r"毕业诗歌毕业诗歌", "毕业诗歌", name)
    m = re.match(r"^(\d{2})(夏训|冬训|华语|华成|夏全|冬全|秋训|春训)(.*)$", name)
    if m:
        yy = int(m.group(1))
        full = 2000 + yy if yy <= 60 else 1900 + yy
        return f"{full}{m.group(2)}{m.group(3)}"
    return name


def hy_title(item, year):
    """HY 列表条目标题 → 本地格式 'YYYY华语-标题'"""
    t = (item.get("song_name") or "").strip()
    if year:
        return f"{year}华语-{t}"
    return t


# ================== 主流程 ==================

def main():
    dry_run = "--dry-run" in sys.argv
    pdf_only = "--pdf-only" in sys.argv
    mp3_only = "--mp3-only" in sys.argv
    skip_existing = "--skip-existing" in sys.argv

    print("== 特会标语更新工具 ==")
    print("本地目录:", PKG_DIR)

    meta, local = load_local()
    print(f"本地歌曲: {len(local)} 首")

    # 1. 抓取网站：json（音频+类型）+ 列表页（HY 主数据、其他分类补 orig_id）
    web = {}   # orig_id -> song dict

    def add_web(item):
        oid = item.get("orig_id")
        if oid and oid in web:
            # 合并：json 优先保留 orig_type/audio_url，标题保留 json
            old = web[oid]
            for k in ("orig_type", "audio_url"):
                if not old.get(k) and item.get(k):
                    old[k] = item[k]
            if not old.get("song_name") and item.get("song_name"):
                old["song_name"] = item["song_name"]
            return
        if oid:
            web[oid] = item

    no_id_songs = []   # json 中 orig_id 为空的歌（待列表页补全）
    for cat in CATS:
        if CATS[cat][0]:
            try:
                js = fetch_json(cat)
                for j in js:
                    if j["orig_id"]:
                        add_web(j)
                    else:
                        no_id_songs.append(j)
                print(f"  [{cat}] json {len(js)} 首")
            except Exception as e:
                print(f"  [{cat}] json 失败: {e}")
        try:
            items = fetch_list_page(cat)
            for it in items:
                add_web(it)
            if not CATS[cat][0]:
                print(f"  [{cat}] 列表 {len(items)} 条（主数据）")
            else:
                print(f"  [{cat}] 列表 {len(items)} 条（补全）")
        except Exception as e:
            print(f"  [{cat}] 列表失败: {e}")

    # 2. 用列表页为 json 中 orig_id 为空的歌补 id（按标题包含匹配）
    for j in no_id_songs:
        jn = norm(j["song_name"])
        cand = next((it for it in web.values()
                     if it.get("cat") == j["cat"] and contains(jn, it.get("_list_norm", ""))), None)
        if cand is None:
            # 退一步：与任何同分类列表条目匹配
            cand = next((it for it in web.values()
                         if it.get("cat") == j["cat"] and contains(jn, norm(it.get("song_name") or ""))
                         and it.get("orig_type") == "csr"), None)
        if cand:
            j["orig_id"] = cand["orig_id"]
            j["orig_type"] = j["orig_type"] or cand.get("orig_type") or "csr"
            add_web(j)
            print(f"  [补全] {j['song_name']} → {j['orig_id']}")
        else:
            print(f"  [跳过] 无 orig_id 且列表页未找到: {j['song_name']}")

    # 3. 解析年份 + 预计算 norm
    for w in web.values():
        w["year"] = (year_from_id(w.get("orig_id"))
                     or year_from_song_name(w.get("song_name") or ""))
        w["norm"] = norm(w.get("song_name") or "")

    print(f"\n网站歌曲池: {len(web)} 首")

    # ── Round 1: 同年代 + 标题包含 ──
    mapping = {}   # t_no -> web song
    used = set()
    local_order = sorted(local, key=lambda x: (t_no_year(x) or 0, t_no_seq(x) or 0))
    r1 = []
    for no in local_order:
        n = norm(local[no]["title"])
        year = t_no_year(no)
        best = None
        for w in web.values():
            if id(w) in used or w["year"] != year:
                continue
            if contains(n, w["norm"]):
                best = w
                break
        if best:
            mapping[no] = best
            used.add(id(best))
        else:
            r1.append(no)

    # ── Round 2: 同年代 + 歌词相似 ──
    r2 = []
    for no in r1:
        local_ly = local[no]["lyrics"]
        year = t_no_year(no)
        best = None
        if local_ly:
            for w in web.values():
                if id(w) in used or w["year"] != year:
                    continue
                wl = get_lyrics_cached(w)
                if wl and lyrics_similar(local_ly, wl):
                    best = w
                    break
        if best:
            mapping[no] = best
            used.add(id(best))
        else:
            r2.append(no)

    # ── Round 3: 跨年代 + 标题包含（短标题保护）──
    for no in r2:
        n = norm(local[no]["title"])
        best = None
        if len(n) >= 4:
            for w in web.values():
                if id(w) in used:
                    continue
                if len(w["norm"]) >= 4 and contains(n, w["norm"]):
                    best = w
                    break
        if best:
            mapping[no] = best
            used.add(id(best))
        else:
            print(f"  [未匹配] {no} {local[no]['title']}（保留本地，不更新）")

    new_songs = [w for w in web.values() if id(w) not in used]
    print(f"\n匹配本地: {len(mapping)} 首；未匹配: {len(local) - len(mapping)} 首；网站新增: {len(new_songs)} 首")

    # 4. 为新歌分配 T 编号（年内顺序：华语→夏训→冬训→华成→全训；FTTB 追加最新年）
    new_assign = {}
    by_year = {}
    for w in new_songs:
        by_year.setdefault(w["year"], []).append(w)

    year_max = {}   # 本地各年最大序号
    for no in local:
        y, s = t_no_year(no), t_no_seq(no)
        if y is not None and s is not None:
            year_max[y] = max(year_max.get(y, 0), s)

    def next_t(y, seq):
        t = f"T{(y - 1990) % 100:02d}{seq}"
        while t in local or t in new_assign:
            seq += 1
            t = f"T{(y - 1990) % 100:02d}{seq}"
        return t, seq

    for y in sorted(k for k in by_year if k is not None):
        seq = year_max.get(y, 0) + 1
        for w in sorted(by_year[y], key=lambda x: (TYPE_ORDER.get(x["cat"], 9), x.get("song_name") or "")):
            t, seq = next_t(y, seq)
            new_assign[t] = w
            seq += 1

    # FTTB（无年份）→ 最新年份末尾（含新增）
    fttb = [w for w in new_songs if w["year"] is None]
    if fttb:
        all_pairs = [(t_no_year(n), t_no_seq(n)) for n in local] + \
                    [(t_no_year(t), t_no_seq(t)) for t in new_assign]
        all_pairs = [(y, s) for (y, s) in all_pairs if y is not None and s is not None]
        max_y = max(y for (y, s) in all_pairs) if all_pairs else 2025
        seq = max(s for (y, s) in all_pairs if y == max_y) if all_pairs else 0
        for w in sorted(fttb, key=lambda x: x.get("song_name") or ""):
            t, seq = next_t(max_y, seq + 1)
            new_assign[t] = w

    print("\n=== 映射预览（本地 T ← 网站）===")
    for no in sorted(mapping, key=lambda x: (t_no_year(x) or 0, t_no_seq(x) or 0)):
        w = mapping[no]
        print(f"  {no:6s} ← [{w['cat']}] {w.get('song_name') or w['orig_id']}")
    print("\n=== 新增编号 ===")
    for no in sorted(new_assign, key=lambda x: (t_no_year(x) or 0, t_no_seq(x) or 0)):
        w = new_assign[no]
        print(f"  {no:6s} → [{w['cat']}] {w.get('song_name') or w['orig_id']}")

    if dry_run:
        print("\n[DRY-RUN] 未下载任何文件。")
        return

    # 5. 下载 PDF / MP3
    pdf_dir = os.path.join(PKG_DIR, "tehuibiaoyushige")
    mp3_dir = os.path.join(PKG_DIR, "t")
    ok = fail = skipped = 0

    def subdir_of(no):
        return re.sub(r"[^0-9]", "", no)[0]

    def fname_of(no):
        """App 期望纯数字文件名（无 T 前缀），如 011.pdf / 011.mp3"""
        return re.sub(r"[^0-9]", "", no)

    def pdf_urls(w):
        if not w.get("orig_id"):
            return []
        primary = "bupro" if w.get("orig_type") == "bu" else "csrpu"
        secondary = "csrpu" if primary == "bupro" else "bupro"
        return [f"{BASE}/data/hymns/pdf/{primary}/{w['orig_id']}.pdf",
                f"{BASE}/data/hymns/pdf/{secondary}/{w['orig_id']}.pdf"]

    def try_direct(url, referer, min_size, timeout=60):
        """单 URL 下载；失败/过小返回 None，404 快速失败不重试"""
        try:
            raw = http_get(url, referer=referer, timeout=timeout, retries=1)
            return raw if len(raw) >= min_size else None
        except Exception:
            return None

    all_songs = list(mapping.items()) + list(new_assign.items())
    total = len(all_songs)
    for idx, (no, w) in enumerate(all_songs, 1):
        print(f"  [{idx}/{total}] {no} ...", flush=True)
        # PDF
        if not mp3_only and w.get("orig_id"):
            dest = os.path.join(pdf_dir, subdir_of(no), fname_of(no) + ".pdf")
            if skip_existing and os.path.exists(dest):
                skipped += 1
            else:
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                saved = False
                for url in pdf_urls(w):
                    raw = try_direct(url, BASE + "/hymns/", 5000, timeout=15)
                    if raw:
                        with open(dest, "wb") as f:
                            f.write(raw)
                        ok += 1
                        saved = True
                        break
                if not saved:
                    print(f"  [PDF] {no} 无法下载（两个路径均失败）", flush=True)
                    fail += 1
        # MP3
        if not pdf_only and w.get("audio_url"):
            dest = os.path.join(mp3_dir, subdir_of(no), fname_of(no) + ".mp3")
            if skip_existing and os.path.exists(dest):
                skipped += 1
            else:
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                try:
                    raw = try_direct(w["audio_url"], REFERER, 100000, timeout=45)
                    if raw:
                        with open(dest, "wb") as f:
                            f.write(raw)
                        ok += 1
                    else:
                        print(f"  [MP3] {no} 下载结果过小或失败", flush=True)
                        fail += 1
                except Exception as e:
                    print(f"  [MP3] {no} 失败: {e}", flush=True)
                    fail += 1
        time.sleep(0.1)

    print("\n下载完成: 成功 {}, 失败 {}, 跳过 {}".format(ok, fail, skipped), flush=True)

    # 6. 歌词 + 写 a106（仅在非 mp3-only 时重写，避免二次匹配）
    if not mp3_only:
        write_a106(local, mapping, new_assign, meta)


def write_a106(local, mapping, new_assign, meta):
    """重写 a106.txt：本地条目保留（标题/歌词），本地歌词为空时用网站歌词补；新歌追加。"""
    lines = []
    for no in sorted(local, key=lambda x: (t_no_year(x) or 0, t_no_seq(x) or 0)):
        info = local[no]
        title = info["title"]
        lyrics = info["lyrics"]
        w = mapping.get(no)
        if w and not lyrics:
            ly = get_lyrics_cached(w)
            if ly:
                lyrics = ly
        lines.append("序号：" + no)
        lines.append("标题：" + title)
        lines.append("歌词：" + lyrics)
        lines.append("")
    for no in sorted(new_assign, key=lambda x: (t_no_year(x) or 0, t_no_seq(x) or 0)):
        w = new_assign[no]
        year = t_no_year(no)
        raw_title = w.get("song_name") or no
        if w["cat"] == "HY":
            title = hy_title(w, year) if not re.match(r"^\d{4}", raw_title) else expand_title(raw_title)
        else:
            title = expand_title(raw_title)
        ly = get_lyrics_cached(w)
        lines.append("序号：" + no)
        lines.append("标题：" + title)
        lines.append("歌词：" + ly)
        lines.append("")

    res_dir = os.path.join(PKG_DIR, "res")
    msg = meta.get("msg", "a106.txt")
    path = os.path.join(res_dir, msg)
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    print(f"a106 已更新: {path}（{len(local) + len(new_assign)} 首）", flush=True)


if __name__ == "__main__":
    main()