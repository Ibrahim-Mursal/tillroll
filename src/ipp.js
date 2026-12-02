// A small IPP printer, the protocol Windows, macOS and phones use for network printers.
// It takes PWG Raster page images, so the sending computer draws every letter itself:
// Kurdish, Arabic, Chinese or emoji come through exactly as they look on screen.
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { decodePwg, toEscpos, toPplb } from './pwg.js';

export const IPP_PATH = '/ipp/print';
const MAX_DOCUMENT = 64 * 1024 * 1024;

const OP = { PRINT_JOB: 0x02, VALIDATE_JOB: 0x04, CREATE_JOB: 0x05, SEND_DOCUMENT: 0x06, CANCEL_JOB: 0x08, GET_JOB_ATTRIBUTES: 0x09, GET_JOBS: 0x0a, GET_PRINTER_ATTRIBUTES: 0x0b };
const STATUS = { OK: 0x0000, BAD_REQUEST: 0x0400, NOT_FOUND: 0x0406, FORMAT: 0x040a, NOT_SUPPORTED: 0x0501, ERROR: 0x0500, BUSY: 0x0507 };
const TAG = { OPERATION: 0x01, JOB: 0x02, END: 0x03, PRINTER: 0x04, INT: 0x21, BOOL: 0x22, ENUM: 0x23, RES: 0x32, RANGE: 0x33, BEGIN: 0x34, END_COL: 0x37, TEXT: 0x41, NAME: 0x42, KEYWORD: 0x44, URI: 0x45, CHARSET: 0x47, LANG: 0x48, MIME: 0x49, MEMBER: 0x4a };

// --- reading requests ----------------------------------------------------------

export function parseRequest(buf) {
  if (buf.length < 9) throw new Error('Too short');
  const req = { version: [buf[0], buf[1]], op: buf.readUInt16BE(2), id: buf.readUInt32BE(4), attrs: {} };
  let p = 8;
  let name = '';
  for (;;) {
    const tag = buf[p++];
    if (tag === undefined) throw new Error('No end of attributes');
    if (tag === TAG.END) break;
    if (tag < 0x10) continue; // A group starts. Attribute names are unique enough across groups for what is read here.
    const nl = buf.readUInt16BE(p);
    const n = buf.toString('utf8', p + 2, p + 2 + nl);
    p += 2 + nl;
    const vl = buf.readUInt16BE(p);
    const v = buf.subarray(p + 2, p + 2 + vl);
    p += 2 + vl;
    if (p > buf.length) throw new Error('Cut short');
    if (n) name = n;
    const value = [TAG.INT, TAG.ENUM].includes(tag) && vl === 4 ? v.readInt32BE(0) : tag === TAG.BOOL ? v[0] === 1 : tag >= 0x40 ? v.toString('utf8') : v;
    if (n) req.attrs[name] = [value];
    else req.attrs[name]?.push(value);
  }
  req.data = buf.subarray(p);
  return req;
}

// --- writing responses ------------------------------------------------------------

