// Streaming ESC/POS decoder. Runs unchanged in Node and in the browser.
// Feed it bytes with push(); it calls back with receipts, status replies and events.
import { CODE_PAGES } from './codepages.js';

const NEED = Symbol('need more bytes');
const MAX_DATA = 8 * 1024 * 1024;
const MAX_ITEMS = 5000;
const MAX_COMMANDS = 5000;
const FONTS = { A: { w: 12, h: 24 }, B: { w: 9, h: 17 } };
const EC = { 48: 'L', 49: 'M', 50: 'Q', 51: 'H' };
const SYMBOLOGY = ['UPC-A', 'UPC-E', 'EAN13', 'EAN8', 'CODE39', 'ITF', 'CODABAR', 'CODE93', 'CODE128'];

// ESC R n: what each country prints in place of # $ @ [ \ ] ^ ` { | } ~
const INTL_FROM = '#$@[\\]^`{|}~';
const INTL = [
  '#$@[\\]^`{|}~', '#$à°ç§^`éùè¨', '#$§ÄÖÜ^`äöüß', '£$@[\\]^`{|}~', '#$@ÆØÅ^`æøå~',
  '#¤ÉÄÖÅÜéäöåü', '#$@°\\é^ùàòèì', '₧$@¡Ñ¿^`¨ñ}~', '#$@[¥]^`{|}~', '#¤ÉÆØÅÜéæøåü',
  '#$ÉÆØÅÜéæøåü', '₧$á¡Ñ¿é`íñóú', '#$á¡Ñ¿éüíñóú', '#$@[₩]^`{|}~',
];

export function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const hex = (n) => n.toString(16).toUpperCase().padStart(2, '0');
const latin1 = (bytes) => Array.from(bytes, (b) => String.fromCharCode(b)).join('');
const u16 = (lo, hi) => lo + hi * 256;

function isWide(ch) {
  const c = ch.codePointAt(0);
  return (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) || c >= 0x1f300;
}

export class Decoder {
  constructor({ width = 576, paper = { dots: width }, model = null, encoding = null, state = { paper: 'ok', cover: 'closed' }, onReceipt, onReply, onEvent } = {}) {
    this.nextPaper = paper;
    this.model = model;
    this.encoding = encoding;
    this.state = state;
    this.onReceipt = onReceipt ?? (() => {});
    this.onReply = onReply ?? (() => {});
    this.onEvent = onEvent ?? (() => {});
    this.buf = new Uint8Array(0);
    this.base = 0; // absolute offset of buf[0]
    this.asb = 0;
    this.textDecoder = encoding ? new TextDecoder(encoding) : null;
    this.startReceipt();
    this.reset();
  }

  reset() {
    Object.assign(this, {
      align: 0, bold: false, underline: 0, invert: false, upside: false, font: 'A',
      sx: 1, sy: 1, spacing: 30, charSpace: 0, left: 0, area: this.paperWidth,
      codePage: 0, intl: 0, tabs: null, bcHeight: 162, bcWidth: 3, hri: 0,
      qrSize: 3, qrEc: 'L', qrData: '', symData: '', graphic: null, downloaded: null, pageMode: false,
      pdf: { columns: 0, rows: 0, module: 3, rowHeight: 3, level: null, data: '' }, rotate: false, page: null,
    });
    this.line = [];
    this.x = 0;
  }

  startReceipt() {
    this.items = [];
    this.commands = [];
    this.loadPaper();
  }

  loadPaper() {
    if (!this.nextPaper) return;
    this.paper = this.nextPaper;
    this.nextPaper = null;
    this.paperWidth = this.paper.dots;
    this.left = 0;
    this.area = this.paperWidth;
  }

  // Blank labels before the first ink are not kept, so a stream of form feeds cannot pile up.
  nextLabel() {
    if (!this.paper.labelDots) return;
    if (this.inked) this.add({ type: 'page' });
    else this.items = [];
  }

  // A receipt already being printed finishes on the paper it started on.
  setPaper(paper) {
    this.nextPaper = paper;
    if (!this.inked && !this.line.length && !this.buf.length) this.loadPaper();
  }

  get inked() {
    return this.items.some((i) => i.type !== 'feed' && i.type !== 'page');
  }

  // --- input -------------------------------------------------------------

  push(chunk) {
    if (this.buf.length) {
      const joined = new Uint8Array(this.buf.length + chunk.length);
      joined.set(this.buf);
      joined.set(chunk, this.buf.length);
      this.buf = joined;
    } else {
      this.buf = chunk;
    }
    this.pos = 0;
    while (this.pos < this.buf.length) {
      const start = this.pos;
      try {
        this.step(start);
      } catch (e) {
        if (e !== NEED) throw e;
        this.pos = start;
        break;
      }
    }
    this.base += this.pos;
    this.buf = this.buf.slice(this.pos);
  }

