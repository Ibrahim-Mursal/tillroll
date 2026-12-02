#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createTillroll } from '../src/server.js';
import { LANGUAGES } from '../web/core/printer.js';
import { makePaper, parseLabel } from '../web/core/paper.js';
import { MODELS, describe, findModel } from '../web/core/models.js';
import { settingsPath, loadSettings } from '../src/settings.js';
import * as windows from '../src/windows-printer.js';
import { NAME, RAW_NAME, DEFAULT_DRIVER, addPrinter, removePrinter } from '../src/windows-printer.js';

const HELP = `tillroll: a fake receipt and label printer for developers

Usage: npx tillroll [options]
       npx tillroll install [--port <n>] [--driver <name>]   add tillroll as a Windows printer
       npx tillroll uninstall                                remove it again
       npx tillroll printers                                 list the printers it can be

  --printer <id>    which printer to be, from "tillroll printers" (default: the last one chosen)
  --port <n>        printer port (default 9100)
  --ui-port <n>     viewer port (default 9101)
  --ipp-port <n>    network printer port that takes page images (default 9631)
  --web-port <n>    port for web POS apps using Epson ePOS-Print or Star WebPRNT (default 9632)
  --width <mm>      load receipt paper of this width for this run
  --label <WxH>     load labels of this size in mm for this run, such as 50x30
  --dpi <n>         resolution of a generic label printer, 203 or 300
  --language <name> auto, escpos, pplb or star (default: what the printer speaks)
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
      'ipp-port': { type: 'string', default: '9631' },
      'web-port': { type: 'string', default: '9632' },
      printer: { type: 'string' },
      width: { type: 'string' },
      label: { type: 'string' },
      dpi: { type: 'string', default: '203' },
      language: { type: 'string' },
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
if (commands.length > 1 || (command && !['install', 'uninstall', 'printers'].includes(command))) fail(`unknown command "${commands.join(' ')}"

${HELP}`);
if (command === 'printers') {
  for (const m of MODELS) console.log(`  ${m.id.padEnd(20)} ${`${m.brand} ${m.name}`.padEnd(24)} ${describe(m)}\n  ${''.padEnd(45)} ${m.source}`);
  process.exit(0);
}
if (command) {
  if (command === 'install' && (portNumber('port') === 0 || portNumber('ipp-port') === 0)) fail('--port and --ipp-port must be fixed numbers to install');
  if (process.platform !== 'win32') fail(`${command} only works on Windows. On macOS and Linux, add an IPP printer at ipp://localhost:9631/ipp/print`);
  console.log('Windows will ask for permission to change printers.');
  try {
    if (command === 'install') {
      // Windows asks the printer what it can do while adding it, so something must answer.
      // If the port is taken, tillroll is already running and answers itself.
      const ippPort = portNumber('ipp-port');
      const helper = createTillroll({ port: 0, uiPort: 0, ippPort, webPort: 0, settingsFile: settingsPath() });
      const answering = await helper.listen().then(() => true, () => false);
      try {
        const note = await addPrinter({ port: portNumber('port'), ippPort, driver: o.driver });
        console.log(`Added two printers:\n  "${NAME}"      for any program, in any language\n  "${RAW_NAME}"  for programs that send printer commands themselves\nStart tillroll, then choose one in any program.`);
        if (note) console.log(`Note: ${note}`);
      } finally {
        if (answering) helper.close();
      }
    } else {
      await removePrinter();
      console.log(`Removed the printers "${NAME}" and "${RAW_NAME}".`);
    }
  } catch (e) {
    fail(e.message);
  }
  process.exit(0);
}

if (o.language !== undefined && !LANGUAGES.includes(o.language)) fail(`--language must be ${LANGUAGES.join(', ')}`);
if (o.width !== undefined && o.label !== undefined) fail('choose --width or --label, not both');
const file = settingsPath();
let model = null;
if (o.printer !== undefined) {
  model = findModel(o.printer);
  if (!model) fail(`unknown printer "${o.printer}". See the list with: npx tillroll printers`);
}
// Asking for paper of the other kind means a generic printer of that kind.
const kind = o.label !== undefined ? 'label' : o.width !== undefined ? 'roll' : null;
const last = findModel(loadSettings(file).printer ?? '');
if (kind && !model && last?.kind !== kind) model = findModel(kind === 'label' ? 'generic-label' : 'generic-receipt');
let paper = null;
try {
  const m = model ?? last ?? findModel('generic-receipt');
  if (kind === 'label') paper = parseLabel(o.label, Number(o.dpi), m);
  if (kind === 'roll') paper = makePaper({ type: 'roll', width: Number(o.width) }, m);
} catch (e) {
  fail(e.message);
}
if (o.encoding) {
  try { new TextDecoder(o.encoding); } catch { fail(`unknown encoding "${o.encoding}"`); }
}

const app = createTillroll({ port: portNumber('port'), uiPort: portNumber('ui-port'), ippPort: portNumber('ipp-port'), webPort: portNumber('web-port'), host: o.host, printer: model?.id, paper, language: o.language, settingsFile: file, encoding: o.encoding, windows: process.platform === 'win32' ? windows : null });
try {
  await app.listen();
} catch (e) {
  fail(`${e.message}. Choose another with --port, --ui-port or --ipp-port.`);
}

const url = `http://localhost:${app.uiPort}`;
const web = app.webPort ? `http://localhost:${app.webPort} (Epson ePOS-Print, Star WebPRNT)` : `off: ${app.webError}. Choose another with --web-port`;
console.log(`\n  Printing as  ${app.model.brand} ${app.model.name}\n  Printer  ${o.host === '127.0.0.1' ? 'localhost' : o.host}:${app.port}\n  Pages    ipp://localhost:${app.ippPort}/ipp/print\n  Web      ${web}\n  Viewer   ${url}\n\n  Press Ctrl+C to stop.\n`);

if (!o['no-open'] && process.stdout.isTTY && !process.env.CI) {
  const [cmd, args] = { win32: ['cmd', ['/c', 'start', '', url]], darwin: ['open', [url]] }[process.platform] ?? ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}
process.on('SIGINT', () => { app.close(); process.exit(0); });