const str = (s) => Buffer.from(String(s), 'utf8');
const int = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
function field(tag, name, value) {
  const n = str(name);
  const head = Buffer.alloc(3 + n.length + 2);
  head[0] = tag;
  head.writeUInt16BE(n.length, 1);
  n.copy(head, 3);
  head.writeUInt16BE(value.length, 3 + n.length);
  return Buffer.concat([head, value]);
}
const encode = (tag, v) => {
  if (tag === TAG.INT || tag === TAG.ENUM) return int(v);
  if (tag === TAG.BOOL) return Buffer.from([v ? 1 : 0]);
  if (tag === TAG.RES) return Buffer.concat([int(v[0]), int(v[1]), Buffer.from([3])]);
  if (tag === TAG.RANGE) return Buffer.concat([int(v[0]), int(v[1])]);
  return str(v);
};
// A value is [tag, value] or, for a collection, a plain object of member name -> value.
function attribute(name, values) {
  const list = Array.isArray(values) && Array.isArray(values[0]) ? values : Array.isArray(values) && typeof values[0] === 'object' && !Array.isArray(values[0]) ? values : [values];
  return Buffer.concat(list.map((v, i) => one(i ? '' : name, v)));
}
function one(name, v) {
  if (!Array.isArray(v)) {
    const parts = [field(TAG.BEGIN, name, Buffer.alloc(0))];
    for (const [member, value] of Object.entries(v)) {
      const vs = Array.isArray(value) && Array.isArray(value[0]) ? value : [value];
      for (const each of vs) parts.push(field(TAG.MEMBER, '', str(member)), one('', each));
    }
    parts.push(field(TAG.END_COL, '', Buffer.alloc(0)));
    return Buffer.concat(parts);
  }
  return field(v[0], name, encode(v[0], v[1]));
}
export function response(status, id, groups) {
  const head = Buffer.alloc(8);
  head.writeUInt16BE(0x0200, 0);
  head.writeUInt16BE(status, 2);
  head.writeUInt32BE(id, 4);
  const body = [head];
  for (const [tag, attrs] of groups) {
    body.push(Buffer.from([tag]));
    for (const [name, values] of Object.entries(attrs)) body.push(attribute(name, values));
  }
  body.push(Buffer.from([TAG.END]));
  return Buffer.concat(body);
}

const k = (s) => [TAG.KEYWORD, s];
const many = (tag, list) => list.map((v) => [tag, v]);

// --- the printer -------------------------------------------------------------------

// Paper as IPP media: size in hundredths of a mm, printing to the edges.
function mediaFor(paper) {
  const mm = (dots) => Math.round((dots / paper.dpi) * 2540);
  const x = mm(paper.dots);
  const y = paper.type === 'label' ? mm(paper.labelDots) : 30000;
  const name = `om_tillroll-${paper.type === 'label' ? `${paper.width}x${paper.height}` : paper.width}_${x / 100}x${y / 100}mm`;
  const col = { 'media-size': { 'x-dimension': [TAG.INT, x], 'y-dimension': [TAG.INT, y] }, 'media-top-margin': [TAG.INT, 0], 'media-bottom-margin': [TAG.INT, 0], 'media-left-margin': [TAG.INT, 0], 'media-right-margin': [TAG.INT, 0], 'media-source': k('main'), 'media-type': k(paper.type === 'label' ? 'labels' : 'continuous') };
  return { name, col };
}

