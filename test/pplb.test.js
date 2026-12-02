import test from 'node:test';
import assert from 'node:assert/strict';
import { detect } from '../web/core/pplb.js';
import { Printer } from '../web/core/printer.js';
import { makePaper, DEFAULT_PAPER } from '../web/core/paper.js';
import { sampleReceipt, sampleLabel } from '../web/core/sample.js';

const bytes = (...parts) => Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : [...p])));
const label = (dpi = 203) => makePaper({ type: 'label', width: 50, height: 30, dpi });

function run(input, options = {}, chunk = Infinity) {
  const receipts = [], events = [];
  const p = new Printer({ paper: label(), onReceipt: (r) => receipts.push(r), onEvent: (e) => events.push(e), ...options });
  for (let i = 0; i < input.length; i += Math.min(chunk, input.length)) p.push(input.subarray(i, i + chunk));
  p.end();
  return { receipts, events, problems: receipts.flatMap((r) => r.commands.filter((c) => c.unknown)) };
}

// What the Argox Windows driver sends before its image, captured from a real driver.
const DRIVER = bytes('I8,1,001\r\nZN\r\nq651\r\nO\r\nJF\r\n\x1bKIZZQ0\r\n\x1bKI9+0.0\r\nZT\r\nQ330,B37\r\n\x1bArg\x1b\x1blabel 279 31\r\n\x1b\x1bexit\r\n\x1bKI80\r\nN\r\nGW8,3,2,2,', [0xff, 0x0a, 0x7f, 0x0d], '\r\nP1\r\n');

test('a job is told apart from a receipt by its first lines', () => {
  for (const job of ['N\nq400\n', 'N\r\nA10,10,0,3,1,1,N,"x"\r\n', '\nN\nB1,2,0,1,2,2,50,N,"1"\n', 'q400\n', 'S3\nD8\n', 'I8,1,001\r\n'])
    assert.equal(detect(bytes(job)), 'pplb', job);
  for (const job of ['Hello\n', '\x1b@', 'N\nothing\n', 'ORDER\n12 items\n', 'D\n', 'S3\nmall coffee\n', '\x10\x04\x01', 'x'])
    assert.equal(detect(bytes(job)), 'escpos', job);
  for (const job of ['', '\n', 'N', 'N\n', 'N\r', 'S3\n', 'ORDER']) assert.equal(detect(bytes(job)), null, job);
  assert.equal(detect(DRIVER), 'pplb');
  assert.equal(detect(sampleReceipt()), 'escpos');
  assert.equal(detect(sampleLabel()), 'escpos');
});

test('real driver output prints with nothing unknown, however it is split up', () => {
  const paper = makePaper({ type: 'label', width: 55, height: 28, dpi: 300 });
  const whole = run(DRIVER, { paper });
  assert.equal(whole.receipts.length, 1);
  assert.deepEqual(whole.problems, []);
  assert.deepEqual([...Buffer.from(whole.receipts[0].items[0].bits, 'base64')], [0x00, 0xf5, 0x80, 0xf2]);
  for (const chunk of [1, 3, 7, 50]) assert.deepEqual(run(DRIVER, { paper }, chunk).receipts, whole.receipts);
});

test('everything on a label is placed', () => {
  const { receipts: [r], problems } = run(bytes('N\nq400\nQ240,24\nA10,20,1,4,2,3,R,"a, \\"b\\""\nB5,6,0,1,2,4,80,B,"1234"\nb1,2,Q,s5,eH,"hi"\nLO1,2,3,4\nLW1,2,3,4\nLE1,2,3,4\nX1,2,3,40,50\nLS1,2,3,40,50\nP2,3\n'));
  assert.deepEqual(problems, []);
  assert.equal(r.copies, 6);
  assert.deepEqual(r.items[0], { type: 'text', x: 10, y: 20, turn: 1, font: '4', sx: 2, sy: 3, invert: true, text: 'a, "b"' });
  assert.deepEqual([r.items[1].sym, r.items[1].data], ['CODE128', '{C\x0c\x22']);
  assert.deepEqual([r.items[2].size, r.items[2].ec, r.items[2].data], [5, 'H', 'hi']);
  assert.deepEqual(r.items.slice(3).map((i) => i.type), ['rect', 'rect', 'rect', 'box', 'diagonal']);
});

test('text uses the chosen code page', () => {
  const { receipts: [r] } = run(bytes('N\nI8,A,001\nA1,1,0,3,1,1,N,"caf', [0xe9], '"\nP1\n'), { language: 'pplb' });
  assert.equal(r.items[0].text, 'café');
});

test('a job for another label size is flagged', () => {
  const wrong = run(bytes('N\nq651\nQ330,24\nA1,1,0,3,1,1,N,"x"\nP1\n'));
  assert.equal(wrong.problems[0].name, 'Wrong label size');
  assert.deepEqual(run(bytes('N\nq400\nQ240,24\nA1,1,0,3,1,1,N,"x"\nP1\n')).problems, []);
});

test('on a receipt roll the job decides the label size', () => {
  const { receipts: [r] } = run(bytes('N\nq300\nQ200,24\nA1,1,0,3,1,1,N,"x"\nP1\n'), { paper: DEFAULT_PAPER });
  assert.deepEqual([r.width, r.label], [300, 200]);
});

test('a narrower form is centred unless R places it', () => {
  assert.equal(run(bytes('N\nq300\nP1\n')).receipts[0].left, 50);
  const r = run(bytes('N\nq300\nR7,9\nP1\n')).receipts[0];
  assert.deepEqual([r.left, r.top], [7, 9]);
});

test('N clears the label, P keeps it', () => {
  const { receipts } = run(bytes('N\nq400\nLO1,1,1,1\nP1\nP1\nN\nLO2,2,2,2\nP1\n'));
  assert.deepEqual(receipts.map((r) => r.items[0].x), [1, 1, 2]);
});

test('problems are reported, not thrown', () => {
  const { problems } = run(bytes('N\nq400\nA1,1\nA1,1,0,Z,1,1,N,"x"\nA1,1,0,3,1,1,N,V00\nB1,1,0,Z9,2,2,50,N,"x"\nWHAT\nGW0,0,9999,9999,\nGW0,0,-1,2,\nGW0,0,1,40000,' + 'x'.repeat(40000) + '\nP1\n'));
  assert.ok(problems.length === 8);
  assert.equal(run(bytes('N\nq400\nGW0,0,10,10,abc')).receipts.length, 0);
});

test('a label that is never printed says so', () => {
  const { receipts, events } = run(bytes('N\nq400\nLO1,1,1,1\n'));
  assert.equal(receipts.length, 0);
  assert.equal(events[0].type, 'note');
});

test('the language can be forced', () => {
  assert.equal(run(bytes('N\nq400\nP1\n'), { language: 'escpos' }).receipts[0].drawing, undefined);
  assert.equal(run(bytes('P1\n'), { language: 'pplb' }).receipts[0].drawing, true);
});

test('random label bytes never throw', () => {
  const alphabet = 'NqQRABbLOXGWPIZ0123456789,,,"\\\n\n\r\x1b ';
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8;
  for (let n = 0; n < 400; n++) run(Uint8Array.from({ length: 300 }, () => (next() % 12 ? alphabet.charCodeAt(next() % alphabet.length) : next() & 255)), { language: 'pplb' }, 1 + (next() % 40));
});
