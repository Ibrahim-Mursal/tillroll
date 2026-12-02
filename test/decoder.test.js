import test from 'node:test';
import assert from 'node:assert/strict';
import { Decoder } from '../web/core/decoder.js';

const bytes = (...parts) =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...Buffer.from(p, 'latin1')] : p)));

function run(input, options = {}, chunk = Infinity) {
  const receipts = [];
  const replies = [];
  const events = [];
  const d = new Decoder({
    ...options,
    onReceipt: (r) => receipts.push(r),
    onReply: (b) => replies.push([...b]),
    onEvent: (e) => events.push(e),
  });
  for (let i = 0; i < input.length; i += chunk) d.push(input.subarray(i, Math.min(i + chunk, input.length)));
  d.end();
  return { receipts, replies, events };
}
const textOf = (r) =>
  r.items.filter((i) => i.type === 'line').map((l) => l.runs.map((x) => x.text ?? '').join(''));

const CUT = [0x1d, 0x56, 0x00];
const LF = [0x0a];

test('plain text becomes lines', () => {
  const { receipts } = run(bytes('Hello', LF, 'World', LF, CUT));
  assert.equal(receipts.length, 1);
  assert.deepEqual(textOf(receipts[0]), ['Hello', 'World']);
  assert.equal(receipts[0].cut, 'full');
});

test('each cut starts a new receipt, and an uncut tail is flushed at end', () => {
  const { receipts } = run(bytes('A', LF, CUT, 'B', LF, [0x1d, 0x56, 66, 3], 'C'));
  assert.deepEqual(receipts.map((r) => r.cut), ['full', 'partial', null]);
  assert.deepEqual(textOf(receipts[2]), ['C']);
});

test('a cut with nothing on the paper does not make an empty receipt', () => {
  assert.equal(run(bytes([0x1b, 0x40], CUT)).receipts.length, 0);
});

test('output does not depend on how TCP splits the bytes', () => {
  const input = bytes(
    [0x1b, 0x40], [0x1b, 0x61, 1], [0x1d, 0x21, 0x11], 'BIG', LF, [0x1d, 0x21, 0],
    [0x1d, 0x76, 0x30, 0, 2, 0, 2, 0, 0xff, 0x00, 0x0f, 0xf0],
    [0x1d, 0x28, 0x6b, 4, 0, 49, 80, 48, 0x58], [0x1d, 0x28, 0x6b, 3, 0, 49, 81, 48],
    [0x1d, 0x6b, 73, 5], '{BABC', 'end', LF, CUT);
  const whole = run(input).receipts;
  for (const size of [1, 2, 3, 7]) assert.deepEqual(run(input, {}, size).receipts, whole);
});

test('styles and alignment are recorded on runs', () => {
  const { receipts } = run(bytes([0x1b, 0x61, 2], [0x1b, 0x45, 1], 'B', [0x1b, 0x45, 0], [0x1d, 0x42, 1], 'i', LF));
  const line = receipts[0].items[0];
  assert.equal(line.align, 2);
  assert.equal(line.runs[0].bold, true);
  assert.equal(line.runs[1].bold, false);
  assert.equal(line.runs[1].invert, true);
});

test('80 mm paper fits 48 font A columns, then wraps', () => {
  const { receipts } = run(bytes('x'.repeat(50), LF));
  assert.deepEqual(textOf(receipts[0]).map((s) => s.length), [48, 2]);
});

test('58 mm paper fits 32 columns, and double width halves that', () => {
  const { receipts } = run(bytes('x'.repeat(33), LF, [0x1d, 0x21, 0x10], 'y'.repeat(17), LF), { width: 384 });
  assert.deepEqual(textOf(receipts[0]).map((s) => s.length), [32, 1, 16, 1]);
});

test('tabs move to every eighth column', () => {
  const { receipts } = run(bytes('ab', [9], 'c', LF));
  assert.equal(receipts[0].items[0].runs[1].x, 8 * 12);
});

test('ESC t selects a code page', () => {
  const at = (n, b) => textOf(run(bytes([0x1b, 0x74, n], [b], LF)).receipts[0])[0];
  assert.equal(at(0, 0x82), 'é');
  assert.equal(at(19, 0xd5), '€');
  assert.equal(at(16, 0x80), '€');
  assert.equal(at(17, 0x80), 'А');
});

test('utf-8 mode survives a character split across packets', () => {
  const input = Uint8Array.from([...Buffer.from('é€日', 'utf8'), 0x0a]);
  assert.deepEqual(textOf(run(input, { encoding: 'utf-8' }, 1).receipts[0]), ['é€日']);
});

test('raster image', () => {
  const { receipts } = run(bytes([0x1d, 0x76, 0x30, 0, 1, 0, 2, 0, 0x80, 0x01]));
  const img = receipts[0].items[0];
  assert.equal(img.type, 'image');
  assert.deepEqual([img.w, img.h, img.bits], [8, 2, 'gAE=']);
});

test('GS ( L stores then prints a graphic', () => {
  const { receipts } = run(bytes(
    [0x1d, 0x28, 0x4c, 11, 0, 48, 112, 48, 1, 1, 49, 8, 0, 1, 0, 0xff],
    [0x1d, 0x28, 0x4c, 2, 0, 48, 50]));
  assert.deepEqual([receipts[0].items[0].w, receipts[0].items[0].h], [8, 1]);
});

