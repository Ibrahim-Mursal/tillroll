// Draws a decoded receipt on a canvas, in printer dots.
import { encodeQr } from './core/qr.js';
import { encodeBarcode, supported } from './core/barcodes.js';
import { encodePdf417 } from './core/pdf417.js';
import { GAP } from './core/paper.js';
import { LABEL_FONTS } from './core/pplb.js';

const INK = '#1d1b24';
const PAPER = '#fdfdfb';
const BACKING = '#d9c9a3';
const CELL = { A: { w: 12, h: 24, size: 21 }, B: { w: 9, h: 17, size: 15.5 } };
const FACE = 'Consolas, Menlo, "DejaVu Sans Mono", "Courier New", monospace';
export const MARGIN = 32;

function itemHeight(item) {
  if (item.type === 'feed') return item.dots;
  if (item.type === 'line') return item.height;
  if (item.type === 'image') return item.h * item.sy;
  if (item.type === 'qr') return item.matrix ? item.matrix.length * item.size : 30;
  if (item.type === 'pdf417') return item.rows ? item.rows.length * item.rowHeight : 80;
  if (item.type === 'pagemode') return item.h ?? item.used;
  const hri = item.hri ? (item.hri === 3 ? 2 : 1) * 26 : 0;
  return item.height + (item.code ? hri : 0);
}

function itemWidth(item) {
  if (item.type === 'line') return item.width;
  if (item.type === 'image') return item.w * item.sx;
  if (item.type === 'qr') return item.matrix ? item.matrix.length * item.size : 300;
  if (item.type === 'pdf417') return item.rows ? item.rows[0].length * item.module : 300;
  if (item.type === 'pagemode') return item.w;
  return item.code ? item.code.bars.length * item.module : 300;
}

function prepareItem(item) {
  if (item.type === 'qr') return { ...item, matrix: encodeQr(item.data, item.ec) };
  if (item.type === 'pdf417') return { ...item, rows: encodePdf417(item.data, item) };
  if (item.type === 'barcode') return { ...item, code: encodeBarcode(item.sym, item.data) };
  if (item.type === 'pagemode') return layoutPage({ ...item, items: item.items.map(prepareItem) });
  return item;
}
const prepare = (receipt) => receipt.items.map(prepareItem);

// Places a page's contents top to bottom along its lines, honouring jumps to a position.
// used: how far down the page the contents reach, for a page with no set height.
function layoutPage(page) {
  let y = 0;
  let used = 0;
  page.tops = page.items.map((item) => {
    if (item.type === 'pos') {
      y = Math.max(0, item.y ?? y + item.by);
      return y;
    }
    const top = y;
    y += itemHeight(item);
    if (item.type !== 'feed') used = Math.max(used, y);
    return top;
  });
  page.used = Math.max(used, 1);
  return page;
}

// Draws a page in its direction: lines run left to right (0), bottom to top (1),
// right to left upside down (2) or top to bottom (3).
function drawPage(g, page, x, y) {
  const w = page.w;
  const h = itemHeight(page);
  g.save();
  g.beginPath();
  g.rect(x, y, w, h);
  g.clip();
  g.translate(x, y);
  if (page.dir === 1) { g.translate(0, h); g.rotate(-Math.PI / 2); }
  if (page.dir === 2) { g.translate(w, h); g.rotate(Math.PI); }
  if (page.dir === 3) { g.translate(w, 0); g.rotate(Math.PI / 2); }
  page.items.forEach((item, i) => {
    if (item.type !== 'feed' && item.type !== 'pos') drawItem(g, item, page.tops[i], 0);
  });
  g.restore();
}

