import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeBarcode } from '../web/core/barcodes.js';
import { encodePdf417 } from '../web/core/pdf417.js';
import { Decoder } from '../web/core/decoder.js';

test('UPC-E matches the standard tables', () => {
  // 0123456 with check digit 5: parity EOOEEO for number system 0.
  assert.deepEqual(encodeBarcode('UPC-E', '0123456'), { bars: '101011001100100110111101001110101110010101111010101', text: '01234565' });
  assert.equal(encodeBarcode('UPC-E', '123456').text, '01234565');
  assert.equal(encodeBarcode('UPC-E', '01234560'), null, 'a wrong check digit is refused');
  assert.equal(encodeBarcode('UPC-E', '2123456'), null, 'only number systems 0 and 1 exist');
});

test('CODE93 adds the C and K check characters', () => {
  // TEST93 checks as "+6": C = 41 (+) and K = 6.
  const { bars } = encodeBarcode('CODE93', 'TEST93');
  assert.equal(bars.length, 9 * (1 + 6 + 2 + 1) + 1);
  assert.ok(bars.startsWith('101011110') && bars.endsWith('1010111101'));
  assert.ok(encodeBarcode('CODE93', 'lower case!'), 'full ASCII through shift characters');
  assert.equal(encodeBarcode('CODE93', 'é'), null);
});

test('PDF417 rows have start, indicators, data and stop columns', () => {
  const rows = encodePdf417('tillroll', { columns: 3 });
  assert.ok(rows.length >= 3);
  for (const row of rows) {
    assert.equal(row.length, 17 + 17 + 3 * 17 + 17 + 18);
    assert.ok(row.startsWith('11111111010101000') && row.endsWith('111111101000101001'));
  }
  assert.equal(encodePdf417('x'.repeat(2000)), null, 'too much data');
});

test('ESC/POS PDF417 commands print a symbol with their settings', () => {
  const gs = (...d) => [0x1d, 0x28, 0x6b, d.length & 255, d.length >> 8, ...d];
  const data = [...Buffer.from('PDF417 from ESC/POS')];
  const bytes = Uint8Array.from([...gs(48, 65, 4), ...gs(48, 67, 2), ...gs(48, 69, 48, 50), ...gs(48, 80, 48, ...data), ...gs(48, 81, 48), 0x1d, 0x56, 0]);
  const receipts = [];
  const d = new Decoder({ onReceipt: (r) => receipts.push(r) });
  d.push(bytes);
  d.end();
  const symbol = receipts[0].items.find((i) => i.type === 'pdf417');
  assert.deepEqual([symbol.data, symbol.columns, symbol.module, symbol.level], ['PDF417 from ESC/POS', 4, 2, 2]);
  assert.deepEqual(receipts[0].commands.filter((c) => c.unknown), []);
});
