// Streaming decoder for PPLB, Argox's label language, which follows EPL2.
// Same interface as the ESC/POS decoder: push bytes in, finished labels come out.
import { CODE_PAGES } from './codepages.js';
import { base64 } from './decoder.js';

const MAX_DATA = 8 * 1024 * 1024;
const MAX_LINE = 64 * 1024;
const MAX_ITEMS = 5000;
const MAX_COMMANDS = 5000;

// Character cells in dots, with the gap after each character.
export const LABEL_FONTS = {
  203: { 1: [8, 12, 2], 2: [10, 16, 2], 3: [12, 20, 2], 4: [14, 24, 2], 5: [32, 48, 4] },
  300: { 1: [12, 20, 2], 2: [16, 28, 2], 3: [20, 36, 2], 4: [24, 44, 2], 5: [48, 80, 4] },
};
const CODE_PAGE = {
  0: 'CP437', 1: 'CP850', 2: 'CP852', 3: 'CP860', 4: 'CP863', 5: 'CP865', 6: 'CP857', 7: 'CP861', 8: 'CP862', 9: 'CP855',
  10: 'CP866', 11: 'CP737', 13: 'CP869', A: 'CP1252', B: 'CP1250', C: 'CP1251', D: 'CP1253', E: 'CP1254', F: 'CP1255',
};
const digits = (s) => s.replace(/\D/g, '');
const codePage = (name) => Object.values(CODE_PAGES).find(([n]) => digits(n) === digits(name))?.[1];
const SYMBOL = { 1: 'CODE128', '1A': 'CODE128', '1B': 'CODE128', '1C': 'CODE128', 2: 'ITF', 3: 'CODE39', K: 'CODABAR', E30: 'EAN13', E80: 'EAN8', UA0: 'UPC-A', UE0: 'UPC-E', 9: 'CODE93' };

const SETTINGS = [
  ['Speed', /^S\d+$/], ['Darkness', /^D\d+$/], ['Print direction', /^Z[A-Z]$/], ['Options', /^O[A-Z0-9,]*$/],
  ['Backfeed', /^J[BF]$/], ['Cut position', /^f\d+$/], ['Printer option', /^o[A-Za-z0-9,"]*$/], ['Reset', /^\^(@|default)$/],
];
const START = /^(N|[qS]\d+|D\d+|Q\d+,\S*|R\d+,\d+|Z[A-Z]|O[A-Z0-9,]*|J[BF]|I[78],\w+,\w+)$/;
const CERTAIN = /^(q\d+|Q\d+,\S+|I[78],\w+,\w+)$/;
const BODY = /^([AB]\d+,\d+,[0-3],|b\d+,\d+,|L[OWSE]\d+,|X\d+,|G[WGMKI]|P[A\d]|;|\x1bK)/;

// Decides which language a job is written in: 'pplb', 'escpos', or null while it could be either.
export function detect(bytes) {
  let text = '';
  for (const b of bytes.subarray(0, 512)) {
    if (text === '' && (b === 0x0a || b === 0x0d)) continue;
    text += String.fromCharCode(b);
  }
  const lines = text.split(/\r?\n/);
  const full = lines.slice(0, -1).filter(Boolean);
  if (!full.length) return lines[0] && (lines[0].length > 40 || !/^(N|[qQSDRZOJI][A-Z0-9,]*)\r?$/.test(lines[0])) ? 'escpos' : null;
  if (!START.test(full[0])) return 'escpos';
  if (CERTAIN.test(full[0])) return 'pplb';
  const second = full[1] ?? lines.at(-1);
  if (START.test(second) && full[1]) return 'pplb';
  if (BODY.test(second)) return 'pplb';
  return full[1] !== undefined || second.length > 40 ? 'escpos' : null;
}

// Splits "50,60,0,"a,b"" at commas outside quotes. Quoted parts come back as { text }.
function split(s) {
  const out = [];
  for (const m of s.matchAll(/(?:^|,)(?:"((?:\\.|[^"\\])*)"|([^,]*))/g)) out.push(m[1] !== undefined ? { text: m[1].replace(/\\(["\\])/g, '$1') } : m[2].trim());
  return out;
}