const bitmaps = new WeakMap();
function bitmap(img) {
  if (bitmaps.has(img)) return bitmaps.get(img);
  const c = document.createElement('canvas');
  c.width = img.w;
  c.height = img.h;
  const g = c.getContext('2d');
  const out = g.createImageData(img.w, img.h);
  const px = new Uint32Array(out.data.buffer);
  const raw = atob(img.bits);
  const rowBytes = Math.ceil(img.w / 8);
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
    if (raw.charCodeAt(y * rowBytes + (x >> 3)) & (0x80 >> (x & 7))) px[y * img.w + x] = 0xff241b1d;
  }
  g.putImageData(out, 0, 0);
  bitmaps.set(img, c);
  return c;
}

function drawText(g, run, x, bottom) {
  const cell = CELL[run.font];
  const h = cell.h * run.sy;
  const top = bottom - h;
  const width = run.end - run.x;
  if (run.invert) {
    g.fillStyle = INK;
    g.fillRect(x, top, width, h);
  }
  g.fillStyle = run.invert ? PAPER : INK;
  g.font = `${run.bold ? 700 : 400} ${cell.size}px ${FACE}`;
  g.textBaseline = 'alphabetic';
  g.textAlign = 'center';
  const chars = [...run.text];
  const step = width / chars.length;
  chars.forEach((ch, i) => {
    g.save();
    g.translate(x + step * i + (step - run.space) / 2, top + (run.upside ? h : 0));
    g.scale(run.sx * (run.upside ? -1 : 1), run.sy * (run.upside ? -1 : 1));
    if (run.rotate) {
      // Turned a quarter clockwise about the middle of its cell, shrunk so it still fits.
      g.translate(0, cell.h / 2);
      g.rotate(Math.PI / 2);
      g.scale(0.6, 0.6);
      g.textBaseline = 'middle';
      g.fillText(ch, 0, 0);
      g.textBaseline = 'alphabetic';
    } else g.fillText(ch, 0, cell.h * 0.78);
    g.restore();
  });
  if (run.underline && !run.invert) g.fillRect(x, bottom - run.underline, width, run.underline);
}

