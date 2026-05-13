#!/usr/bin/env node
/**
 * upload-r2.js — 将 cdn-dist/ 下的文件用 S3 分片协议上传到 Cloudflare R2
 *
 * 环境变量（必填）：
 *   R2_ACCOUNT_ID       Cloudflare 账户 ID
 *   R2_ACCESS_KEY_ID    R2 API Token → Access Key ID
 *   R2_SECRET_ACCESS_KEY R2 API Token → Secret Access Key
 *   R2_BUCKET           存储桶名称
 *
 * 可选：
 *   R2_PREFIX           上传前缀（默认空）
 *   UPLOAD_CONCURRENCY  并发上传数（默认 2）
 *
 * 用法：
 *   node tools/upload-r2.js                   # 上传 cdn-dist/
 *   node tools/upload-r2.js --dry-run          # 仅列出将要上传的文件
 */
'use strict';

const fs   = require('fs');
const path = require('path');
const { S3Client, HeadObjectCommand } = require('@aws-sdk/client-s3');
const { Upload } = require('@aws-sdk/lib-storage');

// ── 配置 ───────────────────────────────────────────────────────────────────
const ACCOUNT_ID    = process.env.R2_ACCOUNT_ID;
const ACCESS_KEY    = process.env.R2_ACCESS_KEY_ID;
const SECRET_KEY    = process.env.R2_SECRET_ACCESS_KEY;
const BUCKET        = process.env.R2_BUCKET;
const PREFIX        = (process.env.R2_PREFIX || '').replace(/\/$/, '');
const CONCURRENCY   = parseInt(process.env.UPLOAD_CONCURRENCY || '2', 10);
const DRY_RUN       = process.argv.includes('--dry-run');

const CDN_DIST = path.resolve(__dirname, '..', 'cdn-dist');

if (!DRY_RUN) {
  if (!ACCOUNT_ID) { console.error('❌ 缺少 R2_ACCOUNT_ID'); process.exit(1); }
  if (!ACCESS_KEY)  { console.error('❌ 缺少 R2_ACCESS_KEY_ID'); process.exit(1); }
  if (!SECRET_KEY)  { console.error('❌ 缺少 R2_SECRET_ACCESS_KEY'); process.exit(1); }
  if (!BUCKET)      { console.error('❌ 缺少 R2_BUCKET'); process.exit(1); }
}

// ── S3 客户端（指向 R2 S3 兼容端点）──────────────────────────────────────
const client = DRY_RUN ? null : new S3Client({
  region: 'auto',
  endpoint: `https://${ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY },
});

// ── 工具 ───────────────────────────────────────────────────────────────────
function fmtMB(bytes) { return (bytes / 1024 / 1024).toFixed(2) + ' MB'; }

function getMime(file) {
  const ext = path.extname(file).toLowerCase();
  const map = {
    '.json': 'application/json',
    '.zip':  'application/zip',
    '.html': 'text/html; charset=utf-8',
    '.js':   'application/javascript',
    '.css':  'text/css',
    '.png':  'image/png',
    '.jpg':  'image/jpeg',
  };
  return map[ext] || 'application/octet-stream';
}

/** 收集 dir 下所有文件，返回 [{absPath, key, size}] */
function collect(dir, base) {
  base = base || dir;
  let files = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) {
      files = files.concat(collect(full, base));
    } else {
      const rel = path.relative(base, full).replace(/\\/g, '/');
      const key = PREFIX ? PREFIX + '/' + rel : rel;
      files.push({ absPath: full, key, size: fs.statSync(full).size });
    }
  }
  return files;
}

// ── 检查远端文件是否与本地一致（按 ContentLength 比对）────────────────────
async function remoteSize(key) {
  try {
    const res = await client.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key }));
    return res.ContentLength ?? -1;
  } catch (e) {
    // 文件不存在（404 / NoSuchKey）
    if (e.$metadata?.httpStatusCode === 404 || e.name === 'NoSuchKey' || e.name === 'NotFound') {
      return -1;
    }
    throw e;
  }
}

// ── 上传单个文件（分片，支持大文件）────────────────────────────────────────
async function uploadFile(file) {
  if (DRY_RUN) {
    console.log(`  [dry-run] ${file.key}  (${fmtMB(file.size)})`);
    return;
  }

  // 差异比对：仅对 .zip 包按字节大小判断，大小相同则跳过；其他文件每次都重传
  if (path.extname(file.absPath).toLowerCase() === '.zip') {
    const rSize = await remoteSize(file.key);
    if (rSize === file.size) {
      console.log(`  = ${file.key}  (${fmtMB(file.size)}) 已是最新，跳过`);
      return;
    }
  }

  const stream = fs.createReadStream(file.absPath);
  const upload = new Upload({
    client,
    params: {
      Bucket: BUCKET,
      Key:    file.key,
      Body:   stream,
      ContentType: getMime(file.absPath),
    },
    queueSize: 4,           // 并发分片数
    partSize:  64 * 1024 * 1024, // 每片 64MB
    leavePartsOnError: false,
  });

  let last = 0;
  upload.on('httpUploadProgress', (p) => {
    const pct = p.total ? Math.round(p.loaded / p.total * 100) : '?';
    if (pct !== last) {
      process.stdout.write(`\r  ↑ ${file.key}  ${pct}%  (${fmtMB(file.size)})   `);
      last = pct;
    }
  });

  await upload.done();
  process.stdout.write(`\r  ✓ ${file.key}  (${fmtMB(file.size)})\n`);
}

// ── 并发控制 ────────────────────────────────────────────────────────────────
async function runConcurrent(tasks, limit) {
  const queue = [...tasks];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length > 0) {
      const task = queue.shift();
      if (task) await task();
    }
  });
  await Promise.all(workers);
}

// ── 主流程 ──────────────────────────────────────────────────────────────────
async function main() {
  if (!fs.existsSync(CDN_DIST)) {
    console.error('❌ cdn-dist/ 不存在，请先运行 node tools/pack-resources.js');
    process.exit(1);
  }

  const files = collect(CDN_DIST);
  if (files.length === 0) {
    console.log('⚠ cdn-dist/ 为空，无文件上传');
    return;
  }

  // 优先上传小文件（JSON 清单），最后上传大包
  files.sort((a, b) => a.size - b.size);

  console.log(`=== upload-r2${DRY_RUN ? ' [DRY RUN]' : ''} ===`);
  console.log(`目标: r2://${BUCKET || '?'}/${PREFIX || '(root)'}`);
  console.log(`文件: ${files.length} 个，总计 ${fmtMB(files.reduce((s, f) => s + f.size, 0))}`);
  if (DRY_RUN) {
    files.forEach(f => console.log(`  ${f.key}  (${fmtMB(f.size)})`));
    return;
  }
  console.log(`并发: ${CONCURRENCY}\n`);

  const tasks = files.map(f => () => uploadFile(f));
  await runConcurrent(tasks, CONCURRENCY);

  console.log('\n=== 上传完成 ===');
  console.log(`共 ${files.length} 个文件`);
}

main().catch(e => { console.error('\n❌', e.message); process.exit(1); });