const hex = (n) => n.toString(16).toUpperCase().padStart(2, '0');
const numbers = (list) => {
  const out = list.map((p) => (typeof p === 'string' && /^-?\d{1,6}$/.test(p) ? Number(p) : NaN));
  return out.some(Number.isNaN) ? null : out;
};

export class PplbDecoder {
  constructor({ paper, onReceipt, onEvent } = {}) {
    this.paper = paper;
    this.onReceipt = onReceipt ?? (() => {});
    this.onEvent = onEvent ?? (() => {});
    this.buf = new Uint8Array(0);
    this.base = 0;
    this.items = [];
    this.commands = [];
    this.formWidth = this.formHeight = this.reference = null;
    this.page = codePage('CP437');
  }

  setPaper(paper) { this.paper = paper; }
  flush() {}
  get mark() { return `${this.base}/${this.buf.length}`; }

  push(chunk) {
    const joined = new Uint8Array(this.buf.length + chunk.length);
    joined.set(this.buf);
    joined.set(chunk, this.buf.length);
    this.buf = joined;
    this.run(false);
  }

  end() {
    this.run(true);
    if (this.items.length && !this.printed) this.onEvent({ type: 'note', text: 'A label was drawn but never printed: it has no P command.' });
  }

  run(last) {
    let pos = 0;
    while (pos < this.buf.length) {
      const used = this.command(this.buf.subarray(pos), this.base + pos, last);
      if (!used) break;
      pos += used;
    }
    this.base += pos;
    this.buf = this.buf.slice(pos);
  }

  log(raw, offset, name, detail = '', unknown = false) {
    if (this.commands.length >= MAX_COMMANDS) return;
    const shown = Array.from(raw.subarray(0, 16), hex).join(' ');
    this.commands.push({ offset, length: raw.length, hex: raw.length > 16 ? `${shown} …` : shown, name, detail, ...(unknown && { unknown }) });
  }

  add(item) {
    if (this.items.length < MAX_ITEMS) this.items.push(item);
    this.printed = false;
  }

