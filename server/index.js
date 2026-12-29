'use strict';

// Zero-dependency HTTP server. Uses only Node built-ins (http, url, fs, path,
// crypto, zlib). Run: `node server/index.js`.

const http = require('http');
const url  = require('url');
const fs   = require('fs');
const path = require('path');

const { PORT, SESSION_COOKIE } = require('./config');
const { ACCOUNT, USERS } = require('./data');
const {
  renderAccountHeader,
  renderTransactionRow,
  computeRunningBalances,
  LAYOUT,
} = require('./renderer');
const { buildSignedImageEnvelope, verify, isFresh } = require('./integrity');
const { createSession, getSession, destroySession } = require('./sessions');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const VIEWS_DIR  = path.join(__dirname, '..', 'views');

// --- utilities ---

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parseForm(body) {
  const out = {};
  for (const pair of body.split('&')) {
    if (!pair) continue;
    const i = pair.indexOf('=');
    const k = decodeURIComponent((i < 0 ? pair : pair.slice(0, i)).replace(/\+/g, ' '));
    const v = decodeURIComponent((i < 0 ? '' : pair.slice(i + 1)).replace(/\+/g, ' '));
    out[k] = v;
  }
  return out;
}

function send(res, status, headers, body) {
  res.writeHead(status, headers);
  res.end(body);
}

function sendText(res, status, text) {
  send(res, status, { 'Content-Type': 'text/plain; charset=utf-8' }, text);
}

function sendHtml(res, status, html, extraHeaders = {}) {
  send(res, status, Object.assign({ 'Content-Type': 'text/html; charset=utf-8' }, extraHeaders), html);
}

function serveStatic(res, relPath) {
  const full = path.join(PUBLIC_DIR, relPath);
  if (!full.startsWith(PUBLIC_DIR)) return sendText(res, 403, 'forbidden');
  fs.readFile(full, (err, data) => {
    if (err) return sendText(res, 404, 'not found');
    const ext = path.extname(full).toLowerCase();
    const type =
      ext === '.html' ? 'text/html; charset=utf-8' :
      ext === '.js'   ? 'application/javascript; charset=utf-8' :
      ext === '.css'  ? 'text/css; charset=utf-8' :
      ext === '.png'  ? 'image/png' :
      'application/octet-stream';
    send(res, 200, { 'Content-Type': type }, data);
  });
}

