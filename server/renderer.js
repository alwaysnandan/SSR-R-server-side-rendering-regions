'use strict';

// ----------------------------------------------------------------------------
// Server-side raster renderer for the "sensitive region" of a banking page.
//
// Produces a PNG whose pixels are determined entirely by the server from the
// authoritative account view. No HTML, no DOM text nodes, no editable surface
// reachable from the client browser's DevTools.
// ----------------------------------------------------------------------------

const { encodePng } = require('./png');
const { glyphFor, GLYPH_W, GLYPH_H, CELL_W, CELL_H } = require('./font');

// Render at 3x scale: each source pixel becomes a 3x3 block. Gives a readable
// 15x21 effective glyph size without perceptible blur.
const SCALE = 3;

const COLORS = {
  bg:         [0xFF, 0xFF, 0xFF, 0xFF],
  text:       [0x1A, 0x1A, 0x1A, 0xFF],
  header:     [0xFF, 0xFF, 0xFF, 0xFF],
  headerBg:   [0x11, 0x3A, 0x7A, 0xFF],
  rule:       [0xC8, 0xC8, 0xC8, 0xFF],
  altRow:     [0xF5, 0xF8, 0xFC, 0xFF],
  debit:      [0xB0, 0x00, 0x00, 0xFF],
  credit:     [0x00, 0x66, 0x33, 0xFF],
};

function formatUSD(cents) {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  const withCommas = dollars.toLocaleString('en-US');
  return (neg ? '-$' : '$') + withCommas + '.' + frac;
}

function setPixel(buf, w, x, y, rgba) {
  const off = (y * w + x) * 4;
  buf[off    ] = rgba[0];
  buf[off + 1] = rgba[1];
  buf[off + 2] = rgba[2];
  buf[off + 3] = rgba[3];
}

function fillRect(buf, w, x0, y0, rw, rh, rgba) {
  const xMax = x0 + rw;
  const yMax = y0 + rh;
  for (let y = y0; y < yMax; y++) {
    for (let x = x0; x < xMax; x++) {
      setPixel(buf, w, x, y, rgba);
    }
  }
}

function drawChar(buf, w, x, y, ch, color, scale) {
  const glyph = glyphFor(String(ch).toUpperCase());
  for (let row = 0; row < GLYPH_H; row++) {
    const bits = glyph[row];
    for (let col = 0; col < GLYPH_W; col++) {
      if (bits & (1 << (GLYPH_W - 1 - col))) {
        fillRect(buf, w, x + col * scale, y + row * scale, scale, scale, color);
      }
    }
  }
}

function drawText(buf, w, x, y, text, color, scale) {
  const cellW = CELL_W * scale;
  for (let i = 0; i < text.length; i++) {
    drawChar(buf, w, x + i * cellW, y, text[i], color, scale);
  }
  return x + text.length * cellW;
}

function textWidth(text, scale) {
  return text.length * CELL_W * scale;
}

// Pads/truncates a string to exactly `width` characters, left-aligned.
function padEnd(str, width) {
  const s = String(str).toUpperCase();
  if (s.length >= width) return s.slice(0, width);
  return s + ' '.repeat(width - s.length);
}

function padStart(str, width) {
  const s = String(str).toUpperCase();
  if (s.length >= width) return s.slice(-width);
  return ' '.repeat(width - s.length) + s;
}

// --- Public API ----------------------------------------------------------
//
// Per-region architecture (paper Section 4.5). The dashboard delivers one
// signed image for the account summary header plus one signed image per
// transaction row. The surrounding HTML table, column headers, sort controls,
// per-row Edit/View links, and "View more" pagination remain in the normal
// interactive DOM. The two render functions below (renderAccountHeader and
// renderTransactionRow) implement that granularity.
// ---------------------------------------------------------------------------

// Shared column layout, used by both the HTML table header and each row image
// so the rendered row columns align with the DOM-rendered column headers.
const COL        = { date: 10, desc: 28, amt: 12, bal: 14 };
const CELL_PX    = CELL_W * SCALE;
const COL_PX     = {
  date: COL.date * CELL_PX,
  desc: COL.desc * CELL_PX,
  amt:  COL.amt  * CELL_PX,
  bal:  COL.bal  * CELL_PX,
};
const COL_GAP    = 2 * CELL_PX;
const TABLE_W    = COL_PX.date + COL_GAP + COL_PX.desc + COL_GAP + COL_PX.amt + COL_GAP + COL_PX.bal;
const ROW_H      = CELL_H * SCALE + 6;

// Column pixel offsets (left edge of each column within the row image).
const COL_X = {
  date: 0,
  desc: COL_PX.date + COL_GAP,
  amt:  COL_PX.date + COL_GAP + COL_PX.desc + COL_GAP,
  bal:  COL_PX.date + COL_GAP + COL_PX.desc + COL_GAP + COL_PX.amt + COL_GAP,
};

