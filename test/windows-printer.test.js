import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { installScript, restoreDefaultScript, uninstallScript } from '../src/windows-printer.js';

const cli = fileURLToPath(new URL('../bin/tillroll.js', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 20000 });

test('install adds an IPP printer for pages and a raw one for printer commands', () => {
  const s = installScript({ port: 9200, ippPort: 9631 });
  assert.ok(s.includes("Add-PrinterPort -Name 'tillroll:9200' -PrinterHostAddress '127.0.0.1' -PortNumber 9200 }"));
  assert.ok(s.includes("Add-Printer -Name 'tillroll raw' -DriverName 'Generic / Text Only' -PortName 'tillroll:9200'"));
  assert.match(s, /Add-Printer -Name 'tillroll' -IppURL 'http:\/\/127\.0\.0\.1:9631\/ipp\/print'/);
});

test('a driver name cannot break out of its quotes', () => {
  for (const q of ["'", '‘', '’']) {
    const s = installScript({ port: 9100, ippPort: 9631, driver: `x${q}; calc; ${q}` });
    assert.ok(s.includes(`'x${q}${q}; calc; ${q}${q}'`));
  }
});

test('a port Windows will not let go of yet does not stop the install', () => {
  assert.ok(installScript({ port: 9100, ippPort: 9631 }).includes('try { Remove-PrinterPort -Name $old.Name } catch {}'));
});

test('a printer tillroll did not create is refused before anything is removed', () => {
  for (const s of [installScript({ port: 9100, ippPort: 9631 }), uninstallScript()]) {
    assert.ok(s.indexOf('exit 2') > 0 && s.indexOf('exit 2') < s.indexOf('Remove-Printer '));
  }
});

test('the generated scripts parse as PowerShell', { skip: process.platform !== 'win32' }, () => {
  for (const s of [installScript({ port: 9100, ippPort: 9631, driver: "it's" }), uninstallScript(), restoreDefaultScript("Bob's")]) {
    const check = `$e = $null; [void][Management.Automation.Language.Parser]::ParseInput($env:TILLROLL_SCRIPT, [ref]$null, [ref]$e); exit $e.Count`;
    const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', check], { env: { ...process.env, TILLROLL_SCRIPT: s } });
    assert.equal(r.status, 0);
  }
});

test('the command line rejects bad install input', () => {
  const unknown = run('instal');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown command "instal"/);
  const zero = run('install', '--port', '0');
  assert.equal(zero.status, 1);
  if (process.platform !== 'win32') assert.match(run('install').stderr, /only works on Windows/);
});
