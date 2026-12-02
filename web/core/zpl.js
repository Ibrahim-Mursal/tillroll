// Streaming decoder for ZPL II, the label language of Zebra printers. It draws the same
// label items as the PPLB and TSPL decoders.
import { PplbDecoder } from './pplb.js';
import { CODE_PAGES } from './codepages.js';
import { base64 } from './decoder.js';
import { inflate } from './inflate.js';
import { wrap } from './tspl.js';

const MAX_COMMAND = 8 * 1024 * 1024;
const digits = (s) => s.replace(/\D/g, '');
const codePage = (name) => Object.values(CODE_PAGES).find(([n]) => digits(n) === digits(name))?.[1];

// Built-in bitmap fonts at 203 dpi: height, width and the gap between characters, in dots.
const FONTS = { A: [9, 5, 1], B: [11, 7, 2], C: [18, 10, 2], D: [18, 10, 2], E: [28, 15, 5], F: [26, 13, 3], G: [60, 40, 8], H: [21, 13, 6] };
const TURN = { N: 0, R: 1, I: 2, B: 3 };
const QUOTE_OK = /^[\x20-\x7e]*$/;

// Whether a job is ZPL: true, false, or null while too little has arrived to tell.
export function isZpl(text) {
  const t = text.replace(/^[\s\x00]+/, '');
  if (/^(CT~~CD|\^XA|\^[A-Z@][A-Z0-9@]|~[A-Z]{2})/.test(t)) return true;
  if (t.length < 3 && /^[\^~]?[A-Z]?$/.test(t)) return null;
  return false;
}

export class ZplDecoder extends PplbDecoder {
  constructor(options) {
    super(options);
    this.caret = '^';
    this.tilde = '~';
    this.reference = [0, 0];
    this.home = [0, 0];
    this.utf8 = false;
    this.page = codePage('CP850');
    this.font = { name: 'A', h: 9, w: 5 };
    this.module = { w: 2, ratio: 3, h: 10 };
    this.turn = 0;
    this.copies = 1;
    this.inFormat = false;
    this.field = this.blankField();
  }

  blankField() {
    return { x: 0, y: 0, baseline: false, font: null, bar: null, reverse: false, block: null, hex: null, data: null };
  }

  end() {
    this.run(true);
    if (this.items.length && !this.printed) this.onEvent({ type: 'note', text: 'A label was drawn but never printed: it has no ^XZ.' });
  }

  // One ZPL command: a prefix, a two-letter name and parameters up to the next prefix.
  command(buf, at, last) {
    const b = buf[0];
    if (b === 0x0a || b === 0x0d || b === 0x09 || b === 0x20 || b === 0x00) return 1;
    const caret = this.caret.charCodeAt(0);
    const tilde = this.tilde.charCodeAt(0);
    const isPrefix = (x) => x === caret || x === tilde;
    // ZebraDesigner starts its jobs with this, which only restates the usual prefixes.
    const header = 'CT~~CD,~CC^~CT~';
    if (b === 0x43 && String.fromCharCode(...buf.subarray(0, header.length)) === header) {
      this.log(buf.subarray(0, header.length), at, 'Prefix settings', 'the usual ^ ~ and ,');
      return header.length;
    }
    if (!isPrefix(b)) {
      if (!last && buf.length < header.length && header.startsWith(String.fromCharCode(...buf))) return 0;
      let end = 1;
      while (end < buf.length && !isPrefix(buf[end])) end++;
      if (end === buf.length && !last && buf.length < 64) return 0;
      const text = String.fromCharCode(...buf.subarray(0, Math.min(end, 40)));
      this.log(buf.subarray(0, end), at, 'Text outside a command', text.trim(), true);
      return end;
    }
    if (buf.length < 3 && !last) return 0;
    const name = String.fromCharCode(buf[1] ?? 0, buf[2] ?? 0).toUpperCase();
    // Changing the prefix or delimiter characters: ^CC~ ~CT^ ^CD, and so on.
    if (/^C[CTD]$/.test(name) || /^C[CTD]$/.test(String.fromCharCode(buf[1] ?? 0, buf[2] ?? 0))) {
      if (buf.length < 4 && !last) return 0;
      const c = String.fromCharCode(buf[3] ?? 0x20);
      if (name === 'CC') this.caret = c;
      if (name === 'CT') this.tilde = c;
      this.log(buf.subarray(0, 4), at, { CC: 'Command prefix', CT: 'Control prefix', CD: 'Delimiter' }[name], c);
      return Math.min(4, buf.length);
    }
    // ^GFB and ^GFC carry raw bytes, which may contain a prefix character.
    if (b === caret && name === 'GF') {
      const head = String.fromCharCode(...buf.subarray(3, 64));
      const binary = /^([BC]),(\d+),(\d+),(\d+),/.exec(head);
      if (binary) return this.binaryGraphic(buf, at, last, binary);
    }
    let end = 3;
    while (end < buf.length && !isPrefix(buf[end])) end++;
    if (end === buf.length && !last) {
      if (buf.length <= MAX_COMMAND) return 0;
    }
    const raw = buf.subarray(0, end);
    const params = Array.from(raw.subarray(3), (c) => String.fromCharCode(c)).join('');
    const [label, detail, unknown, apply] = this.zpl(b === caret ? '^' : '~', name, params.replace(/[\r\n]+$/, ''), raw);
    this.log(raw, at, label, detail, unknown);
    apply?.();
    return end;
  }

