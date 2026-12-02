import test from 'node:test';
import assert from 'node:assert/strict';
import { StarDecoder } from '../web/core/star.js';
import { Printer } from '../web/core/printer.js';

const ESC = 0x1b, GS = 0x1d;
const bytes = (...parts) => Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...Buffer.from(p, 'latin1')] : p)));
function run(input) {
  const receipts = [];
  const events = [];
  const d = new StarDecoder({ paper: { dots: 576, dpi: 203 }, onReceipt: (r) => receipts.push(r), onEvent: (e) => events.push(e) });
  d.push(input);
  d.end();
  return { receipts, events };
}
const lines = (r) => r.items.filter((i) => i.type === 'line').map((l) => l.runs.map((x) => x.text ?? '').join(''));

test('Star text styles, alignment and cut', () => {
  const { receipts } = run(bytes([ESC, 0x40], [ESC, GS, 0x61, 1], [ESC, 0x45], 'Bold', [ESC, 0x46], '\n', [ESC, 0x69, 1, 2], 'Big', '\n', [ESC, 0x64, 3]));
  const [r] = receipts;
  assert.equal(r.cut, 'partial');
  assert.deepEqual(lines(r), ['Bold', 'Big']);
  const [bold, big] = r.items.filter((i) => i.type === 'line');
  assert.deepEqual([bold.align, bold.runs[0].bold, big.runs[0].sx, big.runs[0].sy], [1, true, 3, 2]);
  assert.deepEqual(r.commands.filter((c) => c.unknown), []);
});

test('Star barcodes, QR codes and the drawer', () => {
  const qr = 'https://example.com';
  const { receipts, events } = run(bytes(
    [ESC, 0x62, 3, 2, 2, 50], '4006381333931', [0x1e],
    [ESC, GS, 0x79, 0x53, 0x32, 4], [ESC, GS, 0x79, 0x44, 0x31, 0, qr.length, 0], qr, [ESC, GS, 0x79, 0x50],
    [0x07], [ESC, 0x64, 2],
  ));
  const [r] = receipts;
  const barcode = r.items.find((i) => i.type === 'barcode');
  assert.deepEqual([barcode.sym, barcode.data, barcode.height, barcode.hri], ['EAN13', '4006381333931', 50, 2]);
  assert.deepEqual(r.items.find((i) => i.type === 'qr'), { type: 'qr', data: qr, size: 4, ec: 'L', align: 0, left: 0, area: 576 });
  assert.equal(events[0].type, 'drawer');
  assert.equal(r.cut, 'full');
});

test('Star raster graphics become one image per run of lines', () => {
  const row = (fill) => [0x62, 2, 0, fill, fill];
  const { receipts } = run(bytes([ESC, 0x2a, 0x72, 0x41], row(0xff), row(0x0f), row(0xf0), [ESC, 0x2a, 0x72, 0x59], '10', [0], row(0xaa), [ESC, 0x0c, 0], [ESC, 0x2a, 0x72, 0x42]));
  const [r] = receipts;
  const images = r.items.filter((i) => i.type === 'image');
  assert.deepEqual(images.map((i) => [i.w, i.h]), [[16, 3], [16, 1]]);
  assert.equal(r.items.find((i) => i.type === 'feed').dots, 10);
  assert.equal(r.cut, 'full');
  assert.deepEqual(r.commands.filter((c) => c.unknown), []);
});

test('a Star printer reads Star commands, not ESC/POS', () => {
  const receipts = [];
  const p = new Printer({ language: 'star', paper: { dots: 576, dpi: 203 }, onReceipt: (r) => receipts.push(r) });
  p.push(bytes('Star', '\n', [ESC, 0x64, 0]));
  p.end();
  assert.equal(receipts[0].cut, 'full');
});

test('random bytes never throw in the Star decoder', () => {
  for (let n = 0; n < 200; n++) {
    const junk = Uint8Array.from({ length: 300 }, () => Math.floor(Math.random() * 256));
    run(junk);
    run(bytes([ESC, 0x2a, 0x72, 0x41], junk));
  }
});
