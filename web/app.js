import { Printer } from './core/printer.js';
import { sampleLabel, sampleReceipt } from './core/sample.js';
import { DEFAULT_PAPER, LIMITS, PRESETS, makePaper, paperName } from './core/paper.js';
import { renderReceipt, receiptText } from './render.js';

const $ = (id) => document.getElementById(id);
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const KEEP = 50;

let receipts = [];
let current = null;
let drawn = null;
let stock = DEFAULT_PAPER;
let port = null;
let turns = 0;
let online = false;
let state = { paper: 'ok', cover: 'closed' };
const queue = [];
let printing = false;

// --- paper ---------------------------------------------------------------

function showPaper(receipt) {
  drawn = renderReceipt(receipt, turns);
  const paper = $('paper');
  paper.className = 'paper';
  paper.style.width = `calc(${(drawn.width * 203) / (receipt.dpi ?? 203)} * var(--unit))`;
  drawn.canvas.setAttribute('role', 'img');
  drawn.canvas.setAttribute('aria-label', receiptText(receipt));
  paper.replaceChildren(drawn.canvas);
  paper.hidden = false;
  $('hint').hidden = true;
  return paper;
}

const finishPaper = (paper, receipt) => {
  paper.style.height = '';
  if (receipt.cut) paper.classList.add(receipt.cut);
  $('run').scrollTop = $('run').scrollHeight;
};

// Feeds the paper out row by row, like a print head would.
function feed(receipt) {
  const paper = showPaper(receipt);
  if (calm.matches || document.hidden) return finishPaper(paper, receipt);
  const { height, stops, width: dots } = drawn;
  const perDot = paper.clientWidth / dots;
  const total = Math.min(2600, 500 + height * 1.3);
  const startedAt = performance.now();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(fallback);
      finishPaper(paper, receipt);
      resolve();
    };
    // Background tabs get no animation frames, so never leave the queue waiting on one.
    const fallback = setTimeout(finish, total + 1000);
    const frame = (now) => {
      if (done) return;
      const reached = ((now - startedAt) / total) * height;
      if (reached >= height) return finish();
      const stop = stops.findLast((s) => s <= reached) ?? 0;
      paper.style.height = `${stop * perDot}px`;
      $('run').scrollTop = $('run').scrollHeight;
      requestAnimationFrame(frame);
    };
    paper.style.height = '0';
    requestAnimationFrame(frame);
  });
}

async function drain() {
  if (printing) return;
  printing = true;
  while (queue.length) {
    // When a burst arrives, only the newest is worth animating.
    const receipt = queue.splice(0).at(-1);
    select(receipt, false);
    await feed(receipt);
  }
  printing = false;
}

// --- panel ---------------------------------------------------------------

function title(receipt) {
  if (receipt.drawing) {
    const name = receipt.items.find((i) => i.type === 'text' && i.text.trim())?.text.trim() ?? 'Label';
    return receipt.copies > 1 ? `${name} (${receipt.copies} copies)` : name;
  }
  const line = receipt.items.find((i) => i.type === 'line' && i.runs.some((r) => r.text?.trim()));
  return line ? line.runs.map((r) => r.text ?? '').join(' ').trim() : 'Graphics only';
}

function listReceipts() {
  $('no-receipts').hidden = receipts.length > 0;
  $('receipts').replaceChildren(...receipts.toReversed().map((r) => {
    const b = document.createElement('button');
    const name = document.createElement('b');
    const time = document.createElement('time');
    name.textContent = title(r);
    time.textContent = new Date(r.time).toLocaleTimeString();
    b.append(name, time);
    b.setAttribute('aria-current', r === current);
    b.onclick = () => { if (!printing) select(r, true); };
    const li = document.createElement('li');
    li.append(b);
    return li;
  }));
}

