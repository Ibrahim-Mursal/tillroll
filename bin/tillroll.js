#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createTillroll } from '../src/server.js';

const HELP = `tillroll: a fake receipt printer for developers

Usage: npx tillroll [options]

  --port <n>        printer port (default 9100)
  --ui-port <n>     viewer port (default 9101)
  --width <mm>      paper width, 58 or 80 (default 80)
  --host <address>  accept print jobs from other devices, e.g. 0.0.0.0
  --encoding <name> decode text as utf-8, gb18030, shift_jis, big5 or euc-kr
  --no-open         do not open the viewer in a browser
  --version, --help`;

function fail(message) {
  console.error(`tillroll: ${message}`);
  process.exit(1);
}

let o;
try {
  o = parseArgs({
    options: {
      port: { type: 'string', default: '9100' },
      'ui-port': { type: 'string', default: '9101' },
      width: { type: 'string', default: '80' },
      host: { type: 'string', default: '127.0.0.1' },
      encoding: { type: 'string' },
      'no-open': { type: 'boolean' },
      version: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  }).values;
} catch (e) {
  fail(`${e.message}\n\n${HELP}`);
}

if (o.help) { console.log(HELP); process.exit(0); }
if (o.version) { console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version); process.exit(0); }

const portNumber = (name) => {
  const n = Number(o[name]);
  if (!Number.isInteger(n) || n < 0 || n > 65535) fail(`--${name} must be a number from 0 to 65535`);
  return n;
};
const width = { 58: 384, 80: 576 }[o.width];
if (!width) fail('--width must be 58 or 80');
if (o.encoding) {
  try { new TextDecoder(o.encoding); } catch { fail(`unknown encoding "${o.encoding}"`); }
}

const app = createTillroll({ port: portNumber('port'), uiPort: portNumber('ui-port'), host: o.host, width, encoding: o.encoding });
try {
  await app.listen();
} catch (e) {
  fail(`${e.message}. Choose another with --port or --ui-port.`);
}

const url = `http://localhost:${app.uiPort}`;
console.log(`\n  Printer  ${o.host === '127.0.0.1' ? 'localhost' : o.host}:${app.port}\n  Viewer   ${url}\n\n  Press Ctrl+C to stop.\n`);

if (!o['no-open'] && process.stdout.isTTY && !process.env.CI) {
  const [cmd, args] = { win32: ['cmd', ['/c', 'start', '', url]], darwin: ['open', [url]] }[process.platform] ?? ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}
process.on('SIGINT', () => { app.close(); process.exit(0); });
