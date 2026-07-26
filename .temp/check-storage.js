const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const API_TOKEN = process.env.CLOUDFLARE_API_TOKEN;
const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const PROJECT_NAME = process.env.PAGES_PROJECT_NAME;

function apiRequest(options, body, timeoutMs) {
  if (timeoutMs === undefined) timeoutMs = 60000;
  return new Promise((resolve, reject) => {
    const buf = body ? Buffer.from(body, 'utf8') : null;
    if (buf) { options.headers = options.headers || {}; options.headers['Content-Length'] = buf.length; }
    const req = https.request(options, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        try { resolve({ status: res.statusCode, body: JSON.parse(raw) }); }
        catch { resolve({ status: res.statusCode, body: raw }); }
      });
    });
    req.on('error', reject);
    if (buf) req.write(buf);
    req.end();
  });
}

function getMime(p) { return 'application/octet-stream'; }

function scanDir(dir, base) {
  if (!base) base = dir;
  let files = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) {
      files = files.concat(scanDir(full, base));
    } else {
      const rel = path.relative(base, full).replace(/\\\\/g, '/');
      files.push({ filePath: full, urlPath: '/' + rel });
    }
  }
  return files;
}

function scanResourceDir(resourceDir) {
  const whiteDir = path.join(resourceDir, 'white');
  const whiteSplitDir = path.join(resourceDir, 'white', 'split');
  let files = [];
  for (const name of fs.readdirSync(resourceDir)) {
    const full = path.join(resourceDir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      if (full === whiteDir) {
        if (fs.existsSync(whiteSplitDir)) files = files.concat(scanDir(whiteSplitDir, resourceDir));
      } else {
        files = files.concat(scanDir(full, resourceDir));
      }
    } else {
      const rel = path.relative(resourceDir, full).replace(/\\\\/g, '/');
      files.push({ filePath: full, urlPath: '/' + rel });
    }
  }
  return files;
}

async function main() {
  const RESOURCE_DIR = path.resolve('resource');
  const entries = [
    ...scanResourceDir(RESOURCE_DIR).map(f => ({ ...f, urlPath: 'resource' + f.urlPath })),
    { filePath: null, urlPath: 'version.json', content: Buffer.from(JSON.stringify({version:'1.0',generatedAt:new Date().toISOString()}), 'utf8') },
    { filePath: null, urlPath: '_headers', content: Buffer.from('/*\n  Access-Control-Allow-Origin: *\n', 'utf8') },
  ];

  // Compute hashes
  const hashToExt = {};
  const allHashes = [];
  for (const entry of entries) {
    const buf = entry.content || fs.readFileSync(entry.filePath);
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    entry.hash = hash;
    allHashes.push(hash);
    const ext = path.extname(entry.urlPath).toLowerCase();
    hashToExt[hash] = ext;
  }

  // Get JWT
  const jwtResp = await apiRequest({
    hostname: 'api.cloudflare.com',
    path: '/client/v4/accounts/' + ACCOUNT_ID + '/pages/projects/' + PROJECT_NAME + '/upload-token',
    method: 'GET',
    headers: { 'Authorization': 'Bearer ' + API_TOKEN },
  });
  const jwt = jwtResp.body.result.jwt;

  // check-missing in batches of 1000
  const BATCH = 1000;
  const missing = [];
  for (let i = 0; i < allHashes.length; i += BATCH) {
    const batch = allHashes.slice(i, i + BATCH);
    const resp = await apiRequest({
      hostname: 'api.cloudflare.com',
      path: '/client/v4/pages/assets/check-missing',
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + jwt, 'Content-Type': 'application/json' },
    }, JSON.stringify({ hashes: batch }));
    if (resp.body.success) {
      missing.push(...(resp.body.result || []));
    }
    process.stdout.write('\r  checked ' + Math.min(i + BATCH, allHashes.length) + '/' + allHashes.length);
  }
  console.log('');

  // Count by extension
  const storedByExt = {};
  const missingByExt = {};
  for (const h of allHashes) {
    const ext = hashToExt[h] || 'other';
    if (missing.includes(h)) {
      missingByExt[ext] = (missingByExt[ext] || 0) + 1;
    } else {
      storedByExt[ext] = (storedByExt[ext] || 0) + 1;
    }
  }

  console.log('\n=== Storage Status ===');
  console.log('Total hashes:', allHashes.length);
  console.log('Stored:', allHashes.length - missing.length);
  console.log('Missing:', missing.length);
  console.log('\nBy extension:');
  const allExts = new Set([...Object.keys(storedByExt), ...Object.keys(missingByExt)]);
  for (const ext of [...allExts].sort()) {
    const s = storedByExt[ext] || 0;
    const m = missingByExt[ext] || 0;
    console.log('  ' + ext + ': ' + s + ' stored, ' + m + ' missing (total ' + (s+m) + ')');
  }
}

main().catch(e => { console.error(e); process.exit(1); });