  binaryGraphic(buf, at, last, m) {
    const start = 3 + m[0].length;
    const size = Number(m[2]);
    const rowBytes = Number(m[4]);
    if (size > MAX_COMMAND) {
      this.log(buf.subarray(0, start), at, 'Graphic', 'too large, skipped', true);
      return start;
    }
    if (buf.length < start + size) {
      if (!last) return 0;
      this.log(buf, at, 'Incomplete command', `the graphic is ${start + size - buf.length} bytes short`, true);
      return buf.length;
    }
    if (m[1] === 'C') {
      this.log(buf.subarray(0, start + size), at, 'Graphic', 'compressed binary graphics are not drawn yet', true);
      return start + size;
    }
    this.log(buf.subarray(0, start + size), at, 'Graphic', `${rowBytes * 8}×${Math.floor(size / rowBytes)}`);
    this.graphicItem(buf.slice(start, start + size), rowBytes);
    return start + size;
  }

  decodeText(text) {
    if (this.utf8) return new TextDecoder().decode(Uint8Array.from(text, (c) => c.charCodeAt(0) & 255));
    return this.decode(text);
  }

  // Where a field starts, after the label home. ^FT places text by its baseline.
  origin() {
    return [this.field.x + this.home[0], this.field.y + this.home[1]];
  }

