// 只同步诗歌的个人数据，不遍历 localStorage 或资源包数据库。
(function (win) {
  'use strict';

  var preferences = {
    readingTheme: ['cool', 'warm', 'dark'],
    sg_version_pref: ['blue', 'white', 'jianpu'],
    sg_chord_mode: ['full', 'easy', 'capo', 'off'],
    sg_chord_src: ['auto', 'print', 'gen'],
    sg_jp_font_size: ['16', '18', '20'],
    sg_jp_density: ['comfort', 'compact'],
    sg_play_mode: ['once', 'seq', 'loop', 'random'],
    sg_play_mode_toggle: ['listen', 'accompany'],
    sg_pitch_semitones: ['-6', '-5', '-4', '-3', '-2', '-1', '0', '1', '2', '3', '4', '5', '6']
  };
  var storageKeys = Object.keys(preferences).concat(['sg_jianpu_view', 'sg_last_song', 'sg_footprints', 'sg_jp_capo_overrides']);
  var footprintMax = 200; // 与 song-app.js 的 _FOOTPRINT_MAX 一致
  var originals = new WeakMap();

  // 仅接受曲库中的相对 PDF 路径格式，包含分册、附录、异谱和综合包的拼音目录。
  var bookPath = /^\.\.\/resource\/(大本|补充本|新歌颂咏|青年诗歌|儿童诗歌|唱诗人)\/(?:-|\d{1,2})\/-?\d{1,6}(?:-\d{1,3})?\.pdf$/;
  var collectionPath = /^\.\.\/resource\/(唱诗人选辑|特会标语诗歌|毕业诗歌)\/(?:(?:tehuibiaoyushige|grad_pdf)\/\d|xuanjiblue|(?:xuanjiwhite|tehuiwhite|gradwhite)\/w)\/\d{1,6}(?:_\d{1,3})?\.pdf$/;
  var packPath = /^\.\.\/resource\/([a-zA-Z][\w-]{0,47})\/\d\/\d{1,6}\.pdf$/;
  var capoId = /^capo:(?:d|b|x|q|e|c|xuanji|tehui|biye)\/-?\d{1,6}(?:[-_]\d{1,3})?$/;

  function own(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }
  function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
  function text(value, max) {
    return typeof value === 'string' && value.length <= max && !/[<>\x00-\x1f\x7f]/.test(value);
  }

  function songRef(value, timeKey) {
    if (!object(value) || Object.keys(value).length !== 4 || !own(value, timeKey) ||
        !own(value, 'label') || !own(value, 'catName') || !own(value, 'path') ||
        !text(value.label, 256) || !text(value.catName, 64) || typeof value.path !== 'string') return false;
    var match = bookPath.exec(value.path) || collectionPath.exec(value.path);
    if (match) {
      if (value.catName && match[1] !== value.catName) return false;
    } else {
      var pack = packPath.exec(value.path);
      if (!pack || own(Object.prototype, pack[1]) || own(Object.prototype, value.catName) || /[\\/:]/.test(value.catName)) return false;
    }
    var time = value[timeKey];
    return Number.isSafeInteger(time) && time >= 0 && time < 8640000000000000;
  }

  function footprintKey(entry) { return 'footprint:' + entry.addedAt + ':' + entry.path; }
  function isFootprint(key) { return key.indexOf('footprint:') === 0; }
  function valid(key, value) {
    if (typeof key !== 'string') return false;
    if (own(preferences, key)) return preferences[key].indexOf(value) !== -1;
    if (key === 'sg_last_song') return songRef(value, 'updatedAt');
    if (isFootprint(key)) return songRef(value, 'addedAt') && value.addedAt > 0 && key === footprintKey(value);
    return capoId.test(key) && (value === 'C' || value === 'G');
  }

  // 同一首歌可多次加入足迹。按时间正序还原；同毫秒的不同曲目以键排序打破平局。
  function footprintKeys(records) {
    return Object.keys(records).filter(isFootprint).sort(function (a, b) {
      return records[a].addedAt - records[b].addedAt || (a < b ? -1 : a > b ? 1 : 0);
    });
  }

  function normalize(records) {
    var keys = footprintKeys(records);
    if (keys.length <= footprintMax) return records;
    var next = Object.assign(Object.create(null), records);
    keys.slice(0, -footprintMax).forEach(function (key) { delete next[key]; });
    return next;
  }

  // 先校验完整快照，再按固定字段顺序编码；合并导致的键顺序变化不应触发写入。
  function encode(records) {
    if (!object(records)) throw new Error('诗歌同步数据格式错误');
    var out = Object.create(null);
    var capo = Object.create(null);
    Object.keys(records).sort().forEach(function (key) {
      var value = records[key];
      if (!valid(key, value)) throw new Error('诗歌同步记录无效');
      if (own(preferences, key)) out[key] = value;
      else if (key === 'sg_last_song') {
        out.sg_last_song = JSON.stringify({ path: value.path, label: value.label, catName: value.catName, updatedAt: value.updatedAt });
      } else if (capoId.test(key)) capo[key.slice(5)] = value;
    });
    if (out.sg_version_pref) out.sg_jianpu_view = out.sg_version_pref === 'jianpu' ? '1' : '0';
    if (Object.keys(capo).length) out.sg_jp_capo_overrides = JSON.stringify(capo);
    var keys = footprintKeys(records);
    if (keys.length) out.sg_footprints = JSON.stringify(keys.map(function (key) {
      var fp = records[key];
      return { path: fp.path, label: fp.label, catName: fp.catName, addedAt: fp.addedAt };
    }));
    return out;
  }

  async function read() {
    var raw = Object.create(null);
    var records = Object.create(null);
    storageKeys.forEach(function (key) { raw[key] = win.localStorage.getItem(key); });
    Object.keys(preferences).forEach(function (key) {
      if (raw[key] !== null) records[key] = raw[key];
    });
    if (raw.sg_version_pref === null && raw.sg_jianpu_view === '1') records.sg_version_pref = 'jianpu';
    if (raw.sg_last_song !== null) {
      var last = JSON.parse(raw.sg_last_song);
      if (!object(last)) throw new Error('上次阅读记录无效');
      records.sg_last_song = {
        path: last.path, label: last.label, catName: last.catName,
        updatedAt: own(last, 'updatedAt') ? last.updatedAt : 0
      };
    }
    if (raw.sg_footprints !== null) {
      var footprints = JSON.parse(raw.sg_footprints);
      if (!Array.isArray(footprints)) throw new Error('足迹格式错误');
      footprints.forEach(function (fp) {
        if (!songRef(fp, 'addedAt')) throw new Error('足迹记录无效');
        records[footprintKey(fp)] = fp;
      });
    }
    if (raw.sg_jp_capo_overrides !== null) {
      var capo = JSON.parse(raw.sg_jp_capo_overrides);
      if (!object(capo)) throw new Error('指法设置格式错误');
      Object.keys(capo).forEach(function (id) { records['capo:' + id] = capo[id]; });
    }
    // 共享层失败时将原快照传回 write。原始字节只留在内存，以还原旧格式、冗余歌词等本地字段。
    originals.set(records, { raw: raw, encoded: encode(records) });
    return records;
  }

  async function write(next, previous) {
    var before = encode(previous);
    var after = encode(next);
    var original = originals.get(next);
    storageKeys.forEach(function (key) {
      if (before[key] === after[key]) return;
      var value = original && original.encoded[key] === after[key] ? original.raw[key] : after[key];
      if (value == null) win.localStorage.removeItem(key);
      else win.localStorage.setItem(key, value);
    });
  }

  win.CX = win.CX || {};
  win.CX.syncConfig = {
    appId: 'sg', label: '诗歌',
    description: '同步足迹、上次阅读的诗歌、主题、简谱和播放设置，不含资源包。',
    read: read, valid: valid, normalize: normalize, write: write,
    timestamp: function (key, value) {
      if (key === 'sg_last_song') return value.updatedAt;
      return isFootprint(key) ? value.addedAt : 0;
    }
  };
})(window);
