import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import { once } from 'node:events';
import { createTillroll } from '../src/server.js';
import { sampleReceipt } from '../web/core/sample.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function start(t, options = {}) {
  const app = createTillroll({ port: 0, uiPort: 0, ippPort: 0, webPort: 0, idleMs: 150, ...options });
  await app.listen();
  t.after(() => app.close());
  return app;
}
async function connect(app) {
  const s = net.connect(app.port, '127.0.0.1');
  await once(s, 'connect');
  return s;
}
async function until(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail('timed out');
}
function request(app, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ port: app.uiPort, host: '127.0.0.1', method, path, headers }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const post = (app, path, body, headers = { 'x-tillroll': '1' }) => request(app, { method: 'POST', path, body, headers });

test('a receipt sent over TCP is stored', async (t) => {
  const app = await start(t);
  (await connect(app)).end(sampleReceipt());
  const [r] = await until(() => app.receipts.length && app.receipts);
  assert.equal(r.cut, 'full');
  assert.ok(r.id && r.time);
  assert.deepEqual(r.commands.filter((c) => c.unknown), []);
});

test('a receipt without a cut appears once the connection goes quiet', async (t) => {
  const app = await start(t);
  const s = await connect(app);
  t.after(() => s.destroy());
  s.write('no cut\n');
  await until(() => app.receipts.length === 1);
});

test('status is answered on the same socket', async (t) => {
  const app = await start(t);
  const s = await connect(app);
  t.after(() => s.destroy());
  s.write(Uint8Array.of(0x10, 4, 1));
  assert.deepEqual([...(await once(s, 'data'))[0]], [0x12]);
});

test('paper out holds the job, still answers status, and prints once paper is back', async (t) => {
  const app = await start(t);
  app.setState({ paper: 'out' });
  const s = await connect(app);
  t.after(() => s.destroy());
  s.write(Buffer.concat([Buffer.from('held\n'), Buffer.from([0x10, 4, 4])]));
  assert.deepEqual([...(await once(s, 'data'))[0]], [0x7e]);
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(app.receipts.length, 0);
  app.setState({ paper: 'ok' });
  await until(() => app.receipts.length === 1);
});

test('a job sent while the cover is open survives the sender hanging up', async (t) => {
  const app = await start(t);
  app.setState({ cover: 'open' });
  const s = await connect(app);
  s.end('held\n');
  await once(s, 'close');
  assert.equal(app.receipts.length, 0);
  app.setState({ cover: 'closed' });
  await until(() => app.receipts.length === 1);
});

test('automatic status is pushed when the state changes', async (t) => {
  const app = await start(t);
  const s = await connect(app);
  t.after(() => s.destroy());
  s.write(Uint8Array.of(0x1d, 0x61, 0xff));
  assert.deepEqual([...(await once(s, 'data'))[0]], [0x10, 0, 0, 0]);
  app.setState({ cover: 'open' });
  assert.deepEqual([...(await once(s, 'data'))[0]], [0x38, 0, 0, 0]);
});

test('a dropped connection does not take the server down', async (t) => {
  const app = await start(t);
  const s = await connect(app);
  s.write(Uint8Array.of(0x1d, 0x76, 0x30));
  s.resetAndDestroy();
  await new Promise((r) => setTimeout(r, 50));
  (await connect(app)).end('still here\n');
  await until(() => app.receipts.some((r) => r.items.some((i) => i.runs?.[0].text === 'still here')));
});

test('history is capped', async (t) => {
  const app = await start(t, { keep: 3 });
  (await connect(app)).end('a\n\x1dV\0b\n\x1dV\0c\n\x1dV\0d\n\x1dV\0');
  await until(() => app.receipts.length === 3 && app.receipts.at(-1).items[0].runs[0].text === 'd');
});

test('serves the viewer, and nothing outside it', async (t) => {
  const app = await start(t);
  const page = await request(app);
  assert.equal(page.status, 200);
  assert.match(page.text, /tillroll/);
  assert.ok(page.headers['content-security-policy']);
  for (const path of ['/../package.json', '/%2e%2e/package.json', '/..%5cpackage.json', '/%00', '/%', '/core'])
    assert.notEqual((await request(app, { path })).status, 200, path);
});