function drawPlaceholder(g, x, y, w, h, text) {
  g.strokeStyle = INK;
  g.setLineDash([6, 5]);
  g.strokeRect(x + 1, y + 1, w - 2, h - 2);
  g.setLineDash([]);
  g.fillStyle = INK;
  g.font = `15px ${FACE}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, x + w / 2, y + h / 2, w - 16);
}

// Rows of modules, as a PDF417 symbol is drawn. Runs of bars are filled in one go.
function drawRows(g, rows, x, y, module, rowHeight) {
  rows.forEach((row, r) => {
    for (const m of row.matchAll(/1+/g)) g.fillRect(x + m.index * module, y + r * rowHeight, m[0].length * module, rowHeight);
  });
}

function drawItem(g, item, y, margin) {
  const h = itemHeight(item);
  const free = item.area - itemWidth(item);
  const x = margin + item.left + (item.align === 1 ? Math.floor(free / 2) : item.align === 2 ? free : 0);
  if (item.type === 'line') {
    for (const run of item.runs) {
      if (run.img) g.drawImage(bitmap(run.img), x + run.x, y, run.img.w * run.sx, run.img.h * run.sy);
      else drawText(g, run, x + run.x, y + item.ink);
    }
  } else if (item.type === 'image') {
    g.drawImage(bitmap(item), x, y, item.w * item.sx, h);
  } else if (item.type === 'qr') {
    if (!item.matrix) return drawPlaceholder(g, x, y, 300, h, 'QR: too much data');
    g.fillStyle = INK;
    item.matrix.forEach((row, r) => row.forEach((on, c) => { if (on) g.fillRect(x + c * item.size, y + r * item.size, item.size, item.size); }));
  } else if (item.type === 'pagemode') {
    drawPage(g, item, x, y);
  } else if (item.type === 'pdf417') {
    if (!item.rows) return drawPlaceholder(g, x, y, 300, h, 'PDF417: too much data');
    g.fillStyle = INK;
    drawRows(g, item.rows, x, y, item.module, item.rowHeight);
  } else {
    if (!item.code) return drawPlaceholder(g, x, y, 300, h, `${item.sym}: ${supported(item.sym) ? 'invalid data' : 'not drawn yet'}`);
    const top = y + (item.hri & 1 ? 26 : 0);
    g.fillStyle = INK;
    [...item.code.bars].forEach((b, i) => { if (b === '1') g.fillRect(x + i * item.module, top, item.module, item.height); });
    g.font = `21px ${FACE}`;
    g.textAlign = 'center';
    g.textBaseline = 'top';
    const mid = x + itemWidth(item) / 2;
    if (item.hri & 1) g.fillText(item.code.text, mid, y + 2);
    if (item.hri & 2) g.fillText(item.code.text, mid, top + item.height + 4);
  }
}

// --- labels, where everything has its own position -----------------------------

function barcodeText(g, text, x, y) {
  g.font = `18px ${FACE}`;
  g.textAlign = 'center';
  g.textBaseline = 'top';
  g.fillText(text, x, y);
}

function drawOnLabel(g, item, fonts) {
  g.save();
  g.fillStyle = INK;
  g.strokeStyle = INK;
  g.translate(item.x, item.y);
  if (item.turn) g.rotate((item.turn * Math.PI) / 2);
  if (item.type === 'bitmap') g.drawImage(bitmap(item), 0, 0);
  else if (item.type === 'text') {
    const [w, h, gap] = item.cell ?? fonts[item.font];
    const chars = [...item.text];
    const step = (w + gap) * item.sx;
    if (item.invert) g.fillRect(0, 0, step * chars.length, h * item.sy);
    g.fillStyle = item.invert ? PAPER : INK;
    g.font = `${h * 0.9}px ${FACE}`;
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    const squeeze = w / g.measureText('0').width;
    chars.forEach((ch, i) => {
      g.save();
      g.translate(step * i + (w * item.sx) / 2, 0);
      g.scale(item.sx * squeeze, item.sy);
      g.fillText(ch, 0, h * 0.8);
      g.restore();
    });
  } else if (item.type === 'bars') {
    const code = encodeBarcode(item.sym, item.data);
    if (code) {
      [...code.bars].forEach((b, i) => { if (b === '1') g.fillRect(i * item.module, 0, item.module, item.height); });
      if (item.text) barcodeText(g, code.text, (code.bars.length * item.module) / 2, item.height + 4);
    } else drawPlaceholder(g, 0, 0, 240, Math.max(30, item.height), `${item.sym}: ${supported(item.sym) ? 'invalid data' : 'not drawn yet'}`);
  } else if (item.type === 'code' && item.kind === 'PDF417') {
    const rows = encodePdf417(item.data, item);
    if (rows) drawRows(g, rows, 0, 0, item.module ?? 2, item.rowHeight ?? 6);
    else drawPlaceholder(g, 0, 0, 240, 60, 'PDF417: too much data');
  } else if (item.type === 'code') {
    const matrix = encodeQr(item.data, item.ec);
    if (matrix) matrix.forEach((row, r) => row.forEach((on, c) => { if (on) g.fillRect(c * item.size, r * item.size, item.size, item.size); }));
    else drawPlaceholder(g, 0, 0, 240, 60, 'QR: too much data');
  } else if (item.type === 'rect') {
    if (item.mode === 'W') g.fillStyle = PAPER;
    if (item.mode === 'E') {
      g.globalCompositeOperation = 'difference';
      g.fillStyle = '#fff';
    }
    g.fillRect(0, 0, item.w, item.h);
  } else if (item.type === 'box') {
    const [w, h, t] = [item.x2 - item.x, item.y2 - item.y, item.t];
    g.lineWidth = t;
    if (t > 0) g.strokeRect(t / 2, t / 2, w - t, h - t);
  } else if (item.type === 'ellipse') {
    const t = Math.max(1, item.t);
    g.lineWidth = t;
    g.beginPath();
    g.ellipse(item.w / 2, item.h / 2, Math.max(0, (item.w - t) / 2), Math.max(0, (item.h - t) / 2), 0, 0, Math.PI * 2);
    g.stroke();
  } else if (item.type === 'diagonal') {
    const [w, h, t] = [item.x2 - item.x, item.y2 - item.y, item.t];
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(0, t);
    g.lineTo(w, h + t);
    g.lineTo(w, h);
    g.fill();
  }
  g.restore();
}

// turns: how many quarter turns clockwise to show it at.
function renderLabel(receipt, turns) {
  const across = receipt.width + GAP * 2;
  const down = receipt.label + GAP * 2;
  const [width, height] = turns % 2 ? [down, across] : [across, down];
  const scale = Math.min(2, 8000 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const g = canvas.getContext('2d');
  g.scale(scale, scale);
  g.imageSmoothingEnabled = false;
  g.save();
  g.translate(width / 2, height / 2);
  g.rotate((turns * Math.PI) / 2);
  g.translate(-across / 2, -down / 2);
  g.fillStyle = BACKING;
  g.fillRect(0, 0, across, down);
  g.fillStyle = PAPER;
  g.beginPath();
  g.roundRect(GAP, GAP, receipt.width, receipt.label, 10);
  g.fill();
  g.clip();
  g.translate(GAP + receipt.left, GAP + receipt.top);
  for (const item of receipt.items) drawOnLabel(g, item, LABEL_FONTS[receipt.dpi]);
  g.restore();
  return { canvas, width, height, labels: 1, stops: Array.from({ length: Math.ceil(height / 16) }, (_, i) => Math.min(height, (i + 1) * 16)) };
}

// Returns the canvas and the y positions (in dots) where each printed row ends.
export function renderReceipt(receipt, turns = 0) {
  if (receipt.drawing) return renderLabel(receipt, turns);
  const items = prepare(receipt);
  const { label } = receipt;
  const pitch = label + GAP;
  const pad = label ? GAP : 28;
  const margin = label ? GAP : MARGIN;
  // Where each item lands. Ink too long for a label carries on over the gap, as on a real roll.
  let end = pad;
  let inkEnd = pad + 1;
  const tops = items.map((item) => {
    const top = end;
    if (item.type === 'page') {
      end = pad + (Math.floor((top - pad) / pitch) + 1) * pitch;
      return top;
    }
    end += itemHeight(item);
    if (item.type !== 'feed') inkEnd = item.type === 'line' ? top + item.ink : end;
    return top;
  });
  const labels = label ? Math.floor((inkEnd - pad - 1) / pitch) + 1 : 0;
  const height = label ? pad + labels * pitch : end + pad;
  const width = receipt.width + margin * 2;
  const scale = Math.min(2, 30000 / height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const g = canvas.getContext('2d');
  g.scale(scale, scale);
  g.imageSmoothingEnabled = false;
  g.fillStyle = label ? BACKING : PAPER;
  g.fillRect(0, 0, width, height);
  g.fillStyle = PAPER;
  for (let n = 0; n < labels; n++) {
    g.beginPath();
    g.roundRect(margin, pad + n * pitch, receipt.width, label, 10);
    g.fill();
  }
  g.save();
  g.beginPath();
  g.rect(margin, 0, receipt.width, height);
  g.clip();
  const stops = [];
  for (const [n, item] of items.entries()) {
    if (item.type === 'page') continue;
    let y = tops[n];
    if (item.type !== 'feed') drawItem(g, item, y, margin);
    const h = itemHeight(item);
    for (let d = Math.min(h, 30); d < h; d += 30) stops.push(y + d);
    y += h;
    stops.push(y);
  }
  g.restore();
  stops.push(height);
  return { canvas, width, height, labels, stops: stops.filter((s) => s <= height) };
}

export { receiptText } from './core/summary.js';
