// Draws a decoded receipt on a canvas, in printer dots.
import { encodeQr } from './core/qr.js';
import { encodeBarcode, supported } from './core/barcodes.js';

const INK = '#1d1b24';
const PAPER = '#fdfdfb';
const CELL = { A: { w: 12, h: 24, size: 21 }, B: { w: 9, h: 17, size: 15.5 } };
const FACE = 'Consolas, Menlo, "DejaVu Sans Mono", "Courier New", monospace';
export const MARGIN = 32;

function itemHeight(item) {
  if (item.type === 'feed') return item.dots;
  if (item.type === 'line') return item.height;
  if (item.type === 'image') return item.h * item.sy;
  if (item.type === 'qr') return item.matrix ? item.matrix.length * item.size : 30;
  const hri = item.hri ? (item.hri === 3 ? 2 : 1) * 26 : 0;
  return item.height + (item.code ? hri : 0);
}

function itemWidth(item) {
  if (item.type === 'line') return item.width;
  if (item.type === 'image') return item.w * item.sx;
  if (item.type === 'qr') return item.matrix ? item.matrix.length * item.size : 300;
  return item.code ? item.code.bars.length * item.module : 300;
}

function prepare(receipt) {
  return receipt.items.map((item) => {
    if (item.type === 'qr') return { ...item, matrix: encodeQr(item.data, item.ec) };
    if (item.type === 'barcode') return { ...item, code: encodeBarcode(item.sym, item.data) };
    return item;
  });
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
    g.fillText(ch, 0, cell.h * 0.78);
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

function drawItem(g, item, y) {
  const h = itemHeight(item);
  const free = item.area - itemWidth(item);
  const x = MARGIN + item.left + (item.align === 1 ? Math.floor(free / 2) : item.align === 2 ? free : 0);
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

// Returns the canvas and the y positions (in dots) where each printed row ends.
export function renderReceipt(receipt) {
  const items = prepare(receipt);
  const pad = 28;
  const height = items.reduce((t, i) => t + itemHeight(i), pad * 2);
  const width = receipt.width + MARGIN * 2;
  const scale = Math.min(2, 30000 / height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const g = canvas.getContext('2d');
  g.scale(scale, scale);
  g.imageSmoothingEnabled = false;
  g.fillStyle = PAPER;
  g.fillRect(0, 0, width, height);
  g.save();
  g.beginPath();
  g.rect(MARGIN, 0, receipt.width, height);
  g.clip();
  let y = pad;
  const stops = [];
  for (const item of items) {
    if (item.type !== 'feed') drawItem(g, item, y);
    const h = itemHeight(item);
    for (let d = Math.min(h, 30); d < h; d += 30) stops.push(y + d);
    y += h;
    stops.push(y);
  }
  g.restore();
  stops.push(height);
  return { canvas, width, height, stops };
}

export function receiptText(receipt) {
  return receipt.items.map((i) => {
    if (i.type === 'line') {
      let out = '';
      for (const r of i.runs) {
        if (r.text === undefined) continue;
        const col = Math.round(r.x / CELL[r.font].w);
        out = (r.sx === 1 ? out.padEnd(col) : out) + r.text;
      }
      return out;
    }
    if (i.type === 'qr') return `[QR ${i.data}]`;
    if (i.type === 'barcode') return `[${i.sym} ${i.data}]`;
    if (i.type === 'image') return '[image]';
    return '';
  }).join('\n').trim();
}
