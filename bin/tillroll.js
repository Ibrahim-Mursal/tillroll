#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createTillroll } from '../src/server.js';
import { LANGUAGES } from '../web/core/printer.js';
import { makePaper, parseLabel } from '../web/core/paper.js';
import { NAME, DEFAULT_DRIVER, defaultPrinter, keepDefault, elevate, installed, installScript, uninstallScript } from '../src/windows-printer.js';

const HELP = `tillroll: a fake receipt and label printer for developers

Usage: npx tillroll [options]
       npx tillroll install [--port <n>] [--driver <name>]   add tillroll as a Windows printer
       npx tillroll uninstall                                remove it again

  --port <n>        printer port (default 9100)
  --ui-port <n>     viewer port (default 9101)
  --width <mm>      receipt paper width, 40 to 112 (default 80)
  --label <WxH>     load labels instead, such as 50x30 (mm)
  --dpi <n>         label resolution, 203 or 300 (default 203)
  --language <name> auto, escpos or pplb (default auto)
  --host <address>  accept print jobs from other devices, e.g. 0.0.0.0
  --encoding <name> decode text as utf-8, gb18030, shift_jis, big5 or euc-kr
  --no-open         do not open the viewer in a browser
  --version, --help`;

function fail(message) {
  console.error(`tillroll: ${message}`);
  process.exit(1);
}

let o, commands;
try {
  ({ values: o, positionals: commands } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: 'string', default: '9100' },
      'ui-port': { type: 'string', default: '9101' },
      width: { type: 'string', default: '80' },
      label: { type: 'string' },
      dpi: { type: 'string', default: '203' },
      language: { type: 'string', default: 'auto' },
      host: { type: 'string', default: '127.0.0.1' },
      encoding: { type: 'string' },
      driver: { type: 'string', default: DEFAULT_DRIVER },
      'no-open': { type: 'boolean' },
      version: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  }));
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
const command = commands[0];
if (commands.length > 1 || (command && !['install', 'uninstall'].includes(command))) fail(`unknown command "${commands.join(' ')}"

${HELP}`);
if (command) {
  if (command === 'install' && portNumber('port') === 0) fail('--port must be a fixed number to install');
  if (process.platform !== 'win32') fail(`${command} only works on Windows. On macOS and Linux, add a raw CUPS printer at socket://localhost:9100`);
  console.log('Windows will ask for permission to change printers.');
  try {
    const before = defaultPrinter();
    elevate(command === 'install' ? installScript({ port: portNumber('port'), driver: o.driver }) : uninstallScript());
    const now = installed();
    if (command === 'install') {
      if (now?.port !== portNumber('port') || now.driver !== o.driver) throw new Error('Windows did not add the printer');
      console.log(`Added the printer "${NAME}". Start tillroll, then choose it in any program.`);
      if (before && !keepDefault(before)) console.log(`Note: your default printer is no longer "${before}". Check it in Windows Settings.`);
    } else {
      if (now) throw new Error('Windows did not remove the printer');
      console.log(`Removed the printer "${NAME}".`);
    }
  } catch (e) {
    fail(e.message);
  }
  process.exit(0);
}

if (!LANGUAGES.includes(o.language)) fail(`--language must be ${LANGUAGES.join(', ')}`);
let paper;
try {
  paper = o.label === undefined ? makePaper({ type: 'roll', width: Number(o.width) }) : parseLabel(o.label, Number(o.dpi));
} catch (e) {
  fail(e.message);
}
if (o.encoding) {
  try { new TextDecoder(o.encoding); } catch { fail(`unknown encoding "${o.encoding}"`); }
}

const app = createTillroll({ port: portNumber('port'), uiPort: portNumber('ui-port'), host: o.host, paper, language: o.language, encoding: o.encoding });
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
