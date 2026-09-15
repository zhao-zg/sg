#!/usr/bin/env node
/**
 * upload-pages.js — 将 resource/ 目录直接上传到 Cloudflare Pages
 */
'use strict';

// 兜底：捕获一切未处理异常，确保退出码非 0，方便 bat 检测
process.on('uncaughtException', function(err) {
  process.stdout.write('\n[UNCAUGHT] ' + (err && err.stack || String(err)) + '\n');
  process.exitCode = 1;
});
process.on('unhandledRejection', function(reason) {
  process.stdout.write('\n[UNHANDLED REJECTION] ' + (reason && reason.stack || String(reason)) + '\n');
  process.exitCode = 1;
});
process.on('exit', function(code) {
  process.stdout.write('[EXIT] code=' + code + '\n');
});

const fs     = require('fs');
const path   = require('path');
const https  = require('https');
const crypto = require('crypto');

// ── 配置（与 wrangler constants.ts 对齐）──────────────────────────────────
const API_TOKEN    = process.env.CLOUDFLARE_API_TOKEN;
const ACCOUNT_ID   = process.env.CLOUDFLARE_ACCOUNT_ID;
const PROJECT_NAME = process.env.PAGES_PROJECT_NAME;
const DRY_RUN      = process.argv.includes('--dry-run');
// --force：跳过 check-missing，强制重传所有文件（用于修复"幽灵哈希"问题）
const FORCE_UPLOAD = process.argv.includes('--force');

const RESOURCE_DIR = path.resolve(__dirname, '..', 'resource');

// wrangler: MAX_BUCKET_SIZE = 40 MiB（原始字节，base64 前）
// base64 膨胀 1.33x，单 bucket 请求体约 53 MiB
// 网络不稳定时大 bucket 易 socket hang up，降到 10 MiB 提高韧性
const MAX_BUCKET_SIZE      = (parseInt(process.env.MAX_BUCKET_SIZE_MB, 10) || 10) * 1024 * 1024;
// wrangler: MAX_BUCKET_FILE_COUNT = 1000（Windows 上）
const MAX_BUCKET_FILE_COUNT = 1000;
// 并发数设为 1：避免 CF 服务端在大批量上传时触发 ECONNRESET/限流
// 3 路并发在 ~78 个 bucket 后频繁断连，降到 1 最稳定
const CONCURRENCY           = 1;
// 增加重试次数，应对网络抖动
const MAX_UPLOAD_ATTEMPTS   = 12;
// wrangler: MAX_CHECK_MISSING_ATTEMPTS = 5
const MAX_CHECK_ATTEMPTS    = 5;
// 每 N 个 bucket 上传完成后创建一次中间 deployment，防止中断时已上传资产丢失
const DEPLOY_CHECKPOINT_SIZE = 20;

// ── MIME 类型映射 ─────────────────────────────────────────────────────────
const MIME_MAP = {
  '.pdf':   'application/pdf',
  '.mp3':   'audio/mpeg',
  '.m4a':   'audio/mp4',
  '.json':  'application/json',
  '.js':    'application/javascript',
  '.css':   'text/css',
  '.html':  'text/html; charset=utf-8',
  '.txt':   'text/plain; charset=utf-8',
  '.png':   'image/png',
  '.jpg':   'image/jpeg',
  '.jpeg':  'image/jpeg',
  '.gif':   'image/gif',
  '.webp':  'image/webp',
  '.zip':   'application/zip',
};
function getMime(p) {
  return MIME_MAP[path.extname(p).toLowerCase()] || 'application/octet-stream';
}