  zpl(prefix, name, p, raw) {
    const args = p.split(',').map((s) => s.trim());
    const int = (i, fallback) => {
      const n = Number.parseInt(args[i], 10);
      return Number.isFinite(n) ? n : fallback;
    };
    const f = this.field;
    const setting = (label) => [label, p.trim()];
    if (prefix === '~') {
      switch (name) {
        case 'HS': case 'HI': case 'HM': case 'HQ': case 'HH': case 'HB': case 'HD':
          return ['Status request', 'tillroll does not answer this', false];
        case 'DG': case 'DY': case 'DB': case 'DU': case 'DN':
          return ['Store file', 'files stored in the printer are not used yet', true];
        case 'SD': return setting('Darkness');
        case 'TA': return setting('Tear-off position');
        case 'JS': return setting('Backfeed');
        case 'JA': return ['Cancel all', '', false, () => { this.items = []; this.field = this.blankField(); }];
        case 'PS': case 'PP': case 'JR': case 'RO': case 'JC': case 'JD': case 'JE': case 'JL': case 'JN': case 'JO': case 'WC': case 'JB':
          return setting('Printer setting');
        default: return ['Unknown command', `~${name}${p.slice(0, 30)}`, true];
      }
    }
    if (name[0] === 'A' && name !== 'AH') {
      // ^Afo,h,w: font f, orientation o, height and width in dots.
      const font = name[1] === '@' ? '0' : name[1];
      const o = (args[0] ?? '')[0];
      const h = int(1, 0);
      const w = int(2, 0);
      return ['Font', `${font} ${h || ''}${w ? `×${w}` : ''}`.trim(), false, () => {
        f.font = { name: font, h: h || this.font.h, w: w || (h || this.font.h), turn: o in TURN ? TURN[o] : null };
      }];
    }
    switch (name) {
      case 'XA': return ['Start of label', '', false, () => {
        this.inFormat = true;
        this.items = [];
        this.copies = 1;
        this.field = this.blankField();
      }];
      case 'XZ': return ['End of label', this.copies > 1 ? `${this.copies} copies` : '', false, () => {
        // Formats that only change settings, as ZebraDesigner sends first, print nothing.
        if (this.items.length) this.print(this.copies, this.base);
        this.inFormat = false;
      }];
      case 'FO': case 'FT': return [name === 'FO' ? 'Field origin' : 'Field position', `${int(0, 0)}, ${int(1, 0)}`, false, () => {
        this.field = { ...this.blankField(), x: int(0, 0), y: int(1, 0), baseline: name === 'FT' };
      }];
      case 'LH': return ['Label home', `${int(0, 0)}, ${int(1, 0)}`, false, () => { this.home = [int(0, 0), int(1, 0)]; }];
      case 'PW': return ['Print width', `${int(0, 0)} dots`, false, () => { this.formWidth = int(0, null); }];
      case 'LL': return ['Label length', `${int(0, 0)} dots`, false, () => { this.formHeight = int(0, null); }];
      case 'PQ': return ['Copies', String(int(0, 1)), false, () => { this.copies = Math.max(1, Math.min(int(0, 1), 9999)); }];
      case 'CF': {
        const font = (args[0] || 'A')[0];
        return ['Default font', p.trim(), false, () => {
          const h = int(1, this.font.h);
          this.font = { name: font, h, w: int(2, h) };
        }];
      }
      case 'FW': return ['Default orientation', p.trim(), false, () => { this.turn = TURN[args[0]?.[0]] ?? this.turn; }];
      case 'BY': return ['Barcode defaults', p.trim(), false, () => {
        this.module = { w: Math.max(1, Math.min(int(0, this.module.w), 10)), ratio: Number(args[1]) || this.module.ratio, h: int(2, this.module.h) };
      }];
      case 'CI': {
        const n = int(0, 0);
        const label = n >= 28 ? 'UTF-8' : n === 27 ? 'Windows-1252' : 'Code page 850';
        return ['Character set', label, n === 29 || n === 30 || n === 31, () => {
          this.utf8 = n >= 28;
          if (n === 27) this.page = codePage('CP1252');
          else if (n < 27) this.page = codePage('CP850');
        }];
      }
      case 'FH': return ['Hex escapes', args[0] || '_', false, () => { f.hex = (p[0] && p[0] !== ',' ? p[0] : '_'); }];
      case 'FR': return ['Reverse field', '', false, () => { f.reverse = true; }];
      case 'FB': return ['Text block', p.trim(), false, () => {
        f.block = { width: int(0, 0), lines: Math.max(1, int(1, 1)), space: int(2, 0), justify: (args[3] || 'L')[0] };
      }];
      case 'FD': case 'FV': {
        let data = p;
        if (f.hex) data = data.replace(new RegExp(`\\${f.hex}([0-9A-Fa-f]{2})`, 'g'), (_, h) => String.fromCharCode(parseInt(h, 16)));
        return ['Field data', this.decodeText(data).slice(0, 80), false, () => { f.data = data; }];
      }
      case 'FS': return this.fieldEnd();
      case 'FX': return ['Comment', p.trim().slice(0, 80)];
      case 'BC': case 'B3': case 'BE': case 'B8': case 'BU': case 'B9': case 'B2': case 'BA': case 'BK': case 'BQ': case 'B7': case 'BX': case 'BO': case 'BD': case 'B0': case 'BI': case 'BS': case 'BM': case 'BB': case 'BF': case 'BT': case 'BZ': case 'BR':
        return this.barcodeSetup(name, args);
      case 'GB': {
        const t = Math.max(1, int(2, 1));
        const w = Math.max(t, int(0, t));
        const h = Math.max(t, int(1, t));
        const white = (args[3] || 'B')[0] === 'W';
        return ['Box', `${w}×${h}, ${t} thick`, false, () => this.shape((x, y) => {
          const filled = t * 2 >= w || t * 2 >= h;
          if (filled) return { type: 'rect', mode: f.reverse ? 'E' : white ? 'W' : 'O', x, y, w, h };
          return { type: 'box', x, y, x2: x + w, y2: y + h, t };
        }, h)];
      }
      case 'GC': {
        const d = Math.max(3, int(0, 3));
        const t = Math.max(1, int(1, 1));
        return ['Circle', `${d} across`, false, () => this.shape((x, y) => ({ type: 'ellipse', x, y, w: d, h: d, t: Math.min(t, d / 2) }), d)];
      }
      case 'GE': {
        const w = Math.max(3, int(0, 3));
        const h = Math.max(3, int(1, 3));
        const t = Math.max(1, int(2, 1));
        return ['Ellipse', `${w}×${h}`, false, () => this.shape((x, y) => ({ type: 'ellipse', x, y, w, h, t: Math.min(t, w / 2, h / 2) }), h)];
      }
      case 'GD': {
        const w = Math.max(1, int(0, 3));
        const h = Math.max(1, int(1, 3));
        const t = Math.max(1, int(2, 1));
        const left = (args[4] || 'R')[0] === 'L';
        return ['Diagonal line', `${w}×${h}`, false, () => this.shape((x, y) => (left
          ? { type: 'diagonal', x, y, x2: x + w, y2: y + h, t }
          : { type: 'diagonal', x, y: y + h, x2: x + w, y2: y, t }), h)];
      }
      case 'GF': return this.graphic(args, p);
      case 'GS': return ['Symbol', 'the symbol font is not drawn yet', true];
      case 'IM': case 'XG': case 'IL': case 'IS': case 'DF': case 'XF': case 'FN': case 'DG': case 'DY': case 'HF': case 'HG':
        return ['Stored format or graphic', `^${name}${p.slice(0, 30)}: files stored in the printer are not used yet`, true];
      case 'PO': return ['Print orientation', args[0] === 'I' ? 'inverted: the printer prints it upside down; shown as designed' : 'normal'];
      case 'LR': return ['Reverse all fields', args[0] === 'Y' ? 'on: not drawn yet' : 'off', args[0] === 'Y'];
      case 'LT': case 'LS': return setting('Label shift');
      case 'MN': case 'MT': case 'MM': case 'MD': case 'PR': case 'JU': case 'JZ': case 'PM': case 'PF': case 'MU': case 'KN': case 'KP': case 'JM': case 'MF': case 'ML': case 'SZ': case 'JJ': case 'MP': case 'PP': case 'SN': case 'SF': case 'SL': case 'ST': case 'TO': case 'CW': case 'SE': case 'FL': case 'PA': case 'HH': case 'JB': case 'PN':
        return setting('Printer setting');
      case 'FP': return ['Field direction', p.trim(), args[0] === 'V' || args[0] === 'R', null];
      case 'FC': case 'FE': case 'FM': case 'FZ': return setting('Field setting');
      default: return ['Unknown command', `^${name}${p.slice(0, 30)}`, true];
    }
  }