function listCommands() {
  $('inspect').hidden = !current;
  $('turn').hidden = !current?.drawing;
  if (!current) return;
  const bad = current.commands.filter((c) => c.unknown);
  $('problem-count').textContent = bad.length;
  const rows = $('problems').checked ? bad : current.commands;
  $('commands').replaceChildren(...rows.map((c) => {
    const tr = document.createElement('tr');
    if (c.unknown) tr.className = 'unknown';
    const cells = [String(c.offset), c.name, c.hex].map((t) => {
      const td = document.createElement('td');
      td.textContent = t;
      return td;
    });
    if (c.detail) {
      const small = document.createElement('small');
      small.textContent = c.detail;
      cells[1].append(small);
    }
    tr.append(...cells);
    return tr;
  }));
}

function select(receipt, draw) {
  current = receipt;
  if (draw) finishPaper(showPaper(receipt), receipt);
  listReceipts();
  listCommands();
}

function addReceipt(receipt) {
  receipts.push(receipt);
  receipts = receipts.slice(-KEEP);
  listReceipts();
  queue.push(receipt);
  drain();
}

function clearAll() {
  receipts = [];
  current = drawn = null;
  queue.length = 0;
  $('paper').hidden = true;
  $('hint').hidden = false;
  listReceipts();
  listCommands();
}

function showState(next) {
  state = next;
  for (const [k, v] of Object.entries(state)) document.querySelector(`input[name=${k}][value=${v}]`).checked = true;
  const stopped = state.paper === 'out' || state.cover === 'open';
  $('led-power').className = stopped ? 'error' : '';
  $('led-paper').className = { ok: 'off', low: 'warn', out: 'error' }[state.paper];
  $('status').textContent = stopped ? `${state.cover === 'open' ? 'Cover open' : 'Out of paper'}. Jobs wait until you fix it.` : '';
}

// Shows the loaded paper: its type, the usual sizes for it, and the custom fields if it is none of those.
function showStock(next) {
  stock = next;
  document.querySelector(`input[name=type][value=${stock.type}]`).checked = true;
  const presets = PRESETS[stock.type];
  $('size').replaceChildren(...presets.map((p, i) => new Option(p.height ? `${p.width} × ${p.height} mm` : `${p.width} mm`, i)), new Option('Custom', 'custom'));
  const preset = presets.findIndex((p) => p.width === stock.width && p.height === stock.height);
  $('size').value = preset < 0 ? 'custom' : preset;
  $('custom').hidden = preset >= 0;
  $('resolution').hidden = stock.type === 'roll';
  document.querySelector(`input[name=dpi][value="${stock.dpi}"]`).checked = true;
  $('height-field').hidden = stock.type === 'roll';
  $('paper-height').disabled = stock.type === 'roll';
  for (const side of ['width', 'height']) {
    const input = $(`paper-${side}`);
    [input.min, input.max] = LIMITS[stock.type][side] ?? ['', ''];
    input.value = stock[side] ?? '';
  }
  if (online) $('address').textContent = `Printing on localhost:${port}, ${paperName(stock)}`;
}

function loadPaper(next) {
  if (online) return post('api/paper', JSON.stringify(next));
  showStock(makePaper(next));
}

let drawerTimer;
function kickDrawer() {
  $('drawer').classList.add('open');
  clearTimeout(drawerTimer);
  drawerTimer = setTimeout(() => $('drawer').classList.remove('open'), 2600);
}

function printerEvent(e) {
  if (e.type === 'drawer') kickDrawer();
  if (e.type === 'note') $('status').textContent = e.text;
}

// --- talking to the server, or standing in for it ---------------------------

async function post(path, body) {
  try {
    const res = await fetch(path, { method: 'POST', headers: { 'x-tillroll': '1' }, body });
    if (!res.ok) throw new Error(await res.text());
  } catch (e) {
    $('status').textContent = `That did not work: ${e.message}`;
  }
}

