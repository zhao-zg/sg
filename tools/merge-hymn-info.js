'use strict';
/**
 * merge-hymn-info.js
 * 解析 resource/raw/ 下的 a*.txt（元数据）和 b*.txt（简谱索引），
 * 合并到 output/songs/{分类名}.json 的各 song 条目中。
 *
 * a*.txt 字段：序号/标题/歌词/白版（白版PDF页码）
 * b*.txt 格式：{PREFIX}{NO} {jianpu_digit_string} 每行一首
 * white PDF：resource/white/{d|b|c|x|q|e}.pdf
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const RAW_DIR = path.join(ROOT, 'resource', 'raw');
const OUTPUT_DIR = path.join(ROOT, 'output', 'songs');

// 分类前缀 → 分类名 + 白版PDF文件名
const PREFIX_MAP = {
  'D': { cat: '大本',     white: 'd.pdf' },
  'B': { cat: '补充本',   white: 'b.pdf' },
  'C': { cat: '唱诗人',   white: 'c.pdf' },
  'X': { cat: '新歌颂咏', white: 'x.pdf' },
  'Q': { cat: '青年诗歌', white: 'q.pdf' },
  'E': { cat: '儿童诗歌', white: 'e.pdf' },
};

// ── 解析单个 a*.txt 文件 ──────────────────────────────────────────
// 每首以 "序号：" 开头分段，提取 title/lyrics/whitePage 及更多字段
function parseAFile(filePath) {
  var text = fs.readFileSync(filePath, 'utf8');
  var entries = [];
  // 按 "序号：" 切分（兼容行首空白）
  var blocks = text.split(/\n(?=序号：)/);
  blocks.forEach(function(block) {
    block = block.trim();
    if (!block) return;
    var noMatch  = block.match(/序号：([A-Z]-?\d+)(-\d+)?/);
    var titleMatch = block.match(/标题：(.+)/);
    var whiteMatch = block.match(/白版：(\d+)/);
    var authorMatch = block.match(/作者：(.+)/);
    var scriptureMatch = block.match(/相关经节：(.+)/);
    // 多行字段：取到下一个已知字段标头为止
    var KW = '\n(?:白版|作者|思路|背景|相关经节|同谱诗歌)：';
    var lyricsMatch  = block.match(new RegExp('歌词：([\\s\\S]*?)(?=' + KW + '|$)'));
    var thoughtMatch = block.match(new RegExp('思路：([\\s\\S]*?)(?=' + KW + '|$)'));
    var bgMatch      = block.match(new RegExp('背景：([\\s\\S]*?)(?=' + KW + '|$)'));
    if (!noMatch) return;
    var noStr = noMatch[1];               // e.g. "D001" / "B0001" / "E0001" / "Q-1"（附歌）
    var isVariantBlock = !!noMatch[2];    // 同曲副版本块（如 D388-2 / Q148-2），与主版共用数值编号
    var prefix = noStr[0];                // "D"/"B"/"C"/"X"/"Q"/"E"
    var numStr = noStr.slice(1).replace(/^0+(?=\d)/, ''); // 去前导零（保留负号）
    var no = parseInt(numStr, 10);        // 附歌为负数，如 "-1"

    var title      = titleMatch  ? titleMatch[1].trim()  : '';
    var lyrics     = lyricsMatch ? lyricsMatch[1].trim() : '';
    var author     = authorMatch ? authorMatch[1].trim() : '';
    var thought    = thoughtMatch ? thoughtMatch[1].trim() : '';
    var background = bgMatch     ? bgMatch[1].trim()     : '';
    var scripture  = scriptureMatch ? scriptureMatch[1].trim() : '';
    var whitePage  = whiteMatch  ? parseInt(whiteMatch[1], 10) : null;

    // 提取歌词第一句（供卡片预览），至少20字，在标点处断句
    var firstVerse = '';
    if (lyrics) {
      var raw = lyrics
        .replace(/\r\n/g, '\n')
        .replace(/^\s*[一二三四五六七八九十百]+[、．.]\s*/m, '')
        .replace(/\(副\)/g, '')
        .trim();
      // 将换行视为顿号，方便整体搜索标点
      var flat = raw.replace(/\n+/g, '，');
      var puncRe = /[，,。！？；]/g;
      var pm, chosen = '';
      puncRe.lastIndex = 0;
      while ((pm = puncRe.exec(flat)) !== null) {
        var cand = flat.slice(0, pm.index + 1);
        if (cand.length >= 20) { chosen = cand; break; }
      }
      firstVerse = chosen.length >= 20 ? chosen.slice(0, 60) : flat.slice(0, 40).trim();
    }
    entries.push({ prefix: prefix, no: no, title: title, firstVerse: firstVerse,
      lyrics: lyrics,
      author: author, thought: thought, background: background,
      scripture: scripture, whitePage: whitePage, variant: isVariantBlock });
  });
  return entries;
}

