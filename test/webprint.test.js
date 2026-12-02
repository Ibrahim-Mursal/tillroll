import test from 'node:test';
import assert from 'node:assert/strict';
import { createTillroll } from '../src/server.js';
import { parseXml, find, textOf } from '../src/xml.js';

async function withApp(fn, options = {}) {
  const app = createTillroll({ port: 0, uiPort: 0, ippPort: 0, webPort: 0, idleMs: 50, ...options });
  await app.listen();
  try {
    await fn(app, `http://127.0.0.1:${app.webPort}`);
  } finally {
    app.close();
  }
}
const nextReceipt = (app) => new Promise((resolve) => {
  const start = app.receipts.length;
  const timer = setInterval(() => { if (app.receipts.length > start) { clearInterval(timer); resolve(app.receipts.at(-1)); } }, 10);
});
const lines = (r) => r.items.filter((i) => i.type === 'line').map((l) => l.runs.map((x) => x.text ?? '').join(''));

// As Star's StarWebPrintBuilder and StarWebPrintTrader write it.
const starEscape = (s) => s.replace(/[\\\x00-\x20&<>\x7f]/g, (c) => (c === '\\' ? '\\\\' : c === ' ' ? ' ' : '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0')));
const xmlEscape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const starRequest = (inner) => `<StarWebPrint xmlns="http://www.star-m.jp" xmlns:i="http://www.w3.org/2001/XMLSchema-instance"><Request>${xmlEscape(`<root>${inner}</root>`)}</Request></StarWebPrint>`;

test('Star WebPRNT requests print and answer like a Star printer', async () => {
  await withApp(async (app, url) => {
    const body = starRequest(
      '<alignment position="center"/>'
      + `<text emphasis="true">${starEscape('Café Owl\n')}</text>`
      + `<text emphasis="false" width="2" height="2">${starEscape('Total 9.50 & tip\n')}</text>`
      + `<barcode symbology="JAN13" width="width2" height="40" hri="true">4006381333931</barcode>`
      + `<qrcode model="model2" level="level_m" cell="4">${starEscape('https://example.com')}</qrcode>`
      + '<cutpaper type="partial" feed="true"/>',
    );
    const printed = nextReceipt(app);
    const res = await fetch(`${url}/StarWebPRNT/SendMessage`, { method: 'POST', headers: { 'content-type': 'text/xml; charset=UTF-8', origin: 'http://pos.test' }, body });
    assert.equal(res.headers.get('access-control-allow-origin'), 'http://pos.test');
    // StarWebPrintTrader reads the first child of <Response> as text and searches it.
    const response = textOf(find(parseXml(await res.text()), 'Response'));
    assert.match(response, /<success>true<\/success>/);
    assert.match(response, /<status>[0-9a-f]{22}<\/status>/);
    const r = await printed;
    assert.deepEqual(lines(r), ['Café Owl', 'Total 9.50 & tip']);
    assert.equal(r.items.find((i) => i.type === 'barcode').sym, 'EAN13');
    assert.equal(r.items.find((i) => i.type === 'qr').data, 'https://example.com');
    assert.equal(r.cut, 'partial');
  });
});

test('Star WebPRNT reports paper out and does not print', async () => {
  await withApp(async (app, url) => {
    app.setState({ paper: 'out' });
    const res = await fetch(`${url}/StarWebPRNT/SendMessage`, { method: 'POST', body: starRequest('<text>hi</text>') });
    const response = textOf(find(parseXml(await res.text()), 'Response'));
    assert.match(response, /<success>false<\/success>/);
    const status = /<status>(\w+)<\/status>/.exec(response)[1];
    // The trader's own checks: paper empty is bit 0x08 of the sixth byte.
    assert.ok(parseInt(status.substr(10, 2), 16) & 0x08);
    assert.equal(app.receipts.length, 0);
  });
});

// As Odoo's Epson printer driver sends it.
const epsonRequest = (inner) => `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">${inner}</epos-print></s:Body></s:Envelope>`;

test('Epson ePOS-Print requests print and answer like an Epson printer', async () => {
  await withApp(async (app, url) => {
    // An 8×2 image packed end to end, and a 3×2 one whose rows are not padded to bytes.
    const image = Buffer.from([0xff, 0x81]).toString('base64');
    const odd = Buffer.from([0b10101000]).toString('base64');
    const body = epsonRequest(
      '<text align="center" em="true">Café Owl&#10;</text>'
      + '<text width="2" height="2">Total 9.50&#10;</text>'
      + `<image width="8" height="2" align="center">${image}</image>`
      + `<image width="3" height="2">${odd}</image>`
      + '<barcode type="code128" hri="below" width="2" height="40">AB-12</barcode>'
      + '<symbol type="qrcode_model_2" level="level_m" width="4">https://example.com</symbol>'
      + '<cut type="feed"/><pulse/>',
    );
    const printed = nextReceipt(app);
    const res = await fetch(`${url}/cgi-bin/epos/service.cgi?devid=local_printer&timeout=60000`, { method: 'POST', body });
    const response = find(parseXml(await res.text()), 'response');
    assert.equal(response.attrs.success, 'true');
    assert.equal(Number(response.attrs.status) & 0x2, 0x2);
    const r = await printed;
    assert.deepEqual(lines(r), ['Café Owl', 'Total 9.50']);
    const images = r.items.filter((i) => i.type === 'image');
    assert.deepEqual(images.map((i) => [i.w, i.h]), [[8, 2], [8, 2]]);
    assert.deepEqual([...Buffer.from(images[1].bits, 'base64')], [0b10100000, 0b01000000]);
    assert.equal(r.items.find((i) => i.type === 'barcode').sym, 'CODE128');
    assert.equal(r.items.find((i) => i.type === 'qr').size, 4);
    assert.equal(r.cut, 'partial');
  });
});

test('Epson ePOS-Print reports an empty roll as EPTR_REC_EMPTY', async () => {
  await withApp(async (app, url) => {
    app.setState({ paper: 'out' });
    const res = await fetch(`${url}/cgi-bin/epos/service.cgi?devid=local_printer`, { method: 'POST', body: epsonRequest('<text>hi</text>') });
    const response = find(parseXml(await res.text()), 'response');
    assert.deepEqual([response.attrs.success, response.attrs.code], ['false', 'EPTR_REC_EMPTY']);
    assert.equal(app.receipts.length, 0);
  });
});

test('web printing answers CORS preflights and rejects other paths', async () => {
  await withApp(async (app, url) => {
    const pre = await fetch(`${url}/cgi-bin/epos/service.cgi`, { method: 'OPTIONS', headers: { origin: 'http://pos.test', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,soapaction,if-modified-since' } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-headers'), 'content-type,soapaction,if-modified-since');
    assert.equal((await fetch(`${url}/elsewhere`, { method: 'POST', body: 'x' })).status, 404);
    const bad = await fetch(`${url}/cgi-bin/epos/service.cgi`, { method: 'POST', body: '<oops' });
    assert.equal(find(parseXml(await bad.text()), 'response').attrs.success, 'false');
  });
});

test('a taken web printing port turns web printing off and nothing else', async () => {
  await withApp(async (first) => {
    const second = createTillroll({ port: 0, uiPort: 0, ippPort: 0, webPort: first.webPort });
    await second.listen();
    try {
      assert.equal(second.webPort, null);
      assert.match(second.webError, /in use/);
      assert.ok(second.port > 0);
    } finally {
      second.close();
    }
  });
});