  end() {
    this.flushText();
    if (this.buf.length) {
      this.log(this.buf, this.base, 'Incomplete command', `${this.buf.length} bytes left when the connection closed`, true);
      this.buf = new Uint8Array(0);
    }
    if (this.line.length) this.newline();
    this.finish(null);
  }

  // Ends the current receipt without a cut, unless a command is half received.
  flush() {
    if (this.buf.length) return;
    this.flushText();
    if (this.line.length) this.newline();
    this.finish(null);
  }

  // Changes when something new is on the paper.
  get mark() { return `${this.items.length}/${this.line.length}/${this.x}`; }

  byte() {
    if (this.pos >= this.buf.length) throw NEED;
    return this.buf[this.pos++];
  }

  take(n) {
    if (n > MAX_DATA) return null;
    if (this.pos + n > this.buf.length) throw NEED;
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  log(raw, offset, name, detail = '', unknown = false) {
    if (this.commands.length >= MAX_COMMANDS) return;
    const shown = Array.from(raw.subarray(0, 16), hex).join(' ');
    this.commands.push({ offset, length: raw.length, hex: raw.length > 16 ? shown + ' …' : shown, name, detail, ...(unknown && { unknown }) });
  }

  step(start) {
    const b = this.byte();
    if (b >= 0x20 && b !== 0x7f) return this.text(b, start);
    const at = this.base + start;
    // A command mutates state only after it has read all its bytes, so a retry is safe.
    const result = this.control(b);
    let [name, detail, unknown, after] = result;
    // A command for hardware this model does not have. A real one ignores it.
    if (name === 'Cut' && this.model?.cutter === false) [detail, unknown, after] = [`this printer has no cutter, so the paper is torn off here`, true, () => this.finish(null)];
    if (name === 'Open drawer' && this.model?.drawer === false) [detail, unknown, after] = ['this printer has no cash drawer port', true, null];
    this.flushText();
    this.log(this.buf.subarray(start, this.pos), at, name, detail, unknown);
    after?.();
  }

  // --- text --------------------------------------------------------------

  text(b, start) {
    const last = this.commands.at(-1);
    const at = this.base + start;
    if (last?.name === 'Text' && last.offset + last.length === at) last.length++;
    else this.log(Uint8Array.of(b), at, 'Text');
    const entry = this.commands.at(-1);
    const mine = entry?.name === 'Text' && entry.offset + entry.length === at + 1 ? entry : null;
    if (mine && mine.length > 1) mine.hex = mine.length <= 16 ? `${mine.hex} ${hex(b)}` : mine.length === 17 ? `${mine.hex} …` : mine.hex;
    // Runs of real "?" bytes, even one per line, mean the sender could not encode its
    // letters. Windows' Generic / Text Only driver does this to Kurdish, Arabic, Chinese and more.
    if (b === 0x3f) this.questions = (this.questions ?? 0) + 1;
    else if (b !== 0x20) this.questions = 0;
    if (this.questions === 4 && mine) {
      mine.unknown = true;
      mine.detail = 'lost letters: the program or driver sent "?" in place of letters it could not encode';
      if (!this.warnedQuestions) {
        this.warnedQuestions = true;
        this.onEvent({ type: 'note', text: 'The letters arrived as "?" marks, so the program or its driver lost them before sending. Plain-text drivers such as Generic / Text Only ("tillroll raw" on Windows) cannot send Kurdish, Arabic or other non-Western text. Print to the "tillroll" printer instead, which receives the page as an image.' });
      }
    }

    let out;
    if (this.textDecoder) out = this.textDecoder.decode(Uint8Array.of(b), { stream: true });
    else if (b < 0x80) {
      const i = INTL_FROM.indexOf(String.fromCharCode(b));
      out = i >= 0 ? (INTL[this.intl] ?? INTL[0])[i] : String.fromCharCode(b);
    } else out = (CODE_PAGES[this.codePage] ?? CODE_PAGES[0])[1][b - 128];
    for (const ch of out) this.glyph(ch);
    if (mine && mine.detail.length < 80) mine.detail += out;
    // Printers draw text one character per cell, so these scripts come out unjoined on paper too.
    if (!this.warnedJoined && /[֐-ࣿיִ-ﻼ]/.test(out)) {
      this.warnedJoined = true;
      this.onEvent({ type: 'note', text: 'Arabic, Kurdish or Hebrew letters are shown unjoined, one per cell, and a real printer prints them the same way. To print joined letters, send the text as an image.' });
    }
  }

  flushText() {
    if (!this.textDecoder) return;
    for (const ch of this.textDecoder.decode()) this.glyph(ch);
  }

  glyph(ch) {
    const f = FONTS[this.font];
    const cw = (isWide(ch) ? f.w * 2 : f.w) * this.sx;
    if (this.x + cw > this.area && this.x > 0) this.newline();
    const style = {
      bold: this.bold, underline: this.underline, invert: this.invert, upside: this.upside,
      font: this.font, sx: this.sx, sy: this.sy, space: this.charSpace * this.sx, rotate: this.rotate,
    };
    const prev = this.line.at(-1);
    const same = prev?.text !== undefined && prev.end === this.x && Object.keys(style).every((k) => prev[k] === style[k]);
    if (same) prev.text += ch;
    else this.line.push({ x: this.x, text: ch, h: f.h * this.sy, ...style });
    this.x += cw + style.space;
    this.line.at(-1).end = this.x;
  }

  newline(extra = 0) {
    const tallest = this.line.reduce((m, r) => Math.max(m, r.h), 0);
    const height = Math.max(this.spacing, tallest);
    const prev = this.sink.at(-1);
    if (this.line.length) {
      this.add({ type: 'line', height, ink: tallest, width: this.x, align: this.pageMode ? 0 : this.align, left: this.left, area: this.area, runs: this.line });
    } else if (prev?.type === 'feed') prev.dots += height;
    else this.add({ type: 'feed', dots: height });
    this.line = [];
    this.x = 0;
    if (extra > 0) this.feed(extra);
  }

  feed(dots) {
    if (this.line.length) this.newline(dots - this.spacing);
    else if (dots > 0) {
      const prev = this.sink.at(-1);
      if (prev?.type === 'feed') prev.dots += dots;
      else this.add({ type: 'feed', dots });
    }
  }

  block(item) {
    if (this.line.length) this.newline();
    this.add({ ...item, align: this.pageMode ? 0 : this.align, left: this.left, area: this.area });
  }

  add(item) {
    if (this.pageMode) {
      if (this.page.items.length < MAX_ITEMS) this.page.items.push(item);
      return;
    }
    this.items.push(item);
    if (this.items.length >= MAX_ITEMS) this.finish(null);
  }

  // Where new lines go: the receipt, or the page being composed in page mode.
  get sink() { return this.pageMode ? this.page.items : this.items; }

  // --- page mode -----------------------------------------------------------
  // Everything is composed in an area of the page, in one of four directions, then printed
  // as one block. Lines run along the area's width in that direction.

  enterPage() {
    if (this.pageMode) return;
    if (this.line.length) this.newline();
    this.page = { items: [], dir: 0, x: 0, y: 0, w: this.paperWidth, h: null, saved: [this.left, this.area, this.align] };
    this.pageMode = true;
    this.fitPage();
  }

  // Lines wrap at the area's width, which is its height when the direction is sideways.
  fitPage() {
    const { dir, w, h } = this.page;
    this.left = 0;
    this.area = dir % 2 ? h ?? this.paperWidth * 2 : w;
  }

  printPage(stay) {
    if (!this.pageMode) return;
    if (this.line.length) this.newline();
    const { items, dir, x, y, w, h } = this.page;
    this.page.items = [];
    if (!stay) this.leavePage();
    if (!items.length) return;
    // Straight onto the receipt, even when the page stays open for more.
    if (y) this.items.push({ type: 'feed', dots: y });
    this.items.push({ type: 'pagemode', dir, w, h: h ?? (dir % 2 ? this.paperWidth * 2 : null), items, align: 0, left: x, area: this.paperWidth - x });
    if (this.items.length >= MAX_ITEMS) this.finish(null);
  }

  leavePage() {
    if (!this.pageMode) return;
    [this.left, this.area, this.align] = this.page.saved;
    this.pageMode = false;
    this.page = null;
    this.line = [];
    this.x = 0;
  }

  finish(cut) {
    if (this.inked) {
      this.onReceipt({ width: this.paperWidth, ...(this.paper.labelDots && { label: this.paper.labelDots, dpi: this.paper.dpi }), cut, items: this.items, commands: this.commands });
      this.startReceipt();
    } else if (cut) this.items = [];
  }

  // --- status ------------------------------------------------------------

  reply(...bytes) {
    this.onReply(Uint8Array.from(bytes));
  }

  get offline() {
    return this.state.paper === 'out' || this.state.cover === 'open';
  }

  realtimeStatus(n) {
    const { paper, cover } = this.state;
    const base = 0x12;
    if (n === 1) return base | (this.offline ? 0x08 : 0);
    if (n === 2) return base | (cover === 'open' ? 0x04 : 0) | (paper === 'out' ? 0x20 : 0);
    if (n === 4) return base | (paper !== 'ok' ? 0x0c : 0) | (paper === 'out' ? 0x60 : 0);
    return base;
  }

  paperStatus() {
    return this.state.paper === 'out' ? 0x0f : this.state.paper === 'low' ? 0x03 : 0x00;
  }

  // Call when the simulated state changes: sends automatic status if the host asked for it.
  statusChanged() {
    if (this.asb) this.reply(0x10 | (this.offline ? 0x08 : 0) | (this.state.cover === 'open' ? 0x20 : 0), 0, this.paperStatus(), 0);
  }

  printerInfo(n) {
    const text = { 65: '1.0', 66: this.model?.brand ?? 'tillroll', 67: this.model?.name ?? 'Virtual', 68: '000001' }[n];
    if (text) this.reply(0x5f, ...Array.from(text, (c) => c.charCodeAt(0)), 0);
    else this.reply(n === 1 || n === 49 ? 0x20 : 0x02);
  }

  // --- commands ----------------------------------------------------------
  // Each returns [name, detail, unknown?, apply?]. apply runs after the command is logged.

  control(b) {
    switch (b) {
      case 0x09: return ['Tab', '', false, () => this.tab()];
      case 0x0a: return ['Line feed', '', false, () => this.newline()];
      case 0x0c: return this.pageMode ? ['Print page', 'and back to standard mode', false, () => this.printPage(false)] : ['Form feed', '', false, () => { if (this.line.length) this.newline(); this.nextLabel(); }];
      case 0x0d: return ['Carriage return', 'ignored'];
      case 0x10: return this.dle();
      case 0x18: return ['Cancel', this.pageMode ? 'clears the page' : '', false, () => { this.line = []; this.x = 0; if (this.pageMode) this.page.items = []; }];
      case 0x1b: return this.esc();
      case 0x1c: return this.fs();
      case 0x1d: return this.gs();
      case 0x00: return ['NUL', 'ignored'];
      default: return ['Unknown byte', `0x${hex(b)}`, true];
    }
  }

  tab() {
    const unit = FONTS[this.font].w;
    const stops = this.tabs ?? Array.from({ length: 12 }, (_, i) => (i + 1) * 8);
    const next = stops.map((s) => s * unit).find((s) => s > this.x);
    if (next !== undefined && next < this.area) this.x = next;
  }

  dle() {
    const c = this.byte();
    if (c === 0x04) {
      const n = this.byte();
      if (n === 7 || n === 8) this.byte();
      return ['Status request', `DLE EOT ${n}`, false, () => this.reply(this.realtimeStatus(n))];
    }
    if (c === 0x05) return ['Real-time request', `DLE ENQ ${this.byte()}`];
    if (c === 0x14) {
      const fn = this.byte();
      if (fn === 1) {
        const [pin] = this.take(2);
        return ['Open drawer', `pin ${pin ? 5 : 2}, real time`, false, () => this.onEvent({ type: 'drawer', pin: pin ? 5 : 2 })];
      }
      this.take(fn === 8 ? 7 : 2);
      return ['Real-time command', `DLE DC4 ${fn}`];
    }
    return ['Unknown DLE', `0x${hex(c)}`, true];
  }

  esc() {
    const c = String.fromCharCode(this.byte());
    const set = (name, key, value, detail = String(value)) => [name, detail, false, () => { this[key] = value; }];
    switch (c) {
      case '@': return ['Initialize', '', false, () => this.reset()];
      case '!': {
        const n = this.byte();
        return ['Print mode', `0x${hex(n)}`, false, () => {
          this.font = n & 1 ? 'B' : 'A';
          this.bold = !!(n & 8);
          this.sy = n & 16 ? 2 : 1;
          this.sx = n & 32 ? 2 : 1;
          this.underline = n & 128 ? 1 : 0;
        }];
      }
      case 'a': { const n = this.byte() & 3; return set('Align', 'align', n === 3 ? 0 : n, ['left', 'center', 'right', 'left'][n]); }
      case 'E': { const v = !!(this.byte() & 1); return set('Bold', 'bold', v, v ? 'on' : 'off'); }
      case 'G': { const v = !!(this.byte() & 1); return set('Double strike', 'bold', v, v ? 'on' : 'off'); }
      case '-': { const n = this.byte() & 3; return set('Underline', 'underline', n); }
      case '{': { const v = !!(this.byte() & 1); return set('Upside down', 'upside', v, v ? 'on' : 'off'); }
      case 'M': { const f = this.byte() & 1 ? 'B' : 'A'; return set('Font', 'font', f); }
      case 'R': return set('International characters', 'intl', this.byte());
      case 't': {
        const n = this.byte();
        const known = CODE_PAGES[n];
        return ['Code page', known ? `${n} (${known[0]})` : `${n} is not supported, using cp437`, !known, () => { this.codePage = n; }];
      }
      case '2': return set('Line spacing', 'spacing', 30, 'default');
      case '3': return set('Line spacing', 'spacing', this.byte());
      case ' ': return set('Character spacing', 'charSpace', this.byte());
      case 'd': { const n = this.byte(); return ['Feed lines', String(n), false, () => this.feed(n * this.spacing)]; }
      case 'J': { const n = this.byte(); return ['Feed dots', String(n), false, () => this.feed(n)]; }
      case 'e': case 'K': return ['Reverse feed', `${this.byte()}, ignored`];
      case '$': { const n = u16(this.byte(), this.byte()); return ['Horizontal position', String(n), false, () => { this.x = Math.min(n, this.area); }]; }
      case '\\': {
        let n = u16(this.byte(), this.byte());
        if (n > 32767) n -= 65536;
        return ['Move horizontally', String(n), false, () => { this.x = Math.max(0, Math.min(this.x + n, this.area)); }];
      }
      case 'D': {
        const tabs = [];
        for (let i = 0; i < 33; i++) {
          const n = this.byte();
          if (n === 0) break;
          tabs.push(n);
        }
        return set('Tab stops', 'tabs', tabs, tabs.join(', ') || 'cleared');
      }
      case 'p': {
        const [pin] = this.take(3);
        const p = pin & 1 ? 5 : 2;
        return ['Open drawer', `pin ${p}`, false, () => this.onEvent({ type: 'drawer', pin: p })];
      }
      case 'B': { const [n] = this.take(2); return ['Beep', `${n} times`, false, () => this.onEvent({ type: 'beep', times: n })]; }
      case '*': return this.columnImage();
      case 'i': return ['Cut', 'full', false, () => this.cut('full')];
      case 'm': return ['Cut', 'partial', false, () => this.cut('partial')];
      case 'L': return ['Page mode', '', false, () => this.enterPage()];
      case 'S': return ['Standard mode', this.pageMode ? 'the unprinted page is dropped' : '', false, () => this.leavePage()];
      case '': return ['Print page', 'and stay in page mode', !this.pageMode, () => this.printPage(true)];
      case 'W': {
        const [x0, x1, y0, y1, w0, w1, h0, h1] = this.take(8);
        const [x, y, w, h] = [u16(x0, x1), u16(y0, y1), u16(w0, w1), u16(h0, h1)];
        return ['Page area', `${w}×${h} at ${x}, ${y}`, !this.pageMode, () => {
          if (!this.pageMode || !w || !h) return;
          Object.assign(this.page, { x: Math.min(x, this.paperWidth - 8), y: Math.min(y, 4000), w: Math.min(w, this.paperWidth - Math.min(x, this.paperWidth - 8)), h: Math.min(h, 8000) });
          this.fitPage();
        }];
      }
      case 'T': {
        const n = this.byte() & 3;
        const name = ['left to right', 'bottom to top', 'right to left, upside down', 'top to bottom'][n];
        return ['Page direction', this.pageMode ? name : `${name}, only used in page mode`, false, () => { if (this.pageMode) { this.page.dir = n; this.fitPage(); } }];
      }
      case 'V': {
        const n = this.byte() & 3;
        return ['Rotate 90°', n ? 'on' : 'off', false, () => { this.rotate = n === 1 || n === 2; }];
      }
      case '&': {
        const y = this.byte();
        const [c1, c2] = this.take(2);
        for (let i = c1; i <= c2; i++) this.take(y * this.byte());
        return ['Define characters', 'ignored'];
      }
      case '(': { const fn = this.byte(); const n = u16(this.byte(), this.byte()); this.take(n); return ['Extended command', `ESC ( ${String.fromCharCode(fn)}, ignored`]; }
      case 'c': this.take(2); return ['Panel and sensor setup', 'ignored'];
      case '%': case '=': case '?': case 'r': case 'U': case 'u': case '8':
        return ['Ignored', `ESC ${c} ${this.byte()}`];
      case 'v': return ['Paper status', '', false, () => this.reply(this.paperStatus())];
      case 'Z': case '<': return ['Ignored', `ESC ${c}`];
      default: return ['Unknown ESC', `0x${hex(c.charCodeAt(0))}`, true];
    }
  }

  fs() {
    const c = String.fromCharCode(this.byte());
    switch (c) {
      case '&': case '.': return ['Kanji mode', c === '&' ? 'on' : 'off'];
      case '!': case '-': case 'W': return ['Kanji style', `FS ${c} ${this.byte()}, ignored`];
      case 'C': return ['Kanji code system', `${this.byte()}, use --encoding instead`];
      case 'S': this.take(2); return ['Kanji spacing', 'ignored'];
      case '?': this.take(2); return ['Cancel characters', 'ignored'];
      case '2': this.take(74); return ['Define character', 'ignored'];
      case 'p': { const [n] = this.take(2); return ['Stored image', `#${n}, not available here`, true]; }
      case 'g': {
        const kind = this.byte();
        this.take(5);
        const n = u16(this.byte(), this.byte());
        if (kind === 0x31) this.take(n);
        return ['User memory', 'ignored'];
      }
      case 'q': {
        const n = this.byte();
        for (let i = 0; i < n; i++) {
          const size = u16(this.byte(), this.byte()) * u16(this.byte(), this.byte()) * 8;
          if (!this.take(size)) return ['Define stored image', `${size} bytes is too large`, true];
        }
        return ['Define stored images', `${n}, not kept`];
      }
      case '(': { this.byte(); const n = u16(this.byte(), this.byte()); this.take(n); return ['Extended command', 'FS (, ignored']; }
      default: return ['Unknown FS', `0x${hex(c.charCodeAt(0))}`, true];
    }
  }

  gs() {
    const c = String.fromCharCode(this.byte());
    const set = (name, key, value, detail = String(value)) => [name, detail, false, () => { this[key] = value; }];
    switch (c) {
      case '!': {
        const n = this.byte();
        const sx = ((n >> 4) & 7) + 1;
        const sy = (n & 7) + 1;
        return ['Text size', `${sx}×${sy}`, false, () => { this.sx = sx; this.sy = sy; }];
      }
      case 'B': { const v = !!(this.byte() & 1); return set('Inverse', 'invert', v, v ? 'on' : 'off'); }
      case 'V': {
        const m = this.byte();
        const kind = m % 2 === 0 && m !== 66 && m !== 98 && m !== 104 ? 'full' : m === 65 || m === 97 || m === 103 ? 'full' : 'partial';
        if (m >= 65) {
          const n = this.byte();
          return ['Cut', `${kind}, after feeding ${n}`, false, () => { if (n) this.feed(n); this.cut(kind); }];
        }
        return ['Cut', kind, false, () => this.cut(kind)];
      }
      case 'L': { const n = u16(this.byte(), this.byte()); return ['Left margin', String(n), false, () => { this.left = Math.min(n, this.paperWidth - 24); this.area = Math.min(this.area, this.paperWidth - this.left); }]; }
      case 'W': { const n = u16(this.byte(), this.byte()); return ['Print area width', String(n), false, () => { this.area = Math.max(24, Math.min(n, this.paperWidth - this.left)); }]; }
      case 'h': return set('Barcode height', 'bcHeight', Math.max(1, this.byte()));
      case 'w': return set('Barcode width', 'bcWidth', Math.max(1, Math.min(this.byte(), 8)));
      case 'H': return set('Barcode text', 'hri', this.byte() & 3);
      case 'f': return ['Barcode font', String(this.byte())];
      case 'k': return this.barcode();
      case 'v': return this.rasterImage();
      case '(': return this.gsParen();
      case '8': {
        if (this.byte() !== 0x4c) return ['Unknown GS 8', '', true];
        const n = u16(this.byte(), this.byte()) + u16(this.byte(), this.byte()) * 65536;
        const data = this.take(n);
        return data ? this.graphics(data) : ['Graphic', `${n} bytes is too large`, true];
      }
      case '*': {
        const x = this.byte();
        const y = this.byte();
        const data = this.take(x * y * 8);
        const bits = columnsToRows(data, x * 8, y * 8);
        return ['Define image', `${x * 8}×${y * 8}`, false, () => { this.downloaded = { w: x * 8, h: y * 8, bits }; }];
      }
      case '/': {
        const m = this.byte() & 3;
        return ['Print defined image', '', !this.downloaded, () => {
          if (this.downloaded) this.block({ type: 'image', ...this.downloaded, sx: m & 1 ? 2 : 1, sy: m & 2 ? 2 : 1 });
        }];
      }
      case 'I': { const n = this.byte(); return ['Printer info request', String(n), false, () => this.printerInfo(n)]; }
      case 'r': { const n = this.byte(); return ['Status request', `GS r ${n}`, false, () => this.reply(n === 1 || n === 49 ? this.paperStatus() : 0)]; }
      case 'a': { const n = this.byte(); return ['Automatic status', n ? 'on' : 'off', false, () => { this.asb = n; this.statusChanged(); }]; }
      case 'T': this.byte(); return ['Go to line start', '', false, () => { this.line = []; this.x = 0; }];
      case 'P': this.take(2); return ['Motion units', 'ignored'];
      case '$': case '\\': {
        const [lo, hi] = this.take(2);
        let n = u16(lo, hi);
        if (c === '\\' && n > 32767) n -= 65536;
        const how = c === '$' ? 'to' : 'by';
        return ['Vertical position', this.pageMode ? `${how} ${n}` : `${how} ${n}, only used in page mode`, false, () => {
          if (!this.pageMode) return;
          if (this.line.length) this.newline();
          this.page.items.push(c === '$' ? { type: 'pos', y: n } : { type: 'pos', by: n });
        }];
      }
      case '^': this.take(3); return ['Run macro', 'ignored'];
      case 'z': this.take(3); return ['Online recovery', 'ignored'];
      case 'Q': {
        if (this.byte() !== 0x30) return ['Unknown GS Q', '', true];
        this.byte();
        const x = u16(this.byte(), this.byte());
        const y = u16(this.byte(), this.byte());
        if (!this.take(x * y)) return ['Image', 'too large', true];
        return ['Variable image', 'ignored', true];
      }
      case 'g': this.take(4); return ['Maintenance counter', 'ignored'];
      case 'C': { const m = this.byte(); this.take(m === 0x31 ? 6 : 2); return ['Counter setup', 'ignored']; }
      case 'E': case 'b': case 'j': case '"': return ['Ignored', `GS ${c} ${this.byte()}`];
      case ':': case 'c': case 'F': return ['Ignored', `GS ${c}`];
      default: return ['Unknown GS', `0x${hex(c.charCodeAt(0))}`, true];
    }
  }

  cut(kind) {
    if (this.line.length) this.newline();
    this.finish(kind);
  }

  columnImage() {
    const m = this.byte();
    const n = u16(this.byte(), this.byte());
    const rows = m >= 32 ? 24 : 8;
    const data = this.take(n * (rows / 8));
    const img = { w: n, h: rows, bits: columnsToRows(data, n, rows) };
    const sx = m === 0 || m === 32 ? 2 : 1;
    const sy = rows === 8 ? 3 : 1;
    return ['Column image', `${n}×${rows}`, false, () => {
      if (!n) return;
      this.line.push({ x: this.x, h: rows * sy, img, sx, sy, end: this.x + n * sx });
      this.x += n * sx;
    }];
  }

  rasterImage() {
    if (this.byte() !== 0x30) return ['Unknown GS v', '', true];
    const m = this.byte() & 3;
    const wb = u16(this.byte(), this.byte());
    const h = u16(this.byte(), this.byte());
    const data = this.take(wb * h);
    if (!data) return ['Raster image', `${wb * 8}×${h} is too large`, true];
    const bits = base64(data);
    return ['Raster image', `${wb * 8}×${h}`, false, () => {
      if (wb && h) this.block({ type: 'image', w: wb * 8, h, bits, sx: m & 1 ? 2 : 1, sy: m & 2 ? 2 : 1 });
    }];
  }

  barcode() {
    const m = this.byte();
    let data;
    if (m <= 6) {
      const out = [];
      for (;;) {
        const b = this.byte();
        if (b === 0 || out.length >= 255) break;
        out.push(b);
      }
      data = latin1(out);
    } else if (m >= 65 && m <= 79) data = latin1(this.take(this.byte()));
    else return ['Unknown barcode', `type ${m}`, true];
    const sym = SYMBOLOGY[m <= 6 ? m : m - 65] ?? `type ${m}`;
    return ['Barcode', `${sym} ${data}`, false, () =>
      this.block({ type: 'barcode', sym, data, height: this.bcHeight, module: this.bcWidth, hri: this.hri })];
  }

  gsParen() {
    const fn = String.fromCharCode(this.byte());
    const n = u16(this.byte(), this.byte());
    const data = this.take(n);
    if (fn === 'L') return this.graphics(data);
    if (fn === 'k') return this.symbol(data);
    return ['Extended command', `GS ( ${fn}, ignored`];
  }

  graphics(d) {
    const fn = d[1];
    if (fn === 112 && d.length >= 10) {
      const [, , , sx, sy] = d;
      const w = u16(d[6], d[7]);
      const h = u16(d[8], d[9]);
      const rowBytes = Math.ceil(w / 8);
      const data = d.slice(10, 10 + rowBytes * h);
      if (data.length < rowBytes * h) return ['Store graphic', `${w}×${h}, data is too short`, true];
      const bits = base64(data);
      return ['Store graphic', `${w}×${h}`, false, () => { this.graphic = { w, h, bits, sx: sx === 2 ? 2 : 1, sy: sy === 2 ? 2 : 1 }; }];
    }
    if (fn === 2 || fn === 50) {
      return ['Print graphic', '', !this.graphic, () => {
        if (this.graphic?.w && this.graphic.h) this.block({ type: 'image', ...this.graphic });
        this.graphic = null;
      }];
    }
    return ['Graphic function', `${fn}, ignored`, true];
  }

  // GS ( k with cn 48: PDF417 setup, data and print.
  pdf417(fn, d) {
    const pdf = this.pdf;
    const n = d[2] ?? 0;
    const set = (name, key, value, detail = String(value)) => [`PDF417 ${name}`, detail, false, () => { pdf[key] = value; }];
    if (fn === 65) return set('columns', 'columns', Math.min(n, 30), n ? String(n) : 'automatic');
    if (fn === 66) return set('rows', 'rows', n === 0 || (n >= 3 && n <= 90) ? n : 0, n ? String(n) : 'automatic');
    if (fn === 67) return set('module width', 'module', Math.max(2, Math.min(n, 8)));
    if (fn === 68) return set('row height', 'rowHeight', Math.max(2, Math.min(n, 8)));
    if (fn === 69) {
      // m 48: a fixed level 0-8. m 49: a share of the data, which the level nearest above it covers.
      const level = n === 48 ? Math.max(0, Math.min((d[3] ?? 49) - 48, 8)) : null;
      return set('error correction', 'level', level, level === null ? `${(d[3] ?? 1) * 10}% of the data` : `level ${level}`);
    }
    if (fn === 70) return ['PDF417 options', d[2] ? 'truncated, drawn as standard' : 'standard'];
    if (fn === 80) { const data = latin1(d.subarray(3)); return set('data', 'data', data, data.slice(0, 80)); }
    if (fn === 81) {
      return ['Print PDF417', '', !pdf.data, () => {
        if (pdf.data) this.block({ type: 'pdf417', data: pdf.data, columns: pdf.columns, rows: pdf.rows, level: pdf.level, module: pdf.module, rowHeight: pdf.module * pdf.rowHeight });
      }];
    }
    return ['PDF417 setup', `function ${fn}, ignored`];
  }

  symbol(d) {
    const [cn, fn] = d;
    if (cn === 48) return this.pdf417(fn, d);
    if (cn !== 49) {
      const name = cn === 48 ? 'PDF417' : `2D code ${cn}`;
      if (fn === 80) { const data = latin1(d.subarray(3)); return [`${name} data`, data, false, () => { this.symData = data; }]; }
      if (fn === 81) return [`Print ${name}`, 'shown as a placeholder', false, () => this.block({ type: 'barcode', sym: name, data: this.symData, height: 80, module: 2, hri: 0 })];
      return [`${name} setup`, 'ignored'];
    }
    if (fn === 67) { const s = Math.max(1, Math.min(d[2] ?? 3, 16)); return ['QR size', String(s), false, () => { this.qrSize = s; }]; }
    if (fn === 69) { const ec = EC[d[2]] ?? 'L'; return ['QR error correction', ec, false, () => { this.qrEc = ec; }]; }
    if (fn === 80) { const data = latin1(d.subarray(3)); return ['QR data', data, false, () => { this.qrData = data; }]; }
    if (fn === 81) {
      return ['Print QR', '', false, () => {
        if (this.qrData) this.block({ type: 'qr', data: this.qrData, size: this.qrSize, ec: this.qrEc });
      }];
    }
    return ['QR setup', `function ${fn}`];
  }
}

// Column-major image data (top bit first) to row-major, base64.
function columnsToRows(data, w, h) {
  const rowBytes = Math.ceil(w / 8);
  const colBytes = h / 8;
  const out = new Uint8Array(rowBytes * h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      if (data[x * colBytes + (y >> 3)] & (0x80 >> (y & 7))) out[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return base64(out);
}
