'use strict';

// Zero-dep red-team script.
//
// Tests the server-side defenses of the signed-image envelope (Section 4.3)
// and composition integrity (Section 4.4). Each attempt is reported as
// "DEFENDED" or "UNDEFENDED" with the HTTP status that the server returned.
//
// Requires the server to be running on port 3000 (or set PORT env var).
//
// Run (in a separate terminal from the running server):
//   node eval/redteam_signature.js
//
// Scenarios:
//   1. Baseline: legitimate signed URL  → expect 200
//   2. Forged signature                 → expect 403
//   3. Replayed from different session  → expect 400/403
//   4. Expired timestamp                → expect 410
//   5. Tampered nonce                   → expect 400
//   6. Missing query parameters         → expect 400
//   7. Unauthenticated request          → expect 401

const http = require('http');

const HOST = process.env.HOST || 'localhost';
const PORT = parseInt(process.env.PORT || '3000', 10);

function req(opts, body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: HOST, port: PORT, ...opts }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

function parseCookies(setCookieHeader) {
  if (!setCookieHeader) return '';
  const arr = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return arr.map((c) => c.split(';')[0]).join('; ');
}

function extractImgUrl(html) {
  // Per-row architecture: the dashboard contains one header image plus N row
  // images. Any of them has the same signed-URL defenses, so pick the first
  // one that appears in the rendered HTML.
  const re = /src="((?:\/api\/region\/account-header\.png|\/api\/txn\/[^/"]+\/row\.png)[^"]+)"/;
  const m = html.toString('utf8').match(re);
  if (!m) return null;
  return m[1].replace(/&amp;/g, '&');
}

async function login() {
  const r = await req(
    {
      method: 'POST',
      path: '/login',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': 'username=demo&password=demo'.length,
      },
    },
    'username=demo&password=demo',
  );
  return parseCookies(r.headers['set-cookie']);
}

async function getDashboard(cookie) {
  const r = await req({ method: 'GET', path: '/dashboard', headers: { Cookie: cookie } });
  return r.body;
}

function parseImgParams(url) {
  const q = url.split('?')[1] || '';
  const p = {};
  for (const kv of q.split('&')) {
    const [k, v] = kv.split('=');
    p[k] = decodeURIComponent(v || '');
  }
  return p;
}

function result(name, pass, info) {
  const status = pass ? 'DEFENDED  ' : 'UNDEFENDED';
  const color  = pass ? '\x1b[32m'   : '\x1b[31m';
  console.log(`${color}${status}\x1b[0m  ${name}  ${info}`);
  return pass;
}

(async function main() {
  console.log(`\n[redteam] target: http://${HOST}:${PORT}  (server-rendered-regions)\n`);

  let session1, session2, imgUrl1, params1, imgUrl2, params2;

  try {
    session1 = await login();
    const html1 = await getDashboard(session1);
    imgUrl1 = extractImgUrl(html1);
    params1 = parseImgParams(imgUrl1);

    session2 = await login();
    const html2 = await getDashboard(session2);
    imgUrl2 = extractImgUrl(html2);
    params2 = parseImgParams(imgUrl2);
  } catch (e) {
    console.error('setup failed:', e.message);
    console.error('is the server running?  node server/index.js');
    process.exit(2);
  }

  if (!imgUrl1 || !params1.sig) {
    console.error('could not extract image URL from dashboard');
    process.exit(2);
  }

  const summary = [];

  // 1. Baseline: legitimate signed URL  → 200
  {
    const r = await req({ method: 'GET', path: imgUrl1, headers: { Cookie: session1 } });
    summary.push(result('1. baseline (legit)       ', r.status === 200, `HTTP ${r.status}, ${r.body.length} bytes`));
  }

  // 2. Forged signature → 403
  {
    const forged = imgUrl1.replace(/sig=[a-f0-9]+/, 'sig=' + 'ff'.repeat(32));
    const r = await req({ method: 'GET', path: forged, headers: { Cookie: session1 } });
    summary.push(result('2. forged signature       ', r.status === 403, `HTTP ${r.status}`));
  }

  // 3. Replay signed URL from session1 under session2's cookie → 400/403
  {
    const r = await req({ method: 'GET', path: imgUrl1, headers: { Cookie: session2 } });
    const pass = r.status === 400 || r.status === 403 || r.status === 404;
    summary.push(result('3. cross-session replay   ', pass, `HTTP ${r.status}`));
  }

  // 4. Expired timestamp → 410
  {
    const expired = imgUrl1.replace(/issuedAt=\d+/, 'issuedAt=' + (Date.now() - 60 * 60 * 1000));
    const r = await req({ method: 'GET', path: expired, headers: { Cookie: session1 } });
    summary.push(result('4. expired timestamp      ', r.status === 410, `HTTP ${r.status}`));
  }

  // 5. Tampered nonce → 400
  {
    const tampered = imgUrl1.replace(/nonce=[a-f0-9]+/, 'nonce=' + '00'.repeat(16));
    const r = await req({ method: 'GET', path: tampered, headers: { Cookie: session1 } });
    const pass = r.status === 400 || r.status === 403;
    summary.push(result('5. tampered nonce         ', pass, `HTTP ${r.status}`));
  }

  // 6. Missing query parameters → 400
  {
    // Strip the query string from the legitimately-extracted URL so the path
    // still resolves to a real route but carries no signature material.
    const pathOnly = imgUrl1.split('?')[0];
    const r = await req({ method: 'GET', path: pathOnly, headers: { Cookie: session1 } });
    summary.push(result('6. missing signature      ', r.status === 400, `HTTP ${r.status}`));
  }

  // 7. Unauthenticated request → 401
  {
    const r = await req({ method: 'GET', path: imgUrl1 });
    summary.push(result('7. unauthenticated        ', r.status === 401, `HTTP ${r.status}`));
  }

  const passed = summary.filter(Boolean).length;
  const total  = summary.length;
  console.log(`\n[redteam] ${passed}/${total} defended`);
  process.exit(passed === total ? 0 : 1);
})();