// Expose the layout so the server template can size DOM column widths to match.
const LAYOUT = {
  scale: SCALE,
  cellPx: CELL_PX,
  colPx: COL_PX,
  colGap: COL_GAP,
  colX: COL_X,
  tableWidth: TABLE_W,
  rowHeight: ROW_H,
};

// ---- Account header image -----------------------------------------------
// Renders the account summary header (title, holder, account, current
// balance) as one signed image. Dimensions match TABLE_W so the header
// visually aligns with the row images below it.
function renderAccountHeader(account) {
  const scale  = SCALE;
  const padL = 16, padR = 16, padT = 16, padB = 12;
  const titleH   = CELL_H * scale + 12;
  const lineH    = CELL_H * scale + 6;

  const width    = padL + TABLE_W + padR;
  const height   = padT + titleH + lineH * 2 + padB;

  const buf = Buffer.alloc(width * height * 4);
  fillRect(buf, width, 0, 0, width, height, COLORS.bg);

  let y = padT;
  drawText(buf, width, padL, y, 'ACCOUNT SUMMARY', COLORS.text, scale);
  y += titleH;

  drawText(buf, width, padL, y, 'HOLDER: ' + account.holder, COLORS.text, scale);
  y += lineH;

  const balText = 'BALANCE: ' + formatUSD(account.balanceCents);
  drawText(buf, width, padL, y, 'ACCT: ' + account.accountNumber, COLORS.text, scale);
  const balX = padL + TABLE_W - textWidth(balText, scale);
  drawText(buf, width, balX, y, balText, COLORS.text, scale);

  const pngBuffer = encodePng(buf, width, height);

  const accessibleText =
    'Account summary. ' +
    `Holder ${account.holder}. ` +
    `Account ${account.accountNumber}. ` +
    `Current balance ${formatUSD(account.balanceCents)}.`;

  return { pngBuffer, width, height, accessibleText };
}

// ---- Per-transaction-row image -------------------------------------------
// Renders a single transaction row (date, description, amount, running
// balance) as one signed image. Row background alternates by index so the
// visual effect matches the DOM table's zebra striping without the DOM
// needing to know the sign or amount of any row.
function renderTransactionRow(txn, runningBalance, index) {
  const scale = SCALE;
  const padL  = 16, padR = 16, padT = 4, padB = 4;

  const width  = padL + TABLE_W + padR;
  const height = padT + ROW_H + padB;

  const buf = Buffer.alloc(width * height * 4);
  const rowBg = (index % 2 === 1) ? COLORS.altRow : COLORS.bg;
  fillRect(buf, width, 0, 0, width, height, rowBg);

  // Top hairline rule aligned with the DOM table's row separators.
  fillRect(buf, width, padL, padT, TABLE_W, 1, COLORS.rule);

  const rowY = padT + 4;

  drawText(buf, width, padL + COL_X.date, rowY, padEnd(txn.date, COL.date), COLORS.text, scale);
  drawText(buf, width, padL + COL_X.desc, rowY, padEnd(txn.description, COL.desc), COLORS.text, scale);

  const amtStr   = padStart(formatUSD(txn.amountCents), COL.amt);
  const amtColor = txn.amountCents < 0 ? COLORS.debit : COLORS.credit;
  drawText(buf, width, padL + COL_X.amt, rowY, amtStr, amtColor, scale);

  drawText(buf, width, padL + COL_X.bal, rowY, padStart(formatUSD(runningBalance), COL.bal), COLORS.text, scale);

  const pngBuffer = encodePng(buf, width, height);

  const dir = txn.amountCents < 0 ? 'debit' : 'credit';
  const accessibleText =
    `${txn.date}. ${txn.description}. ${dir} ${formatUSD(Math.abs(txn.amountCents))}. ` +
    `Running balance ${formatUSD(runningBalance)}.`;

  return { pngBuffer, width, height, accessibleText };
}

// Compute the running-balance vector for the transactions array so each row
// image can be rendered independently. Running balance is "balance after this
// transaction was posted, reading newest-first," matching the display order.
function computeRunningBalances(account) {
  const out = new Array(account.transactions.length);
  let running = account.balanceCents;
  for (let i = 0; i < account.transactions.length; i++) {
    out[i] = running;
    running -= account.transactions[i].amountCents;
  }
  return out;
}

module.exports = {
  // Per-region path (paper Section 4.5 and 5.2).
  renderAccountHeader,
  renderTransactionRow,
  computeRunningBalances,
  // Shared layout for the server-rendered HTML table.
  LAYOUT,
  // Utilities.
  formatUSD,
};