// ── 解析单个 b*.txt 文件 ──────────────────────────────────────────
// 格式：{PREFIX}{NO} {digits}
function parseBFile(filePath) {
  var text = fs.readFileSync(filePath, 'utf8');
  var result = {}; // key: prefix+no (string) → jianpu
  text.split('\n').forEach(function(line) {
    line = line.trim();
    if (!line) return;
    var m = line.match(/^([A-Z])(\d+)\s+([0-9]+)$/);
    if (!m) return;
    var prefix = m[1];
    var no = parseInt(m[2].replace(/^0+/, '') || '0', 10);
    var jianpu = m[3];
    result[prefix + ':' + no] = jianpu;
  });
  return result;
}

// ── letter.txt → 书卷全名映射 ─────────────────────────────────────
function parseLetter(letterPath) {
  var text = fs.readFileSync(letterPath, 'utf8');
  var bookMap = {};
  text.split('\n').forEach(function(line) {
    line = line.trim();
    if (!line || line.startsWith('//')) return;
    var parts = line.split('\t');
    if (parts.length < 2) return;
    var fullName = parts[0].trim();
    var abbrev   = parts[1].trim();
    if (fullName) bookMap[fullName] = fullName;
    if (abbrev && abbrev !== fullName) bookMap[abbrev] = fullName;
    // 去后缀别名：罗马书→罗马, 何西阿书→何西阿
    var stripped = fullName.replace(/[书记传歌]$/, '');
    if (stripped.length >= 2 && stripped !== fullName && !bookMap[stripped])
      bookMap[stripped] = fullName;
  });
  var sortedKeys = Object.keys(bookMap).sort(function(a, b) { return b.length - a.length; });
  return { bookMap: bookMap, sortedKeys: sortedKeys };
}

// ── bible.txt → 经文 map ──────────────────────────────────────────
// key: "书名全称:章:节" → 中文节文
function parseBible(biblePath) {
  var text = fs.readFileSync(biblePath, 'utf8');
  var verseMap = {};
  var curKey = null;
  text.split('\n').forEach(function(line) {
    var t = line.trim();
    if (!t || t.startsWith('//')) { curKey = null; return; }
    var hm = t.match(/^(.+?) (\d+):(\d+)\s*$/);
    if (hm) { curKey = hm[1] + ':' + hm[2] + ':' + hm[3]; return; }
    if (curKey && t.startsWith('中文：')) { verseMap[curKey] = t.slice(3).trim(); curKey = null; }
  });
  return verseMap;
}

