import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { Printer, detectLanguage } from '../web/core/printer.js';
import { graphicBytes } from '../web/core/zpl.js';
import { findModel, defaultPaper } from '../web/core/models.js';
import { testPage } from '../web/core/testpage.js';
import { receiptText } from '../web/core/summary.js';

const paper = { type: 'label', width: 100, height: 50, dots: 800, labelDots: 400, dpi: 203 };
function print(input, language = 'auto', p = paper) {
  const labels = [];
  const notes = [];
  const printer = new Printer({ language, paper: p, onReceipt: (r) => labels.push(r), onEvent: (e) => notes.push(e) });
  const bytes = typeof input === 'string' ? Buffer.from(input, 'latin1') : input;
  // In small pieces, as a network job arrives.
  for (let i = 0; i < bytes.length; i += 7) printer.push(bytes.subarray(i, i + 7));
  printer.end();
  return { labels, notes };
}
const problems = (r) => r.commands.filter((c) => c.unknown).map((c) => `${c.name}: ${c.detail}`);
const enc = (s) => Buffer.from(s, 'latin1');

test('languages are told apart from the first bytes', () => {
  assert.equal(detectLanguage(enc('^XA^FO50,50^FDHi^FS^XZ')), 'zpl');
  assert.equal(detectLanguage(enc('CT~~CD,~CC^~CT~\n^XA')), 'zpl');
  assert.equal(detectLanguage(enc('SIZE 100 mm, 50 mm\r\nGAP 3 mm, 0\r\n')), 'tspl');
  assert.equal(detectLanguage(enc('\r\nN\r\nq800\r\n')), 'pplb');
  assert.equal(detectLanguage(enc('\x1b@Hello\n')), 'escpos');
  assert.equal(detectLanguage(enc('SIZ')), null);
});

test('TSPL text, barcodes, QR codes, shapes and copies', () => {
  const job = [
    'SIZE 100 mm, 50 mm', 'GAP 3 mm, 0 mm', 'DIRECTION 1', 'REFERENCE 0,0', 'CODEPAGE UTF-8', 'CLS',
    'TEXT 20,20,"3",0,1,1,"Café \\["]Owl\\["]"',
    'TEXT 400,60,"4",0,2,2,2,"Centred"',
    'BARCODE 20,100,"128",60,1,0,2,4,"ABC-123"',
    'QRCODE 600,20,M,4,A,0,"https://example.com"',
    'BAR 20,200,300,4', 'BOX 10,10,790,390,3', 'CIRCLE 500,250,80,3', 'REVERSE 20,300,100,40',
    'BLOCK 20,240,200,60,"2",0,1,1,"A longer line of text that wraps"',
    'PRINT 2,1', '',
  ].join('\r\n');
  const { labels } = print(Buffer.from(job, 'utf8'));
  assert.equal(labels.length, 1);
  const [l] = labels;
  assert.deepEqual(problems(l), []);
  assert.equal(l.copies, 2);
  const texts = l.items.filter((i) => i.type === 'text');
  assert.equal(texts[0].text, 'Café "Owl"');
  // Centred on x: 7 characters at 24 dots, doubled.
  assert.equal(texts[1].x, 400 - (7 * 24 * 2) / 2);
  assert.ok(texts.length >= 4, 'the block wraps onto several lines');
  const bars = l.items.find((i) => i.type === 'bars');
  assert.deepEqual([bars.sym, bars.data, bars.module, bars.height, bars.text], ['CODE128', '{BABC-123', 2, 60, true]);
  assert.deepEqual(l.items.find((i) => i.type === 'code'), { type: 'code', x: 600, y: 20, turn: 0, size: 4, ec: 'M', data: 'https://example.com' });
  assert.ok(l.items.some((i) => i.type === 'ellipse'));
  assert.ok(l.items.some((i) => i.type === 'rect' && i.mode === 'E'));
});

test('TSPL bitmaps carry binary data that may contain line breaks', () => {
  // 2 bytes wide, 2 rows; a clear bit prints. 0x0a in the data must not end the command.
  const job = Buffer.concat([enc('SIZE 100 mm,50 mm\r\nCLS\r\nBITMAP 10,10,2,2,0,'), Buffer.from([0x00, 0x0a, 0xff, 0xff]), enc('PRINT 1\r\n')]);
  const { labels } = print(job);
  const bitmap = labels[0].items.find((i) => i.type === 'bitmap');
  assert.deepEqual([bitmap.w, bitmap.h], [16, 2]);
  assert.deepEqual([...Buffer.from(bitmap.bits, 'base64')], [0xff, 0xf5, 0x00, 0x00]);
  assert.deepEqual(problems(labels[0]), []);
});

