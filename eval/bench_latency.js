'use strict';

// Zero-dep latency benchmark (per-row architecture, paper Section 4.5).
//
// For each row count N: measure total page-rendering latency as one
// renderAccountHeader() call plus N renderTransactionRow() calls, timed as a
// single unit per iteration. Decompose into header cost and per-row mean.
//
// Also persist sample PNGs for the bandwidth comparison script:
//   eval/results/sample_${N}rows_header.png
//   eval/results/sample_${N}rows_row_${i}.png   (for i in [0, N))
//
// Run: node eval/bench_latency.js
//      node eval/bench_latency.js --iterations=500
//      node eval/bench_latency.js --rows=10,25,50

const {
  renderAccountHeader,
  renderTransactionRow,
  computeRunningBalances,
} = require('../server/renderer');
const { ACCOUNT } = require('../server/data');
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2).reduce((acc, a) => {
  const m = a.match(/^--([^=]+)=(.*)$/);
  if (m) acc[m[1]] = m[2];
  return acc;
}, {});
const ITERATIONS = parseInt(args.iterations || '300', 10);
const WARMUP     = parseInt(args.warmup     || '20', 10);
const ROW_COUNTS = (args.rows || '10,25,50,100,250').split(',').map((s) => parseInt(s, 10));

// Build a synthetic account of `rows` transactions by cycling the mock data.
function makeAccount(rows) {
  const base = ACCOUNT.transactions;
  const out = [];
  let runningId = 1;
  while (out.length < rows) {
    for (const t of base) {
      if (out.length >= rows) break;
      out.push({ ...t, id: 't' + (runningId++) });
    }
  }
  return { ...ACCOUNT, transactions: out };
}

function stats(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const n = sorted.length;
  const mean = samples.reduce((s, v) => s + v, 0) / n;
  const p = (q) => sorted[Math.min(n - 1, Math.floor(q * n))];
  return {
    n,
    mean,
    p50: p(0.5),
    p90: p(0.9),
    p99: p(0.99),
    min: sorted[0],
    max: sorted[n - 1],
  };
}

// One iteration: render header + N rows, timed as a single unit.
// Returns { totalMs, headerMs, sampleHeader, sampleRows } on the measurement.
function renderPage(account, running) {
  const t0 = process.hrtime.bigint();

  const tH0 = process.hrtime.bigint();
  const header = renderAccountHeader(account);
  const tH1 = process.hrtime.bigint();

  const rows = new Array(account.transactions.length);
  for (let i = 0; i < account.transactions.length; i++) {
    rows[i] = renderTransactionRow(account.transactions[i], running[i], i);
  }
  const t1 = process.hrtime.bigint();

  return {
    totalMs: Number(t1 - t0) / 1e6,
    headerMs: Number(tH1 - tH0) / 1e6,
    header: header,
    rows: rows,
  };
}

function benchOne(rows) {
  const account = makeAccount(rows);
  const running = computeRunningBalances(account);

  // Warmup.
  for (let i = 0; i < WARMUP; i++) renderPage(account, running);

  const totalMs  = new Array(ITERATIONS);
  const headerMs = new Array(ITERATIONS);
  let firstRun = null;

  for (let i = 0; i < ITERATIONS; i++) {
    const r = renderPage(account, running);
    totalMs[i]  = r.totalMs;
    headerMs[i] = r.headerMs;
    if (!firstRun) firstRun = r;
  }
  return { totalMs, headerMs, firstRun, account };
}

function fmt(n) { return n.toFixed(2); }

// Header
process.stderr.write('# bench_latency per-row (iterations=' + ITERATIONS + ', warmup=' + WARMUP + ')\n');
process.stderr.write('# node ' + process.version + '  arch=' + process.arch + '  platform=' + process.platform + '\n');
process.stderr.write('# cpu=' + require('os').cpus()[0].model + '\n\n');

const cols = [
  'rows', 'iters',
  'total_mean_ms', 'total_p50_ms', 'total_p90_ms', 'total_p99_ms',
  'header_mean_ms', 'per_row_mean_ms',
  'header_bytes', 'row_bytes_total',
];
console.log(cols.join('\t'));
process.stderr.write(cols.join('\t') + '\n');

const outDir = path.join(__dirname, 'results');
try { fs.mkdirSync(outDir, { recursive: true }); } catch (e) {}

for (const rows of ROW_COUNTS) {
  const { totalMs, headerMs, firstRun } = benchOne(rows);
  const totalStats  = stats(totalMs);
  const headerStats = stats(headerMs);

  // Per-row mean derived from (total - header) / N, averaged over iterations.
  let perRowSum = 0;
  for (let i = 0; i < ITERATIONS; i++) perRowSum += (totalMs[i] - headerMs[i]) / rows;
  const perRowMean = perRowSum / ITERATIONS;

  // Byte accounting: sum of PNG sizes from the first measured iteration.
  const headerBytes = firstRun.header.pngBuffer.length;
  let rowBytesTotal = 0;
  for (const r of firstRun.rows) rowBytesTotal += r.pngBuffer.length;

  const row = [
    rows, ITERATIONS,
    fmt(totalStats.mean), fmt(totalStats.p50), fmt(totalStats.p90), fmt(totalStats.p99),
    fmt(headerStats.mean), fmt(perRowMean),
    headerBytes, rowBytesTotal,
  ];
  console.log(row.join('\t'));
  process.stderr.write(row.join('\t') + '\n');

  // Persist sample PNGs for the bandwidth script. Clean any stale files for
  // this row count first.
  const stale = fs.readdirSync(outDir).filter((f) => f.startsWith('sample_' + rows + 'rows_'));
  for (const f of stale) {
    try { fs.unlinkSync(path.join(outDir, f)); } catch (e) {}
  }
  fs.writeFileSync(path.join(outDir, 'sample_' + rows + 'rows_header.png'), firstRun.header.pngBuffer);
  for (let i = 0; i < firstRun.rows.length; i++) {
    fs.writeFileSync(
      path.join(outDir, 'sample_' + rows + 'rows_row_' + i + '.png'),
      firstRun.rows[i].pngBuffer
    );
  }
}

process.stderr.write('\nSample PNGs written to: ' + outDir + '\n');
process.stderr.write('  (per-row set: sample_<N>rows_header.png + sample_<N>rows_row_<i>.png)\n');
process.stderr.write('  (bandwidth script will convert these to WebP and AVIF)\n');