// ── c200.txt → 作者档案 map ───────────────────────────────────────
// key: 中文名 → { bio, age }
function parseC200(c200Path) {
  var text = fs.readFileSync(c200Path, 'utf8');
  var authorMap = {};
  var curName = null, curAge = null;
  var bioLines = [];
  function flush() {
    if (curName && bioLines.length) {
      authorMap[curName] = { bio: bioLines.join('\n').trim(), age: curAge || '' };
    }
    bioLines = []; curAge = null;
  }
  text.split('\n').forEach(function(line) {
    var t = line.trim();
    if (!t || t.startsWith('//')) return;
    if (t.startsWith('名字：')) {
      flush();
      var nameFull = t.slice(3).trim(); // e.g., 爱德华·丹尼(Edward Denny)
      var m = nameFull.match(/^([^(（\s]+)/);
      curName = m ? m[1] : nameFull;
    } else if (t.startsWith('年龄：')) {
      curAge = t.slice(3).trim();
    } else if (t.startsWith('介绍：')) {
      bioLines.push(t.slice(3));
    } else if (curName) {
      bioLines.push(t);
    }
  });
  flush();
  return authorMap;
}

// ── 中文章节数字 → 阿拉伯数字 ────────────────────────────────────
function cnToArabic(cn) {
  if (!cn) return 0;
  var s = { '零':0,'一':1,'二':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9 };
  // 含零: 逐位转换（一零二=102）
  if (cn.indexOf('零') !== -1) {
    return parseInt(cn.split('').map(function(c){ return s[c] !== undefined ? s[c] : ''; }).join(''), 10) || 0;
  }
  // 含十: 传统数字（十六=16, 二十一=21）
  if (cn.indexOf('十') !== -1) {
    var idx = cn.indexOf('十');
    var tens = idx === 0 ? 1 : (s[cn[idx-1]] !== undefined ? s[cn[idx-1]] : 0);
    var after = cn.slice(idx+1);
    var ones = after ? (s[after[0]] !== undefined ? s[after[0]] : 0) : 0;
    return tens * 10 + ones;
  }
  // 两位逐位（三六=36, 八九=89）
  if (cn.length === 2 && s[cn[0]] !== undefined && s[cn[1]] !== undefined)
    return s[cn[0]] * 10 + s[cn[1]];
  return s[cn] !== undefined ? s[cn] : 0;
}

// ── 解析单条经节引用 → 文本块（供构建 verses.json 使用）────────────
function resolveSingleRef(ref, bookMap, sortedKeys, verseMap) {
  ref = ref.trim();
  if (!ref) return '';
  var matched = null;
  for (var i = 0; i < sortedKeys.length; i++) {
    if (ref.startsWith(sortedKeys[i])) { matched = sortedKeys[i]; break; }
  }
  if (!matched) return ref;
  var fullName = bookMap[matched];
  var rest = ref.slice(matched.length);
  var cnEnd = rest.search(/\d/);
  if (cnEnd === -1) return ref;
  var chapter = cnToArabic(rest.slice(0, cnEnd));
  if (!chapter) return ref;
  var versePart = rest.slice(cnEnd);
  var rm = versePart.match(/^(\d+)(?:[-—](\d+))?/);
  if (!rm) return ref;
  var vStart = parseInt(rm[1], 10);
  var vEnd   = rm[2] ? parseInt(rm[2], 10) : vStart;
  var outLines = [ref];
  for (var v = vStart; v <= Math.min(vEnd, vStart + 20); v++) {
    var text = verseMap[fullName + ':' + chapter + ':' + v];
    if (text) outLines.push(chapter + ':' + v + '　' + text);
  }
  return outLines.join('\n');
}

// ── 主流程 ────────────────────────────────────────────────────────
function main() {
  if (!fs.existsSync(OUTPUT_DIR)) {
    console.error('❌ output/songs/ 不存在，请先运行: npm run scan:songs');
    process.exit(1);
  }

  // 0. 加载参考数据
  var letterData = parseLetter(path.join(RAW_DIR, 'letter.txt'));
  var verseMap   = parseBible(path.join(RAW_DIR, 'bible.txt'));
  var authorMap  = parseC200(path.join(RAW_DIR, 'c200.txt'));
  console.log('书卷映射 ' + Object.keys(letterData.bookMap).length + ' | 经文 ' + Object.keys(verseMap).length + ' 节 | 作者档案 ' + Object.keys(authorMap).length + ' 人');

  // 1. 读取所有 a*.txt
  var aFiles = fs.readdirSync(RAW_DIR).filter(function(f) { return /^a\d.*\.txt$/i.test(f); }).sort();
  var allMeta = {}; // key: prefix+':'+no → {title, firstVerse, lyrics, author, thought, background, scripture, whitePage}
  aFiles.forEach(function(f) {
    var entries = parseAFile(path.join(RAW_DIR, f));
    entries.forEach(function(e) {
      var key = e.prefix + ':' + e.no;
      var prev = allMeta[key];
      var whitePage = e.whitePage;
      // 同曲副版本块（如 D388-2 / D485-2 / D717-2 / Q148-2）通常没有「白版」页码，
      // 覆盖主版元数据时不能抹掉主版已记录的页码（否则导致 whitePdf 漏挂）
      if (!whitePage && e.variant && prev && prev.whitePage) whitePage = prev.whitePage;
      allMeta[key] = {
        title: e.title, firstVerse: e.firstVerse, whitePage: whitePage,
        lyrics: e.lyrics,
        author: e.author, thought: e.thought,
        background: e.background, scripture: e.scripture
      };
    });
    console.log('解析 ' + f + ' → ' + entries.length + ' 首');
  });

  // 2. 读取所有 b*.txt
  var bFiles = fs.readdirSync(RAW_DIR).filter(function(f) { return /^b\d.*\.txt$/i.test(f); }).sort();
  var allJianpu = {}; // key: prefix+':'+no → jianpu string
  bFiles.forEach(function(f) {
    var jmap = parseBFile(path.join(RAW_DIR, f));
    Object.assign(allJianpu, jmap);
    console.log('解析 ' + f + ' → ' + Object.keys(jmap).length + ' 条简谱');
  });

  // 3. 遍历各分类 JSON，合并字段；同时收集 verses 和 author 引用
  var updated = 0, total = 0;
  var versesMap = {}; // ref段 → 解析后文本

  Object.keys(PREFIX_MAP).forEach(function(prefix) {
    var info = PREFIX_MAP[prefix];
    var catFile = path.join(OUTPUT_DIR, info.cat + '.json');
    if (!fs.existsSync(catFile)) {
      console.log('跳过（文件不存在）: ' + catFile);
      return;
    }
    var catData = JSON.parse(fs.readFileSync(catFile, 'utf8'));
    catData.songs.forEach(function(song) {
      // 附歌（负数编号）用原始负数键查表，与源数据 Q-1 对齐；正歌仍用正整数键
      var key = prefix + ':' + song.no;
      // 删除旧的 PDF 提取文本（嘈杂，已被结构化字段替代）
      delete song.rawText;
      delete song.hasText;
      // 删除已内联的公共数据（改由独立 JSON 提供）
      delete song.authorBio;
      delete song.scriptureTexts;
      var meta = allMeta[key];
      if (meta) {
        if (meta.title)      song.title      = meta.title;
        if (meta.firstVerse) song.firstVerse = meta.firstVerse;
        if (meta.lyrics)     song.lyrics     = meta.lyrics; else delete song.lyrics;
        if (meta.author)     song.author     = meta.author;
        if (meta.thought)    song.thought    = meta.thought;
        if (meta.background) song.background = meta.background;
        if (meta.scripture)  song.scripture  = meta.scripture;
        if (meta.whitePage)  {
          if (song.variant) {
            // 同曲副版本无独立白版 PDF，不挂主版白版路径
            delete song.whitePdf;
          } else {
            // 白版已切割为逐页 PDF：../resource/white/split/{letter}/{NNN}.pdf
            // 附歌（负数编号）文件名以负号开头，如 white/split/q/-001.pdf
            var letter = info.white.replace('.pdf', '');
            var noStr  = String(song.no);
            if (song.no < 0) noStr = '-' + String(-song.no).padStart(3, '0');
            else noStr = noStr.padStart(3, '0');
            song.whitePdf = '../resource/white/split/' + letter + '/' + noStr + '.pdf';
          }
          delete song.whitePage; // 单页 PDF 不再需要页码字段
        } else {
          delete song.whitePdf;
          delete song.whitePage;
        }
        updated++;
      }
      var jp = allJianpu[key];
      if (jp) song.jianpu = jp;

      // 收集经节引用 → verses.json（按单条 ref 存储，去重）
      if (song.scripture) {
        song.scripture.split(/[；;]/).forEach(function(ref) {
          ref = ref.trim();
          if (ref && !versesMap[ref]) {
            versesMap[ref] = resolveSingleRef(ref, letterData.bookMap, letterData.sortedKeys, verseMap);
          }
        });
      }
      total++;
    });
    fs.writeFileSync(catFile, JSON.stringify(catData), 'utf8');
    console.log('✅ ' + info.cat + '.json 已合并');
  });
  console.log('\n合并完成：' + updated + '/' + total + ' 首匹配到元数据');

  // 4. 输出 authors.json（全量，100 人，共享查表）
  fs.writeFileSync(path.join(OUTPUT_DIR, 'authors.json'), JSON.stringify(authorMap), 'utf8');
  console.log('✅ authors.json 已写出（' + Object.keys(authorMap).length + ' 人）');

  // 5. 输出 verses.json（仅实际引用的经节，按单条 ref 索引）
  fs.writeFileSync(path.join(OUTPUT_DIR, 'verses.json'), JSON.stringify(versesMap), 'utf8');
  console.log('✅ verses.json 已写出（' + Object.keys(versesMap).length + ' 条引用）');
}

main();