test('QR store and print', () => {
  const { receipts } = run(bytes(
    [0x1d, 0x28, 0x6b, 3, 0, 49, 67, 6], [0x1d, 0x28, 0x6b, 3, 0, 49, 69, 50],
    [0x1d, 0x28, 0x6b, 8, 0, 49, 80, 48], 'hello', [0x1d, 0x28, 0x6b, 3, 0, 49, 81, 48]));
  const qr = receipts[0].items[0];
  assert.deepEqual([qr.type, qr.data, qr.size, qr.ec], ['qr', 'hello', 6, 'Q']);
});

test('both barcode forms', () => {
  const { receipts } = run(bytes([0x1d, 0x6b, 4], 'AB1', [0], [0x1d, 0x6b, 67, 12], '400638133393'));
  const codes = receipts[0].items.map((i) => [i.sym, i.data]);
  assert.deepEqual(codes, [['CODE39', 'AB1'], ['EAN13', '400638133393']]);
});

test('drawer kick is an event, not ink', () => {
  const { events, receipts } = run(bytes([0x1b, 0x70, 0, 25, 250]));
  assert.deepEqual(events.map((e) => e.type), ['drawer']);
  assert.equal(receipts.length, 0);
});

test('status replies follow the simulated state', () => {
  const ask = bytes([0x10, 4, 1], [0x10, 4, 2], [0x10, 4, 4], [0x1d, 0x72, 1]);
  assert.deepEqual(run(ask).replies, [[0x12], [0x12], [0x12], [0x00]]);
  const state = { paper: 'out', cover: 'closed' };
  assert.deepEqual(run(ask, { state }).replies, [[0x1a], [0x32], [0x7e], [0x0f]]);
  assert.deepEqual(run(bytes([0x10, 4, 2]), { state: { paper: 'ok', cover: 'open' } }).replies, [[0x16]]);
});

test('status bytes inside image data are not answered', () => {
  const { replies } = run(bytes([0x1d, 0x76, 0x30, 0, 3, 0, 1, 0, 0x10, 0x04, 0x01]));
  assert.equal(replies.length, 0);
});

test('unknown commands are reported and decoding carries on', () => {
  const { receipts } = run(bytes([0x1b, 0x01], 'ok', LF));
  assert.deepEqual(textOf(receipts[0]), ['ok']);
  assert.ok(receipts[0].commands.some((c) => c.unknown));
});

test('a command cut off by end of stream is reported, not thrown', () => {
  const { receipts } = run(bytes('hi', LF, [0x1d, 0x76, 0x30, 0, 10, 0]));
  assert.ok(receipts[0].commands.some((c) => /incomplete/i.test(c.name)));
});

test('an absurd image size is refused instead of buffered', () => {
  const { receipts } = run(bytes([0x1d, 0x76, 0x30, 0, 0xff, 0xff, 0xff, 0xff], 'ok', LF));
  assert.ok(receipts[0].commands.some((c) => c.unknown && /too large/i.test(c.detail)));
});

test('random bytes never throw', () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16) & 255;
  for (let i = 0; i < 300; i++) {
    const b = Uint8Array.from({ length: 400 }, () => (rnd() < 90 ? [0x1b, 0x1d, 0x1c, 0x10][rnd() & 3] : rnd()));
    run(b, {}, 37);
  }
});

test('Arabic-script text gets one note that printers leave it unjoined', () => {
  const { events, receipts } = run(Uint8Array.from([...Buffer.from('سڵاو سڵاو\n', 'utf8'), ...CUT]), { encoding: 'utf-8' });
  assert.equal(receipts.length, 1);
  const notes = events.filter((e) => e.type === 'note');
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /unjoined/);
});

test('page mode composes an area and prints it as one block', () => {
  const ESC = 0x1b, GS = 0x1d;
  const { receipts } = run(bytes(
    'Before', LF,
    [ESC, 0x4c], // page mode
    [ESC, 0x57, 0, 0, 0, 0, 0x80, 1, 200, 0], // area 384 x 200 at 0, 0
    [ESC, 0x54, 3], // top to bottom
    [ESC, 0x61, 1], 'Sideways', LF,
    [GS, 0x24, 100, 0], 'Lower', LF,
    [0x0c], // print, back to standard mode
    'After', LF, CUT,
  ));
  const [r] = receipts;
  const page = r.items.find((i) => i.type === 'pagemode');
  assert.deepEqual([page.dir, page.w, page.h], [3, 384, 200]);
  assert.deepEqual(page.items.filter((i) => i.type === 'line').map((l) => [l.runs[0].text, l.align]), [['Sideways', 0], ['Lower', 0]]);
  assert.deepEqual(page.items.find((i) => i.type === 'pos'), { type: 'pos', y: 100 });
  assert.deepEqual(textOf(r), ['Before', 'After']);
  assert.deepEqual(r.commands.filter((c) => c.unknown), []);
});

test('ESC FF prints the page and stays in page mode; ESC S drops an unprinted page', () => {
  const ESC = 0x1b;
  const { receipts } = run(bytes([ESC, 0x4c], 'One', LF, [ESC, 0x0c], 'Two', LF, [ESC, 0x0c], 'Dropped', LF, [ESC, 0x53], 'Standard', LF, CUT));
  const pages = receipts[0].items.filter((i) => i.type === 'pagemode');
  assert.deepEqual(pages.map((p) => p.items[0].runs[0].text), ['One', 'Two']);
  assert.deepEqual(textOf(receipts[0]), ['Standard']);
});

test('ESC V turns characters a quarter turn', () => {
  const { receipts } = run(bytes([0x1b, 0x56, 1], 'Turned', LF, [0x1b, 0x56, 0], 'Upright', LF, CUT));
  const runs = receipts[0].items.filter((i) => i.type === 'line').map((l) => l.runs[0].rotate);
  assert.deepEqual(runs, [true, false]);
});
