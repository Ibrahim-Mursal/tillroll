// Picks the decoder for a job from its first bytes, then hands everything to it.
import { Decoder } from './decoder.js';
import { PplbDecoder, detect } from './pplb.js';

export const LANGUAGES = ['auto', 'escpos', 'pplb'];

export class Printer {
  constructor({ language = 'auto', ...options }) {
    this.escpos = new Decoder(options);
    this.pplb = new PplbDecoder(options);
    this.head = new Uint8Array(0);
    this.active = { escpos: this.escpos, pplb: this.pplb }[language] ?? null;
  }

  // Whether this job is (or, with bytes still unprinted, will be) labels.
  isPplb(next = new Uint8Array(0)) {
    if (this.active) return this.active === this.pplb;
    return detect(join(this.head, next)) === 'pplb';
  }

  get mark() { return this.active ? this.active.mark : `?${this.head.length}`; }

  push(chunk) {
    if (this.active) return this.active.push(chunk);
    this.head = join(this.head, chunk);
    const language = detect(this.head);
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
    if (!this.active) this.start('escpos');
    this.active.flush();
  }

  end() {
    if (!this.active) this.start('escpos');
    this.active.end();
  }

  setPaper(paper) {
    this.escpos.setPaper(paper);
    this.pplb.setPaper(paper);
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