  // Handles the command at the start of buf and returns how many bytes it used, or 0 to wait for more.
  command(buf, at, last) {
    if (buf[0] === 0x0a || buf[0] === 0x0d) return 1;
    const head = String.fromCharCode(...buf.subarray(0, 48));
    if (!last && buf.length < 48 && (head.startsWith('GW') || head === 'G') && !/^GW(\s*\d+\s*,){4}/.test(head) && !head.includes('\n')) return 0;
    const graphic = /^GW\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,/.exec(head);
    if (graphic) return this.graphic(buf, at, last, graphic);

    let end = buf.indexOf(0x0a);
    if (end < 0) {
      if (!last && buf.length <= MAX_LINE) return 0;
      end = buf.length;
    }
    let stop = end;
    if (stop && buf[stop - 1] === 0x0d) stop--;
    const raw = buf.subarray(0, stop);
    const line = Array.from(raw.subarray(0, MAX_LINE), (b) => String.fromCharCode(b)).join('');

    const stored = /^GM"[^"]*"(\d{1,8})\s*$/.exec(line);
    if (stored && Number(stored[1]) <= MAX_DATA) {
      const total = end + 1 + Number(stored[1]);
      if (buf.length < total && !last) return 0;
      this.log(raw, at, 'Store graphic', 'stored graphics are not drawn yet', true);
      return Math.min(total, buf.length);
    }
    const [name, detail, unknown, apply] = this.line(line);
    this.log(raw, at, name, detail, unknown);
    apply?.(raw, at);
    return Math.min(end + 1, buf.length);
  }

  graphic(buf, at, last, match) {
    const [x, y, widthBytes, height] = match.slice(1).map(Number);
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
    if (widthBytes > 1024 || height > 30000) {
      this.log(buf.subarray(0, start + size), at, 'Image', 'too large to draw', true);
      return start + size;
    }
    this.log(buf.subarray(0, start + size), at, 'Image', `${widthBytes * 8}×${height} at ${x}, ${y}`);
    // In GW a set bit is blank and a clear bit burns a dot, the reverse of ESC/POS.
    if (size) this.add({ type: 'bitmap', x, y, w: widthBytes * 8, h: height, bits: base64(buf.slice(start, start + size).map((b) => ~b)) });
    return start + size;
  }

  decode(text) {
    return Array.from(text, (c) => (c < '\x80' ? c : this.page?.[c.charCodeAt(0) - 128] ?? '?')).join('');
  }

  line(line) {
    const c = line[0];
    const rest = line.slice(1);
    const parts = split(rest);
    const bad = (name) => [name, 'could not read this command', true];
    if (c === '\x1b') return ['Printer setting', line.replace(/\x1b/g, ''), false];
    if (c === ';') return ['Comment', rest.trim(), false];
    if (line === 'N') return ['Clear label', '', false, () => { this.items = []; }];

    if (c === 'q') {
      const n = numbers(parts);
      return n ? ['Label width', `${n[0]} dots`, false, () => { this.formWidth = n[0]; this.reference = null; }] : bad('Label width');
    }
    if (c === 'Q') {
      const n = numbers(parts.slice(0, 1));
      return n ? ['Label height', `${n[0]} dots, gap ${parts[1] ?? ''}`, false, () => { this.formHeight = n[0]; }] : bad('Label height');
    }
    if (c === 'R') {
      const n = numbers(parts);
      return n?.length === 2 ? ['Reference point', n.join(', '), false, () => { this.reference = n; }] : bad('Reference point');
    }
    if (c === 'I') {
      const page = CODE_PAGE[parts[1]];
      const table = page && codePage(page);
      return ['Character set', page ?? String(parts[1]), !table, () => { if (table) this.page = table; }];
    }
    if (c === 'A') return this.textCommand(parts) ?? bad('Text');
    if (c === 'B') return this.barcodeCommand(parts) ?? bad('Barcode');
    if (c === 'b') return this.codeCommand(parts) ?? bad('2D code');
    if (c === 'L' && 'OWE'.includes(line[1] ?? '-')) {
      const n = numbers(split(line.slice(2)));
      const name = { O: 'Line', W: 'White line', E: 'Inverting line' }[line[1]];
      return n?.length === 4 ? [name, `${n[2]}×${n[3]} at ${n[0]}, ${n[1]}`, false, () => this.add({ type: 'rect', mode: line[1], x: n[0], y: n[1], w: n[2], h: n[3] })] : bad(name);
    }
    if (line.startsWith('LS')) {
      const n = numbers(split(line.slice(2)));
      return n?.length === 5 ? ['Diagonal line', n.join(', '), false, () => this.add({ type: 'diagonal', x: n[0], y: n[1], t: n[2], x2: n[3], y2: n[4] })] : bad('Diagonal line');
    }
    if (c === 'X') {
      const n = numbers(parts);
      return n?.length === 5 ? ['Box', n.join(', '), false, () => this.add({ type: 'box', x: n[0], y: n[1], t: n[2], x2: n[3], y2: n[4] })] : bad('Box');
    }
    const print = /^P(A?)(\d{1,5})?(?:,(\d{1,5}))?$/.exec(line.trim());
    if (print && (print[1] || print[2])) {
      const copies = Math.max(1, Number(print[2] ?? 1) * Number(print[3] ?? 1));
      return ['Print', copies === 1 ? '1 copy' : `${copies} copies`, false, (raw, at) => this.print(copies, at)];
    }
    const setting = SETTINGS.find(([, pattern]) => pattern.test(line.trim()));
    if (setting) return [setting[0], rest.trim(), false];
    return ['Unknown command', line.slice(0, 40), true];
  }

  textCommand(parts) {
    const n = numbers([...parts.slice(0, 3), ...parts.slice(4, 6)]);
    const [font, mode, data] = [parts[3], parts[6], parts[7]];
    if (!n || n[2] < 0 || n[2] > 3 || !/^[NR]$/.test(mode) || data === undefined) return null;
    const known = font in LABEL_FONTS[203];
    const problem = !data.text && data.text !== '' ? 'variables are not supported yet' : known ? '' : `font ${font} is not built in, drawn with font 3`;
    const text = this.decode(data.text ?? String(data));
    const item = { type: 'text', x: n[0], y: n[1], turn: n[2], font: known ? font : '3', sx: Math.max(1, Math.min(n[3], 24)), sy: Math.max(1, Math.min(n[4], 24)), invert: mode === 'R', text };
    return ['Text', problem ? `${text.slice(0, 80)} (${problem})` : text.slice(0, 80), problem !== '', () => this.add(item)];
  }

  barcodeCommand(parts) {
    const n = numbers([...parts.slice(0, 3), ...parts.slice(4, 7)]);
    const [type, show, data] = [parts[3], parts[7], parts[8]];
    if (!n || n[2] < 0 || n[2] > 3 || data?.text === undefined) return null;
    const sym = SYMBOL[type];
    let value = data.text;
    if (sym === 'CODE128') {
      const pairs = /^(\d\d)+$/.test(value) && (type === '1C' || (type === '1' && value.length >= 4));
      value = pairs ? '{C' + value.match(/../g).map((p) => String.fromCharCode(Number(p))).join('') : (type === '1A' ? '{A' : '{B') + value.replaceAll('{', '{{');
    }
    const item = { type: 'bars', x: n[0], y: n[1], turn: n[2], sym: sym ?? `type ${type}`, data: value, raw: data.text, module: Math.max(1, Math.min(n[3], 20)), height: n[5], text: show === 'B' };
    return ['Barcode', `${item.sym} ${data.text}`, !sym, () => this.add(item)];
  }

  codeCommand(parts) {
    const n = numbers(parts.slice(0, 2));
    const data = parts.at(-1);
    if (!n || data?.text === undefined) return null;
    if (parts[2] === 'P') return ['PDF417', `${data.text.slice(0, 80)} (size options are not read, drawn at default size)`, false, () => this.add({ type: 'code', kind: 'PDF417', x: n[0], y: n[1], data: data.text })];
    if (parts[2] !== 'Q') return ['2D code', `type ${parts[2]} is not drawn yet`, true];
    const opts = parts.slice(3, -1).filter((p) => typeof p === 'string');
    const size = Number(opts.find((p) => /^s\d+$/.test(p))?.slice(1) ?? 3);
    const ec = opts.find((p) => /^e[LMQH]$/.test(p))?.[1] ?? 'M';
    return ['QR code', data.text.slice(0, 80), false, () => this.add({ type: 'code', x: n[0], y: n[1], size: Math.max(1, Math.min(size, 99)), ec, data: data.text })];
  }

  print(copies, at) {
    const { paper } = this;
    const loaded = paper.labelDots ? paper : null;
    const width = loaded?.dots ?? Math.max(8, Math.min(this.formWidth ?? paper.dots, 4000));
    const height = loaded?.labelDots ?? Math.max(8, Math.min(this.formHeight ?? width, 12000));
    if (loaded) {
      const off = (form, real) => form !== null && Math.abs(form - real) > 12;
      if (off(this.formWidth, width) || off(this.formHeight, height)) {
        this.log(new Uint8Array(0), at, 'Wrong label size', `the job is for ${this.formWidth ?? '?'}×${this.formHeight ?? '?'} dots, the loaded label is ${width}×${height} at ${paper.dpi} dpi`, true);
      }
    }
    // With q the printer centres the form on the label, unless R places it.
    const [left, top] = this.reference ?? [this.formWidth === null ? 0 : Math.trunc((width - this.formWidth) / 2), 0];
    this.onReceipt({ width, label: height, dpi: paper.dpi ?? 203, cut: null, drawing: true, left, top, copies, items: this.items.slice(), commands: this.commands });
    this.commands = [];
    this.printed = true;
  }
}
