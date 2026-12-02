// Streaming decoder for Star printers: StarPRNT and Star Line Mode commands, and Star
// Graphic (raster) mode, which printers such as the TSP100 series accept alone.
// Text, lines, cuts and images become the same receipt items as ESC/POS, so only the
// command table differs from the ESC/POS decoder.
import { Decoder, base64 } from './decoder.js';
import { CODE_PAGES } from './codepages.js';

const hex = (n) => n.toString(16).toUpperCase().padStart(2, '0');
const latin1 = (bytes) => Array.from(bytes, (b) => String.fromCharCode(b)).join('');
const u16 = (lo, hi) => lo + hi * 256;
// Star accepts many parameters either as a number or as its ASCII digit.
const num = (n) => (n >= 0x30 && n <= 0x39 ? n - 0x30 : n);

// ESC GS t n: Star's code page numbers, matched to the tables tillroll has.
const STAR_PAGES = {
  0: 'cp437', 1: 'cp437', 2: 'katakana', 3: 'cp437', 4: 'cp858', 5: 'cp852', 6: 'cp860', 7: 'cp861', 8: 'cp863',
  9: 'cp865', 10: 'cp866', 11: 'cp855', 12: 'cp857', 13: 'cp862', 14: 'cp864', 15: 'cp737', 17: 'cp869', 32: 'cp1252',
  33: 'cp1250', 34: 'cp1251',
};
const pageIndex = (name) => Number(Object.entries(CODE_PAGES).find(([, v]) => v[0] === name)?.[0] ?? -1);
const SYMBOLOGY = ['UPC-E', 'UPC-A', 'EAN8', 'EAN13', 'CODE39', 'ITF', 'CODE128', 'CODE93', 'CODABAR'];
const QR_EC = ['L', 'M', 'Q', 'H'];

export class StarDecoder extends Decoder {
  reset() {
    super.reset();
    this.spacing = 32; // 4 mm, Star's default line spacing
    this.raster = null;
    this.eot = 'full';
  }

  get dotsPerMm() { return (this.paper?.dpi ?? 203) / 25.4; }

  // In raster mode almost every byte is a command, so text handling is skipped.
  step(start) {
    if (!this.raster) return super.step(start);
    const at = this.base + start;
    const [name, detail, unknown, after] = this.rasterCommand();
    if (name !== 'Raster line') this.flushRaster();
    this.log(this.buf.subarray(start, this.pos), at, name, detail, unknown);
    after?.();
  }

  control(b) {
    switch (b) {
      case 0x0a: return ['Line feed', '', false, () => this.newline()];
      case 0x0d: return ['Carriage return', 'ignored'];
      case 0x09: return ['Tab', '', false, () => this.tab()];
      case 0x0c: return ['Form feed', '', false, () => { if (this.line.length) this.newline(); this.nextLabel(); }];
      case 0x07: return ['Open drawer', 'drawer 1', false, () => this.onEvent({ type: 'drawer', pin: 2 })];
      case 0x1a: return ['Open drawer', 'drawer 2', false, () => this.onEvent({ type: 'drawer', pin: 5 })];
      case 0x0e: return ['Double width', 'on', false, () => { this.sx = 2; }];
      case 0x14: return ['Double width', 'off', false, () => { this.sx = 1; }];
      case 0x0f: case 0x12: return ['Character pitch', 'ignored'];
      case 0x18: return ['Cancel', '', false, () => { this.line = []; this.x = 0; }];
      case 0x00: return ['NUL', 'ignored'];
      case 0x1b: return this.esc();
      default: return ['Unknown byte', `0x${hex(b)}`, true];
    }
  }