  // Places a shape: ^FT positions shapes by their bottom-left corner.
  shape(make, height) {
    const [x, y] = this.origin();
    this.add(make(x, this.field.baseline ? y - height : y));
  }

  barcodeSetup(name, args) {
    const turn = TURN[args[0]?.[0]] ?? this.turn;
    const int = (i, fallback) => {
      const n = Number.parseInt(args[i], 10);
      return Number.isFinite(n) ? n : fallback;
    };
    const yes = (i, fallback) => (args[i] ? args[i][0] === 'Y' : fallback);
    const sym = { BC: 'CODE128', B3: 'CODE39', BE: 'EAN13', B8: 'EAN8', BU: 'UPC-A', B9: 'UPC-E', B2: 'ITF', BA: 'CODE93', BK: 'CODABAR' }[name];
    const bar = { name, turn, sym };
    if (sym) {
      // ^B3 and ^BK put a check-digit flag before the height.
      const shift = name === 'B3' || name === 'BK' ? 1 : 0;
      bar.height = int(1 + shift, this.module.h);
      bar.text = yes(2 + shift, true);
      bar.above = yes(3 + shift, false);
      bar.mode = name === 'BC' ? (args[5] || 'N')[0] : null;
    } else if (name === 'BQ') bar.size = Math.max(1, Math.min(int(2, 2), 10));
    else if (name === 'B7') Object.assign(bar, { rowHeight: int(1, 0), level: int(2, 0), columns: int(3, 0), rows: int(4, 0) });
    const known = sym || name === 'BQ' || name === 'B7';
    const label = sym ?? { BQ: 'QR code', B7: 'PDF417', BX: 'Data Matrix', BO: 'Aztec', B0: 'Aztec', BD: 'MaxiCode' }[name] ?? `Barcode ^${name}`;
    return ['Barcode type', known ? label : `${label} is not drawn yet`, !known, () => { this.field.bar = bar; }];
  }

