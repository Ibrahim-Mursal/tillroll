// PWG Raster: the page images Windows' built-in IPP driver sends. Each page is
// decoded to gray, dithered to black and white like a thermal printer driver
// would, and turned into the bytes the chosen printer would get from its own driver.

const HEADER = 1796;
const MAX_PIXELS = 64 * 1024 * 1024;

// Returns [{ width, height, dpi, gray }] where gray is one byte per pixel, 255 = white.
export function decodePwg(buf) {
  if (buf.length < 4 || buf.toString('latin1', 0, 4) !== 'RaS2') throw new Error('Not a PWG Raster document');
  const pages = [];
  let p = 4;
  while (p + HEADER <= buf.length) {
    const h = buf.subarray(p, p + HEADER);
    const u = (o) => h.readUInt32BE(o);
    const dpi = u(276);
    const width = u(372), height = u(376), bitsPerPixel = u(388), bytesPerLine = u(392), colorSpace = u(400);
    p += HEADER;
    if (!width || !height || width * height > MAX_PIXELS || bytesPerLine < Math.ceil((width * bitsPerPixel) / 8)) throw new Error('Unreadable page header');
    if (![1, 8, 24].includes(bitsPerPixel)) throw new Error(`${bitsPerPixel}-bit pages are not supported`);
    const black = colorSpace === 3; // 1 = black. Gray and RGB use 255 = white.
    const unit = Math.max(1, bitsPerPixel / 8);
    const gray = new Uint8Array(width * height);
    const line = new Uint8Array(bytesPerLine);
    let y = 0;
    while (y < height) {
      if (p >= buf.length) throw new Error('The page ends early');
      let repeat = buf[p++] + 1;
      let x = 0;
      while (x < bytesPerLine) {
        const n = buf[p++];
        if (n === undefined) throw new Error('The page ends early');
        if (n === 128) { line.fill(black ? 0 : 255, x); x = bytesPerLine; }
        else if (n < 128) {
          const pixel = buf.subarray(p, p + unit);
          p += unit;
          for (let i = 0; i <= n && x < bytesPerLine; i++, x += unit) line.set(pixel.subarray(0, bytesPerLine - x), x);
        } else {
          const count = (257 - n) * unit;
          line.set(buf.subarray(p, p + Math.min(count, bytesPerLine - x)), x);
          p += count;
          x += count;
        }
      }
      // 8-bit gray, what Windows sends, is already one byte per pixel with 255 = white.
      if (bitsPerPixel === 8 && !black) {
        for (; repeat > 0 && y < height; repeat--, y++) gray.set(line.subarray(0, width), y * width);
        continue;
      }
      const row = new Uint8Array(width);
      for (let i = 0; i < width; i++) {
        if (bitsPerPixel === 1) row[i] = (line[i >> 3] >> (7 - (i & 7))) & 1 ? (black ? 0 : 255) : black ? 255 : 0;
        else if (bitsPerPixel === 8) row[i] = black ? 255 - line[i] : line[i];
        else row[i] = (line[i * 3] * 299 + line[i * 3 + 1] * 587 + line[i * 3 + 2] * 114) / 1000;
      }
      for (; repeat > 0 && y < height; repeat--, y++) gray.set(row, y * width);
    }
    pages.push({ width, height, dpi, gray });
  }
  if (!pages.length) throw new Error('The document has no pages');
  return pages;
}

// Fits a page to the paper: scaled to the printer's resolution, then cut or padded to its width.
function fit(page, dots, dpi) {
  const k = page.dpi && page.dpi !== dpi ? dpi / page.dpi : 1;
  if (k === 1 && page.width === dots) return page;
  const height = Math.max(1, Math.round(page.height * k));
  const out = new Uint8Array(dots * height).fill(255);
  const w = Math.min(dots, Math.round(page.width * k));
  if (k === 1) {
    for (let y = 0; y < height; y++) out.set(page.gray.subarray(y * page.width, y * page.width + w), y * dots);
    return { width: dots, height, gray: out };
  }
  for (let y = 0; y < height; y++) {
    const sy = Math.min(page.height - 1, Math.floor(y / k));
    for (let x = 0; x < w; x++) out[y * dots + x] = page.gray[sy * page.width + Math.min(page.width - 1, Math.floor(x / k))];
  }
  return { width: dots, height, gray: out };
}

// Floyd-Steinberg, as thermal printer drivers do. Returns rows of packed bits, 1 = black.
// The error is kept in sixteenths, so it stays in integers. Most of a page is pure white
// or black with no error to pass on, and those pixels skip the spreading entirely.
function dither({ width, height, gray }) {
  const err = new Int32Array(width * height);
  const wb = Math.ceil(width / 8);
  const bits = new Uint8Array(wb * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const last = y + 1 < height;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const old = gray[i] * 16 + err[i];
      const ink = old < 2048;
      if (ink) bits[y * wb + (x >> 3)] |= 0x80 >> (x & 7);
      const e = ink ? old : old - 4080;
      if (e === 0) continue;
      if (x + 1 < width) err[i + 1] += (e * 7) >> 4;
      if (last) {
        if (x > 0) err[i + width - 1] += (e * 3) >> 4;
        err[i + width] += (e * 5) >> 4;
        if (x + 1 < width) err[i + width + 1] += e >> 4;
      }
    }
  }
  return { wb, height, bits };
}

// Rows down to the last one with ink. Searched from the bottom, where the blank paper is.
const inkedRows = ({ wb, height, bits }) => {
  for (let i = wb * height - 1; i >= 0; i--) if (bits[i]) return Math.floor(i / wb) + 1;
  return 0;
};

// One receipt: the pages printed one after another, blank paper at the end left off.
export function toEscpos(pages, { dots, dpi, cutter = true }) {
  const images = pages.map((p) => dither(fit(p, dots, dpi)));
  const wb = Math.ceil(dots / 8);
  const all = images.length === 1 ? images[0].bits : Buffer.concat(images.map((img) => img.bits));
  const rows = images.reduce((n, img, i) => n + (i === images.length - 1 ? inkedRows(img) : img.height), 0);
  // Bands of 128 rows, as printer drivers send them.
  const bands = Math.ceil(rows / 128);
  const end = cutter ? [0x1b, 0x64, 3, 0x1d, 0x56, 0x42, 0] : [0x1b, 0x64, 4];
  const out = Buffer.alloc(2 + bands * 8 + rows * wb + end.length);
  out[0] = 0x1b; out[1] = 0x40;
  let p = 2;
  for (let y = 0; y < rows; y += 128) {
    const n = Math.min(128, rows - y);
    out.set([0x1d, 0x76, 0x30, 0, wb & 255, wb >> 8, n & 255, n >> 8], p);
    out.set(all.subarray(y * wb, (y + n) * wb), p + 8);
    p += 8 + n * wb;
  }
  out.set(end, p);
  return out;
}

// One label per page, the size of the loaded labels.
export function toPplb(pages, { dots, dpi, labelDots }) {
  const out = [];
  for (const page of pages) {
    const img = dither(fit(page, dots, dpi));
    if (!inkedRows(img)) continue;
    const h = Math.min(img.height, labelDots);
    const data = Buffer.from(img.bits.subarray(0, img.wb * h)).map((b) => 255 - b); // In PPLB a set bit is white.
    out.push(Buffer.from(`N\r\nq${dots}\r\nQ${labelDots},24\r\nGW0,0,${img.wb},${h},`, 'latin1'), data, Buffer.from('\r\nP1\r\n', 'latin1'));
  }
  return Buffer.concat(out);
}
