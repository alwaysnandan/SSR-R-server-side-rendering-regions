'use strict';

// Zero-dep smoke test for the per-row architecture (paper Section 4.5).
// Validates:
//   1. renderAccountHeader produces a syntactically valid PNG with a non-empty
//      accessibility text channel.
//   2. renderTransactionRow produces a syntactically valid PNG for one row,
//      with its own accessibility text.
//   3. computeRunningBalances returns one balance per transaction.
//
// Run: node eval/smoke.js

const {
  renderAccountHeader,
  renderTransactionRow,
  computeRunningBalances,
} = require('../server/renderer');
const { ACCOUNT } = require('../server/data');

function assert(cond, msg) {
  if (!cond) { console.error('FAIL:', msg); process.exit(1); }
  else       { console.log('ok  :', msg); }
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

// --- 1. Account header ---

const tH0 = process.hrtime.bigint();
const header = renderAccountHeader(ACCOUNT);
const tH1 = process.hrtime.bigint();
const headerMs = Number(tH1 - tH0) / 1e6;

assert(Buffer.isBuffer(header.pngBuffer), 'header: renderer returns a Buffer');
assert(header.pngBuffer.length > 100,     'header: png has body');
assert(header.width > 0 && header.height > 0, 'header: png has dimensions');
assert(header.pngBuffer.subarray(0, 8).equals(PNG_SIG), 'header: png signature correct');
assert(header.pngBuffer.subarray(12, 16).toString('ascii') === 'IHDR', 'header: first chunk is IHDR');
assert(header.accessibleText.length > 20, 'header: a11y text is populated');

// --- 2. Running balances ---

const running = computeRunningBalances(ACCOUNT);
assert(running.length === ACCOUNT.transactions.length, 'running balances: one per transaction');

// --- 3. First transaction row ---

const tR0 = process.hrtime.bigint();
const row0 = renderTransactionRow(ACCOUNT.transactions[0], running[0], 0);
const tR1 = process.hrtime.bigint();
const rowMs = Number(tR1 - tR0) / 1e6;

assert(Buffer.isBuffer(row0.pngBuffer),   'row[0]: renderer returns a Buffer');
assert(row0.pngBuffer.length > 100,       'row[0]: png has body');
assert(row0.width > 0 && row0.height > 0, 'row[0]: png has dimensions');
assert(row0.pngBuffer.subarray(0, 8).equals(PNG_SIG), 'row[0]: png signature correct');
assert(row0.pngBuffer.subarray(12, 16).toString('ascii') === 'IHDR', 'row[0]: first chunk is IHDR');
assert(row0.accessibleText.length > 10,   'row[0]: a11y text is populated');

// Header and rows share column width (see server/renderer.js LAYOUT).
assert(row0.width === header.width, 'header and row image widths match');

console.log('');
console.log('header: ' + header.width + 'x' + header.height + ' px, ' +
  header.pngBuffer.length + ' bytes, render ' + headerMs.toFixed(2) + ' ms');
console.log('row[0]: ' + row0.width + 'x' + row0.height + ' px, ' +
  row0.pngBuffer.length + ' bytes, render ' + rowMs.toFixed(2) + ' ms');
console.log('a11y:  ' + header.accessibleText.length + ' + ' +
  row0.accessibleText.length + ' chars (header + row[0])');
