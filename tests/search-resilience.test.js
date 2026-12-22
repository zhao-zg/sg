'use strict';
/* 搜索健壮性回归测试（iOS PWA 无法搜索诗歌）
 *
 * 背景：iPhone PWA（iOS 18.3 / Safari 18.3）用户反馈无法搜索诗歌。排查发现：
 *   1. song-resources.js 的 openDb()/idbGet() 没有 onblocked / onversionchange / 超时，
 *      iOS PWA 上 IndexedDB 被其它连接阻塞或挂起时，resolveSongData 永远不 resolve；
 *   2. song-app.js 的 loadCat()/loadAllCats() 没有超时，onSearchInput() 要等全部分类
 *      加载完才渲染，且没有 catch —— 任一分类挂起则搜索永远不出结果；
 *   3. 搜索输入没有先渲染已缓存分类，等待期间界面空白；
 *   4. 关闭搜索未清理防抖定时器，过期结果可能回写；重复打开搜索会重复入栈。
 * 修复约定：
 *   - openDb 加 onblocked/onversionchange/3s 超时并允许重试；idbGet 加 3s 超时；
 *   - loadCat 的 IDB 读取加 2.5s 超时回退网络；loadAllCats 每个分类加 3s 超时；
 *   - onSearchInput 立即用已缓存分类渲染，加载中显示「搜索中…」，用 token 丢弃过期结果；
 *   - closeSearchOverlay 清理定时器并递增 token；openSearchOverlay 已打开时不重复入栈；
 *   - 监听 search 事件兜底 iOS 原生清除按钮。
 * 运行：node --test tests/search-resilience.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const APP_SRC = path.join(ROOT, 'src', 'static', 'js', 'song-app.js');
const RES_SRC = path.join(ROOT, 'src', 'static', 'js', 'song-resources.js');

test('song-resources：openDb/idbGet 具备阻塞、版本变更与超时兜底', () => {
  const src = fs.readFileSync(RES_SRC, 'utf8');
  assert.match(src, /req\.onblocked\s*=\s*function/);
  assert.match(src, /db\.onversionchange\s*=\s*function/);
  assert.match(src, /IndexedDB 打开超时/);
  assert.match(src, /IndexedDB 读取超时/);
  // 失败后清空 _dbPromise 允许重试
  assert.match(src, /_dbPromise = null;\s*\n\s*reject\(new Error\('IndexedDB 打开超时'\)\)/);
});

test('song-resources：IndexedDB 打开挂起时 resolveSongData 在超时后返回 null', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>',
    { runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window;
  // 模拟 iOS PWA 上 indexedDB.open 永不回调
  win.indexedDB = { open: function () { return {}; } };
  win.fetch = function () { return Promise.reject(new Error('no fetch')); };
  win.TextDecoder = global.TextDecoder;
  win.eval(fs.readFileSync(RES_SRC, 'utf8'));
  const started = Date.now();
  const data = await win.SongResources.resolveSongData('大本');
  const elapsed = Date.now() - started;
  assert.equal(data, null, 'IDB 挂起时应降级返回 null，而不是永久等待');
  assert.ok(elapsed >= 2500 && elapsed < 6000, '应在约 3s 超时后返回，实际 ' + elapsed + 'ms');
});

test('song-app：loadCat/loadAllCats 加超时，onSearchInput 先渲染缓存并防竞态', () => {
  const src = fs.readFileSync(APP_SRC, 'utf8');
  // loadCat 的 IDB 读取加超时并回退网络
  assert.match(src, /_withTimeout\(window\.SongResources\.resolveSongData\(catMeta\.name\), 2500, '读取分类'\)/);
  // loadAllCats 每个分类加超时
  assert.match(src, /_withTimeout\(loadCat\(c\), 3000, '加载分类'\)/);
  // onSearchInput 立即用已缓存分类渲染 + 搜索中提示 + token 防竞态 + catch 兜底
  assert.match(src, /var token = \+\+_searchToken;/);
  assert.match(src, /var cached = searchSongs\(q\);/);
  assert.match(src, /搜索中…/);
  assert.match(src, /if \(token !== _searchToken\) return;/);
  assert.match(src, /\.catch\(function \(\) \{\s*\n\s*if \(token !== _searchToken\) return;\s*\n\s*renderSearchResults\(searchSongs\(q\), q\);/);
  // 关闭搜索清理定时器并递增 token
  assert.match(src, /clearTimeout\(_searchTimer\);\s*\n\s*_searchToken\+\+;\s*\n\s*_clearSearchView\(\);/);
  // 重复打开搜索不重复入栈
  assert.match(src, /if \(toc\.classList\.contains\('search-open'\)\) \{\s*\n\s*if \(_searchInputEl\) _searchInputEl\.focus\(\);\s*\n\s*return;\s*\n\s*\}/);
  // 监听 search 事件兜底 iOS 原生清除按钮
  assert.match(src, /_searchInputEl\.addEventListener\('search', function \(\) \{ onSearchInput\(_searchInputEl\.value\.trim\(\)\); \}\);/);
});
