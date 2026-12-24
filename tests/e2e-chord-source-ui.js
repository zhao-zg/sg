const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..', 'output');
const MIME = { '.html':'text/html; charset=utf-8', '.js':'application/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.jpg':'image/jpeg', '.webp':'image/webp', '.woff':'font/woff', '.woff2':'font/woff2', '.ttf':'font/ttf', '.ico':'image/x-icon', '.txt':'text/plain; charset=utf-8' };
function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      try {
        let p = decodeURIComponent((req.url || '/').split('?')[0]);
        if (p === '/' || p === '') p = '/index.html';
        const f = path.join(ROOT, p);
        if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
          res.writeHead(404, {'Content-Type':'text/plain'}); res.end('not found'); return;
        }
        res.writeHead(200, {'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream', 'Cache-Control':'no-store'});
        fs.createReadStream(f).pipe(res);
      } catch (e) { res.writeHead(500); res.end('err'); }
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

const results = [];
function record(name, detail) { results.push({ name, detail }); console.log((detail && detail.ok === false ? 'FAIL ' : 'PASS ') + name + (detail && detail.msg ? ' — ' + detail.msg : '')); }
function assert(name, cond, msg) { record(name, { ok: !!cond, msg: cond ? '' : msg }); if (!cond) throw new Error(name + ': ' + (msg || '')); }

async function openCatAndSong(page, catName, pathSuffix) {
  // 通过 DOM click 进入分类与曲目（目录为长列表，避免坐标命中/滚动干扰）
  await page.evaluate((name) => {
    const cards = Array.from(document.querySelectorAll('.sg-cat-card[data-idx]'));
    const c = cards.find((x) => x.textContent.indexOf(name) >= 0);
    if (c) c.click();
  }, catName);
  await page.waitForSelector(`.sg-song-card[data-path$="${pathSuffix}"]`, { state: 'attached', timeout: 15000 });
  await page.evaluate((suffix) => {
    const list = Array.from(document.querySelectorAll('.sg-song-card'));
    const c = list.find((x) => (x.getAttribute('data-path') || '').endsWith(suffix));
    if (c) c.click();
  }, pathSuffix);
  await page.waitForSelector('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-score', { timeout: 15000 });
  await page.waitForTimeout(350);
}