function sessionFromReq(req) {
  const cookies = parseCookies(req.headers.cookie);
  const sid = cookies[SESSION_COOKIE];
  return sid ? getSession(sid) : null;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// --- auth handlers ---

async function handleLogin(req, res) {
  if (req.method === 'GET') {
    return serveStatic(res, 'login.html');
  }
  if (req.method === 'POST') {
    const body = await readBody(req);
    const form = parseForm(body);
    const u = USERS[form.username];
    if (!u || u.password !== form.password) {
      return sendHtml(res, 401, '<p>Invalid credentials. <a href="/login">Back</a></p>');
    }
    const sess = createSession(form.username);
    return send(res, 302, {
      'Set-Cookie': `${SESSION_COOKIE}=${sess.id}; HttpOnly; Path=/; SameSite=Strict`,
      Location: '/dashboard',
    }, '');
  }
  return sendText(res, 405, 'method not allowed');
}

function handleLogout(req, res) {
  const sess = sessionFromReq(req);
  if (sess) destroySession(sess.id);
  send(res, 302, {
    'Set-Cookie': `${SESSION_COOKIE}=; HttpOnly; Path=/; Max-Age=0`,
    Location: '/login',
  }, '');
}

// --- per-region rendering (per-row architecture, paper Section 4.5) ---

// Render all regions for the dashboard (header + one per transaction row)
// and cache them under session-scoped keys. Each region gets its own signed
// envelope so the HMAC and nonce are specific to that image.
function renderAndCacheDashboard(sess) {
  const runningBalances = computeRunningBalances(ACCOUNT);

  // Account header.
  const header = renderAccountHeader(ACCOUNT);
  const headerEnv = buildSignedImageEnvelope(header.pngBuffer, sess.id);
  sess.rendered.set('header', { ...headerEnv, ...header });

  // Per-row images.
  const rows = [];
  for (let i = 0; i < ACCOUNT.transactions.length; i++) {
    const t = ACCOUNT.transactions[i];
    const r = renderTransactionRow(t, runningBalances[i], i);
    const env = buildSignedImageEnvelope(r.pngBuffer, sess.id);
    const key = `row:${t.id}`;
    sess.rendered.set(key, { ...env, ...r });
    rows.push({ id: t.id, env, dims: { width: r.width, height: r.height }, digest: env.imageDigest });
  }
  return { header: { env: headerEnv, dims: { width: header.width, height: header.height }, digest: headerEnv.imageDigest }, rows };
}

// --- dashboard handler ---

function handleDashboard(req, res) {
  const sess = sessionFromReq(req);
  if (!sess) return send(res, 302, { Location: '/login' }, '');
  return handleDashboardPerRow(req, res, sess);
}

function handleDashboardPerRow(req, res, sess) {
  const envelopes = renderAndCacheDashboard(sess);

  fs.readFile(path.join(VIEWS_DIR, 'dashboard.html'), 'utf8', (err, tpl) => {
    if (err) return sendText(res, 500, 'template read error');

    const header = envelopes.header;
    const headerQS = new URLSearchParams({
      nonce: header.env.nonce,
      issuedAt: String(header.env.issuedAt),
      sig: header.env.signature,
    }).toString();

    // Build the per-row HTML by iterating the cached envelopes. Each row is
    // one <tr> with (i) an <img> whose src is the row's signed URL and (ii) a
    // DOM "Edit" link whose href carries only the transaction id (no amount).
    const rowsHtml = envelopes.rows.map((row) => {
      const qs = new URLSearchParams({
        nonce: row.env.nonce,
        issuedAt: String(row.env.issuedAt),
        sig: row.env.signature,
      }).toString();
      const imgSrc  = `/api/txn/${encodeURIComponent(row.id)}/row.png?${qs}`;
      const a11ySrc = `/api/txn/${encodeURIComponent(row.id)}/row.txt?${qs}`;
      const editHref = `/txn/${encodeURIComponent(row.id)}/edit`;
      return (
        `<tr class="txn-row">` +
          `<td class="txn-img" colspan="4">` +
            `<figure class="protected-region protected-row" data-image-digest="${row.digest}" aria-labelledby="a11y-${row.id}">` +
              `<img class="row-img"
                    src="${imgSrc}"
                    width="${row.dims.width}" height="${row.dims.height}"
                    alt="" aria-hidden="true"
                    data-a11y-src="${a11ySrc}">` +
              `<figcaption id="a11y-${row.id}" class="sr-only"></figcaption>` +
            `</figure>` +
          `</td>` +
          `<td class="txn-actions">` +
            `<a class="btn-link" href="${editHref}">Edit</a>` +
          `</td>` +
        `</tr>`
      );
    }).join('\n');

    const html = tpl
      .replace('{{HOLDER}}',         escapeHtml(ACCOUNT.holder))
      .replace('{{HEADER_IMG_SRC}}', `/api/region/account-header.png?${headerQS}`)
      .replace('{{HEADER_IMG_W}}',   String(header.dims.width))
      .replace('{{HEADER_IMG_H}}',   String(header.dims.height))
      .replace('{{HEADER_DIGEST}}',  header.digest)
      .replace('{{HEADER_A11Y_SRC}}',`/api/region/account-header.txt?${headerQS}`)
      .replace('{{ROWS}}',           rowsHtml)
      .replace('{{TABLE_WIDTH}}',    String(LAYOUT.tableWidth + 32));
    sendHtml(res, 200, html);
  });
}

// --- signed-image endpoint (generic) ---

function serveRegion(req, res, parsedUrl, regionKey, contentType) {
  const sess = sessionFromReq(req);
  if (!sess) return sendText(res, 401, 'unauthenticated');

  const entry = sess.rendered.get(regionKey);
  if (!entry) return sendText(res, 404, 'no rendered region');

  const { nonce, issuedAt, sig } = parsedUrl.query;
  if (!nonce || !issuedAt || !sig) return sendText(res, 400, 'missing signature');
  const issuedAtNum = parseInt(issuedAt, 10);
  if (!isFresh(issuedAtNum)) return sendText(res, 410, 'expired');
  if (nonce !== entry.nonce || issuedAtNum !== entry.issuedAt) {
    return sendText(res, 400, 'nonce/issuedAt mismatch');
  }
  if (!verify(entry.imageDigest, sess.id, entry.nonce, entry.issuedAt, sig)) {
    return sendText(res, 403, 'bad signature');
  }

  if (contentType === 'image/png') {
    return send(res, 200, {
      'Content-Type': 'image/png',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'X-Image-Digest': entry.imageDigest,
    }, entry.pngBuffer);
  }
  // text/plain for a11y channel
  return send(res, 200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'X-A11y-Digest': entry.imageDigest,
  }, entry.accessibleText);
}

