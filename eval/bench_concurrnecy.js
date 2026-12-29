'use strict';

// Zero-dependency concurrency / throughput benchmark (paper Section 6, MR2).
//
// Measures the server's hot path: serving a cached, signed per-row image under
// concurrent load. One login establishes a session; one dashboard fetch yields
// a valid signed image URL. The benchmark then fires a fixed number of requests
// at that URL at several concurrency levels and reports sustained throughput
// (requests/sec) and the latency distribution (p50/p90/p99).
//
// This isolates the request type that dominates production volume: every page
// view fetches one image per protected region, and each such fetch is a
// cookie + HMAC-signature + freshness validation followed by a cached-bytes
// send. Per-page rendering cost (the cache-miss path) is measured separately in
// bench_latency.js and reported in Table 1.
//
// Requires the server running on port 3000 (or set PORT).
//
// Run (in a separate terminal from the server):
//   node eval/bench_concurrency.js
//   node eval/bench_concurrency.js --total=4000 --levels=1,10,50,100,200

const http = require('http');

const HOST = process.env.HOST || 'localhost';
const PORT = parseInt(process.env.PORT || '3000', 10);

const args = process.argv.slice(2).reduce((acc, a) => {
  const m = a.match(/^--([^=]+)=(.*)$/);
  if (m) acc[m[1]] = m[2];
  return acc;
}, {});
const TOTAL  = parseInt(args.total || '3000', 10);
const LEVELS = (args.levels || '1,10,50,100,200').split(',').map((s) => parseInt(s, 10));
const WARMUP = parseInt(args.warmup || '200', 10);

// Keep-alive agent so connection setup is not re-paid per request (models a
// production client pool / HTTP keep-alive).
const agent = new http.Agent({ keepAlive: true, maxSockets: Infinity });

function req(opts, body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: HOST, port: PORT, agent, ...opts }, (res) => {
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
  const re = /src="((?:\/api\/region\/account-header\.png|\/api\/txn\/[^/"]+\/row\.png)[^"]+)"/;
  const m = html.toString('utf8').match(re);
  if (!m) return null;
  return m[1].replace(/&amp;/g, '&');
}

async function login() {
  const body = 'username=demo&password=demo';
  const r = await req(
    { method: 'POST', path: '/login',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': body.length } },
    body,
  );
  return parseCookies(r.headers['set-cookie']);
}

// One timed GET of the signed image URL. Returns latency in ms (or null on
// non-200, which is counted as an error).
async function timedFetch(path, cookie) {
  const t0 = process.hrtime.bigint();
  const r = await req({ method: 'GET', path, headers: { Cookie: cookie } });
  const t1 = process.hrtime.bigint();
  if (r.status !== 200) return { ms: null, status: r.status };
  return { ms: Number(t1 - t0) / 1e6, status: 200 };
}

function pct(sorted, q) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

// Run `total` requests keeping `concurrency` in flight at once.
async function runLevel(path, cookie, concurrency, total) {
  const latencies = [];
  let errors = 0;
  let launched = 0;
  const wall0 = process.hrtime.bigint();

  async function worker() {
    while (launched < total) {
      launched += 1;
      const r = await timedFetch(path, cookie);
      if (r.ms === null) errors += 1;
      else latencies.push(r.ms);
    }
  }
  const workers = [];
  for (let i = 0; i < concurrency; i++) workers.push(worker());
  await Promise.all(workers);

  const wall1 = process.hrtime.bigint();
  const elapsedS = Number(wall1 - wall0) / 1e9;
  latencies.sort((a, b) => a - b);
  return {
    concurrency,
    total,
    errors,
    throughput: total / elapsedS,
    p50: pct(latencies, 0.5),
    p90: pct(latencies, 0.9),
    p99: pct(latencies, 0.99),
    mean: latencies.reduce((s, v) => s + v, 0) / (latencies.length || 1),
  };
}

function fmt(n) { return n.toFixed(2); }

(async function main() {
  process.stderr.write('# bench_concurrency (zero-dep)\n');
  process.stderr.write('# node ' + process.version + '  cpu=' + require('os').cpus()[0].model + '\n');
  process.stderr.write('# total=' + TOTAL + ' per level; levels=' + LEVELS.join(',') + '\n\n');

  let cookie, imgPath;
  try {
    cookie = await login();
    const dash = await req({ method: 'GET', path: '/dashboard', headers: { Cookie: cookie } });
    imgPath = extractImgUrl(dash.body);
    if (!imgPath) throw new Error('could not extract a signed image URL from /dashboard');
  } catch (e) {
    console.error('setup failed:', e.message);
    console.error('is the server running?  node server/index.js');
    process.exit(2);
  }

  // Warm up (JIT, socket pool).
  await runLevel(imgPath, cookie, 10, WARMUP);

  const cols = ['concurrency', 'requests', 'throughput_req_s', 'mean_ms', 'p50_ms', 'p90_ms', 'p99_ms', 'errors'];
  console.log(cols.join('\t'));
  process.stderr.write(cols.join('\t') + '\n');

  for (const c of LEVELS) {
    const r = await runLevel(imgPath, cookie, c, TOTAL);
    const row = [
      r.concurrency, r.total, fmt(r.throughput), fmt(r.mean),
      fmt(r.p50), fmt(r.p90), fmt(r.p99), r.errors,
    ];
    console.log(row.join('\t'));
    process.stderr.write(row.join('\t') + '\n');
  }

  agent.destroy();
  process.stderr.write('\nThroughput is sustained requests/sec at that concurrency on a single server process.\n');
  process.stderr.write('All requests target one cached signed image URL (the production-dominant serve path).\n');
})();
