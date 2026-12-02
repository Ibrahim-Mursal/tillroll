import test from 'node:test';
import assert from 'node:assert/strict';
import { MODELS, defaultPaper, describe, findModel, sizesFor } from '../web/core/models.js';
import { makePaper } from '../web/core/paper.js';
import { testPage } from '../web/core/testpage.js';
import { Printer } from '../web/core/printer.js';
import { settingsPath, loadSettings, saveSettings } from '../src/settings.js';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function print(model, paper, bytes) {
  const receipts = [], events = [];
  const p = new Printer({ model, paper, language: model.language, onReceipt: (r) => receipts.push(r), onEvent: (e) => events.push(e) });
  p.push(bytes);
  p.end();
  return { receipts, events, problems: receipts.flatMap((r) => r.commands.filter((c) => c.unknown)) };
}

test('every printer has a unique id and a paper it can take', () => {
  assert.equal(new Set(MODELS.map((m) => m.id)).size, MODELS.length);
  for (const m of MODELS) {
    assert.ok(sizesFor(m).length, m.id);
    assert.equal(defaultPaper(m).type, m.kind);
    assert.ok(describe(m) && m.source, m.id);
  }
  assert.equal(findModel('toString'), null);
});

test('every printer prints its own test page with no problems', () => {
  for (const m of MODELS) for (const size of sizesFor(m)) {
    const paper = makePaper({ ...size, dpi: 300 }, m);
    const { receipts, problems } = print(m, paper, testPage(m, paper));
    assert.equal(receipts.length, 1, `${m.id} ${paper.width}`);
    assert.deepEqual(problems, [], `${m.id} ${paper.width}`);
    assert.equal(!!receipts[0].drawing, m.kind === 'label');
  }
});

test('a printer without a cutter or drawer says so and carries on', () => {
  const m = findModel('xprinter-xp-58iih');
  const { receipts, problems } = print({ ...m, drawer: false }, defaultPaper(m), Uint8Array.from([...Buffer.from('one\n'), 0x1d, 0x56, 0, 0x1b, 0x70, 0, 25, 250, ...Buffer.from('two\n')]));
  assert.deepEqual(problems.map((p) => p.name), ['Cut', 'Open drawer']);
  assert.deepEqual(receipts.map((r) => r.cut), [null, null]);
});

test('a printer only takes paper it fits', () => {
  assert.throws(() => makePaper({ type: 'roll', width: 58 }, findModel('epson-tm-t88vii')), /takes 80 mm/);
  assert.throws(() => makePaper({ type: 'roll', width: 80 }, findModel('argox-cp-3140l')), /prints labels/);
  assert.throws(() => makePaper({ type: 'label', width: 106, height: 30 }, findModel('argox-cp-3140l')), /20 to 105/);
  assert.equal(makePaper({ type: 'label', width: 55, height: 28, dpi: 203 }, findModel('argox-cp-3140l')).dpi, 300);
  assert.equal(makePaper({ type: 'label', width: 55, height: 28, dpi: 300 }, findModel('generic-label')).dpi, 300);
});

test('settings survive a round trip, and junk is ignored', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tillroll-'));
  try {
    const file = path.join(dir, 'deep', 'settings.json');
    assert.deepEqual(loadSettings(file), { printer: null, papers: {} });
    assert.ok(saveSettings(file, { printer: 'x', papers: { x: { width: 1 } } }));
    assert.deepEqual(loadSettings(file), { printer: 'x', papers: { x: { width: 1 } } });
    assert.ok(settingsPath({ APPDATA: 'C:\\A' }, 'win32').startsWith('C:\\A'));
    assert.ok(settingsPath({ XDG_CONFIG_HOME: path.join('/c') }, 'linux').startsWith(path.join('/c')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runs of question marks from a driver that lost the letters are flagged', async () => {
  const { Printer } = await import('../web/core/printer.js');
  const notes = [];
  const receipts = [];
  const p = new Printer({ onEvent: (e) => notes.push(e), onReceipt: (r) => receipts.push(r) });
  p.push(new TextEncoder().encode('????? ??????\r\nWhat? Ok\r\n'));
  p.end();
  assert.equal(notes.filter((n) => n.type === 'note').length, 1);
  assert.equal(receipts[0].commands.filter((c) => c.unknown).length, 1);
});