  esc() {
    const c = String.fromCharCode(this.byte());
    const set = (name, key, value, detail = String(value)) => [name, detail, false, () => { this[key] = value; }];
    switch (c) {
      case '@': return ['Initialize', '', false, () => this.reset()];
      case 'E': return set('Bold', 'bold', true, 'on');
      case 'F': return set('Bold', 'bold', false, 'off');
      case '-': { const n = num(this.byte()) & 1; return set('Underline', 'underline', n, n ? 'on' : 'off'); }
      case '_': this.byte(); return ['Upperline', 'ignored'];
      case '4': return set('Inverse', 'invert', true, 'on');
      case '5': return set('Inverse', 'invert', false, 'off');
      case 'W': { const n = Math.min(num(this.byte()), 5) + 1; return set('Text width', 'sx', n, `×${n}`); }
      case 'h': { const n = Math.min(num(this.byte()), 5) + 1; return set('Text height', 'sy', n, `×${n}`); }
      case 'i': {
        const h = Math.min(num(this.byte()), 5) + 1;
        const w = Math.min(num(this.byte()), 5) + 1;
        return ['Text size', `${w}×${h}`, false, () => { this.sx = w; this.sy = h; }];
      }
      case 'a': { const n = this.byte(); return ['Feed lines', String(n), false, () => this.feed(n * this.spacing)]; }
      case 'J': { const n = this.byte(); return ['Feed', `${n / 4} mm`, false, () => this.feed(Math.round((n / 4) * this.dotsPerMm))]; }
      case 'I': { const n = this.byte(); return ['Feed', `${n / 8} mm`, false, () => this.feed(Math.round((n / 8) * this.dotsPerMm))]; }
      case 'd': {
        const n = num(this.byte());
        const kind = n % 2 ? 'partial' : 'full';
        return ['Cut', n >= 2 ? `${kind}, after feeding to the cutter` : kind, false, () => { if (n >= 2) this.feed(3 * this.spacing); this.cut(kind); }];
      }
      case '0': return set('Line spacing', 'spacing', 24, '3 mm');
      case 'z': { const n = num(this.byte()); return set('Line spacing', 'spacing', n ? 32 : 24, n ? '4 mm' : '3 mm'); }
      case '3': { const n = this.byte(); return set('Line spacing', 'spacing', Math.max(1, Math.round((n / 4) * this.dotsPerMm)), `${n / 4} mm`); }
      case '2': return set('Line spacing', 'spacing', 32, 'default');
      case ' ': return set('Character spacing', 'charSpace', this.byte());
      case 'M': return set('Font', 'font', 'A');
      case 'P': case ':': return set('Font', 'font', 'B');
      case 'R': return set('International characters', 'intl', this.byte());
      case '\x1d': return this.escGs();
      case '\x1e': return this.escRs();
      case '\x07': this.take(2); return ['Drawer pulse', 'ignored'];
      case 'b': return this.barcode();
      case 'K': case 'L': {
        const n = u16(this.byte(), this.byte());
        const data = this.take(n);
        return ['Column image', `${n}×8`, false, () => { if (n) this.block({ type: 'image', w: n, h: 8, bits: columnsToRows(data, n, 8), sx: 1, sy: 1 }); }];
      }
      case '*': {
        if (this.byte() !== 0x72) return ['Unknown ESC *', '', true];
        const m = String.fromCharCode(this.byte());
        if (m === 'A') return ['Raster mode', 'on', false, () => { if (this.line.length) this.newline(); this.raster = { rows: [], width: 0 }; }];
        return this.rasterSetting(m);
      }
      case '\x06': this.byte(); return ['Status request', 'ignored'];
      case 'G': case 'H': return ['Double strike', 'ignored'];
      case '\x0c': this.byte(); return ['Form feed', '', false, () => this.cut(this.eot)];
      default: return ['Unknown ESC', `0x${hex(c.charCodeAt(0))}`, true];
    }
  }

  escGs() {
    const c = String.fromCharCode(this.byte());
    if (c === 'a') {
      const n = num(this.byte()) % 3;
      return ['Align', ['left', 'center', 'right'][n], false, () => { this.align = n; }];
    }
    if (c === 't') {
      const n = this.byte();
      const name = STAR_PAGES[n];
      const index = name ? pageIndex(name) : -1;
      return ['Code page', index >= 0 ? `${n} (${name})` : `${n} is not supported, using cp437`, index < 0, () => { this.codePage = Math.max(0, index); }];
    }
    if (c === 'y') return this.qr();
    if (c === 'x') return this.pdf();
    if (c === 'S') {
      const m = this.byte();
      const wb = u16(this.byte(), this.byte());
      const h = u16(this.byte(), this.byte());
      this.byte();
      const data = this.take(wb * h);
      if (!data) return ['Raster image', `${wb * 8}×${h} is too large`, true];
      return ['Raster image', `${wb * 8}×${h}`, m !== 1, () => { if (wb && h) this.block({ type: 'image', w: wb * 8, h, bits: base64(data), sx: 1, sy: 1 }); }];
    }
    return ['Unknown ESC GS', `0x${hex(c.charCodeAt(0))}`, true];
  }

