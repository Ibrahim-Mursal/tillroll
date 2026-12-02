// Streaming decoder for TSPL and TSPL2, the label language of TSC printers and of many
// low-cost label printers (Xprinter, HPRT, iDPRT, Munbyn, Rollo, Gainscha and others).
// It draws the same label items as the PPLB decoder, so only the commands differ.
import { PplbDecoder } from './pplb.js';
import { CODE_PAGES } from './codepages.js';
import { base64 } from './decoder.js';

const MAX_DATA = 8 * 1024 * 1024;

// Built-in bitmap fonts at 203 dpi: character width and height in dots.
const FONTS = { 1: [8, 12], 2: [12, 20], 3: [16, 24], 4: [24, 32], 5: [32, 48], 6: [14, 19], 7: [21, 27], 8: [14, 25] };
const SYMBOL = {
  128: 'CODE128', '128M': 'CODE128', EAN128: 'CODE128', 25: 'ITF', '25C': 'ITF', ITF14: 'ITF', 39: 'CODE39', '39C': 'CODE39', '39S': 'CODE39',
  93: 'CODE93', EAN13: 'EAN13', EAN8: 'EAN8', CODA: 'CODABAR', UPCA: 'UPC-A', UPCE: 'UPC-E',
};
const SETTINGS = new Set([
  'GAP', 'BLINE', 'OFFSET', 'SPEED', 'DENSITY', 'DIRECTION', 'SET', 'SHIFT', 'LIMITFEED', 'HOME', 'FEED', 'BACKFEED', 'BACKUP', 'FORMFEED',
  'CUT', 'SOUND', 'SELFTEST', 'INITIALPRINTER', 'COUNTRY', 'EOJ', 'DELAY', 'DISPLAY', 'KILL', 'MOVE', 'PEEL', 'TEAR', 'STRIPER', 'CLEAR',
]);
const KEYWORDS = ['SIZE', 'GAP', 'BLINE', 'CLS', 'DIRECTION', 'REFERENCE', 'OFFSET', 'SPEED', 'DENSITY', 'SET', 'CODEPAGE', 'HOME', 'SHIFT', 'LIMITFEED', 'TEXT', 'BITMAP', 'BARCODE', 'QRCODE', 'BOX', 'BAR'];
const START = /^(SIZE\s+[\d.]|GAP\s+[\d.-]|BLINE\s+[\d.]|CLS\s*$|DIRECTION\s+[01]|REFERENCE\s+\d|OFFSET\s+[\d.-]|SPEED\s+[\d.]|DENSITY\s+\d|SET\s+[A-Z]|CODEPAGE\s+\w|HOME\s*$|SHIFT\s+-?\d|LIMITFEED\s+[\d.]|(TEXT|BITMAP|BARCODE|QRCODE|BOX|BAR)\s+\d+\s*,)/;

// Whether a job is TSPL: true, false, or null while its first line is still arriving.
export function isTspl(text) {
  const line = text.replace(/^[\r\n\s]+/, '').split(/\r?\n/)[0];
  if (START.test(line)) return true;
  const complete = /\n/.test(text.replace(/^[\r\n\s]+/, ''));
  if (!complete && /^[A-Z]{1,9}$/.test(line) && KEYWORDS.some((k) => k.startsWith(line))) return null;
  return false;
}

// TSPL writes a double quote inside a string as \["].
const QUOTE = '\u0001';
function split(s) {
  const out = [];
  for (const m of s.replaceAll('\\["]', QUOTE).matchAll(/(?:^|,)\s*(?:"([^"]*)"|([^,]*))/g)) {
    out.push(m[1] !== undefined ? { text: m[1].replaceAll(QUOTE, '"') } : m[2].trim());
  }
  return out;
}
// Breaks paragraphs into lines of at most perLine characters, at spaces where it can.
export function wrap(paragraphs, perLine) {
  const lines = [];
  for (const para of paragraphs) {
    let current = '';
    for (const word of para.split(' ')) {
      const next = current ? `${current} ${word}` : word;
      if ([...next].length <= perLine) current = next;
      else {
        if (current) lines.push(current);
        let rest = [...word];
        while (rest.length > perLine) { lines.push(rest.slice(0, perLine).join('')); rest = rest.slice(perLine); }
        current = rest.join('');
      }
    }
    lines.push(current);
  }
  return lines;
}

