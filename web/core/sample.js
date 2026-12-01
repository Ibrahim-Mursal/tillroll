// A demo receipt as raw ESC/POS bytes.
const ascii = (s) => Array.from(s, (c) => c.charCodeAt(0));

// A coffee cup, drawn with math so the repo needs no image file.
function cup() {
  const w = 128, h = 112;
  const bits = new Array((w / 8) * h).fill(0);
  const dot = (x, y) => { bits[y * (w / 8) + (x >> 3)] |= 0x80 >> (x & 7); };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const half = 38 - Math.max(0, y - 72) ** 2 / 28;
    const body = y >= 40 && y < 98 && Math.abs(x - 54) <= half;
    const ring = Math.hypot(x - 92, y - 60);
    const handle = x > 88 && ring < 21 && ring > 12;
    const saucer = y >= 102 && y < 109 && Math.abs(x - 54) < 52 - (y - 102) * 2;
    const steam = y >= 4 && y < 34 && [34, 54, 74].some((cx) => Math.abs(x - cx - 4 * Math.sin(y / 5)) < 2.5);
    if (body || handle || saucer || steam) dot(x, y);
  }
  return [0x1d, 0x76, 0x30, 0, w / 8, 0, h, 0, ...bits];
}

// Fits a small label: name, price and a barcode.
export function sampleLabel() {
  return Uint8Array.from([
    0x1b, 0x40, 0x1b, 0x61, 1, 0x1d, 0x21, 0x11, ...ascii('OAT COOKIE\n'), 0x1d, 0x21, 0,
    ...ascii('80 g   3.50\n'), 0x1b, 0x4a, 12,
    0x1d, 0x68, 60, 0x1d, 0x77, 2, 0x1d, 0x48, 2, 0x1d, 0x6b, 67, 12, ...ascii('400638133393'), 0x0c,
  ]);
}

export function sampleReceipt({ columns = 48, time = new Date() } = {}) {
  const out = [];
  const raw = (...b) => out.push(...b);
  const text = (s) => out.push(...ascii(s));
  const row = (l, r) => text(l + ' '.repeat(Math.max(1, columns - l.length - r.length)) + r + '\n');
  const rule = () => text('-'.repeat(columns) + '\n');
  const pad = (n) => String(n).padStart(2, '0');

  raw(0x1b, 0x40, 0x1b, 0x61, 1, ...cup());
  raw(0x1d, 0x21, 0x11); text('CORNER CAFE\n'); raw(0x1d, 0x21, 0);
  text('12 Harbour Street\n\n');
  raw(0x1b, 0x61, 0);
  row('Order 0042', `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`);
  rule();
  row('2 x Flat white', '9.00');
  raw(0x1b, 0x4d, 1); text('     oat milk\n'); raw(0x1b, 0x4d, 0);
  row('1 x Cr\x8ame br\x96l\x82e', '6.50');
  row('1 x Almond croissant', '4.25');
  rule();
  row('Subtotal', '19.75');
  row('Tax 10%', '1.98');
  raw(0x1b, 0x45, 1, 0x1d, 0x21, 0x01); row('TOTAL', '21.73'); raw(0x1d, 0x21, 0, 0x1b, 0x45, 0);
  text('\n');
  raw(0x1b, 0x61, 1, 0x1d, 0x42, 1); text('  PAID BY CARD  '); raw(0x1d, 0x42, 0); text('\n\n');
  const url = 'https://github.com/Ibrahim-Mursal/tillroll';
  raw(0x1d, 0x28, 0x6b, 3, 0, 49, 67, 5, 0x1d, 0x28, 0x6b, 3, 0, 49, 69, 49);
  raw(0x1d, 0x28, 0x6b, url.length + 3, 0, 49, 80, 48, ...ascii(url), 0x1d, 0x28, 0x6b, 3, 0, 49, 81, 48);
  text('\n');
  raw(0x1d, 0x68, 60, 0x1d, 0x77, 2, 0x1d, 0x48, 2, 0x1d, 0x6b, 73, 11); text('{BORDER0042');
  text('\nThank you, come again\n');
  raw(0x1b, 0x64, 3, 0x1b, 0x70, 0, 25, 250, 0x1d, 0x56, 0);
  return Uint8Array.from(out);
}