function print(bytes) {
  if (online) return post('api/print', bytes);
  let noted = false;
  const decoder = new Printer({
    paper: stock,
    onEvent: (e) => { printerEvent(e); noted ||= e.type === 'note'; },
    onReceipt: (r) => addReceipt({ id: crypto.randomUUID(), time: Date.now(), ...r }),
  });
  const before = receipts.length;
  decoder.push(bytes);
  decoder.end();
  if (!noted) $('status').textContent = receipts.length === before ? 'Those bytes print nothing.' : '';
}

function demoMode() {
  $('address').textContent = 'Running in your browser. Drop an ESC/POS file here, or use npx tillroll for a live printer.';
  $('hint').textContent = 'Print the sample, or drop an ESC/POS file here';
  document.querySelectorAll('.device').forEach((d) => { d.hidden = true; });
}

function connect() {
  const events = new EventSource('api/events');
  events.addEventListener('hello', (e) => {
    const hello = JSON.parse(e.data);
    online = true;
    port = hello.port;
    showStock(hello.paper);
    $('hint-address').textContent = `localhost:${hello.port}`;
    receipts = hello.receipts;
    current = null;
    showState(hello.state);
    listReceipts();
    if (receipts.length) select(receipts.at(-1), true);
    else clearAll();
  });
  events.addEventListener('receipt', (e) => addReceipt(JSON.parse(e.data)));
  events.addEventListener('state', (e) => showState(JSON.parse(e.data)));
  events.addEventListener('media', (e) => showStock(JSON.parse(e.data)));
  events.addEventListener('clear', clearAll);
  events.addEventListener('printer', (e) => printerEvent(JSON.parse(e.data)));
  events.onerror = () => {
    if (online) {
      $('address').textContent = 'tillroll has stopped. Start it again and this page will reconnect.';
      return;
    }
    events.close();
    demoMode();
  };
}

// --- controls --------------------------------------------------------------

const printFile = async (file) => { if (file) print(new Uint8Array(await file.arrayBuffer())); };

$('sample').onclick = () => print(stock.type === 'label' ? sampleLabel() : sampleReceipt({ columns: Math.floor(stock.dots / 12) }));
$('open-file').onclick = () => $('file').click();
$('file').onchange = async () => { await printFile($('file').files[0]); $('file').value = ''; };
$('clear').onclick = () => (online ? post('api/clear') : clearAll());
$('problems').onchange = listCommands;
for (const input of document.querySelectorAll('.device input')) input.onchange = () => post('api/state', JSON.stringify({ [input.name]: input.value }));

const dpi = () => Number(document.querySelector('input[name=dpi]:checked').value);
for (const input of document.querySelectorAll('input[name=type]')) input.onchange = () => loadPaper({ type: input.value, ...PRESETS[input.value][1], dpi: dpi() });
for (const input of document.querySelectorAll('input[name=dpi]')) input.onchange = () => loadPaper({ ...stock, dpi: dpi() });
$('size').onchange = () => {
  const preset = PRESETS[stock.type][$('size').value];
  if (preset) return loadPaper({ type: stock.type, ...preset, dpi: dpi() });
  $('custom').hidden = false;
  $('paper-width').focus();
};
$('custom').onsubmit = (e) => {
  e.preventDefault();
  loadPaper({ type: stock.type, dpi: dpi(), width: $('paper-width').valueAsNumber, ...(stock.type === 'label' && { height: $('paper-height').valueAsNumber }) });
};

$('turn').onclick = () => {
  if (printing) return;
  turns = (turns + 1) % 4;
  select(current, true);
};
$('save').onclick = () => renderReceipt(current, turns).canvas.toBlob((blob) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `receipt-${current.id.slice(0, 8)}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$('copy').onclick = async () => {
  const button = $('copy');
  try {
    await navigator.clipboard.writeText(receiptText(current));
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Copy failed';
  }
  setTimeout(() => { button.textContent = 'Copy text'; }, 1500);
};

addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dropping'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('dropping');
  printFile(e.dataTransfer.files[0]);
});

showStock(stock);
connect();
