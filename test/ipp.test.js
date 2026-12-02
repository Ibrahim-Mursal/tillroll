import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createTillroll } from '../src/server.js';
import { decodePwg, toEscpos } from '../src/pwg.js';
import { parseRequest, response } from '../src/ipp.js';

// A one-page PWG Raster in 8-bit gray: a black bar on white, compressed the way drivers do.
function pwgPage({ width = 64, height = 40, dpi = 203, bar = [8, 16] } = {}) {
  const header = Buffer.alloc(1796);
  header.writeUInt32BE(dpi, 276); header.writeUInt32BE(dpi, 280);
  header.writeUInt32BE(width, 372); header.writeUInt32BE(height, 376);
  header.writeUInt32BE(8, 384); header.writeUInt32BE(8, 388); header.writeUInt32BE(width, 392);
  header.writeUInt32BE(18, 400); // sGray
  const lines = [];
  for (let y = 0; y < height; y++) {
    if (y >= bar[0] && y < bar[1]) lines.push(Buffer.from([0, 31, 0, 0x80])); // 32 black pixels, then white to the end
    else lines.push(Buffer.from([0, 0x80]));
  }
  return Buffer.concat([Buffer.from('RaS2'), header, ...lines]);
}

function ippRequest(op, attrs = [], data = Buffer.alloc(0)) {
  const head = Buffer.from([2, 0, op >> 8, op & 255, 0, 0, 0, 7, 1]);
  const fields = attrs.map(([tag, name, value]) => {
    const n = Buffer.from(name), v = typeof value === 'number' ? Buffer.from([0, 0, 0, value]) : Buffer.from(value);
    const b = Buffer.alloc(5 + n.length + v.length);
    b[0] = tag; b.writeUInt16BE(n.length, 1); n.copy(b, 3); b.writeUInt16BE(v.length, 3 + n.length); v.copy(b, 5 + n.length);
    return b;
  });
  return Buffer.concat([head, ...fields, Buffer.from([3]), data]);
}

function post(port, body, type = 'application/ipp') {
  return new Promise((resolve, reject) => {
    const req = http.request({ port, host: '127.0.0.1', method: 'POST', path: '/ipp/print', headers: { 'content-type': type } }, (res) => {
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('PWG Raster pages decode, and blank paper at the end is left off', () => {
  const [page] = decodePwg(pwgPage());
  assert.deepEqual([page.width, page.height, page.dpi], [64, 40, 203]);
  assert.equal(page.gray[10 * 64 + 5], 0);
  assert.equal(page.gray[10 * 64 + 40], 255);
  const bytes = toEscpos([page], { dots: 64, dpi: 203, cutter: true });
  // GS v 0: 8 bytes wide, 16 rows (the bar ends at row 16; the white below is dropped).
  assert.deepEqual([...bytes.subarray(2, 10)], [0x1d, 0x76, 0x30, 0, 8, 0, 16, 0]);
  assert.throws(() => decodePwg(Buffer.from('%PDF-1.7')), /Not a PWG/);
});

test('IPP answers in the shape it was asked', () => {
  const r = parseRequest(response(0, 9, [[1, { 'attributes-charset': [0x47, 'utf-8'] }]]));
  assert.equal(r.id, 9);
  assert.deepEqual(r.attrs['attributes-charset'], ['utf-8']);
});

test('a page sent over IPP prints as an image on the chosen printer', async (t) => {
  const app = createTillroll({ port: 0, uiPort: 0, ippPort: 0, webPort: 0, idleMs: 50, printer: 'epson-tm-t20iii' });
  await app.listen();
  t.after(() => app.close());

  const info = parseRequest((await post(app.ippPort, ippRequest(0x0b))).body);
  assert.equal(info.op, 0); // status OK
  assert.deepEqual(info.attrs['document-format-supported'], ['image/pwg-raster']);
  assert.match(info.attrs['printer-make-and-model'][0], /Epson TM-T20III/);

  const printed = parseRequest((await post(app.ippPort, ippRequest(0x02, [[0x49, 'document-format', 'image/pwg-raster']], pwgPage({ width: 576 })))).body);
  assert.equal(printed.op, 0);
  await new Promise((r) => setTimeout(r, 300));
  const receipt = app.receipts.at(-1);
  assert.equal(receipt.items[0].type, 'image');
  assert.equal(receipt.items[0].w, 576);
  assert.equal(receipt.cut, 'partial');
  assert.ok(!receipt.commands.some((c) => c.unknown));

  // Two-step jobs, as Windows sends them.
  const created = parseRequest((await post(app.ippPort, ippRequest(0x05))).body);
  const id = created.attrs['job-id'][0];
  await post(app.ippPort, ippRequest(0x06, [[0x21, 'job-id', id], [0x22, 'last-document', Buffer.from([1])]], pwgPage({ width: 576 })));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(app.receipts.length, 2);
});

test('the IPP port refuses anything a web page could send', async (t) => {
  const app = createTillroll({ port: 0, uiPort: 0, ippPort: 0, webPort: 0 });
  await app.listen();
  t.after(() => app.close());
  assert.equal((await post(app.ippPort, 'x', 'text/plain')).status, 415);
  assert.equal((await post(app.ippPort, Buffer.from([1]))).status, 400);
});

test('the document name a program sends becomes the print title, and a broken page is reported', async (t) => {
  const app = createTillroll({ port: 0, uiPort: 0, ippPort: 0, webPort: 0, idleMs: 50 });
  await app.listen();
  t.after(() => app.close());
  await post(app.ippPort, ippRequest(0x02, [[0x42, 'job-name', 'Owlava Pharmacy']], pwgPage({ width: 576 })));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(app.receipts.at(-1).title, 'Owlava Pharmacy');

  const notes = [];
  const events = http.get({ port: app.uiPort, host: '127.0.0.1', path: '/api/events' }, (res) => res.on('data', (d) => notes.push(String(d))));
  t.after(() => events.destroy());
  await new Promise((r) => setTimeout(r, 100));
  const broken = pwgPage({ width: 576 }).subarray(0, 1820);
  const answer = parseRequest((await post(app.ippPort, ippRequest(0x02, [[0x42, 'job-name', 'Bad page']], broken))).body);
  assert.notEqual(answer.op, 0);
  await new Promise((r) => setTimeout(r, 100));
  assert.match(notes.join(''), /"Bad page\\" could not be printed: The page ends early/);
});
