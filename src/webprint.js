// Web printing, as Epson and Star network printers offer it: web POS apps POST an XML
// document over HTTP and read the printer's status from the reply.
//
//   Epson ePOS-Print  POST /cgi-bin/epos/service.cgi   SOAP envelope with <epos-print>
//   Star WebPRNT      POST /StarWebPRNT/SendMessage     <StarWebPrint><Request> with <root>
//
// Each document is turned into the printer's own commands (ESC/POS for Epson, StarPRNT
// for Star) and printed like any other job, so it lands in the viewer the same way.
import http from 'node:http';
import { parseXml, find, textOf, elements } from './xml.js';

const MAX_BODY = 16 * 1024 * 1024;
export const EPSON_PATH = '/cgi-bin/epos/service.cgi';
export const STAR_PATH = '/StarWebPRNT/SendMessage';

const utf8 = (s) => [...Buffer.from(s, 'utf8')];
const u16 = (n) => [n & 255, (n >> 8) & 255];
const int = (v, fallback, min = 0, max = 255) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.max(min, Math.min(n, max)) : fallback;
};
const yes = (v) => v === 'true' || v === '1';

// --- Epson ePOS-Print ------------------------------------------------------------

const EPSON_ALIGN = { left: 0, center: 1, right: 2 };
const EPSON_BARCODE = { upc_a: 65, upc_e: 66, ean13: 67, jan13: 67, ean8: 68, jan8: 68, code39: 69, itf: 70, codabar: 71, nw7: 71, code93: 72, code128: 73 };
const EPSON_HRI = { none: 0, above: 1, below: 2, both: 3 };
const EPSON_DIRECTION = { left_to_right: 0, bottom_to_top: 1, right_to_left: 2, top_to_bottom: 3 };

