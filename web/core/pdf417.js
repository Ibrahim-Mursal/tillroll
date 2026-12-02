// PDF417 encoder: byte compaction, Reed-Solomon error correction over GF(929), and the
// row layout with start, indicator and stop columns. Returns one string of modules per row.
import { CLUSTERS } from './pdf417-table.js';

const START = '11111111010101000';
const STOP = '111111101000101001';
const MAX_CODEWORDS = 928;

// Bytes in groups of six become five base-900 codewords; any left over take one each.
function compact(bytes) {
  const out = [bytes.length % 6 === 0 ? 924 : 901];
  let i = 0;
  for (; i + 6 <= bytes.length; i += 6) {
    let n = 0n;
    for (let k = 0; k < 6; k++) n = n * 256n + BigInt(bytes[i + k]);
    const group = [];
    for (let k = 0; k < 5; k++) { group.unshift(Number(n % 900n)); n /= 900n; }
    out.push(...group);
  }
  for (; i < bytes.length; i++) out.push(bytes[i]);
  return out;
}

// The generator polynomial (x - 3)(x - 3²)…(x - 3^k), lowest power first, without the leading 1.
function generator(k) {
  let poly = [1];
  let root = 1;
  for (let j = 1; j <= k; j++) {
    root = (root * 3) % 929;
    const next = new Array(poly.length + 1).fill(0);
    poly.forEach((c, i) => {
      next[i + 1] = (next[i + 1] + c) % 929;
      next[i] = (next[i] + 929 - ((c * root) % 929)) % 929;
    });
    poly = next;
  }
  return poly.slice(0, k);
}

function errorCorrection(data, level) {
  const k = 2 ** (level + 1);
  const a = generator(k);
  const c = new Array(k).fill(0);
  for (const d of data) {
    const t = (d + c[k - 1]) % 929;
    for (let j = k - 1; j > 0; j--) c[j] = (c[j - 1] + 929 - ((t * a[j]) % 929)) % 929;
    c[0] = (929 - ((t * a[0]) % 929)) % 929;
  }
  return c.map((v) => (v ? 929 - v : 0)).reverse();
}

// The level ISO 15438 recommends for this many data codewords.
const autoLevel = (n) => (n <= 40 ? 2 : n <= 160 ? 3 : n <= 320 ? 4 : 5);

// columns and rows: 0 picks them. level: 0-8, or null to pick one.
export function encodePdf417(text, { columns = 0, rows = 0, level = null } = {}) {
  const bytes = typeof text === 'string' ? Array.from(text, (c) => c.charCodeAt(0) & 255) : [...text];
  const data = compact(bytes);
  const ecLevel = level ?? autoLevel(data.length + 1);
  const ecCount = 2 ** (ecLevel + 1);
  const needed = data.length + 1 + ecCount;
  if (needed > MAX_CODEWORDS + 1) return null;
  let c = columns || Math.max(1, Math.min(30, Math.ceil(Math.sqrt(needed / 3))));
  let r = rows || Math.ceil(needed / c);
  if (!columns && r > 90) { r = 90; c = Math.ceil(needed / r); }
  r = Math.max(3, r);
  if (c > 30 || r > 90 || c * r < needed) return null;
  const length = c * r - ecCount;
  const body = [length, ...data];
  while (body.length < length) body.push(900);
  const words = [...body, ...errorCorrection(body, ecLevel)];

  const out = [];
  for (let row = 0; row < r; row++) {
    const k = row % 3;
    const base = 30 * Math.floor(row / 3);
    const facts = [base + Math.floor((r - 1) / 3), base + ecLevel * 3 + ((r - 1) % 3), base + c - 1];
    const left = facts[k];
    const right = facts[(k + 2) % 3];
    const pattern = (w) => CLUSTERS[k][w].toString(2).padStart(17, '0');
    let line = START + pattern(left);
    for (let col = 0; col < c; col++) line += pattern(words[row * c + col]);
    out.push(line + pattern(right) + STOP);
  }
  return out;
}