  escRs() {
    const c = String.fromCharCode(this.byte());
    if (c === 'F') { const f = num(this.byte()) & 1 ? 'B' : 'A'; return ['Font', f, false, () => { this.font = f; }]; }
    return ['Unknown ESC RS', `0x${hex(c.charCodeAt(0))}`, true];
  }

  // ESC b n1 n2 n3 n4 data RS
  barcode() {
    const type = num(this.byte());
    const option = num(this.byte());
    const mode = num(this.byte());
    const height = this.byte();
    const out = [];
    for (;;) {
      const b = this.byte();
      if (b === 0x1e || out.length >= 255) break;
      out.push(b);
    }
    let data = latin1(out);
    const sym = SYMBOLOGY[type] ?? `type ${type}`;
    // Star picks the CODE128 code sets itself; tillroll's encoder needs them named.
    if (sym === 'CODE128' && !/^\{[ABC]/.test(data)) data = '{B' + data.replaceAll('{', '{{');
    const hri = option === 2 || option === 4 ? 2 : 0;
    const module = mode >= 1 && mode <= 3 ? mode + 1 : 2;
    return ['Barcode', `${sym} ${latin1(out)}`, !SYMBOLOGY[type], () => {
      this.block({ type: 'barcode', sym, data, height: Math.max(1, height), module, hri });
      if (option >= 3) this.newline();
    }];
  }

  qr() {
    const c = String.fromCharCode(this.byte());
    if (c === 'S') {
      const fn = num(this.byte());
      const n = num(this.byte());
      if (fn === 0) return ['QR model', String(n)];
      if (fn === 1) return ['QR error correction', QR_EC[n] ?? 'L', false, () => { this.qrEc = QR_EC[n] ?? 'L'; }];
      if (fn === 2) return ['QR size', String(n), false, () => { this.qrSize = Math.max(1, Math.min(n, 8)); }];
      return ['QR setup', `function ${fn}`];
    }
    if (c === 'D') {
      const kind = num(this.byte());
      if (kind === 1) this.byte();
      const data = latin1(this.take(u16(this.byte(), this.byte())));
      return ['QR data', data.slice(0, 80), false, () => { this.qrData = data; }];
    }
    if (c === 'P') return ['Print QR', '', !this.qrData, () => { if (this.qrData) this.block({ type: 'qr', data: this.qrData, size: this.qrSize, ec: this.qrEc }); }];
    return ['Unknown QR command', c, true];
  }

  pdf() {
    const c = String.fromCharCode(this.byte());
    const pdf = this.pdf;
    if (c === 'S') {
      const fn = num(this.byte());
      if (fn === 0) {
        const [n, p1, p2] = this.take(3);
        return ['PDF417 size', 'ignored, drawn at the automatic size', false, () => { if (num(n) === 1) { pdf.rows = p1 >= 3 ? p1 : 0; pdf.columns = Math.min(p2, 30); } }];
      }
      const n = num(this.byte());
      if (fn === 1) return ['PDF417 error correction', `level ${n}`, false, () => { pdf.level = Math.min(n, 8); }];
      if (fn === 2) return ['PDF417 module width', String(n), false, () => { pdf.module = Math.max(1, Math.min(n, 10)); }];
      if (fn === 3) return ['PDF417 row height', String(n), false, () => { pdf.rowHeight = Math.max(1, Math.min(n, 10)); }];
      return ['PDF417 setup', `function ${fn}`];
    }
    if (c === 'D') {
      const data = latin1(this.take(u16(this.byte(), this.byte())));
      return ['PDF417 data', data.slice(0, 80), false, () => { pdf.data = data; }];
    }
    if (c === 'P') {
      return ['Print PDF417', '', !pdf.data, () => {
        if (pdf.data) this.block({ type: 'pdf417', data: pdf.data, columns: pdf.columns, rows: pdf.rows, level: pdf.level, module: pdf.module, rowHeight: pdf.module * pdf.rowHeight });
      }];
    }
    return ['Unknown PDF417 command', c, true];
  }

  // ESC * r <letter> settings, most of which end with a NUL.
  rasterSetting(m) {
    const value = () => {
      const out = [];
      for (;;) {
        const b = this.byte();
        if (b === 0 || out.length > 16) break;
        out.push(b);
      }
      return latin1(out);
    };
    switch (m) {
      case 'B': return ['Raster mode', 'off', false, () => { this.flushRaster(); this.raster = null; }];
      case 'R': case 'C': return ['Raster reset', ''];
      case 'Y': { const n = Number(value()) || 0; return ['Raster feed', `${n} dots`, false, () => this.feed(n)]; }
      case 'E': {
        // What happens at the end of each page: 1 and 9 leave the paper uncut.
        const n = Number(value());
        const eot = n === 1 || n === 9 ? null : n % 2 ? 'partial' : 'full';
        return ['End of page', eot ? `${eot} cut` : 'no cut', false, () => { this.eot = eot; }];
      }
      case 'P': case 'T': case 'F': case 'Q': return ['Raster setting', `${m} ${value()}`];
      case 'm': { const side = String.fromCharCode(this.byte()); return ['Raster margin', `${side} ${value()}, ignored`]; }
      default: return ['Unknown raster setting', m, true];
    }
  }

  rasterCommand() {
    const b = this.byte();
    if (b === 0x62) {
      const n = u16(this.byte(), this.byte());
      const row = this.take(n);
      if (!row) return ['Raster line', 'too long', true];
      return ['Raster line', `${n * 8} dots`, false, () => this.rasterRow(row)];
    }
    if (b === 0x1b) {
      const c = this.byte();
      if (c === 0x2a) {
        if (this.byte() !== 0x72) return ['Unknown ESC *', '', true];
        return this.rasterSetting(String.fromCharCode(this.byte()));
      }
      if (c === 0x0c) { this.byte(); return ['Form feed', '', false, () => this.cut(this.eot)]; }
      if (c === 0x07 || c === 0x1d) return ['Raster command', 'ignored'];
      return ['Unknown raster command', `ESC 0x${hex(c)}`, true];
    }
    if (b === 0x07) return ['Open drawer', 'drawer 1', false, () => this.onEvent({ type: 'drawer', pin: 2 })];
    if (b === 0x1a) return ['Open drawer', 'drawer 2', false, () => this.onEvent({ type: 'drawer', pin: 5 })];
    if (b === 0x00 || b === 0x0a || b === 0x0d) return ['Ignored', `0x${hex(b)}`];
    return ['Unknown raster byte', `0x${hex(b)}`, true];
  }

  // Raster lines are gathered into one image until something else comes.
  rasterRow(row) {
    const r = this.raster;
    if (r.rows.length >= 30000) this.flushRaster();
    r.rows.push(Uint8Array.from(row));
    r.width = Math.max(r.width, row.length);
  }

  flushRaster() {
    const r = this.raster;
    if (!r?.rows.length) return;
    const wb = Math.min(r.width, Math.ceil(this.paperWidth / 8));
    const out = new Uint8Array(wb * r.rows.length);
    r.rows.forEach((row, y) => out.set(row.subarray(0, wb), y * wb));
    r.rows = [];
    r.width = 0;
    this.block({ type: 'image', w: wb * 8, h: out.length / wb, bits: base64(out), sx: 1, sy: 1 });
  }

  end() {
    if (this.raster) this.flushRaster();
    super.end();
  }

  flush() {
    if (this.raster && !this.buf.length) this.flushRaster();
    super.flush();
  }
}

// Column-major image data (top bit first) to row-major, base64.
function columnsToRows(data, w, h) {
  const rowBytes = Math.ceil(w / 8);
  const out = new Uint8Array(rowBytes * h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      if (data[x * (h / 8) + (y >> 3)] & (0x80 >> (y & 7))) out[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return base64(out);
}