/** 将字节数格式化为可读字符串（B / KB / MB / GB） */
function fmtBytes(n) {
  if (n < 1024)             return n + ' B';
  if (n < 1024 * 1024)      return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

// ── HTTPS 请求工具 ────────────────────────────────────────────────────────
// timeout: 默认 180 秒，防止连接挂起导致进程静默退出（>120s 对大 bucket 偶有超时）
function apiRequest(options, body, timeoutMs) {
  if (timeoutMs === undefined) timeoutMs = 180000;
  return new Promise((resolve, reject) => {
    const requestLabel = (options.method || 'GET') + ' ' + (options.path || '/');
    const buf = body
      ? (Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8'))
      : null;
    if (buf) {
      options.headers = options.headers || {};
      options.headers['Content-Length'] = buf.length;
    }

    let settled = false;
    function done(val) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    }
    function fail(err) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    }

    // 超时保护：连接挂起时强制 reject
    const timer = setTimeout(() => {
      req.destroy();
      fail(Object.assign(new Error(requestLabel + ' timeout (' + timeoutMs / 1000 + 's)'), { code: 'TIMEOUT' }));
    }, timeoutMs);

    const req = https.request(options, res => {
      const chunks = [];
      let responseEnded = false;
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        responseEnded = true;
        const raw = Buffer.concat(chunks).toString('utf8');
        try { done({ status: res.statusCode, body: JSON.parse(raw) }); }
        catch { done({ status: res.statusCode, body: raw }); }
      });
      res.on('aborted', () => {
        fail(Object.assign(new Error(requestLabel + ' response aborted by remote host'), { code: 'RESPONSE_ABORTED' }));
      });
      res.on('close', () => {
        if (!responseEnded) {
          fail(Object.assign(new Error(requestLabel + ' response closed before end'), { code: 'RESPONSE_CLOSED' }));
        }
      });
      res.on('error', fail);
    });
    req.on('error', fail);
    req.on('close', () => {
      if (!settled && !req.res) {
        fail(Object.assign(new Error(requestLabel + ' request closed before response'), { code: 'REQUEST_CLOSED' }));
      }
    });
    if (buf) req.write(buf);
    req.end();
  });
}

// ── JWT 工具 ──────────────────────────────────────────────────────────────
/** 解码 JWT payload，检查是否过期 */
function isJwtExpired(token) {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1], 'base64').toString('utf8')
    );
    return payload.exp <= (Date.now() / 1000);
  } catch (e) {
    return true; // 解析失败视为过期
  }
}

// ── 文件扫描 ──────────────────────────────────────────────────────────────
/** 递归扫描目录，返回文件列表 */
function scanDir(dir, base) {
  if (!base) base = dir;
  let files = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) {
      files = files.concat(scanDir(full, base));
    } else {
      const rel = path.relative(base, full).replace(/\\/g, '/');
      files.push({ filePath: full, urlPath: '/' + rel, mime: getMime(full) });
    }
  }
  return files;
}

/**
 * 扫描 resource/ 目录，但 white/ 子目录只保留 white/split/ 下的文件。
 * 原始整本白版 PDF（存放于 resource/white/ 根目录）体积过大，
 * deploy-pages 只需要分割好的逐页 PDF（resource/white/split/）。
 */
function scanResourceDir(resourceDir) {
  const whiteDir      = path.join(resourceDir, 'white');
  const whiteSplitDir = path.join(resourceDir, 'white', 'split');
  let files = [];

  for (const name of fs.readdirSync(resourceDir)) {
    const full = path.join(resourceDir, name);
    const stat = fs.statSync(full);

    // 跳过 .temp 备份目录（与 pack-resources.js 保持一致），避免上传中间产物/繁体备份
    if (name === '.temp') continue;

    if (stat.isDirectory()) {
      if (full === whiteDir) {
        // white/ 目录：只扫描 split/ 子目录，跳过根目录下的整本白版 PDF
        if (fs.existsSync(whiteSplitDir)) {
          files = files.concat(scanDir(whiteSplitDir, resourceDir));
        }
      } else {
        files = files.concat(scanDir(full, resourceDir));
      }
    } else {
      const rel = path.relative(resourceDir, full).replace(/\\/g, '/');
      files.push({ filePath: full, urlPath: '/' + rel, mime: getMime(full) });
    }
  }
  return files;
}