test('a ZPL shipping label', () => {
  const job = [
    'CT~~CD,~CC^~CT~',
    '^XA~TA000~JSN^LT0^MNW^MTD^PON^PMN^LH0,0^JMA^PR4,4~SD15^JUS^LRN^CI28^XZ',
    '^XA',
    '^PW800^LL400^LH10,10',
    '^FO50,50^A0N,40,40^FDCafé Owl^FS',
    '^FO50,100^ADN,36,20^FDShip to:^FS',
    '^FT50,200^A0N,30,30^FB300,2,0,L^FDA long address that wraps onto two lines^FS',
    '^BY3,3,80^FO50,220^BCN,80,Y,N,N^FD>;12345678^FS',
    '^FO550,50^BQN,2,5^FDQA,https://example.com^FS',
    '^FO40,40^GB720,320,3^FS',
    '^FO40,180^GB720,0,2^FS',
    '^FO600,300^GC40,2,B^FS',
    '^FO60,330^FR^GB200,30,30^FS',
    '^FO400,300^FH^FDPrice _24 9.50^FS',
    '^PQ3',
    '^XZ',
  ].join('\n');
  const { labels } = print(Buffer.from(job, 'utf8'));
  assert.equal(labels.length, 1, 'the format that only changes settings prints nothing');
  const [l] = labels;
  assert.deepEqual(problems(l), []);
  assert.equal(l.copies, 3);
  const texts = l.items.filter((i) => i.type === 'text');
  assert.equal(texts[0].text, 'Café Owl');
  assert.deepEqual([texts[0].x, texts[0].y], [60, 60], '^LH moves fields');
  assert.equal(texts[1].sx, 2, 'font D at 36 dots is doubled');
  assert.ok(texts.filter((t) => t.text && t.y < 210 && t.y > 100).length >= 2, '^FB wraps');
  assert.equal(texts.at(-1).text, 'Price $ 9.50');
  const bars = l.items.find((i) => i.type === 'bars');
  assert.equal(bars.sym, 'CODE128');
  assert.equal(bars.data, '{C' + String.fromCharCode(12, 34, 56, 78));
  assert.equal(bars.module, 3);
  const qr = l.items.find((i) => i.type === 'code');
  assert.deepEqual([qr.size, qr.ec, qr.data], [5, 'Q', 'https://example.com']);
  assert.ok(l.items.some((i) => i.type === 'box'));
  assert.ok(l.items.some((i) => i.type === 'ellipse'));
  assert.ok(l.items.some((i) => i.type === 'rect' && i.mode === 'E'));
  assert.match(receiptText(l), /Café Owl/);
});

test('ZPL graphics: compressed hex, B64 and Z64', () => {
  // Two bytes a row. G3 is three digits; a comma fills the row with 0; a colon repeats it.
  assert.deepEqual([...graphicBytes('IFH0,:!', 2, 8)], [0xff, 0xf0, 0, 0, 0, 0, 0xff, 0xff]);
  assert.deepEqual([...graphicBytes('FFFF0000', 2, 4)], [0xff, 0xff, 0, 0]);
  const raw = Buffer.from([1, 2, 3, 4, 5, 6]);
  assert.deepEqual([...graphicBytes(`:B64:${raw.toString('base64')}:abcd`, 2, 6)], [...raw]);
  assert.deepEqual([...graphicBytes(`:Z64:${zlib.deflateSync(raw).toString('base64')}:abcd`, 2, 6)], [...raw]);
  const { labels } = print(`^XA^FO10,10^GFA,4,4,2,FFFF0000^FS^XZ`);
  const bitmap = labels[0].items.find((i) => i.type === 'bitmap');
  assert.deepEqual([bitmap.x, bitmap.y, bitmap.w, bitmap.h], [10, 10, 16, 2]);
});

test('Zebras read both ZPL and EPL2', () => {
  const zebra = findModel('zebra-gk420d');
  assert.equal(print('^XA^FO1,1^FDzpl^FS^XZ', zebra.language).labels[0].items[0].text, 'zpl');
  assert.equal(print('N\r\nA10,10,0,3,1,1,N,"epl"\r\nP1\r\n', zebra.language).labels[0].items[0].text, 'epl');
});

test('test pages for TSPL and ZPL label printers print cleanly', () => {
  for (const id of ['tsc-te200', 'zebra-zd421d', 'xprinter-xp-420b']) {
    const model = findModel(id);
    const p = defaultPaper(model);
    const { labels } = print(testPage(model, p), model.language, p);
    assert.equal(labels.length, 1, id);
    assert.deepEqual(problems(labels[0]), [], id);
    assert.match(receiptText(labels[0]), /TEST LABEL/, id);
  }
});

test('random bytes never throw in the label decoders', () => {
  for (let n = 0; n < 200; n++) {
    const junk = Buffer.from(Array.from({ length: 300 }, () => Math.floor(Math.random() * 256)));
    print(Buffer.concat([enc('^XA'), junk]), 'zpl');
    print(Buffer.concat([enc('SIZE 50 mm,30 mm\r\n'), junk]), 'tspl');
    const words = ['^FO', '^GFA,', '^FD', '^FS', '^XZ', '^BQN,2,', '^A0N,', ',', '9', '~', 'TEXT ', 'BITMAP 1,1,', '"', '\r\n'];
    print(Array.from({ length: 80 }, () => words[Math.floor(Math.random() * words.length)]).join(''), Math.random() < 0.5 ? 'zpl' : 'tspl');
  }
});
