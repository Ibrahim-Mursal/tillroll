import { Printer } from './core/printer.js';
import { LIMITS, makePaper, paperName } from './core/paper.js';
import { BRANDS, DEFAULT_MODEL, defaultPaper, describe, findModel, modelsOf, sizesFor } from './core/models.js';
import { testPage } from './core/testpage.js';
import { renderReceipt } from './render.js';
import { receiptText, summarise } from './core/summary.js';

const $ = (id) => document.getElementById(id);
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const KEEP = 50;

let receipts = [];
let current = null;
let drawn = null;
let model = DEFAULT_MODEL;
let stock = defaultPaper(model);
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
  // A long receipt keeps its end in view while the cut gap opens.
  paper.addEventListener('transitionend', () => { $('run').scrollTop = $('run').scrollHeight; }, { once: true });
};

// Feeds the paper out row by row, like a print head would.
function feed(receipt) {
  const paper = showPaper(receipt);
  if (calm.matches || document.hidden) return finishPaper(paper, receipt);
  const { height, stops, width: dots } = drawn;
  const perDot = paper.clientWidth / dots;
  const total = Math.min(1600, 350 + height * 0.8);
  const last = stops.findLast((s) => s < height) ?? 0;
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
      // Lines come out in steps; the blank paper fed after the last line comes out smoothly.
      const stop = reached > last ? reached : stops.findLast((s) => s <= reached) ?? 0;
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

function listReceipts() {
  $('no-receipts').hidden = receipts.length > 0;
  $('receipts').replaceChildren(...receipts.toReversed().map((r) => {
    const b = document.createElement('button');
    const name = document.createElement('b');
    const time = document.createElement('time');
    name.textContent = r.title;
    time.textContent = new Date(r.time).toLocaleTimeString();
    b.append(name, time);
    b.setAttribute('aria-current', r.id === current?.id);
    b.onclick = () => { if (!printing) open(r); };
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

// The list holds short summaries; a print is fetched in full when it is opened.
async function open(entry) {
  let receipt = full.get(entry.id);
  if (!receipt) {
    try {
      const res = await fetch(`api/receipts/${entry.id}`);
      if (!res.ok) throw new Error(res.status === 404 ? 'It is no longer kept.' : await res.text());
      receipt = await res.json();
    } catch (e) {
      $('status').textContent = `Could not open that print. ${e.message}`;
      return;
    }
    remember(receipt);
  }
  select(receipt, true);
}

// Opened prints, kept so going back to one does not fetch it again. Without a server
// (the browser demo) every print lives only here, so none are dropped.
const full = new Map();
function remember(receipt) {
  full.set(receipt.id, receipt);
  for (const id of full.keys()) if (online && full.size > 10) full.delete(id);
}

function addReceipt(receipt) {
  remember(receipt);
  receipts.push(summarise(receipt));
  receipts = receipts.slice(-KEEP);
  listReceipts();
  queue.push(receipt);
  drain();
}

function clearAll() {
  receipts = [];
  current = drawn = null;
  full.clear();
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

const sizeName = (p) => (p.height ? `${p.width} × ${p.height} mm labels` : `${p.width} mm roll`);
const canCustomise = (m) => m.kind === 'label' || m.custom;

// Brand first, then that brand's models. Receipt and label printers are kept apart in each list.
const kindName = { roll: 'Receipt printers', label: 'Label printers' };
function listBrands() {
  $('brand').replaceChildren(...BRANDS.map((b) => new Option(b, b)));
}
function listModels(brand) {
  const groups = Map.groupBy(modelsOf(brand), (m) => m.kind);
  $('model').replaceChildren(...[...groups].map(([kind, models]) => {
    const group = document.createElement('optgroup');
    group.label = kindName[kind];
    group.append(...models.map((m) => new Option(m.name, m.id)));
    return group;
  }));
}

// Shows the chosen printer, its specs, and the paper loaded in it.
function showSetup(id, paper) {
  model = findModel(id) ?? DEFAULT_MODEL;
  stock = paper;
  $('brand').value = model.brand;
  listModels(model.brand);
  $('model').value = model.id;
  $('specs').textContent = describe(model);
  $('specs').title = model.source;
  const sizes = sizesFor(model);
  const preset = sizes.findIndex((p) => p.width === stock.width && p.height === stock.height);
  const options = sizes.map((p, i) => new Option(sizeName(p), i));
  if (preset < 0) options.push(new Option(`${sizeName(stock)} (your size)`, 'current'));
  if (canCustomise(model)) options.push(new Option('Another size…', 'custom'));
  $('size').replaceChildren(...options);
  $('size').value = preset < 0 ? 'current' : preset;
  $('custom').hidden = true;
  $('resolution').hidden = model.dpi !== 'choose';
  const dpiInput = document.querySelector(`input[name=dpi][value="${stock.dpi}"]`);
  if (dpiInput) dpiInput.checked = true;
  $('height-field').hidden = stock.type === 'roll';
  $('paper-height').disabled = stock.type === 'roll';
  for (const side of ['width', 'height']) {
    const input = $(`paper-${side}`);
    const limits = LIMITS[stock.type][side];
    [input.min, input.max] = limits ? [limits[0], side === 'width' && model.maxWidth ? model.maxWidth : limits[1]] : ['', ''];
    input.value = stock[side] ?? '';
  }
  if (online) $('address').textContent = `Printing on localhost:${port} as ${model.brand === 'Generic' ? 'a generic printer' : `${model.brand} ${model.name}`}, ${paperName(stock)}`;
}

function choosePrinter(id) {
  if (online) return post('api/printer', JSON.stringify({ id }));
  const m = findModel(id);
  showSetup(id, defaultPaper(m));
}

function loadPaper(next) {
  if (online) return post('api/paper', JSON.stringify(next));
  try {
    showSetup(model.id, makePaper(next, model));
  } catch (e) {
    $('status').textContent = e.message;
  }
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
    model,
    language: model.language,
    onEvent: (e) => { printerEvent(e); noted ||= e.type === 'note'; },
    onReceipt: (r) => addReceipt({ id: crypto.randomUUID(), time: Date.now(), ...r }),
  });
  const before = receipts.length;
  decoder.push(bytes);
  decoder.end();
  if (!noted) $('status').textContent = receipts.length === before ? 'Those bytes print nothing.' : '';
}

// --- the Windows printer ------------------------------------------------------

function showWindows(w) {
  $('system').hidden = !w.supported;
  if (!w.supported) return;
  const status = $('system-status');
  const moved = w.printer && (w.printer.raw?.port !== w.port || w.printer.ipp?.port !== w.ippPort);
  status.className = `system-status ${moved ? 'warn' : w.printer ? 'on' : ''}`;
  status.querySelector('span').textContent = !w.printer
    ? 'Not added. Programs cannot see tillroll yet.'
    : moved
      ? 'Added, but set up for other ports or an older tillroll. Press Fix it.'
      : `Added. Print to "${w.name}" from any program. POS software that sends printer commands can use "${w.rawName}".`;
  if (w.note) status.querySelector('span').textContent += ` ${w.note}`;
  $('system-add').textContent = moved ? 'Fix it' : 'Add to Windows';
  $('system-add').hidden = Boolean(w.printer) && !moved;
  $('system-remove').hidden = !w.printer;
}

async function checkWindows() {
  try {
    const res = await fetch('api/windows');
    if (res.ok) showWindows(await res.json());
  } catch {}
}

async function changeWindows(action) {
  const buttons = [$('system-add'), $('system-remove')];
  buttons.forEach((b) => { b.disabled = true; });
  $('system-status').className = 'system-status';
  $('system-status').querySelector('span').textContent = 'Waiting for Windows. Press Yes on the permission window.';
  try {
    const res = await fetch('api/windows', { method: 'POST', headers: { 'x-tillroll': '1' }, body: JSON.stringify({ action }) });
    if (!res.ok) throw new Error(await res.text());
    showWindows(await res.json());
  } catch (e) {
    await checkWindows();
    $('system-status').querySelector('span').textContent = `That did not work: ${e.message}.`;
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
  }
}

function demoMode() {
  $('address').textContent = 'Running in your browser. Drop a print file here, or use npx tillroll for a live printer.';
  $('hint').textContent = 'Print a test page, or drop a print file here';
  document.querySelectorAll('.device').forEach((d) => { d.hidden = true; });
}

function connect() {
  const events = new EventSource('api/events');
  events.addEventListener('hello', (e) => {
    const hello = JSON.parse(e.data);
    online = true;
    port = hello.port;
    showSetup(hello.printer, hello.paper);
    if (hello.windows) {
      $('system').hidden = false;
      $('system-status').querySelector('span').textContent = 'Checking Windows…';
      $('system-add').hidden = true;
      $('system-remove').hidden = true;
      checkWindows();
    }
    // The port comes from tillroll itself, so it is right whatever --port was used.
    const address = Object.assign(document.createElement('b'), { textContent: `localhost:${hello.port}` });
    $('hint').replaceChildren('Send a receipt or label to ', address);
    receipts = hello.receipts;
    current = null;
    full.clear();
    if (hello.latest) remember(hello.latest);
    showState(hello.state);
    listReceipts();
    if (hello.latest) select(hello.latest, true);
    else clearAll();
  });
  events.addEventListener('receipt', (e) => addReceipt(JSON.parse(e.data)));
  events.addEventListener('state', (e) => showState(JSON.parse(e.data)));
  events.addEventListener('setup', (e) => { const s = JSON.parse(e.data); showSetup(s.printer, s.paper); });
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

$('test').onclick = () => print(testPage(model, stock));
$('model').onchange = () => choosePrinter($('model').value);
$('brand').onchange = () => choosePrinter(modelsOf($('brand').value)[0].id);
$('system-add').onclick = () => changeWindows('add');
$('system-remove').onclick = () => changeWindows('remove');
$('clear').onclick = () => (online ? post('api/clear') : clearAll());
$('problems').onchange = listCommands;
for (const input of document.querySelectorAll('.device input')) input.onchange = () => post('api/state', JSON.stringify({ [input.name]: input.value }));

const dpi = () => Number(document.querySelector('input[name=dpi]:checked').value);
for (const input of document.querySelectorAll('input[name=dpi]')) input.onchange = () => loadPaper({ ...stock, dpi: dpi() });
$('size').onchange = () => {
  if ($('size').value === 'current') return;
  const preset = sizesFor(model)[$('size').value];
  if (preset) return loadPaper({ ...preset, dpi: dpi() });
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
  const text = receiptText(current);
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    // The clipboard API refuses when the page is not focused; the older way still works.
    const area = Object.assign(document.createElement('textarea'), { value: text });
    area.style.cssText = 'position:fixed;opacity:0';
    document.body.append(area);
    area.select();
    button.textContent = document.execCommand('copy') ? 'Copied' : 'Copy failed';
    area.remove();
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

listBrands();
showSetup(model.id, stock);
connect();
