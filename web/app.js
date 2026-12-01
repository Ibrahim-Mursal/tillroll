import { Decoder } from './core/decoder.js';
import { sampleReceipt } from './core/sample.js';
import { renderReceipt, receiptText } from './render.js';

const $ = (id) => document.getElementById(id);
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const KEEP = 50;

let receipts = [];
let current = null;
let drawn = null;
let width = 576;
let online = false;
let state = { paper: 'ok', cover: 'closed' };
const queue = [];
let printing = false;

// --- paper ---------------------------------------------------------------

function showPaper(receipt) {
  drawn = renderReceipt(receipt);
  const paper = $('paper');
  paper.className = 'paper';
  paper.style.width = `calc(${drawn.width} * var(--unit))`;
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

let drawerTimer;
function kickDrawer() {
  $('drawer').classList.add('open');
  clearTimeout(drawerTimer);
  drawerTimer = setTimeout(() => $('drawer').classList.remove('open'), 2600);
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
  const decoder = new Decoder({
    width,
    onEvent: (e) => { if (e.type === 'drawer') kickDrawer(); },
    onReceipt: (r) => addReceipt({ id: crypto.randomUUID(), time: Date.now(), ...r }),
  });
  const before = receipts.length;
  decoder.push(bytes);
  decoder.end();
  $('status').textContent = receipts.length === before ? 'Those bytes print nothing.' : '';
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
    width = hello.width;
    $('address').textContent = `Printing on localhost:${hello.port}, ${width === 384 ? 58 : 80} mm paper`;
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
  events.addEventListener('clear', clearAll);
  events.addEventListener('printer', (e) => { if (JSON.parse(e.data).type === 'drawer') kickDrawer(); });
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

const columns = () => (width === 384 ? 32 : 48);
const printFile = async (file) => { if (file) print(new Uint8Array(await file.arrayBuffer())); };

$('sample').onclick = () => print(sampleReceipt({ columns: columns() }));
$('open-file').onclick = () => $('file').click();
$('file').onchange = async () => { await printFile($('file').files[0]); $('file').value = ''; };
$('clear').onclick = () => (online ? post('api/clear') : clearAll());
$('problems').onchange = listCommands;
for (const input of document.querySelectorAll('fieldset input')) input.onchange = () => post('api/state', JSON.stringify({ [input.name]: input.value }));

$('save').onclick = () => renderReceipt(current).canvas.toBlob((blob) => {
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

connect();