  fieldEnd() {
    const f = this.field;
    const data = f.data;
    this.field = { ...this.blankField(), x: f.x, y: f.y, baseline: f.baseline };
    if (data === null) return ['End of field', ''];
    const text = this.decodeText(data);
    const [x, y] = [f.x + this.home[0], f.y + this.home[1]];
    const bar = f.bar;
    if (bar?.sym) {
      let value = text;
      if (bar.sym === 'CODE128') value = code128(text, bar.mode);
      const top = f.baseline ? y - bar.height : y;
      const item = { type: 'bars', x, y: top, turn: bar.turn, sym: bar.sym, data: value, raw: text, module: this.module.w, height: Math.max(1, bar.height), text: bar.text };
      return ['Barcode', `${bar.sym} ${text.slice(0, 60)}`, false, () => this.add(item)];
    }
    if (bar?.name === 'BQ') {
      // ^FD for QR codes starts with the error correction level and input mode: QA, or MM,.
      const m = /^([HQML])([AM]),(.*)$/s.exec(text);
      const ec = m?.[1] ?? 'Q';
      let value = m ? m[3] : text;
      if (m?.[2] === 'M') value = value.replace(/^(A|N|B\d{4}|K)/, '');
      // Zebra draws QR codes a few dots below the field origin.
      const item = { type: 'code', x, y: f.baseline ? y : y + 10, turn: bar.turn, size: bar.size, ec, data: value };
      return ['QR code', value.slice(0, 80), false, () => this.add(item)];
    }
    if (bar?.name === 'B7') {
      const item = { type: 'code', kind: 'PDF417', x, y, data: text, module: this.module.w, rowHeight: bar.rowHeight || this.module.w * 3, columns: bar.columns, rows: bar.rows, level: bar.level || null };
      return ['PDF417', text.slice(0, 80), false, () => this.add(item)];
    }
    if (bar) return ['Barcode', `${text.slice(0, 60)} (this kind is not drawn yet)`, true];
    return this.textField(f, x, y, text);
  }

  textField(f, x, y, text) {
    const font = f.font ?? { ...this.font, turn: null };
    const turn = font.turn ?? this.turn;
    const { cell, sx, sy, known } = fontCell(font);
    const step = (cell[0] + cell[2]) * sx;
    const height = cell[1] * sy;
    const items = [];
    if (f.block) {
      const { width, lines: max, space, justify } = f.block;
      const perLine = Math.max(1, Math.floor((width || 10000) / step));
      const lines = wrap(text.split(/\\&|\n/), perLine).slice(0, max);
      // Text in a block sits at the bottom of the block when ^FT places it.
      const top = f.baseline ? y - (lines.length * (height + space) - space) : y;
      lines.forEach((line, i) => {
        const w = [...line].length * step;
        const shift = justify === 'C' ? (width - w) / 2 : justify === 'R' ? width - w : 0;
        const [dx, dy] = [[shift, i * (height + space)], [-i * (height + space), shift], [-shift, -i * (height + space)], [i * (height + space), -shift]][turn];
        items.push({ type: 'text', x: Math.round(x + dx), y: Math.round(top + dy), turn, font: '3', cell, sx, sy, invert: f.reverse, text: line });
      });
    } else {
      // ^FT gives the baseline, which sits a little above the bottom of the cell.
      // ^FO gives the top-left corner of the field as it lies on the label, turned or not.
      const lift = f.baseline ? Math.round(height * 0.8) : 0;
      const width = [...text].length * step;
      const [dx, dy] = f.baseline
        ? [[0, -lift], [lift, 0], [0, lift], [-lift, 0]][turn]
        : [[0, 0], [height, 0], [width, height], [0, width]][turn];
      items.push({ type: 'text', x: x + dx, y: y + dy, turn, font: '3', cell, sx, sy, invert: f.reverse, text });
    }
    const note = known ? '' : ` (font ${font.name} is not built in, drawn at its size with a stand-in)`;
    return ['Text', text.slice(0, 80) + note, false, () => items.forEach((i) => this.add(i))];
  }

  // ^GFA: graphic data as hex, with Zebra's run-length compression, or :B64: or :Z64:.
  graphic(args, p) {
    const type = (args[0] || 'A')[0];
    const rowBytes = Number.parseInt(args[3], 10);
    const total = Number.parseInt(args[2], 10);
    const data = p.split(',').slice(4).join(',').replace(/\s+/g, '');
    if (!rowBytes || !total || type !== 'A') return ['Graphic', 'could not read this command', true];
    let bytes;
    try {
      bytes = graphicBytes(data, rowBytes, total);
    } catch (e) {
      return ['Graphic', `could not be read: ${e.message}`, true];
    }
    return ['Graphic', `${rowBytes * 8}×${Math.floor(total / rowBytes)}`, false, () => this.graphicItem(bytes, rowBytes)];
  }

