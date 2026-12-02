import net from 'node:net';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Printer } from '../web/core/printer.js';
import { makePaper } from '../web/core/paper.js';
import { DEFAULT_MODEL, defaultPaper, findModel } from '../web/core/models.js';
import { loadSettings, saveSettings } from './settings.js';
import { createIppServer } from './ipp.js';
import { createWebPrintServer } from './webprint.js';
import { receiptText, summarise } from '../web/core/summary.js';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const STATES = { paper: ['ok', 'low', 'out'], cover: ['closed', 'open'] };
const MAX_HELD = 16 * 1024 * 1024;

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', (e) => reject(e.code === 'EADDRINUSE' ? new Error(`Port ${port} is already in use`) : e));
    server.listen(port, host, () => resolve(server.address().port));
  });
}

export function createTillroll({ port = 9100, uiPort = 9101, ippPort = 9631, webPort = 9632, host = '127.0.0.1', printer: printerId = null, paper: paperOverride = null, language: languageOverride = null, settingsFile = null, encoding = null, keep = 50, idleMs = 2000, windows = null } = {}) {
  const state = { paper: 'ok', cover: 'closed' };
  const receipts = [];
  const jobs = new Set();
  const viewers = new Set();
  const sockets = new Set();
  // Requests waiting for the next print, from tests that print and then check the result.
  const waiters = new Set();
  const settings = loadSettings(settingsFile);
  let model = findModel(printerId ?? settings.printer ?? '') ?? DEFAULT_MODEL;
  let paper = paperOverride ?? savedPaper(model);
  const offline = () => state.paper === 'out' || state.cover === 'open';

  function send(type, data) {
    for (const v of viewers) v.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  // title: the document name a program gave the job, when it sent one. options can set the
  // language and encoding for jobs whose source is known, such as web printing.
  function createJob(reply = () => {}, title = null, options = {}) {
    let held = [];
    let heldBytes = 0;
    let ended = false;
    let timer;
    let mark = '';
    const decoder = new Printer({
      paper, model, language: options.language ?? languageOverride ?? model.language, encoding: options.encoding ?? encoding, state,
      onReply: reply,
      onEvent: (e) => send('printer', e),
      onReceipt: (r) => {
        const receipt = { id: randomUUID(), time: Date.now(), ...r, ...(title && { title }) };
        receipts.push(receipt);
        if (receipts.length > keep) receipts.shift();
        send('receipt', receipt);
        for (const w of waiters) w(receipt);
      },
    });

    function print(chunk) {
      decoder.push(chunk);
      // Status polling must not postpone the idle flush, so only new ink restarts it.
      const now = decoder.mark;
      if (now === mark) return;
      mark = now;
      clearTimeout(timer);
      timer = setTimeout(() => decoder.flush(), idleMs);
    }
    function finish() {
      clearTimeout(timer);
      decoder.end();
      jobs.delete(job);
    }
    const job = {
      push(chunk) {
        if (!offline()) return print(chunk);
        // Like real hardware: the job waits, but real-time status is answered straight away.
        // Label jobs have no such requests, and the same bytes can turn up inside their images.
        const labels = decoder.isLabel(held.length ? Buffer.concat([held[0], chunk]) : chunk);
        for (let i = 0; !labels && i + 2 < chunk.length; i++) {
          if (chunk[i] === 0x10 && chunk[i + 1] === 0x04 && chunk[i + 2] >= 1 && chunk[i + 2] <= 4) {
            decoder.answerStatus(chunk[i + 2]);
            chunk = Buffer.concat([chunk.subarray(0, i), chunk.subarray(i + 3)]);
            i--;
          }
        }
        heldBytes += chunk.length;
        if (heldBytes > MAX_HELD) return false;
        held.push(chunk);
      },
      end() {
        ended = true;
        if (!offline() || !held.length) finish();
      },
      setPaper: (p) => decoder.setPaper(p),
      stateChanged() {
        decoder.statusChanged();
        if (offline()) return;
        const waiting = held;
        held = [];
        heldBytes = 0;
        waiting.forEach(print);
        if (ended) finish();
      },
    };
    jobs.add(job);
    return job;
  }

  const printer = net.createServer((socket) => {
    sockets.add(socket);
    const job = createJob((bytes) => { if (socket.writable) socket.write(bytes); });
    socket.on('data', (chunk) => { if (job.push(chunk) === false) socket.destroy(); });
    socket.on('error', () => {});
    socket.on('close', () => { sockets.delete(socket); job.end(); });
  });

  function setState(next) {
    for (const [k, v] of Object.entries(next)) if (!STATES[k]?.includes(v)) throw new Error(`Unknown state ${k}=${v}`);
    Object.assign(state, next);
    for (const job of [...jobs]) job.stateChanged();
    send('state', state);
  }

  // The paper this printer was last given, if it still fits it.
  function savedPaper(m) {
    try {
      return makePaper(settings.papers[m.id], m);
    } catch {
      return defaultPaper(m);
    }
  }

  function remember() {
    settings.printer = model.id;
    settings.papers[model.id] = { type: paper.type, width: paper.width, height: paper.height, dpi: paper.dpi };
    saveSettings(settingsFile, settings);
  }

  const setup = () => ({ printer: model.id, paper });

  // New connections speak as the new printer; ones already open finish as the old one.
  function setPrinter(id) {
    const next = findModel(typeof id === 'string' ? id : '');
    if (!next) throw new Error('Unknown printer');
    model = next;
    paper = savedPaper(model);
    for (const job of jobs) job.setPaper(paper);
    remember();
    send('setup', setup());
  }

  function setPaper(next) {
    paper = makePaper(next, model);
    for (const job of jobs) job.setPaper(paper);
    remember();
    send('setup', setup());
  }

  // The Windows printer. Only one change at a time: each one waits on a permission prompt.
  let windowsBusy = false;
  // Asking Windows takes a few seconds, so the answer is kept and refreshed in the background.
  let windowsKnown = null;
  let windowsAsked = 0;
  function windowsPrinters(fresh = false) {
    const stale = Date.now() - windowsAsked > 30000;
    if (fresh || !windowsKnown || stale) {
      const asking = windows.installed();
      asking.then(() => { windowsKnown = asking; windowsAsked = Date.now(); }, () => {});
      if (fresh || !windowsKnown) { windowsKnown = asking; windowsAsked = Date.now(); }
    }
    return windowsKnown;
  }
  async function windowsStatus(note = null) {
    if (!windows) return { supported: false };
    return { supported: true, printer: await windowsPrinters(), port: app.port, ippPort: app.ippPort, name: windows.NAME, rawName: windows.RAW_NAME, note };
  }
  async function changeWindows(action) {
    if (!windows) throw new Error('Adding a system printer only works on Windows');
    if (action !== 'add' && action !== 'remove') throw new Error('Unknown action');
    if (windowsBusy) throw new Error('Windows is still busy with the last change');
    windowsBusy = true;
    try {
      const note = action === 'add' ? await windows.addPrinter({ port: app.port, ippPort: app.ippPort }) : await windows.removePrinter();
      windowsPrinters(true);
      return windowsStatus(note ?? null);
    } finally {
      windowsBusy = false;
    }
  }

  async function readBody(req) {
    const parts = [];
    let size = 0;
    for await (const p of req) {
      size += p.length;
      if (size > MAX_HELD) throw new Error('Too large');
      parts.push(p);
    }
    return Buffer.concat(parts);
  }

  async function handle(req, res) {
    const reply = (status, body = '', type = 'text/plain; charset=utf-8') => {
      res.writeHead(status, {
        'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'self'; img-src 'self' blob: data:; frame-ancestors 'none'",
      });
      res.end(body);
    };
    // Only loopback names, so a web page cannot reach this through DNS rebinding.
    if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host ?? '')) return reply(403, 'Forbidden');
    let pathname;
    try { pathname = decodeURIComponent(req.url.split('?')[0]); } catch { return reply(400, 'Bad request'); }

    if (req.method === 'POST') {
      // A custom header cannot be sent cross-site without a CORS preflight, which is never granted.
      if (req.headers['x-tillroll'] !== '1') return reply(403, 'Forbidden');
      try {
        if (pathname === '/api/state') setState(JSON.parse(await readBody(req)));
        else if (pathname === '/api/paper') setPaper(JSON.parse(await readBody(req)));
        else if (pathname === '/api/printer') setPrinter(JSON.parse(await readBody(req))?.id);
        else if (pathname === '/api/print') { const job = createJob(); job.push(await readBody(req)); job.end(); }
        else if (pathname === '/api/clear') { receipts.length = 0; send('clear', {}); }
        else if (pathname === '/api/windows') return reply(200, JSON.stringify(await changeWindows(JSON.parse(await readBody(req))?.action)), 'application/json');
        else return reply(404, 'Not found');
      } catch (e) {
        return reply(400, e.message);
      }
      return reply(204);
    }
    if (req.method !== 'GET') return reply(405, 'Method not allowed');
    if (pathname === '/api/windows') return reply(200, JSON.stringify(await windowsStatus()), 'application/json');
    if (pathname === '/api/receipts') return reply(200, JSON.stringify(receipts.map((r) => ({ ...summarise(r), text: receiptText(r) }))), 'application/json');
    // One print in full, with its text, for tests to check.
    const full = (r) => JSON.stringify({ ...r, text: receiptText(r) });
    if (pathname === '/api/receipts/latest') {
      // ?after=<id> answers with a newer print only, waiting up to ?wait=<ms> for one to arrive.
      const query = new URL(req.url, 'http://x').searchParams;
      const after = query.get('after');
      const newest = receipts.at(-1);
      if (newest && newest.id !== after) return reply(200, full(newest), 'application/json');
      const wait = Math.min(Number(query.get('wait')) || 0, 60000);
      if (!wait) return reply(404, 'No new print');
      const next = await new Promise((resolve) => {
        const done = (r) => { clearTimeout(timer); waiters.delete(done); resolve(r); };
        const timer = setTimeout(() => done(null), wait);
        waiters.add(done);
        req.on('close', () => done(null));
      });
      return next ? reply(200, full(next), 'application/json') : reply(404, 'No new print');
    }
    if (pathname.startsWith('/api/receipts/')) {
      const found = receipts.find((r) => r.id === pathname.slice(14));
      return found ? reply(200, full(found), 'application/json') : reply(404, 'Not found');
    }
    if (pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(`event: hello\ndata: ${JSON.stringify({ port: app.port, ...setup(), state, receipts: receipts.map(summarise), latest: receipts.at(-1) ?? null, windows: Boolean(windows) })}\n\n`);
      viewers.add(res);
      res.on('close', () => viewers.delete(res));
      return;
    }
    const file = path.resolve(WEB, '.' + (pathname === '/' ? '/index.html' : pathname));
    const type = TYPES[path.extname(file)];
    if (!file.startsWith(WEB + path.sep) || !type) return reply(404, 'Not found');
    let body;
    try { body = await readFile(file); } catch { return reply(404, 'Not found'); }
    reply(200, body, type);
  }

  // Page images from Windows, macOS or phones, printed as the chosen printer's driver would.
  const ipp = createIppServer({
    getSetup: () => ({ model, paper }),
    getState: () => state,
    printBytes: (bytes, title) => { const job = createJob(undefined, title); job.push(bytes); job.end(); },
    onProblem: (text) => send('printer', { type: 'note', text }),
  });

  // Epson ePOS-Print and Star WebPRNT, for web POS apps that print over HTTP.
  const web = createWebPrintServer({
    getState: () => state,
    print: (bytes, options) => { const job = createJob(undefined, null, options); job.push(bytes); job.end(); },
    onProblem: (text) => send('printer', { type: 'note', text }),
  });

  const ui = http.createServer((req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
  });

  const app = {
    state, receipts, setState, setPaper, setPrinter, get model() { return model; }, get paper() { return paper; }, port, uiPort, ippPort, webPort,
    async listen() {
      if (windows) windowsPrinters().catch(() => {});
      app.port = await listen(printer, port, host);
      try {
        app.uiPort = await listen(ui, uiPort, '127.0.0.1');
        app.ippPort = await listen(ipp, ippPort, host);
      } catch (e) {
        printer.close();
        ui.close();
        ipp.close();
        throw e;
      }
      // Web printing is optional, so a taken port only switches it off.
      try {
        app.webPort = await listen(web, webPort, host);
      } catch (e) {
        app.webPort = null;
        app.webError = e.message;
      }
    },
    close() {
      for (const s of sockets) s.destroy();
      for (const v of viewers) v.end();
      for (const w of waiters) w(null);
      printer.close();
      ui.close();
      ui.closeAllConnections();
      ipp.close();
      ipp.closeAllConnections();
      web.close();
      web.closeAllConnections();
    },
  };
  return app;
}