export function createIppServer({ getSetup, getState, printBytes, onProblem = () => {}, name = 'tillroll' }) {
  const uuid = `urn:uuid:${randomUUID()}`;
  const started = Date.now();
  const pending = new Map();
  let nextJob = 1;

  function printerAttributes(uri, host) {
    const { model, paper } = getSetup();
    const state = getState();
    const media = mediaFor(paper);
    const reasons = [state.paper === 'out' && 'media-empty-error', state.paper === 'low' && 'media-low-report', state.cover === 'open' && 'cover-open-error'].filter(Boolean);
    const stopped = state.paper === 'out' || state.cover === 'open';
    const res = [paper.dpi, paper.dpi];
    return {
      'charset-configured': [TAG.CHARSET, 'utf-8'], 'charset-supported': [TAG.CHARSET, 'utf-8'],
      'color-supported': [TAG.BOOL, false], 'compression-supported': k('none'),
      'copies-default': [TAG.INT, 1], 'copies-supported': [TAG.RANGE, [1, 1]],
      'document-format-default': [TAG.MIME, 'image/pwg-raster'], 'document-format-supported': [TAG.MIME, 'image/pwg-raster'],
      'generated-natural-language-supported': [TAG.LANG, 'en'], 'natural-language-configured': [TAG.LANG, 'en'],
      'ipp-versions-supported': many(TAG.KEYWORD, ['1.1', '2.0']), 'ipp-features-supported': k('ipp-everywhere'),
      'job-creation-attributes-supported': many(TAG.KEYWORD, ['copies', 'media', 'media-col', 'print-color-mode', 'printer-resolution', 'sides']),
      'media-default': k(media.name), 'media-supported': k(media.name), 'media-ready': k(media.name),
      'media-col-default': media.col, 'media-col-ready': [media.col], 'media-col-database': [media.col],
      'media-col-supported': many(TAG.KEYWORD, ['media-size', 'media-top-margin', 'media-bottom-margin', 'media-left-margin', 'media-right-margin', 'media-source', 'media-type']),
      'media-top-margin-supported': [TAG.INT, 0], 'media-bottom-margin-supported': [TAG.INT, 0], 'media-left-margin-supported': [TAG.INT, 0], 'media-right-margin-supported': [TAG.INT, 0],
      'media-source-supported': k('main'), 'media-type-supported': k(paper.type === 'label' ? 'labels' : 'continuous'),
      'multiple-document-jobs-supported': [TAG.BOOL, false],
      'operations-supported': many(TAG.ENUM, Object.values(OP)),
      'orientation-requested-default': [TAG.ENUM, 3], 'orientation-requested-supported': [TAG.ENUM, 3],
      'output-bin-default': k('face-up'), 'output-bin-supported': k('face-up'),
      'pdl-override-supported': k('attempted'),
      'print-color-mode-default': k('monochrome'), 'print-color-mode-supported': k('monochrome'),
      'print-quality-default': [TAG.ENUM, 4], 'print-quality-supported': [TAG.ENUM, 4],
      'printer-device-id': [TAG.TEXT, `MFG:tillroll;MDL:${model.brand} ${model.name};CMD:PWGRaster;`],
      'printer-info': [TAG.TEXT, `tillroll as ${model.brand} ${model.name}`], 'printer-location': [TAG.TEXT, `tillroll at ${host}`],
      'printer-make-and-model': [TAG.TEXT, `tillroll ${model.brand} ${model.name}`], 'printer-name': [TAG.NAME, name],
      'printer-is-accepting-jobs': [TAG.BOOL, true], 'printer-state': [TAG.ENUM, stopped ? 5 : 3],
      'printer-state-reasons': reasons.length ? many(TAG.KEYWORD, reasons) : k('none'),
      'printer-resolution-default': [TAG.RES, res], 'printer-resolution-supported': [TAG.RES, res],
      'printer-up-time': [TAG.INT, Math.floor((Date.now() - started) / 1000)], 'printer-uuid': [TAG.URI, uuid],
      'printer-uri-supported': [TAG.URI, uri], 'uri-authentication-supported': k('none'), 'uri-security-supported': k('none'),
      'pwg-raster-document-resolution-supported': [TAG.RES, res], 'pwg-raster-document-sheet-back': k('normal'),
      'pwg-raster-document-type-supported': many(TAG.KEYWORD, ['black_1', 'sgray_8']),
      'queued-job-count': [TAG.INT, 0], 'sides-default': k('one-sided'), 'sides-supported': k('one-sided'),
    };
  }

  const jobAttrs = (id, uri, done = true) => ({
    'job-id': [TAG.INT, id], 'job-uri': [TAG.URI, `${uri}/${id}`],
    'job-state': [TAG.ENUM, done ? 9 : 3], 'job-state-reasons': k(done ? 'job-completed-successfully' : 'none'),
  });

  // Turns the pages into what the chosen printer's own driver would send, and prints that.
  // Anything else is a program sending printer commands straight through, so it prints as is.
  // title: the document name the program sent, shown in the viewer's list.
  function printDocument(data, title) {
    const { model, paper } = getSetup();
    if (data.toString('latin1', 0, 4) !== 'RaS2') return printBytes(data, title);
    try {
      const pages = decodePwg(data);
      printBytes(paper.type === 'label' ? toPplb(pages, paper) : toEscpos(pages, { ...paper, cutter: model.cutter !== false }), title);
    } catch (e) {
      onProblem(`${title ? `"${title}"` : 'A page'} could not be printed: ${e.message}.`);
      throw e;
    }
  }
  const jobName = (req) => String(req.attrs['job-name']?.[0] ?? '').slice(0, 120) || null;

  function handle(req, uri, host) {
    const ok = [TAG.OPERATION, { 'attributes-charset': [TAG.CHARSET, 'utf-8'], 'attributes-natural-language': [TAG.LANG, 'en'] }];
    const fail = (status, message) => response(status, req.id, [[TAG.OPERATION, { ...ok[1], 'status-message': [TAG.TEXT, message] }]]);
    const format = req.attrs['document-format']?.[0];
    const badFormat = format && !['image/pwg-raster', 'application/octet-stream', 'application/vnd.cups-raw'].includes(format);
    switch (req.op) {
      case OP.GET_PRINTER_ATTRIBUTES: return response(STATUS.OK, req.id, [ok, [TAG.PRINTER, printerAttributes(uri, host)]]);
      case OP.VALIDATE_JOB: return badFormat ? fail(STATUS.FORMAT, 'Send PWG Raster') : response(STATUS.OK, req.id, [ok]);
      case OP.PRINT_JOB: {
        if (badFormat) return fail(STATUS.FORMAT, 'Send PWG Raster');
        const id = nextJob++;
        printDocument(req.data, jobName(req));
        return response(STATUS.OK, req.id, [ok, [TAG.JOB, jobAttrs(id, uri)]]);
      }
      case OP.CREATE_JOB: {
        const id = nextJob++;
        pending.set(id, { parts: [], title: jobName(req) });
        if (pending.size > 8) pending.delete(pending.keys().next().value);
        return response(STATUS.OK, req.id, [ok, [TAG.JOB, jobAttrs(id, uri, false)]]);
      }
      case OP.SEND_DOCUMENT: {
        const id = req.attrs['job-id']?.[0];
        const job = pending.get(id);
        if (!job) return fail(STATUS.NOT_FOUND, 'No such job');
        if (badFormat) return fail(STATUS.FORMAT, 'Send PWG Raster');
        job.parts.push(req.data);
        const last = req.attrs['last-document']?.[0] !== false;
        if (last) {
          pending.delete(id);
          const data = Buffer.concat(job.parts);
          if (data.length) printDocument(data, job.title);
        }
        return response(STATUS.OK, req.id, [ok, [TAG.JOB, jobAttrs(id, uri, last)]]);
      }
      case OP.GET_JOB_ATTRIBUTES: {
        const id = req.attrs['job-id']?.[0] ?? 0;
        return response(STATUS.OK, req.id, [ok, [TAG.JOB, jobAttrs(id, uri, !pending.has(id))]]);
      }
      case OP.GET_JOBS: return response(STATUS.OK, req.id, [ok]);
      case OP.CANCEL_JOB: pending.delete(req.attrs['job-id']?.[0]); return response(STATUS.OK, req.id, [ok]);
      default: return fail(STATUS.NOT_SUPPORTED, 'Not supported');
    }
  }

  return http.createServer(async (req, res) => {
    const reply = (status, body = '', type = 'text/plain') => { res.writeHead(status, { 'content-type': type }); res.end(body); };
    // application/ipp cannot be sent cross-site without a CORS preflight, which is never granted.
    if (req.method !== 'POST' || req.headers['content-type'] !== 'application/ipp') return reply(req.method === 'POST' ? 415 : 405, 'tillroll IPP printer');
    if (!req.url.startsWith(IPP_PATH)) return reply(404, 'Not found');
    const parts = [];
    let size = 0;
    try {
      for await (const p of req) {
        size += p.length;
        if (size > MAX_DOCUMENT) return reply(413, 'Too large');
        parts.push(p);
      }
    } catch { return; }
    let parsed;
    try { parsed = parseRequest(Buffer.concat(parts)); } catch { return reply(400, 'Bad IPP request'); }
    const uri = `ipp://${req.headers.host ?? 'localhost'}${IPP_PATH}`;
    let body;
    try {
      body = handle(parsed, uri, req.headers.host ?? 'localhost');
    } catch (e) {
      body = response(STATUS.ERROR, parsed.id, [[TAG.OPERATION, { 'attributes-charset': [TAG.CHARSET, 'utf-8'], 'attributes-natural-language': [TAG.LANG, 'en'], 'status-message': [TAG.TEXT, e.message.slice(0, 200)] }]]);
    }
    reply(200, body, 'application/ipp');
  });
}
