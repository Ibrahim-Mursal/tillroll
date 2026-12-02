// Picks the decoder for a job from its first bytes, then hands everything to it.
import { Decoder } from './decoder.js';
import { PplbDecoder, detect } from './pplb.js';
import { StarDecoder } from './star.js';
import { TsplDecoder, isTspl } from './tspl.js';
import { ZplDecoder, isZpl } from './zpl.js';

// A model's language may list several, such as 'pplb|zpl' for Zebras that read EPL and ZPL.
export const LANGUAGES = ['auto', 'escpos', 'pplb', 'tspl', 'zpl', 'star'];
const LABELS = new Set(['pplb', 'tspl', 'zpl']);

// Which language a job is in, from its first bytes, or null while it could still be several.
export function detectLanguage(bytes) {
  const text = Array.from(bytes.subarray(0, 512), (b) => String.fromCharCode(b)).join('');
  const zpl = isZpl(text);
  if (zpl) return 'zpl';
  const tspl = isTspl(text);
  if (tspl) return 'tspl';
  if (zpl === null || tspl === null) return null;
  return detect(bytes);
}

export class Printer {
  constructor({ language = 'auto', ...options }) {
    this.escpos = new Decoder(options);
    this.pplb = new PplbDecoder(options);
    this.tspl = new TsplDecoder(options);
    this.zpl = new ZplDecoder(options);
    // Star printers share ESC @ with ESC/POS, so Star is only used when the printer is a Star.
    this.star = new StarDecoder(options);
    this.head = new Uint8Array(0);
    this.allowed = language === 'auto' ? null : language.split('|').filter((l) => LANGUAGES.includes(l) && l !== 'auto');
    if (!this.allowed?.length) this.allowed = null;
    this.active = this.allowed?.length === 1 ? this[this.allowed[0]] : null;
  }

  // The language for a job, kept to the ones this printer reads.
  pick(language) {
    if (!language || !this.allowed || this.allowed.includes(language)) return language;
    return this.allowed[0];
  }

  // Whether this job is (or, with bytes still unprinted, will be) labels.
  isLabel(next = new Uint8Array(0)) {
    if (this.active) return this.active instanceof PplbDecoder;
    return LABELS.has(this.pick(detectLanguage(join(this.head, next))));
  }

  get mark() { return this.active ? this.active.mark : `?${this.head.length}`; }

  push(chunk) {
    if (this.active) return this.active.push(chunk);
    this.head = join(this.head, chunk);
    const language = this.pick(detectLanguage(this.head));
    if (language) this.start(language);
  }

  start(language) {
    this.active = this[language];
    const { head } = this;
    this.head = new Uint8Array(0);
    if (head.length) this.active.push(head);
  }

  // Quiet line: if it still has not looked like labels, it is a receipt.
  flush() {
    if (!this.active) this.start(this.allowed?.[0] ?? 'escpos');
    this.active.flush();
  }

  end() {
    if (!this.active) this.start(this.allowed?.[0] ?? 'escpos');
    this.active.end();
  }

  setPaper(paper) {
    this.escpos.setPaper(paper);
    this.pplb.setPaper(paper);
    this.tspl.setPaper(paper);
    this.zpl.setPaper(paper);
    this.star.setPaper(paper);
  }

  statusChanged() { this.escpos.statusChanged(); }
  answerStatus(n) { this.escpos.reply(this.escpos.realtimeStatus(n)); }
}

function join(a, b) {
  if (!a.length) return Uint8Array.from(b);
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}