// --- per-row edit stub (DOM chrome, intentionally minimal) ---

function handleTxnEditStub(req, res, txnId) {
  const sess = sessionFromReq(req);
  if (!sess) return send(res, 302, { Location: '/login' }, '');

  const txn = ACCOUNT.transactions.find((t) => t.id === txnId);
  if (!txn) return sendText(res, 404, 'unknown transaction');

  const html =
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<title>Edit transaction</title>' +
    '<link rel="stylesheet" href="/css/styles.css"></head><body>' +
    '<header class="topbar"><div class="brand">Server-Rendered Regions</div>' +
    '<div class="user"><a href="/dashboard">Back to dashboard</a></div></header>' +
    '<main class="dashboard"><section class="card">' +
    `<h2>Edit transaction</h2>` +
    `<p class="note">Stub page for the per-row Edit link (paper Section 4.5). In production, ` +
    `the editable fields (category, memo) are normal DOM inputs; the sensitive displayed ` +
    `amount on this page would itself be a server-rendered image region of this architecture.</p>` +
    `<p>Transaction id: <code>${escapeHtml(txn.id)}</code></p>` +
    `<p>Date: <code>${escapeHtml(txn.date)}</code></p>` +
    '</section></main></body></html>';
  sendHtml(res, 200, html);
}

// --- router ---

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = url.parse(req.url, true);
    const pathname = parsedUrl.pathname;

    if (pathname === '/' || pathname === '/login')  return handleLogin(req, res);
    if (pathname === '/logout')                     return handleLogout(req, res);
    if (pathname === '/dashboard')                  return handleDashboard(req, res);

    // Per-region (per-row architecture).
    if (pathname === '/api/region/account-header.png')
      return serveRegion(req, res, parsedUrl, 'header', 'image/png');
    if (pathname === '/api/region/account-header.txt')
      return serveRegion(req, res, parsedUrl, 'header', 'text/plain');

    // Per-transaction row: /api/txn/:id/row.(png|txt)
    const txnMatch = pathname.match(/^\/api\/txn\/([^/]+)\/row\.(png|txt)$/);
    if (txnMatch) {
      const id = decodeURIComponent(txnMatch[1]);
      const ct = txnMatch[2] === 'png' ? 'image/png' : 'text/plain';
      return serveRegion(req, res, parsedUrl, `row:${id}`, ct);
    }

    // DOM-chrome stub pages.
    const editMatch = pathname.match(/^\/txn\/([^/]+)\/edit$/);
    if (editMatch) return handleTxnEditStub(req, res, decodeURIComponent(editMatch[1]));

    if (pathname.startsWith('/js/') || pathname.startsWith('/css/')) {
      return serveStatic(res, pathname.slice(1));
    }
    return sendText(res, 404, 'not found');
  } catch (e) {
    console.error('request error:', e);
    return sendText(res, 500, 'internal error');
  }
});

server.listen(PORT, () => {
  console.log(`server-rendered-regions prototype listening on http://localhost:${PORT}`);
  console.log(`  open http://localhost:${PORT}/login and sign in as demo / demo`);
});