const num = (p) => (typeof p === 'string' && /^-?\d+(\.\d+)?$/.test(p) ? Number(p) : NaN);
const ints = (list) => {
  const out = list.map(num);
  return out.some(Number.isNaN) ? null : out.map(Math.round);
};

export class TsplDecoder extends PplbDecoder {
  constructor(options) {
    super(options);
    this.reference = [0, 0];
    this.utf8 = false;
  }

  get dpi() { return this.paper?.dpi ?? 203; }

  end() {
    this.run(true);
    if (this.items.length && !this.printed) this.onEvent({ type: 'note', text: 'A label was drawn but never printed: it has no PRINT command.' });
  }

  // BITMAP and DOWNLOAD carry binary data after their parameters, on the same line.
  command(buf, at, last) {
    if (buf[0] === 0x0a || buf[0] === 0x0d || buf[0] === 0x20) return 1;
    const head = String.fromCharCode(...buf.subarray(0, 64));
    const bitmap = /^BITMAP\s+(-?\d+)\s*,\s*(-?\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,/.exec(head);
    if (bitmap) return this.bitmap(buf, at, last, bitmap);
    const file = /^DOWNLOAD\s+(?:[FE]\s*,\s*)?"([^"]*)"\s*,\s*(\d+)\s*,/.exec(head);
    if (file) {
      const total = file[0].length + Number(file[2]);
      if (Number(file[2]) > MAX_DATA) return file[0].length;
      if (buf.length < total && !last) return 0;
      this.log(buf.subarray(0, file[0].length), at, 'Store file', `${file[1]}: files stored in the printer are not used yet`, true);
      return Math.min(total, buf.length);
    }
    if (!last && buf.length < 64 && /^(B(I(T(M(A(P)?)?)?)?)?|D(O(W(N(L(O(A(D)?)?)?)?)?)?)?)(\s|$)/.test(head) && !head.includes('\n')) return 0;
    return super.command(buf, at, last);
  }

  bitmap(buf, at, last, match) {
    const [x, y, widthBytes, height, mode] = match.slice(1).map(Number);
    const size = widthBytes * height;
    const start = match[0].length;
    if (size > MAX_DATA) {
      this.log(buf.subarray(0, start), at, 'Image', 'too large, skipped', true);
      return start;
    }
    if (buf.length < start + size) {
      if (!last) return 0;
      this.log(buf, at, 'Incomplete command', `the image is ${start + size - buf.length} bytes short`, true);
      return buf.length;
    }
    const modes = ['', ', OR', ', XOR'];
    this.log(buf.subarray(0, start + size), at, 'Image', `${widthBytes * 8}×${height} at ${x}, ${y}${modes[mode] ?? ''}`);
    // A clear bit burns a dot, as in EPL.
    if (size && widthBytes <= 1024 && height <= 30000) {
      this.add({ type: 'bitmap', x, y, w: widthBytes * 8, h: height, bits: base64(buf.slice(start, start + size).map((b) => ~b)) });
    }
    // Bitmaps are often followed straight away by the next command, without a line break.
    return start + size;
  }

  decode(text) {
    if (this.utf8) return new TextDecoder().decode(Uint8Array.from(text, (c) => c.charCodeAt(0)));
    return super.decode(text);
  }

  // Lengths in TSPL are inches unless they say mm or dot.
  toDots(value) {
    const m = /^([\d.]+)\s*(mm|dot)?$/i.exec(String(value).trim());
    if (!m) return null;
    const n = Number(m[1]);
    const unit = m[2]?.toLowerCase();
    return Math.round(unit === 'dot' ? n : unit === 'mm' ? (n * this.dpi) / 25.4 : n * this.dpi);
  }

  line(line) {
    const m = /^\s*([A-Za-z~!@#$%^&*]+[A-Za-z0-9]*)\s*(.*)$/.exec(line);
    if (!m) return ['Unknown command', line.slice(0, 40), true];
    const word = m[1].toUpperCase();
    const rest = m[2];
    const parts = split(rest);
    const bad = (name) => [name, 'could not read this command', true];

    switch (word) {
      case 'SIZE': {
        const [w, h] = rest.split(',').map((p) => this.toDots(p));
        if (!w) return bad('Label size');
        return ['Label size', `${w}×${h ?? '?'} dots`, false, () => { this.formWidth = w; this.formHeight = h ?? null; }];
      }
      case 'REFERENCE': {
        const n = ints(parts);
        return n?.length === 2 ? ['Reference point', n.join(', '), false, () => { this.reference = n; }] : bad('Reference point');
      }
      case 'CLS': return ['Clear label', '', false, () => { this.items = []; }];
      case 'CODEPAGE': {
        const name = rest.trim().toUpperCase();
        if (name === 'UTF-8' || name === 'UTF8') return ['Code page', 'UTF-8', false, () => { this.utf8 = true; }];
        const digits = name.replace(/\D/g, '');
        const table = Object.values(CODE_PAGES).find(([n]) => n.replace(/\D/g, '') === digits && digits)?.[1];
        return ['Code page', name, !table, () => { if (table) { this.page = table; this.utf8 = false; } }];
      }
      case 'TEXT': return this.text(parts) ?? bad('Text');
      case 'BLOCK': return this.block(parts) ?? bad('Text block');
      case 'BARCODE': return this.barcode(parts) ?? bad('Barcode');
      case 'QRCODE': return this.qr(parts) ?? bad('QR code');
      case 'PDF417': {
        const n = ints(parts.slice(0, 2));
        const data = parts.at(-1);
        if (!n || data?.text === undefined) return bad('PDF417');
        return ['PDF417', `${data.text.slice(0, 80)} (size options are not read, drawn at default size)`, false, () => this.add({ type: 'code', kind: 'PDF417', x: n[0], y: n[1], data: data.text })];
      }
      case 'DMATRIX': case 'AZTEC': case 'MAXICODE': case 'RSS': case 'TLC39':
        return [word, '2D codes of this kind are not drawn yet', true];
      case 'BAR': case 'ERASE': case 'REVERSE': {
        const n = ints(parts);
        if (n?.length !== 4) return bad(word);
        const [name, mode] = { BAR: ['Line', 'O'], ERASE: ['Erase', 'W'], REVERSE: ['Reverse', 'E'] }[word];
        return [name, `${n[2]}×${n[3]} at ${n[0]}, ${n[1]}`, false, () => this.add({ type: 'rect', mode, x: n[0], y: n[1], w: n[2], h: n[3] })];
      }
      case 'BOX': {
        const n = ints(parts.slice(0, 5));
        return n?.length === 5 ? ['Box', n.join(', '), false, () => this.add({ type: 'box', x: n[0], y: n[1], x2: n[2], y2: n[3], t: n[4] })] : bad('Box');
      }
      case 'DIAGONAL': {
        const n = ints(parts.slice(0, 5));
        return n?.length === 5 ? ['Diagonal line', n.join(', '), false, () => this.add({ type: 'diagonal', x: n[0], y: n[1], x2: n[2], y2: n[3], t: n[4] })] : bad('Diagonal line');
      }
      case 'CIRCLE': {
        const n = ints(parts.slice(0, 4));
        return n?.length === 4 ? ['Circle', `${n[2]} dots across at ${n[0]}, ${n[1]}`, false, () => this.add({ type: 'ellipse', x: n[0], y: n[1], w: n[2], h: n[2], t: n[3] })] : bad('Circle');
      }
      case 'ELLIPSE': {
        const n = ints(parts.slice(0, 5));
        return n?.length === 5 ? ['Ellipse', `${n[2]}×${n[3]} at ${n[0]}, ${n[1]}`, false, () => this.add({ type: 'ellipse', x: n[0], y: n[1], w: n[2], h: n[3], t: n[4] })] : bad('Ellipse');
      }
      case 'PRINT': {
        const n = ints(parts.filter((p) => p !== ''));
        if (!n?.length) return bad('Print');
        const copies = Math.max(1, Math.min(n[0] * (n[1] ?? 1), 9999));
        return ['Print', copies === 1 ? '1 copy' : `${copies} copies`, false, (raw, at) => this.print(copies, at)];
      }
      case 'PUTBMP': case 'PUTPCX': case 'PUTPNG':
        return ['Stored image', `${rest.slice(0, 40)}: files stored in the printer are not used yet`, true];
      case 'EOP': return ['End of program', ''];
      default:
        if (SETTINGS.has(word)) return [word[0] + word.slice(1).toLowerCase(), rest.trim()];
        if (line.startsWith('~!') || line.startsWith('<ESC>') || line[0] === '\x1b') return ['Printer query', line.replace(/\x1b/g, 'ESC '), false];
        return ['Unknown command', line.slice(0, 40), true];
    }
  }

  // The cell a font draws each character in: width, height and the gap after it.
  cell(font, xm, ym) {
    const k = this.dpi / 203;
    if (FONTS[font]) {
      const [w, h] = FONTS[font].map((n) => Math.round(n * k));
      const gap = Math.max(1, Math.round(w / 8));
      return { cell: [w - gap, h, gap], sx: Math.max(1, Math.min(xm, 10)), sy: Math.max(1, Math.min(ym, 10)), known: true };
    }
    // Scalable fonts take their size in points.
    const h = Math.max(4, Math.round((ym * this.dpi) / 72));
    const w = Math.max(3, Math.round((xm * this.dpi) / 72 * 0.5));
    return { cell: [w, h, Math.max(1, Math.round(w / 6))], sx: 1, sy: 1, known: /^(0|ROMAN\.TTF)$/i.test(font) };
  }

  placed(x, y, turn, width, align) {
    // 2 centres the text on x and 3 ends it there, along its own direction.
    const shift = align === 2 ? width / 2 : align === 3 ? width : 0;
    const [dx, dy] = [[-shift, 0], [0, -shift], [shift, 0], [0, shift]][turn];
    return [Math.round(x + dx), Math.round(y + dy)];
  }

  text(parts) {
    if (parts.length < 7) return null;
    const n = ints([parts[0], parts[1], parts[3], parts[4], parts[5]]);
    const font = parts[2]?.text ?? parts[2];
    const data = parts.at(-1);
    const align = parts.length >= 8 ? num(parts[6]) : 0;
    if (!n || data?.text === undefined || n[2] % 90) return null;
    const turn = (n[2] / 90) % 4;
    const { cell, sx, sy, known } = this.cell(String(font), n[3], n[4]);
    const text = this.decode(data.text);
    const width = [...text].length * (cell[0] + cell[2]) * sx;
    const [x, y] = this.placed(n[0], n[1], turn, width, align);
    const item = { type: 'text', x, y, turn, font: '3', cell, sx, sy, invert: false, text };
    const problem = known ? '' : ` (font ${font} is not built in, drawn at its size with a stand-in)`;
    return ['Text', text.slice(0, 80) + problem, !known, () => this.add(item)];
  }

  // BLOCK x,y,width,height,"font",rotation,x-mul,y-mul,[space,][align,][fit,]"content": text wrapped into a box.
  block(parts) {
    if (parts.length < 9) return null;
    const n = ints([parts[0], parts[1], parts[2], parts[3], parts[5], parts[6], parts[7]]);
    const font = parts[4]?.text ?? parts[4];
    const data = parts.at(-1);
    if (!n || data?.text === undefined || n[4] % 90) return null;
    const [x0, y0, boxW, boxH, rot] = n;
    const turn = (rot / 90) % 4;
    const extra = parts.slice(8, -1).map(num);
    const space = Number.isNaN(extra[0]) ? 0 : extra[0] ?? 0;
    const align = extra[1] ?? 0;
    const { cell, sx, sy, known } = this.cell(String(font), n[5], n[6]);
    const step = (cell[0] + cell[2]) * sx;
    const perLine = Math.max(1, Math.floor(boxW / step));
    const lineHeight = cell[1] * sy + space;
    const lines = wrap(this.decode(data.text).split(/\\n|\n/), perLine);
    const fit = lines.slice(0, Math.max(1, Math.floor((boxH + space) / lineHeight)));
    const items = fit.map((text, i) => {
      const width = [...text].length * step;
      const shift = align === 2 ? (boxW - width) / 2 : align === 3 ? boxW - width : 0;
      const [ax, ay] = [[shift, i * lineHeight], [-i * lineHeight, shift], [-shift, -i * lineHeight], [i * lineHeight, -shift]][turn];
      return { type: 'text', x: Math.round(x0 + ax), y: Math.round(y0 + ay), turn, font: '3', cell, sx, sy, invert: false, text };
    });
    const cut = lines.length > fit.length ? `, ${lines.length - fit.length} line(s) do not fit` : '';
    return ['Text block', `${data.text.slice(0, 60)}${cut}`, !known || cut !== '', () => items.forEach((i) => this.add(i))];
  }

  barcode(parts) {
    if (parts.length < 9) return null;
    const n = ints([parts[0], parts[1], parts[3], parts[4], parts[5], parts[6], parts[7]]);
    const type = String(parts[2]?.text ?? parts[2]).toUpperCase();
    const data = parts.at(-1);
    const align = parts.length >= 10 ? num(parts[8]) : 1;
    if (!n || data?.text === undefined || n[4] % 90) return null;
    const [x, y, height, hr, rot, narrow] = n;
    const sym = SYMBOL[type];
    let value = data.text;
    if (sym === 'CODE128') {
      value = type === '128M' ? value.replace(/!(10[0-6]|\d\d)/g, '') : value;
      value = '{B' + value.replaceAll('{', '{{');
    }
    const turn = (rot / 90) % 4;
    const item = { type: 'bars', x, y, turn, sym: sym ?? `type ${type}`, data: value, raw: data.text, module: Math.max(1, Math.min(narrow, 20)), height: Math.max(1, height), text: hr > 0, align };
    const note = type === 'EAN128' ? ' (drawn as plain CODE128, without GS1 markers)' : '';
    return ['Barcode', `${item.sym} ${data.text}${note}`, !sym, () => this.add(item)];
  }

  qr(parts) {
    if (parts.length < 7) return null;
    const n = ints([parts[0], parts[1], parts[3], parts[5]]);
    const ec = String(parts[2]).toUpperCase();
    const data = parts.at(-1);
    if (!n || !/^[LMQH]$/.test(ec) || data?.text === undefined || n[3] % 90) return null;
    const text = String(parts[4]).toUpperCase() === 'M' ? data.text.replace(/^[ANBK]\d*,?/, '') : data.text;
    const item = { type: 'code', x: n[0], y: n[1], turn: (n[3] / 90) % 4, size: Math.max(1, Math.min(n[2], 10)), ec, data: this.decode(text) };
    return ['QR code', text.slice(0, 80), false, () => this.add(item)];
  }
}
