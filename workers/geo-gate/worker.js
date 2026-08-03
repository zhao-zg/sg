// 杭州地域访问限制 Worker
// 仅允许杭州 IP 访问，非杭州 IP 返回 403
// 覆盖所有操作：打开网页、下载APK、检查更新、获取二维码、下载资源等

export default {
  async fetch(request, env, ctx) {
    const cf = request.cf || {};
    const city = cf.city || '';
    const regionCode = cf.regionCode || '';
    const country = cf.country || '';

    // ===== 杭州访问控制 =====
    // Cloudflare GeoIP 中杭州的 city 字段为 "Hangzhou"，浙江省 regionCode 为 "ZJ"
    const allowed = isAllowedLocation(city, regionCode, country, env);

    // 记录访问日志（可选，通过环境变量 LOG_ENABLED 控制）
    if (env.LOG_ENABLED === 'true') {
      ctx.waitUntil(logAccess(env, request, cf, allowed));
    }

    if (!allowed) {
      return buildDeniedResponse(request);
    }

    // 杭州用户：正常放行，回源到 Pages / R2
    return fetch(request);
  },
};

/**
 * 判断是否为杭州地区
 *
 * 匹配规则（默认严格模式）：
 *   - city 为 "Hangzhou" 且 country 为 "CN"
 *
 * 可通过环境变量 RELAX_MODE=true 放宽到整个浙江省：
 *   - regionCode 为 "ZJ" 且 country 为 "CN"
 *
 * Cloudflare GeoIP 字段说明：
 *   city:       "Hangzhou" | "Hangzhou Shi"（少数情况）
 *   regionCode: "ZJ"（浙江省 ISO 3166-2 代码）
 *   country:    "CN"（中国 ISO 3166-1 alpha-2 代码）
 */
function isAllowedLocation(city, regionCode, country, env) {
  // 非中国 IP 直接拒绝
  if (country && country !== 'CN') return false;

  const c = (city || '').toLowerCase();
  const isHangzhouCity = c === 'hangzhou' || c === 'hangzhou shi';

  if (isHangzhouCity) return true;

  // 宽松模式：浙江省也放行（部分 IP GeoIP 只定位到省份）
  if (env.RELAX_MODE === 'true' && regionCode === 'ZJ') return true;

  return false;
}

/**
 * 根据请求类型构建不同的 403 响应
 * - API / JSON 请求（更新检查、版本信息等）→ 返回 JSON
 * - 资源文件（APK、PDF、MP3 等）→ 返回简洁 JSON + 适当 Content-Type
 * - 网页（HTML）→ 返回友好拦截页面
 */
function buildDeniedResponse(request) {
  const url = new URL(request.url);
  const path = url.pathname;

  // 判断请求类型
  const isApiRequest = path.endsWith('.json') ||
    path.includes('/api/') ||
    request.headers.get('Accept')?.includes('application/json');

  const isResourceFile = /\.(apk|pdf|mp3|zip|bin|wav|ogg|m4a|epub|txt)$/i.test(path);

  // API 和资源文件请求返回 JSON（App 端可解析展示提示）
  if (isApiRequest || isResourceFile) {
    return new Response(JSON.stringify({
      error: 'access_denied',
      message: '本站仅限杭州地区访问',
    }), {
      status: 403,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  // 网页请求返回 HTML 拦截页面
  return new Response(BLOCKED_HTML, {
    status: 403,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

/**
 * 访问日志记录（异步，不阻塞响应）
 */
async function logAccess(env, request, cf, isAllowed) {
  try {
    const logData = {
      ts: new Date().toISOString(),
      ip: request.headers.get('CF-Connecting-IP') || '',
      city: cf.city || '',
      region: cf.regionCode || '',
      country: cf.country || '',
      asn: cf.asn || '',
      org: cf.asOrganization || '',
      colo: cf.colo || '',
      url: request.url,
      allowed: isAllowed,
    };
    console.log(JSON.stringify(logData));
  } catch (_) {
    // 日志失败不影响主流程
  }
}

/**
 * 403 拦截页面 HTML（网页请求时显示）
 */
const BLOCKED_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>访问受限</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      color: #fff;
    }
    .card {
      background: rgba(255,255,255,0.15);
      backdrop-filter: blur(20px);
      border-radius: 20px;
      padding: 48px 40px;
      max-width: 440px;
      width: 90%;
      text-align: center;
      box-shadow: 0 8px 32px rgba(0,0,0,0.1);
      border: 1px solid rgba(255,255,255,0.2);
    }
    .icon { font-size: 64px; margin-bottom: 24px; }
    h1 { font-size: 24px; font-weight: 600; margin-bottom: 16px; }
    p { font-size: 15px; line-height: 1.7; opacity: 0.9; }
    .hint { margin-top: 24px; font-size: 13px; opacity: 0.6; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">&#128274;</div>
    <h1>访问受限</h1>
    <p>本站仅限杭州地区访问。<br>如果您在杭州但仍看到此页面，可能是网络代理导致定位偏差，请尝试关闭代理后重试。</p>
    <div class="hint">GeoIP Location Verification</div>
  </div>
</body>
</html>`;