// Rows of an image may arrive packed end to end rather than each padded to a byte.
function imageRows(data, width, height) {
  const wb = Math.ceil(width / 8);
  if (data.length >= wb * height || width % 8 === 0) return data.subarray(0, wb * height);
  const out = Buffer.alloc(wb * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (data[i >> 3] & (0x80 >> (i & 7))) out[y * wb + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return out;
}

export function eposToEscpos(root) {
  const out = [0x1b, 0x40];
  const notes = new Set();
  let size = [1, 1];
  const align = (a) => { if (a in EPSON_ALIGN) out.push(0x1b, 0x61, EPSON_ALIGN[a]); };

  const walk = (node) => {
    for (const el of elements(node)) {
      const a = el.attrs;
      switch (el.name) {
        case 'text': {
          if (a.font) out.push(0x1b, 0x4d, a.font === 'font_b' ? 1 : 0);
          if (a.width || a.height || a.dw || a.dh) {
            size = [a.dw ? (yes(a.dw) ? 2 : 1) : int(a.width, size[0], 1, 8), a.dh ? (yes(a.dh) ? 2 : 1) : int(a.height, size[1], 1, 8)];
            out.push(0x1d, 0x21, ((size[0] - 1) << 4) | (size[1] - 1));
          }
          if (a.reverse) out.push(0x1d, 0x42, yes(a.reverse) ? 1 : 0);
          if (a.ul) out.push(0x1b, 0x2d, yes(a.ul) ? 1 : 0);
          if (a.em) out.push(0x1b, 0x45, yes(a.em) ? 1 : 0);
          if (a.rotate) out.push(0x1b, 0x56, yes(a.rotate) ? 1 : 0);
          if (a.linespc) out.push(0x1b, 0x33, int(a.linespc, 30));
          if (a.x) out.push(0x1b, 0x24, ...u16(int(a.x, 0, 0, 65535)));
          align(a.align);
          out.push(...utf8(textOf(el)));
          break;
        }
        case 'feed': {
          if (a.linespc) out.push(0x1b, 0x33, int(a.linespc, 30));
          if (a.line) out.push(0x1b, 0x64, int(a.line, 1));
          else if (a.unit) for (let n = int(a.unit, 0, 0, 65535); n > 0; n -= 255) out.push(0x1b, 0x4a, Math.min(n, 255));
          else if (a.pos) out.push(0x1b, 0x64, 3);
          else out.push(0x0a);
          break;
        }
        case 'image': {
          const width = int(a.width, 0, 0, 65535);
          const height = int(a.height, 0, 0, 65535);
          let data = Buffer.from(textOf(el).replace(/\s+/g, ''), 'base64');
          if (a.mode === 'gray16') {
            // Four bits a pixel; the darker half prints as black.
            notes.add('Gray images are drawn in black and white.');
            const mono = Buffer.alloc(Math.ceil(width / 8) * height);
            for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
              const i = y * width + x;
              const v = (data[i >> 1] >> (i & 1 ? 0 : 4)) & 15;
              if (v < 8) mono[y * Math.ceil(width / 8) + (x >> 3)] |= 0x80 >> (x & 7);
            }
            data = mono;
          } else data = imageRows(data, width, height);
          if (!width || !height) break;
          align(a.align);
          const wb = Math.ceil(width / 8);
          out.push(0x1d, 0x76, 0x30, 0, ...u16(wb), ...u16(height), ...data, ...Buffer.alloc(Math.max(0, wb * height - data.length)));
          break;
        }
        case 'barcode': {
          const m = EPSON_BARCODE[a.type];
          let data = textOf(el);
          if (!m) {
            notes.add(`Barcodes of type ${a.type} are not drawn yet.`);
            out.push(...utf8(`[${a.type} ${data}]\n`));
            break;
          }
          if (m === 73 && !/^\{[ABC]/.test(data)) data = '{B' + data.replaceAll('{', '{{');
          align(a.align);
          if (a.hri) out.push(0x1d, 0x48, EPSON_HRI[a.hri] ?? 0);
          if (a.width) out.push(0x1d, 0x77, int(a.width, 3, 2, 6));
          if (a.height) out.push(0x1d, 0x68, int(a.height, 162, 1, 255));
          const bytes = [...Buffer.from(data, 'latin1')].slice(0, 255);
          out.push(0x1d, 0x6b, m, bytes.length, ...bytes);
          break;
        }
        case 'symbol': {
          const data = [...Buffer.from(textOf(el), 'utf8')];
          const block = (cn, fn, ...d) => out.push(0x1d, 0x28, 0x6b, ...u16(d.length + 2), cn, fn, ...d);
          align(a.align);
          if (a.type?.startsWith('qrcode')) {
            block(49, 65, a.type === 'qrcode_model_1' ? 49 : 50, 0);
            block(49, 67, int(a.width, 3, 1, 16));
            block(49, 69, { level_l: 48, level_m: 49, level_q: 50, level_h: 51 }[a.level] ?? 49);
            block(49, 80, 48, ...data);
            block(49, 81, 48);
          } else if (a.type?.startsWith('pdf417')) {
            if (a.size) block(48, 65, int(a.size, 0, 0, 30));
            if (a.width) block(48, 67, int(a.width, 3, 2, 8));
            if (a.height) block(48, 68, int(a.height, 3, 2, 8));
            const level = /^level_(\d)$/.exec(a.level ?? '');
            if (level) block(48, 69, 48, 48 + Number(level[1]));
            block(48, 80, 48, ...data);
            block(48, 81, 48);
          } else {
            notes.add(`${a.type ?? 'This'} symbols are not drawn yet.`);
            out.push(...utf8(`[${a.type} ${textOf(el)}]\n`));
          }
          break;
        }
        case 'page': {
          out.push(0x1b, 0x4c);
          walk(el);
          out.push(0x0c);
          break;
        }
        case 'area': out.push(0x1b, 0x57, ...u16(int(a.x, 0, 0, 65535)), ...u16(int(a.y, 0, 0, 65535)), ...u16(int(a.width, 0, 0, 65535)), ...u16(int(a.height, 0, 0, 65535))); break;
        case 'direction': out.push(0x1b, 0x54, EPSON_DIRECTION[a.dir] ?? 0); break;
        case 'position': out.push(0x1b, 0x24, ...u16(int(a.x, 0, 0, 65535)), 0x1d, 0x24, ...u16(int(a.y, 0, 0, 65535))); break;
        case 'cut': {
          const type = a.type ?? 'feed';
          if (!type.startsWith('no_feed')) out.push(0x1b, 0x64, 3);
          out.push(0x1d, 0x56, type.includes('full') ? 0 : 1);
          break;
        }
        case 'pulse': out.push(0x1b, 0x70, a.drawer === 'drawer_2' ? 1 : 0, 50, 250); break;
        case 'sound': out.push(0x1b, 0x42, int(a.repeat, 1, 1, 9), 1); break;
        case 'command': out.push(...Buffer.from(textOf(el).replace(/[^0-9a-f]/gi, ''), 'hex')); break;
        case 'reset': out.push(0x1b, 0x40); size = [1, 1]; break;
        case 'logo':
          notes.add('Logos stored in the printer (<logo>) are not available here, so a placeholder is printed.');
          out.push(...utf8(`[logo ${a.key1 ?? ''} ${a.key2 ?? ''}]\n`));
          break;
        case 'hline': case 'vline-begin': case 'vline-end':
          notes.add('Ruled lines (<hline>, <vline>) are not drawn yet.');
          break;
        case 'layout': case 'recovery': break;
        default: notes.add(`<${el.name}> is not understood, so it was skipped.`);
      }
    }
  };
  walk(root);
  return { bytes: Uint8Array.from(out), notes: [...notes] };
}

// --- Star WebPRNT ------------------------------------------------------------------

// Star's builder writes control characters, &, < and > as \xHH and a backslash as \\.
const starText = (s) => s.replace(/\\x([0-9a-f]{2})|\\\\/gi, (m, h) => (h ? String.fromCharCode(parseInt(h, 16)) : '\\'));
const STAR_BARCODE = { UPCE: 0, UPCA: 1, JAN8: 2, JAN13: 3, Code39: 4, ITF: 5, Code128: 6, Code93: 7, NW7: 8 };
const STAR_THICKNESS = { thin: 1, medium: 2, thick: 3, double_thin: 1, double_medium: 2, double_thick: 3 };

export function webprntToStar(root) {
  const ESC = 0x1b, GS = 0x1d;
  const out = [ESC, 0x40];
  const notes = new Set();
  let size = [1, 1];
  for (const el of elements(root)) {
    const a = el.attrs;
    const data = () => starText(textOf(el));
    switch (el.name) {
      case 'initialization': out.push(ESC, 0x40); size = [1, 1]; break;
      case 'alignment': out.push(ESC, GS, 0x61, { center: 1, right: 2 }[a.position ?? a.poistion] ?? 0); break;
      case 'text': {
        if (a.font) out.push(ESC, 0x1e, 0x46, a.font === 'font_b' ? 1 : 0);
        if (a.emphasis) out.push(ESC, yes(a.emphasis) ? 0x45 : 0x46);
        if (a.invert) out.push(ESC, yes(a.invert) ? 0x34 : 0x35);
        if (a.underline) out.push(ESC, 0x2d, yes(a.underline) ? 1 : 0);
        if (a.characterspace) out.push(ESC, 0x20, int(a.characterspace, 0));
        if (a.linespace) out.push(...(a.linespace === '24' ? [ESC, 0x7a, 0] : a.linespace === '32' ? [ESC, 0x7a, 1] : [ESC, 0x33, int(a.linespace, 32) >> 1]));
        if (a.width || a.height) {
          size = [int(a.width, size[0], 1, 6), int(a.height, size[1], 1, 6)];
          out.push(ESC, 0x69, size[1] - 1, size[0] - 1);
        }
        out.push(...utf8(data()));
        break;
      }
      case 'feed': {
        if (a.line) out.push(ESC, 0x61, int(a.line, 1));
        if (a.unit) for (let n = int(a.unit, 0, 0, 65535); n > 0; n -= 255) out.push(ESC, 0x49, Math.min(n, 255));
        break;
      }
      case 'cutpaper': {
        const feed = a.feed !== 'false';
        out.push(ESC, 0x64, (a.type === 'partial' ? 1 : 0) + (feed ? 2 : 0));
        break;
      }
      case 'rawdata': out.push(...Buffer.from(textOf(el).replace(/\s+/g, ''), 'base64')); break;
      case 'bitimage': case 'bitImage': {
        const width = int(a.width, 0, 0, 65535);
        const height = int(a.height, 0, 0, 65535);
        const wb = Math.ceil(width / 8);
        const bits = imageRows(Buffer.from(textOf(el).replace(/\s+/g, ''), 'base64'), width, height);
        if (width && height) out.push(ESC, GS, 0x53, 1, ...u16(wb), ...u16(height), 0, ...bits, ...Buffer.alloc(Math.max(0, wb * height - bits.length)));
        break;
      }
      case 'barcode': {
        const type = STAR_BARCODE[a.symbology ?? 'UPCE'];
        const width = { width2: 1, width3: 2, width4: 3 }[a.width ?? 'width3'] ?? 1;
        const bytes = [...Buffer.from(data(), 'latin1')].slice(0, 255);
        if (type === undefined) {
          notes.add(`Barcodes of type ${a.symbology} are not drawn yet.`);
          break;
        }
        out.push(ESC, 0x62, type, a.hri === 'false' ? 1 : 2, width, int(a.height, 162, 1, 255), ...bytes, 0x1e);
        break;
      }
      case 'qrcode': {
        const bytes = utf8(data());
        out.push(ESC, GS, 0x79, 0x53, 0x30, a.model === 'model1' ? 1 : 2);
        out.push(ESC, GS, 0x79, 0x53, 0x31, ['level_l', 'level_m', 'level_q', 'level_h'].indexOf(a.level ?? 'level_l') & 3);
        out.push(ESC, GS, 0x79, 0x53, 0x32, int(a.cell, 3, 1, 8));
        out.push(ESC, GS, 0x79, 0x44, 0x31, 0, ...u16(bytes.length), ...bytes, ESC, GS, 0x79, 0x50);
        break;
      }
      case 'pdf417': {
        const bytes = utf8(data());
        out.push(ESC, GS, 0x78, 0x53, 0x31, int(/\d/.exec(a.level ?? '')?.[0], 1, 0, 8));
        out.push(ESC, GS, 0x78, 0x53, 0x32, int(a.module, 2, 1, 10));
        out.push(ESC, GS, 0x78, 0x53, 0x33, int(a.aspect, 3, 1, 10));
        out.push(ESC, GS, 0x78, 0x44, ...u16(bytes.length), ...bytes, ESC, GS, 0x78, 0x50);
        break;
      }
      case 'ruledline': {
        // A full-width rule, drawn as a short image.
        const rows = STAR_THICKNESS[a.thickness ?? 'medium'] ?? 2;
        const wb = Math.ceil(int(a.width, 832, 8, 4000) / 8);
        out.push(ESC, GS, 0x53, 1, ...u16(wb), ...u16(rows), 0, ...Buffer.alloc(wb * rows, 0xff));
        break;
      }
      case 'peripheral': out.push(a.channel === '2' ? 0x1a : 0x07); break;
      case 'logo':
        notes.add('Logos stored in the printer (<logo>) are not available here, so a placeholder is printed.');
        out.push(...utf8(`[logo ${a.number ?? 1}]\n`));
        break;
      case 'sound': case 'sound_with_setting': case 'holdprint': break;
      default: notes.add(`<${el.name}> is not understood, so it was skipped.`);
    }
  }
  return { bytes: Uint8Array.from(out), notes: [...notes] };
}

// --- replies -------------------------------------------------------------------------

// Epson ASB status bits.
const ASB = { PRINT_SUCCESS: 0x2, OFF_LINE: 0x8, COVER_OPEN: 0x20, RECEIPT_NEAR_END: 0x20000, RECEIPT_END: 0x80000 };

function epsonReply(state, ok) {
  let status = ok ? ASB.PRINT_SUCCESS : 0;
  if (state.paper === 'out' || state.cover === 'open') status |= ASB.OFF_LINE;
  if (state.cover === 'open') status |= ASB.COVER_OPEN;
  if (state.paper === 'low') status |= ASB.RECEIPT_NEAR_END;
  if (state.paper === 'out') status |= ASB.RECEIPT_END | ASB.RECEIPT_NEAR_END;
  const code = ok ? '' : state.cover === 'open' ? 'EPTR_COVER_OPEN' : state.paper === 'out' ? 'EPTR_REC_EMPTY' : 'SchemaError';
  return `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><response success="${ok}" code="${code}" status="${status}" battery="0" xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print"/></s:Body></s:Envelope>`;
}

// Star's status: 11 bytes as 22 hex digits. Byte 2 holds cover open (0x20) and offline
// (0x08); byte 5 holds paper empty (0x08) and paper near empty (0x04).
function starStatus(state) {
  const b = [0x23, 0x86, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  if (state.cover === 'open') b[2] |= 0x20;
  if (state.paper === 'out' || state.cover === 'open') b[2] |= 0x08;
  if (state.paper === 'out') b[5] |= 0x08;
  if (state.paper !== 'ok') b[5] |= 0x04;
  return b.map((n) => n.toString(16).padStart(2, '0')).join('');
}

const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function starReply(state, ok, code) {
  const inner = `<root><success>${ok}</success><code>${code}</code><status>${starStatus(state)}</status></root>`;
  return `<?xml version="1.0" encoding="utf-8"?><StarWebPrint xmlns="http://www.star-m.jp" xmlns:i="http://www.w3.org/2001/XMLSchema-instance"><Response>${escapeXml(inner)}</Response></StarWebPrint>`;
}

// --- the server ----------------------------------------------------------------------

// print(bytes, { language, encoding, title }) prints a job. onProblem(text) shows a note.
export function createWebPrintServer({ getState, print, onProblem = () => {} }) {
  async function body(req) {
    const parts = [];
    let size = 0;
    for await (const p of req) {
      size += p.length;
      if (size > MAX_BODY) throw new Error('Too large');
      parts.push(p);
    }
    return Buffer.concat(parts).toString('utf8');
  }

  return http.createServer(async (req, res) => {
    // Web POS apps call the printer from their own page, so any origin may print, as on a
    // real printer. Pages on the public internet still cannot reach it: browsers ask first
    // with a private network preflight, and that is not granted.
    const origin = req.headers.origin;
    const headers = {
      'access-control-allow-origin': origin ?? '*',
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': req.headers['access-control-request-headers'] ?? 'content-type, soapaction',
      'access-control-max-age': '600',
      vary: 'origin',
      'cache-control': 'no-store',
    };
    const reply = (status, text = '', type = 'text/plain; charset=utf-8') => { res.writeHead(status, { ...headers, 'content-type': type }); res.end(text); };
    if (req.method === 'OPTIONS') return reply(204);
    const path = (req.url ?? '').split('?')[0];
    if (path !== EPSON_PATH && path !== STAR_PATH) return reply(404, 'tillroll web printing: POST to ' + EPSON_PATH + ' (Epson ePOS-Print) or ' + STAR_PATH + ' (Star WebPRNT)');
    if (req.method !== 'POST') return reply(405, 'Use POST');
    const state = getState();
    const offline = state.paper === 'out' || state.cover === 'open';
    const xml = (text) => reply(200, text, 'text/xml; charset=utf-8');
    try {
      const text = await body(req);
      if (path === EPSON_PATH) {
        const doc = find(parseXml(text), 'epos-print');
        if (!doc) return xml(epsonReply(state, false));
        if (offline) return xml(epsonReply(state, false));
        const { bytes, notes } = eposToEscpos(doc);
        notes.forEach((n) => onProblem(`Epson ePOS-Print: ${n}`));
        print(bytes, { language: 'escpos', encoding: 'utf-8' });
        return xml(epsonReply(state, true));
      }
      const request = find(parseXml(text), 'Request');
      const inner = request ? textOf(request) : text;
      const root = find(parseXml(inner), 'root') ?? parseXml(inner);
      if (offline) return xml(starReply(state, false, 1100));
      const { bytes, notes } = webprntToStar(root);
      notes.forEach((n) => onProblem(`Star WebPRNT: ${n}`));
      print(bytes, { language: 'star', encoding: 'utf-8' });
      return xml(starReply(state, true, 0));
    } catch (e) {
      onProblem(`A web print request could not be read: ${e.message}.`);
      return path === EPSON_PATH ? xml(epsonReply(state, false)) : xml(starReply(state, false, 1));
    }
  });
}