// ── 简易并发队列 ───────────────────────────────────────────────────────────
// 每个 task 独立执行，单个失败不中断其他 worker
async function runConcurrent(tasks, concurrency) {
  const results = [];
  const errors  = [];
  let index = 0;
  async function worker() {
    while (index < tasks.length) {
      const i = index++;
      try {
        results[i] = await tasks[i]();
      } catch (e) {
        // 全部用 stdout.write 输出，避免 Windows cmd 下 console.error 静默失败
        errors[i] = e;
        process.stdout.write('  [TASK-ERROR] task ' + (i + 1) + ': ' + e.message + '\n');
      }
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker());
  await Promise.all(workers);
  // 所有 worker 结束后，若有失败则统一抛出
  const failedErrors = errors.filter(Boolean);
  process.stdout.write('  [DEBUG] runConcurrent done. errors=' + failedErrors.length + ' results=' + results.filter(r=>r!==undefined).length + '\n');
  if (failedErrors.length > 0) {
    const msgs = errors.map((e, i) => e ? 'task' + (i+1) + ': ' + e.message : null).filter(Boolean);
    throw new Error(failedErrors.length + ' buckets failed:\n' + msgs.join('\n'));
  }
  return results;
}

// ── Deployment 创建工具 ────────────────────────────────────────────────────
/**
 * 创建 deployment：将 manifest + _headers 等特殊文件提交给 Cloudflare
 * 与 wrangler 的 deploy2() 函数格式对齐（wrangler-dist/cli.js line 243453-243599）
 * - manifest 作为字符串 form field（路径必须带前导 /）
 * - _headers 作为 File form field（不在 manifest / assets upload 中，单独提交）
 */
async function createDeployment(manifestObj, headersText) {
  const boundary = '----CFPagesBoundary' + crypto.randomBytes(8).toString('hex');
  const parts = [];

  // manifest（字符串 form field，与 wrangler formData.append("manifest", JSON.stringify(manifest))）
  parts.push(
    `--${boundary}`,
    `Content-Disposition: form-data; name="manifest"`,
    '',
    JSON.stringify(manifestObj)
  );

  // _headers（File form field，与 wrangler formData.append("_headers", new File([content], "_headers"))）
  if (headersText) {
    parts.push(
      `--${boundary}`,
      `Content-Disposition: form-data; name="_headers"; filename="_headers"`,
      'Content-Type: text/plain',
      '',
      headersText
    );
  }

  // branch（生产环境部署需要）
  parts.push(
    `--${boundary}`,
    `Content-Disposition: form-data; name="branch"`,
    '',
    'main'
  );

  parts.push(`--${boundary}--`, '');
  const multipartBody = parts.join('\r\n');

  for (let attempt = 1; attempt <= 3; attempt++) {
    const resp = await apiRequest({
      hostname: 'api.cloudflare.com',
      path:     `/client/v4/accounts/${ACCOUNT_ID}/pages/projects/${PROJECT_NAME}/deployments`,
      method:   'POST',
      headers:  {
        'Authorization': `Bearer ${API_TOKEN}`,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      },
    }, multipartBody);
    if (resp.body && resp.body.success) return resp.body.result;
    if (attempt < 3) {
      console.log(`  deployment 创建失败（${attempt}/3），2s 后重试...`);
      await new Promise(res => setTimeout(res, 2000));
    } else {
      throw new Error(`createDeployment: 3 次重试均失败 HTTP ${resp.status}: ${JSON.stringify(resp.body).slice(0, 200)}`);
    }
  }
}

// ── 主流程 ─────────────────────────────────────────────────────────────────
async function main() {
  console.log(`=== upload-pages v6 ${DRY_RUN ? '[DRY RUN]' : ''} ===`);

  // 1. 基本检查
  if (!fs.existsSync(RESOURCE_DIR)) {
    process.stderr.write('[ERROR] resource/ not found: ' + RESOURCE_DIR + '\n');
    process.exit(1);
  }
  if (!DRY_RUN) {
    if (!API_TOKEN)    { process.stderr.write('[ERROR] missing CLOUDFLARE_API_TOKEN\n');  process.exit(1); }
    if (!ACCOUNT_ID)   { process.stderr.write('[ERROR] missing CLOUDFLARE_ACCOUNT_ID\n'); process.exit(1); }
    if (!PROJECT_NAME) { process.stderr.write('[ERROR] missing PAGES_PROJECT_NAME\n');    process.exit(1); }
  }

  // 2. 扫描文件：resource/ -> /resource/
  // 注意：白版 PDF（resource/white/）只上传 split/ 子目录，跳过整本原始 PDF
  // _headers 不作为普通资产上传，而是在 deployment formData 中单独提交（与 wrangler 一致）
  console.log('正在扫描 resource/ ...');
  // 跨域与缓存头：作为 _headers 文件一并上传到资源 Pages 根目录，
  // 允许 App 跨域（sg-resource.* 与 sg.* 不同源）fetch 资源时不被浏览器 CORS 拦截
  // _headers 内容：跨域与缓存策略（不作为普通资产上传，而是在 deployment formData 中单独提交，与 wrangler 一致）
    // wrangler 将 _headers 加入 IGNORE_LIST（不进入 manifest / assets upload），
    // 而是作为独立 form field 发送：formData.append("_headers", new File([content], "_headers"))
  const HEADERS_TEXT = '/*\n  Access-Control-Allow-Origin: *\n  Cache-Control: public, max-age=86400\n';
  const RESOURCE_VERSION = { version: '1.0', generatedAt: new Date().toISOString() };
  const entries = [
    // manifest 路径必须以 "/" 开头（与 wrangler 源码 line 243287 一致：`/${fileName}`）
    // 前导斜杠是 Cloudflare Pages deployment API 的硬性要求，缺少会导致 404
    ...scanResourceDir(RESOURCE_DIR).map(f => ({ ...f, urlPath: '/resource' + f.urlPath, content: null })),
    // 根目录 version.json：供 App 启动时网络可达性探测（HEAD /version.json）
    { filePath: null, urlPath: '/version.json', mime: 'application/json',
      content: Buffer.from(JSON.stringify(RESOURCE_VERSION), 'utf8') },
  ];
  console.log(`共 ${entries.length} 个文件`);

  if (DRY_RUN) {
    entries.forEach(e => console.log('  ' + e.urlPath));
    console.log(`\n[dry-run] 共 ${entries.length} 个文件，完成`);
    return;
  }

  // 3. 计算文件哈希 + 文件大小，构建 manifest
  // 哈希算法：SHA-256(base64(content) + extension)，截断到 32 hex 字符
  // 与 wrangler 的 BLAKE3(base64(content) + extension) 格式对齐：
  //   - 输入相同：base64(content) + extension（无点号）
  //   - 输出长度相同：32 hex 字符（Cloudflare Pages deployment 服务的硬性要求）
  //   - 哈希值不同：SHA-256 vs BLAKE3，但只要 upload/manifest/upsert-deployment 一致即可
  // 注意：不在此阶段缓存文件内容（buf=null），上传时按需读取，避免 OOM
  console.log('正在计算文件哈希...');
  const manifest    = {};  // urlPath -> hash32hex
  const hashToEntry = {};  // hash32hex -> entry

  let doneCount = 0;
  for (const entry of entries) {
    const buf = entry.content || fs.readFileSync(entry.filePath);
    if (entry.content) {
      entry.buf = buf;  // 内联内容直接缓存，体积小
    }
    // 哈希计算：base64(content) + extension，SHA-256 截断 32 hex
    const ext = path.extname(entry.urlPath).substring(1); // 去掉点号，与 wrangler hashFile 一致
    const base64Content = buf.toString('base64');
    entry.hash = crypto.createHash('sha256').update(base64Content + ext).digest('hex').slice(0, 32);
    entry.size = buf.length;
    manifest[entry.urlPath] = entry.hash;
    if (!hashToEntry[entry.hash]) hashToEntry[entry.hash] = entry;
    doneCount++;
    if (doneCount % 200 === 0 || doneCount === entries.length) {
      process.stdout.write(`\r  ${doneCount} / ${entries.length}`);
    }
  }
  console.log('\n哈希计算完成');

  // 4. 获取上传 JWT
  let jwt;
  const fetchJWT = async () => {
    const r = await apiRequest({
      hostname: 'api.cloudflare.com',
      path:     `/client/v4/accounts/${ACCOUNT_ID}/pages/projects/${PROJECT_NAME}/upload-token`,
      method:   'GET',
      headers:  { 'Authorization': `Bearer ${API_TOKEN}` },
    });
    if (!r.body || !r.body.success) {
      throw new Error(`获取 JWT 失败 HTTP ${r.status}: ${JSON.stringify(r.body)}`);
    }
    return r.body.result.jwt;
  };
  console.log('正在获取上传凭证...');
  jwt = await fetchJWT();
  console.log('JWT 获取成功（有效期 300 秒，最多可用 ~25 次）');

  // JWT 使用次数主动管理：超过 15 次或过期时提前刷新（CF 硬限制 ~25 次，留 10 次余量）
  // jwtRefreshPromise：刷新锁，避免并发任务同时触发多次刷新请求
  // 注意：并发 worker 共享 jwtUseCount，3 路并发时每次刷新后 count 立刻 +3
  // 设置为 3 会导致每次刷新后立刻再次触发刷新（38 bucket 需要 46+ 次刷新）
  // 故调整为 15，兼顾安全余量与刷新频率
  const JWT_MAX_USES = 15;
  let jwtUseCount      = 0;
  let jwtRefreshCount  = 0;  // 总刷新次数，方便实际观察
  let jwtRefreshPromise = null;
  const getJwt = async () => {
    if (jwtUseCount >= JWT_MAX_USES || isJwtExpired(jwt)) {
      if (!jwtRefreshPromise) {
        jwtRefreshCount++;
        // \n 先换行，防止被上面 \r 进度行覆盖
        process.stdout.write('[JWT] 刷新 #' + jwtRefreshCount + '（已用 ' + jwtUseCount + ' 次）...\n');
        jwtRefreshPromise = fetchJWT().then(newJwt => {
          jwt = newJwt;
          jwtUseCount = 0;
          jwtRefreshPromise = null;
        }).catch(err => {
          jwtRefreshPromise = null;  // 刷新失败时重置锁，允许下次重试
          throw err;
        });
      }
      await jwtRefreshPromise;
    }
    jwtUseCount++;
    return jwt;
  };

  // 5. check-missing：找出 Cloudflare 上不存在的文件（分批，每批 1000 个）
  console.log('检查已存在的文件...');
  const allHashes = entries.map(e => e.hash);

  // 并行查询所有批次（每批 1000 个 hash）
  const CHECK_BATCH = 1000;
  const checkBatches = [];
  for (let i = 0; i < allHashes.length; i += CHECK_BATCH) {
    checkBatches.push(allHashes.slice(i, i + CHECK_BATCH));
  }
  const checkResults = await Promise.all(checkBatches.map((batchHashes, batchIdx) => {
    let attempts = 0;
    const getMissing = async () => {
      try {
        const r = await apiRequest({
          hostname: 'api.cloudflare.com',
          path:     '/client/v4/pages/assets/check-missing',
          method:   'POST',
          headers:  { 'Authorization': `Bearer ${await getJwt()}`, 'Content-Type': 'application/json' },
        }, JSON.stringify({ hashes: batchHashes }), 60000);
        if (!r.body || !r.body.success) {
          throw Object.assign(new Error(`check-missing 失败 HTTP ${r.status}: ${JSON.stringify(r.body)}`), { code: r.status });
        }
        return r.body.result || [];
      } catch (e) {
        if (attempts < MAX_CHECK_ATTEMPTS) {
          const delay = Math.pow(2, attempts) * 1000;
          process.stdout.write(`  check-missing 批次[${batchIdx+1}] 失败(${e.message.slice(0,60)})，${delay/1000}s 后重试...\n`);
          await new Promise(res => setTimeout(res, delay));
          attempts++;
          if (e.code === 401 || isJwtExpired(jwt)) { jwt = await fetchJWT(); jwtUseCount = 0; jwtRefreshPromise = null; }
          return getMissing();
        }
        throw e;
      }
    };
    return getMissing();
  }));
  const missingHashes = checkResults.flat();
  console.log(`  check-missing 完成，共查询 ${allHashes.length} 个`);
  const uniqueMissing = FORCE_UPLOAD ? [...new Set(allHashes)] : [...new Set(missingHashes)];
  if (FORCE_UPLOAD) {
    console.log(`  [--force] 强制重传所有 ${uniqueMissing.length} 个文件（忽略 check-missing 结果）`);
  } else {
    const skipped = entries.length - uniqueMissing.length;
    console.log(`需要上传：${uniqueMissing.length} / ${entries.length} 个文件（${skipped} 个已存在，跳过）`);
  }

  // 6. 按文件大小（大→小）排序，分配到 bucket（≤40MB/1000文件）
  if (uniqueMissing.length > 0) {
    const sortedEntries = uniqueMissing
      .map(h => hashToEntry[h])
      .filter(Boolean)
      .sort((a, b) => a.size - b.size);  // 小文件优先（网络不稳定时小 payload 更易成功）

    // 初始化 CONCURRENCY 个 bucket
    const buckets = Array.from({ length: CONCURRENCY }, () => ({
      entries: [],
      remainingSize: MAX_BUCKET_SIZE,
    }));

    let offset = 0;
    for (const entry of sortedEntries) {
      let inserted = false;
      for (let i = 0; i < buckets.length; i++) {
        const bucket = buckets[(i + offset) % buckets.length];
        if (bucket.remainingSize >= entry.size && bucket.entries.length < MAX_BUCKET_FILE_COUNT) {
          bucket.entries.push(entry);
          bucket.remainingSize -= entry.size;
          inserted = true;
          break;
        }
      }
      if (!inserted) {
        // 所有现有 bucket 都满了，新建一个
        buckets.push({ entries: [entry], remainingSize: MAX_BUCKET_SIZE - entry.size });
      }
      offset++;
    }

    const activeBuckets = buckets.filter(b => b.entries.length > 0);
    console.log(`分配到 ${activeBuckets.length} 个 bucket，并发上传（并发= ${CONCURRENCY}）...`);

    let uploaded = 0;
    let uploadedBuckets = 0;
    let uploadedBytes = 0;
    const totalToUpload = uniqueMissing.length;
    const totalBytes = sortedEntries.reduce((s, e) => s + e.size, 0);

    // 每个 bucket 对应一个上传任务（指数退避，JWT 过期自动刷新）
    const uploadTasks = activeBuckets.map((bucket, bucketIdx) => async () => {
      let attempts = 0;

      const doUpload = async () => {
        // 构建 payload：按需读取文件，上传完立即释放
        let payload;
        try {
          payload = bucket.entries.map(entry => {
            const buf = entry.buf || fs.readFileSync(entry.filePath);
            return {
              key:      entry.hash,
              value:    buf.toString('base64'),
              metadata: { contentType: entry.mime },
              base64:   true,
            };
          });
        } catch (readErr) {
          throw new Error('bucket[' + (bucketIdx+1) + '] file read failed: ' + readErr.message);
        }

        try {
          const currentJwt = await getJwt();
          const resp = await apiRequest({
            hostname: 'api.cloudflare.com',
            path:     '/client/v4/pages/assets/upload',
            method:   'POST',
            headers:  { 'Authorization': `Bearer ${currentJwt}`, 'Content-Type': 'application/json' },
          }, JSON.stringify(payload));

          if (!resp.body || !resp.body.success) {
            const errDetail = JSON.stringify((resp.body && resp.body.errors) || resp.body || 'no-body');
            throw Object.assign(
              new Error('upload HTTP ' + resp.status + ': ' + errDetail.slice(0, 200)),
              { code: resp.status }
            );
          }
          uploaded += bucket.entries.length;
          uploadedBuckets++;
          uploadedBytes += bucket.entries.reduce((s, e) => s + e.size, 0);
          process.stdout.write(`  上传进度: ${uploadedBuckets}/${activeBuckets.length} bucket | ${uploaded}/${totalToUpload} 文件 | ${fmtBytes(uploadedBytes)} / ${fmtBytes(totalBytes)}\n`);
        } catch (e) {
          if (attempts < MAX_UPLOAD_ATTEMPTS) {
            // 基础退避：429=60s，ECONNRESET/TIMEOUT=5s，其余 2s；最大 2 分钟
            const base  = e.code === 429 ? 60000 : (e.code === 'ECONNRESET' || e.code === 'TIMEOUT' ? 5000 : 2000);
            const delay = Math.min(base * Math.pow(2, attempts), 120000);
            process.stdout.write('  bucket[' + (bucketIdx+1) + '] failed(' + e.message.slice(0,120) + '), retry in ' + (delay/1000) + 's (attempt ' + (attempts+1) + ')...\n');
            await new Promise(res => setTimeout(res, delay));
            attempts++;
            if (e.code === 401 || isJwtExpired(jwt)) {
              process.stdout.write('  [JWT] 失效，刷新...\n');
              jwt = await fetchJWT();
              jwtUseCount = 0;
              jwtRefreshPromise = null;
            }
            return doUpload();
          }
          throw new Error('bucket[' + (bucketIdx+1) + '] max retries exceeded: ' + e.message);
        }
      };

      return doUpload();
    });

    // ── 优化1：分批上传 + 中间 deployment checkpoint ──
    // 每 DEPLOY_CHECKPOINT_SIZE 个 bucket 完成后创建一次中间 deployment，
    // 防止中断时已上传资产被 Cloudflare 清理导致全量 404
    const totalBatches = Math.ceil(uploadTasks.length / DEPLOY_CHECKPOINT_SIZE);
    for (let batchStart = 0; batchStart < uploadTasks.length; batchStart += DEPLOY_CHECKPOINT_SIZE) {
      const batchEnd = Math.min(batchStart + DEPLOY_CHECKPOINT_SIZE, uploadTasks.length);
      const batchTasks = uploadTasks.slice(batchStart, batchEnd);
      const batchNum = Math.floor(batchStart / DEPLOY_CHECKPOINT_SIZE) + 1;

      process.stdout.write(`\n[CHECKPOINT] 上传批次 ${batchNum}/${totalBatches} (bucket ${batchStart+1}-${batchEnd})...\n`);
      await runConcurrent(batchTasks, CONCURRENCY);

      // 创建中间 deployment 作为 checkpoint（non-fatal：失败不中断后续上传）
      process.stdout.write(`[CHECKPOINT] 批次 ${batchNum} 完成，创建中间 deployment...\n`);
      try {
        const cpResult = await createDeployment(manifest, HEADERS_TEXT);
        const cpUrl = cpResult && (cpResult.url || (cpResult.aliases && cpResult.aliases[0]));
        process.stdout.write(`[CHECKPOINT] deployment #${batchNum} 创建成功` + (cpUrl ? ' -> ' + cpUrl : '') + '\n');
      } catch (e) {
        process.stdout.write('[CHECKPOINT] deployment #' + batchNum + ' 创建失败 (non-fatal): ' + e.message + '\n');
      }
    }

    process.stdout.write('\n');
    if (uploadedBuckets !== activeBuckets.length || uploaded !== totalToUpload) {
      throw new Error(
        '上传未完成：bucket ' + uploadedBuckets + '/' + activeBuckets.length +
        '，文件 ' + uploaded + '/' + totalToUpload
      );
    }
    process.stdout.write('upload done, total=' + uploaded + '/' + totalToUpload + '\n');
  }

  // 7. upsert-hashes：通知 Cloudflare 这些哈希的资产已可用
  // wrangler 源码（line 243241-243284）在所有文件上传后、创建 deployment 之前调用此接口
  // 这是 deployment 服务能通过哈希找到已上传资产的关键步骤
  // 如果不调用，manifest 中引用的哈希对 deployment 服务不可见 → 全部 404
  console.log('\n注册资产哈希（upsert-hashes）...');
  const upsertBatches = [];
  const UPSERT_BATCH = 1000;
  for (let i = 0; i < allHashes.length; i += UPSERT_BATCH) {
    upsertBatches.push(allHashes.slice(i, i + UPSERT_BATCH));
  }
  let upsertDone = 0;
  for (const batch of upsertBatches) {
    let upsertAttempts = 0;
    const doUpsert = async () => {
      try {
        const currentJwt = await getJwt();
        const resp = await apiRequest({
          hostname: 'api.cloudflare.com',
          path:     '/client/v4/pages/assets/upsert-hashes',
          method:   'POST',
          headers:  {
            'Authorization': `Bearer ${currentJwt}`,
            'Content-Type': 'application/json',
          },
        }, JSON.stringify({ hashes: batch }));
        if (!resp.body || !resp.body.success) {
          throw new Error('upsert-hashes failed HTTP ' + resp.status + ': ' + JSON.stringify(resp.body).slice(0, 200));
        }
        upsertDone += batch.length;
        process.stdout.write('\r  upsert: ' + upsertDone + '/' + allHashes.length);
      } catch (e) {
        if (upsertAttempts < 3) {
          upsertAttempts++;
          process.stdout.write('  upsert-hashes 失败(' + e.message.slice(0, 80) + ')，重试...\n');
          if (isJwtExpired(jwt)) { jwt = await fetchJWT(); jwtUseCount = 0; jwtRefreshPromise = null; }
          await new Promise(res => setTimeout(res, 2000));
          return doUpsert();
        }
        // non-fatal：upsert-hashes 失败不中断流程（与 wrangler 行为一致）
        process.stdout.write('  [WARN] upsert-hashes 失败 (non-fatal): ' + e.message + '\n');
      }
    };
    await doUpsert();
  }
  console.log('\nupsert-hashes 完成');

  // 8. 创建最终 deployment
  // manifest 包含所有资产的路径→哈希映射（路径带前导 /），
  // _headers 作为独立 form field 附加（与 wrangler deploy2() 格式对齐）
  console.log('\n正在创建最终 deployment...');
  const finalResult = await createDeployment(manifest, HEADERS_TEXT);
  const url = finalResult && (finalResult.url || (finalResult.aliases && finalResult.aliases[0]));

  console.log('\n========== 部署成功 ==========');
  console.log(`项目：${PROJECT_NAME}`);
  console.log(`文件：${entries.length} 个`);
  if (url) console.log(`URL：${url}`);
  console.log('================================');
}

main().catch(err => {
  process.stderr.write('\n[UPLOAD FAILED] ' + (err.message || String(err)) + '\n');
  process.exit(1);
});