test('other sites cannot read or drive it', async (t) => {
  const app = await start(t);
  assert.equal((await request(app, { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await post(app, '/api/state', '{"paper":"out"}', {})).status, 403);
  assert.equal(app.state.paper, 'ok');
});

test('the viewer API prints, changes state and clears', async (t) => {
  const app = await start(t);
  assert.equal((await post(app, '/api/print', Buffer.from('hi\n'))).status, 204);
  assert.equal(app.receipts.length, 1);
  assert.equal((await post(app, '/api/state', '{"paper":"low"}')).status, 204);
  assert.equal(app.state.paper, 'low');
  assert.equal((await post(app, '/api/state', '{"paper":"purple"}')).status, 400);
  assert.equal((await post(app, '/api/state', 'nope')).status, 400);
  assert.equal((await post(app, '/api/clear')).status, 204);
  assert.equal(app.receipts.length, 0);
});

test('paper is changed from the viewer, for new jobs and idle connections', async (t) => {
  const app = await start(t);
  const s = await connect(app);
  t.after(() => s.destroy());
  s.write(Uint8Array.of(0x10, 4, 1));
  await once(s, 'data');
  assert.equal((await post(app, '/api/paper', '{"type":"label","width":50,"height":30}')).status, 400);
  assert.equal((await post(app, '/api/printer', '{"id":"generic-label"}')).status, 204);
  assert.equal((await post(app, '/api/paper', '{"type":"label","width":50,"height":30}')).status, 204);
  s.write('idle\n');
  (await connect(app)).end('new\n');
  await until(() => app.receipts.length === 2);
  assert.deepEqual(app.receipts.map((r) => [r.width, r.label]), [[400, 240], [400, 240]]);
  for (const bad of ['{"type":"roll","width":9999}', 'null', '[]', 'nope']) assert.equal((await post(app, '/api/paper', bad)).status, 400, bad);
  assert.equal((await post(app, '/api/paper', '{"type":"roll","width":58}', {})).status, 403);
});

test('a label sent over TCP is recognised, and one held by an open cover keeps its image intact', async (t) => {
  const app = await start(t);
  const job = Buffer.concat([Buffer.from('N\r\nq80\r\nQ8,24\r\nGW0,0,10,1,'), Buffer.from([0x10, 4, 1, 0x10, 4, 2, 1, 2, 3, 4]), Buffer.from('\r\nP1\r\n')]);
  app.setState({ cover: 'open' });
  const s = await connect(app);
  s.end(job);
  await once(s, 'close');
  app.setState({ cover: 'closed' });
  (await connect(app)).end(job);
  await until(() => app.receipts.length === 2);
  for (const r of app.receipts) {
    assert.equal(r.drawing, true);
    assert.deepEqual([...Buffer.from(r.items[0].bits, 'base64')], [0x10, 4, 1, 0x10, 4, 2, 1, 2, 3, 4].map((b) => ~b & 255));
  }
});

test('each printer keeps its own paper, saved for the next run', async (t) => {
  const settingsFile = path.join(mkdtempSync(path.join(os.tmpdir(), 'tillroll-')), 'settings.json');
  t.after(() => rmSync(path.dirname(settingsFile), { recursive: true, force: true }));
  const app = await start(t, { settingsFile });
  assert.equal(app.model.id, 'generic-receipt');
  assert.equal((await post(app, '/api/printer', '{"id":"argox-cp-3140l"}')).status, 204);
  assert.deepEqual([app.paper.dpi, app.paper.type], [300, 'label']);
  assert.equal((await post(app, '/api/paper', '{"type":"label","width":55,"height":28}')).status, 204);
  assert.equal((await post(app, '/api/paper', '{"type":"roll","width":80}')).status, 400);
  assert.equal((await post(app, '/api/paper', '{"type":"label","width":110,"height":28}')).status, 400);
  assert.equal((await post(app, '/api/printer', '{"id":"epson-tm-t88vii"}')).status, 204);
  assert.equal(app.paper.dots, 512);
  for (const bad of ['{"id":"nope"}', '{"id":"__proto__"}', '{}', 'null']) assert.equal((await post(app, '/api/printer', bad)).status, 400, bad);
  assert.equal((await post(app, '/api/printer', '{"id":"argox-cp-3140l"}')).status, 204);
  assert.deepEqual([app.paper.width, app.paper.height], [55, 28]);
  app.close();
  const again = await start(t, { settingsFile });
  assert.deepEqual([again.model.id, again.paper.width, again.paper.height, again.paper.labelDots], ['argox-cp-3140l', 55, 28, 331]);
  writeFileSync(settingsFile, '{broken');
  assert.equal((await start(t, { settingsFile })).model.id, 'generic-receipt');
});

test('a receipt printer only reads receipts, and says what it is', async (t) => {
  const app = await start(t, { printer: 'epson-tm-t88vii' });
  (await connect(app)).end('N\nq400\nP1\n');
  await until(() => app.receipts.length === 1);
  assert.equal(app.receipts[0].drawing, undefined);
  const s = await connect(app);
  t.after(() => s.destroy());
  s.write(Uint8Array.of(0x1d, 0x49, 67));
  assert.equal(String((await once(s, 'data'))[0]).slice(1, -1), 'TM-T88VII');
});

test('a port already in use is reported clearly', async (t) => {
  const app = await start(t);
  const second = createTillroll({ port: app.port, uiPort: 0 });
  await assert.rejects(second.listen(), /already in use/);
});

function fakeWindows() {
  const w = {
    NAME: 'tillroll', RAW_NAME: 'tillroll raw', printer: null, calls: [],
    async installed() { return w.printer; },
    async addPrinter({ port, ippPort }) { w.calls.push(['add', port, ippPort]); await new Promise((r) => setTimeout(r, 50)); w.printer = { raw: { port, driver: 'Generic / Text Only' }, ipp: { port: ippPort } }; return null; },
    async removePrinter() { w.calls.push(['remove']); w.printer = null; },
  };
  return w;
}
const windowsPost = (app, action, headers = { 'x-tillroll': '1' }) => request(app, { method: 'POST', path: '/api/windows', headers, body: JSON.stringify({ action }) });

test('the viewer adds and removes the Windows printer on the port tillroll is using', async (t) => {
  const windows = fakeWindows();
  const app = await start(t, { windows });
  assert.deepEqual(JSON.parse((await request(app, { path: '/api/windows' })).text), { supported: true, printer: null, port: app.port, ippPort: app.ippPort, name: 'tillroll', rawName: 'tillroll raw', note: null });

  const added = JSON.parse((await windowsPost(app, 'add')).text);
  assert.deepEqual(added.printer, { raw: { port: app.port, driver: 'Generic / Text Only' }, ipp: { port: app.ippPort } });
  assert.deepEqual(windows.calls, [['add', app.port, app.ippPort]]);

  const removed = await windowsPost(app, 'remove');
  assert.equal(JSON.parse(removed.text).printer, null);

  assert.equal((await windowsPost(app, 'format-disk')).status, 400);
  assert.equal((await windowsPost(app, 'add', {})).status, 403);
  assert.equal(windows.calls.length, 2);
});

test('only one Windows change runs at a time', async (t) => {
  const windows = fakeWindows();
  const app = await start(t, { windows });
  const [a, b] = await Promise.all([windowsPost(app, 'add'), windowsPost(app, 'add')]);
  assert.deepEqual([a.status, b.status].sort(), [200, 400]);
  assert.equal(windows.calls.length, 1);
});

test('without Windows the printer section says so', async (t) => {
  const app = await start(t);
  assert.deepEqual(JSON.parse((await request(app, { path: '/api/windows' })).text), { supported: false });
  assert.equal((await windowsPost(app, 'add')).status, 400);
});

test('tests can read prints back as text, and wait for the next one', async (t) => {
  const app = await start(t);
  assert.equal((await request(app, { path: '/api/receipts/latest' })).status, 404);
  const waiting = request(app, { path: '/api/receipts/latest?wait=3000' });
  (await connect(app)).end('Total 4.50\n\x1dV\x00');
  const first = JSON.parse((await waiting).text);
  assert.equal(first.cut, 'full');
  assert.equal(first.text, 'Total 4.50');
  const [listed] = JSON.parse((await request(app, { path: '/api/receipts' })).text);
  assert.deepEqual([listed.id, listed.title, listed.text, listed.problems], [first.id, 'Total 4.50', 'Total 4.50', 0]);
  assert.equal(JSON.parse((await request(app, { path: `/api/receipts/${first.id}` })).text).id, first.id);
  const none = await request(app, { path: `/api/receipts/latest?after=${first.id}&wait=100` });
  assert.equal(none.status, 404);
});

test('the viewer gets short summaries and only the newest print in full', async (t) => {
  const app = await start(t);
  for (const [n, word] of ['one', 'two'].entries()) {
    (await connect(app)).end(`${word}\n\x1dV\x00`);
    await until(() => app.receipts.length === n + 1);
  }
  const res = await new Promise((resolve) => http.get({ port: app.uiPort, host: '127.0.0.1', path: '/api/events' }, resolve));
  const [chunk] = await once(res, 'data');
  res.destroy();
  const hello = JSON.parse(String(chunk).split('data: ')[1]);
  assert.deepEqual(hello.receipts.map((r) => [r.title, 'items' in r]), [['one', false], ['two', false]]);
  assert.equal(hello.latest.id, hello.receipts[1].id);
});