(async () => {
  const srv = await startServer();
  const port = srv.address().port;
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (e) { browser = await chromium.launch({ channel: process.env.PW_CHANNEL || 'chrome', headless: true }); }
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'zh-CN' });
  await context.addInitScript(() => {
    try {
      try { sessionStorage.setItem('cx_access', 'ok'); } catch (e) {}
      localStorage.setItem('sg_version_pref', 'jianpu');
      localStorage.setItem('sg_jianpu_view', '1');
      localStorage.setItem('sg_chord_mode', 'full');
      if (localStorage.getItem('sg_chord_src') == null) localStorage.setItem('sg_chord_src', 'auto');
    } catch (e) {}
  });
  const page = await context.newPage();
  const consoleErrors = []; const pageErrors = []; const failedReq = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('requestfailed', (r) => failedReq.push(r.url() + ' :: ' + (r.failure() && r.failure().errorText)));
  const badResp = [];
  page.on('response', (r) => { if (r.status() >= 400 && !/\/resource\//.test(r.url())) badResp.push(r.status() + ' ' + r.url()); });

  try {
    await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.sg-cat-card[data-idx]', { timeout: 20000 });
    if (await page.locator('#sgSplash').count()) { await page.waitForTimeout(1000); }
    record('启动：目录卡片渲染', { ok: true, msg: 'cats=' + await page.locator('.sg-cat-card[data-idx]').count() });

    // ── 1. d/314 矢量来源原谱 → 切换生成 → 切回 ──
    await openCatAndSong(page, '大本', '/314.pdf');
    let src = await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-score').getAttribute('data-chord-src');
    assert('d/314 默认 auto 使用原谱', src === 'print', 'src=' + src);
    let chip = (await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-chord-note').innerText()).trim();
    assert('d/314 胶囊标识矢量页识别', chip === '原谱和弦 · 矢量页识别', 'chip=' + chip);
    let textPrint = await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-ch').allInnerTexts();
    assert('d/314 原谱含 Db 和弦', textPrint.includes('Db'), 'sample=' + textPrint.slice(0, 12).join(','));
    const slot = page.locator('#sgJianpuWrap .jp-slot[data-slot="center"]');
    await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-chord-note').click();
    await page.waitForSelector('#sgJpChordSrcSeg', { timeout: 5000 });
    await slot.evaluate((el) => { el.scrollTop = 240; });
    const scrollBefore = await slot.evaluate((el) => el.scrollTop);
    let note = await page.locator('#sgJpChordSrcNote').innerText();
    assert('简谱显示面板：自动说明含矢量来源与自动规则', note.includes('矢量页识别') && note.includes('自动：') && note.includes('无原谱或疑似有误时用脚本生成'), note.slice(0, 120));
    assert('简谱显示面板：来源三段按钮齐全', (await page.locator('#sgJpChordSrcSeg [data-chord-src-pref]').count()) === 3, 'count');
    await page.locator('#sgJpChordSrcSeg [data-chord-src-pref="gen"]').click();
    await page.waitForSelector('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-score[data-chord-src="gen"]', { timeout: 5000 });
    chip = (await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-chord-note').innerText()).trim();
    assert('切到生成：胶囊为「生成和弦」', chip === '生成和弦', 'chip=' + chip);
    assert('切到生成：面板保持打开', await page.locator('#sgJpChordSrcSeg').isVisible());
    note = await page.locator('#sgJpChordSrcNote').innerText();
    assert('切到生成：说明更新为脚本生成', note.includes('正在显示脚本生成和弦'), note.slice(0, 100));
    assert('切到生成：偏好写入 sg_chord_src=gen', (await page.evaluate(() => localStorage.getItem('sg_chord_src'))) === 'gen');
    const textGen = await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-ch').allInnerTexts();
    assert('切到生成：.jp-ch 来自生成和弦（含 Bb7）', textGen.includes('Bb7'), 'sample=' + textGen.slice(0, 14).join(','));
    const scrollAfter = await slot.evaluate((el) => el.scrollTop);
    record('切换保留滚动位置', { ok: Math.abs(scrollAfter - scrollBefore) <= 120, msg: `before=${scrollBefore} after=${scrollAfter}` });
    await page.screenshot({ path: path.join(__dirname, '..', '.temp', 'ui_gen_314.png') });
    // 切回自动 → 原谱
    await page.locator('#sgJpChordSrcSeg [data-chord-src-pref="auto"]').click();
    await page.waitForSelector('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-score[data-chord-src="print"]', { timeout: 5000 });
    chip = (await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-chord-note').innerText()).trim();
    assert('切回自动：恢复原谱与矢量标识', chip === '原谱和弦 · 矢量页识别', 'chip=' + chip);
    assert('切回自动：说明恢复矢量来源提示', (await page.locator('#sgJpChordSrcNote').innerText()).includes('矢量页识别'));
    // 档位切换：easy 生效且面板不关闭（与来源一致，就地刷新选中态）
    await page.locator('#sgJpChordSeg [data-chord-mode="easy"]').click();
    await page.waitForTimeout(400);
    chip = (await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-chord-note').innerText()).trim();
    assert('面板档位 easy 生效且面板未关闭', chip === '简化和弦' && !!(await page.locator('#sgJpChordSrcSeg').isVisible().catch(()=>false)), 'chip=' + chip);
    assert('简化和弦渲染无七和弦', (await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-ch').allInnerTexts()).every(t => /^[A-G][#b]?m?$/.test(t)));
    // 恢复 full（面板未关，直接再点）
    await page.locator('#sgJpChordSeg [data-chord-mode="full"]').click();
    await page.waitForTimeout(500);
    // 关闭「简谱显示」面板（档位点击不再关面板）
    await page.locator('#sgJpSetClose').click();
    await page.waitForTimeout(300);

    // ── 2. 「更多」面板：仅「简谱显示」入口，不再内联和弦控件 ──
    await page.locator('#sgBtnMore').click();
    await page.waitForSelector('#sgMoreJpDisplay', { timeout: 5000 });
    assert('更多面板无内联来源/档位控件（只归属简谱显示面板）',
      (await page.locator('#sgMoreChordSrcSeg').count()) === 0 && (await page.locator('#sgMoreChordSeg').count()) === 0);
    await page.locator('#sgMoreJpDisplay').click();
    await page.waitForSelector('#sgJpChordSrcSeg', { timeout: 5000 });
    note = await page.locator('#sgJpChordSrcNote').innerText();
    assert('更多入口进面板：来源说明与当前曲一致', note.includes('矢量页识别'));
    await page.locator('#sgJpChordSrcSeg [data-chord-src-pref="gen"]').click();
    await page.waitForSelector('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-score[data-chord-src="gen"]', { timeout: 5000 });
    chip = (await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-chord-note').innerText()).trim();
    assert('面板切生成：胶囊更新且面板未关闭', chip === '生成和弦' && !!(await page.locator('#sgJpChordSrcSeg').isVisible()), 'chip=' + chip);
    await page.locator('#sgJpChordSrcSeg [data-chord-src-pref="auto"]').click();
    await page.waitForSelector('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-score[data-chord-src="print"]', { timeout: 5000 });
    assert('面板切回自动', (await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-chord-note').innerText()).trim() === '原谱和弦 · 矢量页识别');
    await page.locator('#sgJpSetClose').click();
    await page.waitForTimeout(300);

    // ── 3. biye/059 无原谱 → 生成保底 ──
    await openCatAndSong(page, '毕业诗歌', '/059.pdf');
    await page.waitForSelector('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-score[data-chord-src="gen"]', { timeout: 8000 });
    chip = (await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-chord-note').innerText()).trim();
    assert('biye/059 无原谱：自动生成 + 胶囊「生成和弦」', chip === '生成和弦', 'chip=' + chip);
    assert('biye/059 生成和弦已渲染', (await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-ch').count()) > 0);
    await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-chord-note').click();
    await page.waitForSelector('#sgJpChordSrcNote', { timeout: 5000 });
    note = await page.locator('#sgJpChordSrcNote').innerText();
    assert('biye/059 面板说明含无原谱保底文案', note.includes('本曲原谱未印和弦') && note.includes('仅供参考'), note.slice(0, 100));
    await page.locator('#sgJpChordSrcSeg [data-chord-src-pref="print"]').click();
    await page.waitForTimeout(400);
    assert('biye/059 强制原谱：无原谱时回退生成', (await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-score').getAttribute('data-chord-src')) === 'gen');
    await page.locator('#sgJpChordSrcSeg [data-chord-src-pref="auto"]').click();
    await page.waitForTimeout(300);
    await page.locator('#sgJpSetClose').click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(__dirname, '..', '.temp', 'ui_gen_biye059.png') });

    // ── 4. xuanji/12_05 可疑原谱 → 自动生成保底 + 可看原谱 ──
    await openCatAndSong(page, '唱诗人选辑', '/12_05.pdf');
    await page.waitForSelector('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-score[data-chord-src="gen"]', { timeout: 8000 });
    chip = (await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-chord-note').innerText()).trim();
    assert('xuanji/12_05 可疑原谱：默认生成保底 + 胶囊「生成和弦 · 原谱有疑」', chip === '生成和弦 · 原谱有疑', 'chip=' + chip);
    await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-chord-note').click();
    await page.waitForSelector('#sgJpChordSrcNote', { timeout: 5000 });
    note = await page.locator('#sgJpChordSrcNote').innerText();
    assert('可疑曲说明列出原因与保底说明', note.includes('原谱和弦疑似有误') && note.includes('与旋律不匹配') && note.includes('保底'), note.slice(0, 120));
    await page.locator('#sgJpChordSrcSeg [data-chord-src-pref="print"]').click();
    await page.waitForSelector('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-score[data-chord-src="print"]', { timeout: 5000 });
    chip = (await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-chord-note').innerText()).trim();
    assert('可疑曲强制原谱：胶囊「原谱和弦 · 疑似有误」', chip === '原谱和弦 · 疑似有误', 'chip=' + chip);
    note = await page.locator('#sgJpChordSrcNote').innerText();
    assert('可疑曲强制原谱：面板提示建议生成', note.includes('正在显示原谱和弦') && note.includes('建议切到生成和弦'), note.slice(0, 120));
    assert('可疑曲强制原谱：原谱和弦渲染', (await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-ch').count()) > 0);
    await page.locator('#sgJpChordSrcSeg [data-chord-src-pref="auto"]').click();
    await page.waitForTimeout(300);
    await page.locator('#sgJpSetClose').click();
    await page.waitForTimeout(250);

    // ── 5. q/-1 扫描页来源标识 ──
    await openCatAndSong(page, '青年诗歌', '/-1.pdf');
    await page.waitForSelector('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-score[data-chord-src="print"]', { timeout: 8000 });
    chip = (await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-chord-note').innerText()).trim();
    assert('q/-1 扫描页来源：胶囊「原谱和弦 · 扫描页识别」', chip === '原谱和弦 · 扫描页识别', 'chip=' + chip);
    await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-chord-note').click();
    await page.waitForSelector('#sgJpChordSrcNote', { timeout: 5000 });
    note = await page.locator('#sgJpChordSrcNote').innerText();
    assert('q/-1 面板说明含扫描页识别提示', note.includes('扫描页识别'), note.slice(0, 120));
    await page.locator('#sgJpChordSrcSeg [data-chord-src-pref="gen"]').click();
    await page.waitForSelector('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-score[data-chord-src="gen"]', { timeout: 5000 });
    assert('q/-1 切生成生效', (await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-chord-note').innerText()).trim() === '生成和弦');
    await page.locator('#sgJpChordSrcSeg [data-chord-src-pref="auto"]').click();
    await page.waitForTimeout(300);
    await page.locator('#sgJpSetClose').click();
    await page.waitForTimeout(200);

    // ── 6. 刷新持久化 sg_chord_src ──
    await page.evaluate(() => { try { localStorage.setItem('sg_chord_src', 'gen'); } catch(e){} });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.sg-cat-card[data-idx]', { timeout: 15000 });
    await openCatAndSong(page, '大本', '/314.pdf');
    await page.waitForSelector('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-score[data-chord-src="gen"]', { timeout: 8000 });
    assert('刷新后持久化偏好 gen 生效', (await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-chord-note').innerText()).trim() === '生成和弦');
    // 清理回 auto
    await page.locator('#sgJianpuWrap .jp-slot[data-slot="center"] .jp-chord-note').click();
    await page.locator('#sgJpChordSrcSeg [data-chord-src-pref="auto"]').click();
    await page.waitForTimeout(250);

    // ── 7. 错误检查 ──
    record('无 pageerror', { ok: pageErrors.length === 0, msg: pageErrors.slice(0, 3).join(' | ') });
    const realConsoleErr = consoleErrors.filter((x) => !/favicon|Failed to load resource.*404/i.test(x));
    record('无 console.error（忽略 favicon/资源 404）', { ok: realConsoleErr.length === 0, msg: realConsoleErr.slice(0, 4).join(' | ') });
    record('无本应用 4xx/5xx 响应（排除 /resource/ PDF 404）', { ok: badResp.length === 0, msg: badResp.slice(0, 5).join(' | ') });
    record('网络失败（仅记录）', { ok: true, msg: 'count=' + failedReq.length + ' ' + failedReq.slice(0, 3).join(' | ') });

    await browser.close(); srv.close();
    const fails = results.filter(r => r.detail && r.detail.ok === false);
    console.log('\n=== UI TEST SUMMARY: ' + (results.length - fails.length) + ' passed, ' + fails.length + ' failed ===');
    if (fails.length) { console.log(JSON.stringify(fails, null, 1)); process.exitCode = 1; }
  } catch (e) {
    console.error('ABORTED:', e && e.stack || e);
    try { await page.screenshot({ path: path.join(__dirname, '..', '.temp', 'ui_fail.png') }); console.error('screenshot .temp/ui_fail.png'); } catch (_) {}
    console.error('pageErrors:', pageErrors.slice(0, 5));
    console.error('consoleErrors:', consoleErrors.slice(0, 8));
    console.error('badResp:', badResp.slice(0, 8));
    console.error('failedReq:', failedReq.slice(0, 8));
    try { await browser.close(); srv.close(); } catch (_) {}
    process.exitCode = 1;
  }
})();