  graphicItem(bytes, rowBytes) {
    const h = Math.floor(bytes.length / rowBytes);
    if (!h || rowBytes > 1024 || h > 30000) return;
    const [x, y] = this.origin();
    const top = this.field.baseline ? y - h : y;
    const bits = this.field.reverse ? bytes.subarray(0, h * rowBytes).map((b) => ~b) : bytes.subarray(0, h * rowBytes);
    this.add({ type: 'bitmap', x, y: top, w: rowBytes * 8, h, bits: base64(bits) });
  }
}

// The cell each character takes for a ZPL font of a given height and width.
function fontCell(font) {
  const base = FONTS[font.name];
  if (base) {
    const [bh, bw, gap] = base;
    const sy = Math.max(1, Math.min(Math.round(font.h / bh), 10));
    const sx = Math.max(1, Math.min(Math.round(font.w / bw) || sy, 10));
    return { cell: [bw, bh, gap], sx, sy, known: true };
  }
  // Font 0 and other scalable fonts take a height and width in dots.
  const h = Math.max(4, font.h);
  const w = Math.max(3, font.w || h);
  return { cell: [Math.max(2, Math.round(w * 0.5)), h, Math.max(1, Math.round(w * 0.08))], sx: 1, sy: 1, known: font.name === '0' || /^[P-V]$/.test(font.name) };
}

// ^BC data: subset C starts with >; and subset A with >9; otherwise it is subset B.
// The other >x codes are switches and function codes.
function code128(text, mode) {
  if (mode === 'A' || mode === 'U' || mode === 'D') return /^(\d\d)+$/.test(text) ? '{C' + text.match(/../g).map((p) => String.fromCharCode(Number(p))).join('') : '{B' + text.replaceAll('{', '{{');
  if (text.startsWith('>;')) {
    const digits = text.slice(2).replace(/>./g, '');
    if (/^(\d\d)+$/.test(digits)) return '{C' + digits.match(/../g).map((p) => String.fromCharCode(Number(p))).join('');
  }
  const plain = text.replace(/^>[9:]/, '').replace(/>[0-9:;<=>]/g, (m) => (m === '>>' ? '>' : ''));
  return (text.startsWith('>9') ? '{A' : '{B') + plain.replaceAll('{', '{{');
}

// Hex with Zebra's compression: G to Y repeat the next digit 1 to 19 times, g to z add
// 20 to 400, a comma fills the row with 0, an exclamation mark fills it with 1, and a
// colon repeats the row before.
export function graphicBytes(data, rowBytes, total) {
  const prefixed = /^:(B64|Z64):([^:]*)(?::[0-9a-fA-F]{4})?$/.exec(data);
  if (prefixed) {
    const raw = Uint8Array.from(atob(prefixed[2]), (c) => c.charCodeAt(0));
    const out = prefixed[1] === 'Z64' ? inflate(raw, Math.max(total, 1) * 2 + 1024) : raw;
    return out.subarray(0, total);
  }
  const hexRow = rowBytes * 2;
  const rows = [];
  let row = '';
  let prev = '0'.repeat(hexRow);
  let count = 0;
  const finish = (fill) => {
    rows.push((prev = (fill ? row.padEnd(hexRow, fill) : row).slice(0, hexRow)));
    row = '';
  };
  for (const ch of data) {
    if (rows.length * rowBytes >= total) break;
    const c = ch.charCodeAt(0);
    if (c >= 0x47 && c <= 0x59) count += c - 0x46;
    else if (c >= 0x67 && c <= 0x7a) count += (c - 0x66) * 20;
    else if (/[0-9A-Fa-f]/.test(ch)) {
      row += ch.repeat(count || 1);
      count = 0;
      while (row.length >= hexRow) {
        const rest = row.slice(hexRow);
        row = row.slice(0, hexRow);
        finish();
        row = rest;
      }
    } else if (ch === ',') finish('0');
    else if (ch === '!') finish('F');
    else if (ch === ':') { if (row) finish('0'); rows.push(prev); }
    else if (!QUOTE_OK.test(ch)) throw new Error('unexpected characters');
  }
  if (row) finish('0');
  const out = new Uint8Array(total);
  rows.slice(0, Math.ceil(total / rowBytes)).forEach((r, y) => {
    for (let i = 0; i < rowBytes && y * rowBytes + i < total; i++) out[y * rowBytes + i] = parseInt(r.slice(i * 2, i * 2 + 2), 16) || 0;
  });
  return out;
}
