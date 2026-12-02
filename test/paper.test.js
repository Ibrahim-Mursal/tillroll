import test from 'node:test';
import assert from 'node:assert/strict';
import { makePaper, parseLabel } from '../web/core/paper.js';
import { MODELS, sizesFor } from '../web/core/models.js';
import { Decoder } from '../web/core/decoder.js';

const roll = (width) => makePaper({ type: 'roll', width });
const label = (width, height) => makePaper({ type: 'label', width, height });
const bytes = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
function printer(paper) {
  const receipts = [];
  const d = new Decoder({ paper, onReceipt: (r) => receipts.push(r) });
  return { d, receipts };
}

test('paper sizes become printer dots', () => {
  assert.deepEqual([58, 80, 112].map((w) => roll(w).dots), [384, 576, 832]);
  assert.deepEqual([label(50, 30).dots, label(50, 30).labelDots], [400, 240]);
  assert.equal(parseLabel('55.1x28').labelDots, 224);
  assert.deepEqual([makePaper({ type: 'label', width: 55, height: 28, dpi: 300 })].map((p) => [p.dots, p.labelDots]), [[650, 331]]);
  assert.throws(() => makePaper({ type: 'label', width: 55, height: 28, dpi: 600 }));
  for (const m of MODELS) for (const p of sizesFor(m)) makePaper({ ...p, dpi: 203 }, m);
});

test('bad paper is refused', () => {
  for (const p of [undefined, {}, { type: 'toString', width: 80 }, { type: 'roll', width: 39 }, { type: 'roll', width: '80' },
    { type: 'roll', width: NaN }, { type: 'label', width: 50 }, { type: 'label', width: 50, height: 1e9 }])
    assert.throws(() => makePaper(p));
  for (const s of ['50', '50x', 'x30', '50x30x2', '-5x30', '1e3x30']) assert.throws(() => parseLabel(s));
});

test('text wraps at the edge of the loaded paper', () => {
  const { d, receipts } = printer(label(40, 30)); // 320 dots, 26 characters
  d.push(bytes('x'.repeat(30) + '\n'));
  d.end();
  assert.deepEqual(receipts[0].items.map((i) => i.runs[0].text.length), [26, 4]);
  assert.equal(receipts[0].label, 240);
});

test('form feed moves to the next label, and does nothing on a roll', () => {
  for (const [paper, types] of [[label(50, 30), ['line', 'page', 'line']], [roll(80), ['line', 'line']]]) {
    const { d, receipts } = printer(paper);
    d.push(bytes('a\n\x0cb\n'));
    d.end();
    assert.deepEqual(receipts[0].items.map((i) => i.type), types);
  }
});

test('a form feed alone prints nothing', () => {
  const { d, receipts } = printer(label(50, 30));
  d.push(bytes('\x0c'));
  d.end();
  assert.equal(receipts.length, 0);
});

test('new paper waits for the receipt being printed', () => {
  const { d, receipts } = printer(roll(80));
  d.push(bytes('first\n'));
  d.setPaper(label(50, 30));
  d.push(bytes('still first\n\x1dV\0second\n'));
  d.end();
  assert.deepEqual(receipts.map((r) => [r.width, r.label]), [[576, undefined], [400, 240]]);
  assert.equal(receipts[1].items[0].area, 400);
});

test('new paper is used straight away when nothing is printed yet', () => {
  const { d, receipts } = printer(roll(80));
  d.push(bytes('\x1b@'));
  d.setPaper(roll(58));
  d.push(bytes('hi\n'));
  d.end();
  assert.equal(receipts[0].width, 384);
});
