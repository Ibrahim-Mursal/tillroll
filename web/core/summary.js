// What a print says, without drawing it: its title for lists, and its text for copying or tests.
// Shared by the viewer and the server, so both describe a print the same way.

const CELL_WIDTH = { A: 12, B: 9 };

export function title(receipt) {
  if (receipt.title) return receipt.title;
  if (receipt.drawing) {
    const name = receipt.items.find((i) => i.type === 'text' && i.text.trim())?.text.trim() ?? 'Label';
    return receipt.copies > 1 ? `${name} (${receipt.copies} copies)` : name;
  }
  const flat = receipt.items.flatMap((i) => (i.type === 'pagemode' ? i.items : [i]));
  const line = flat.find((i) => i.type === 'line' && i.runs.some((r) => r.text?.trim()));
  return line ? line.runs.map((r) => r.text ?? '').join(' ').trim() : 'Graphics only';
}

export function receiptText(receipt) {
  if (receipt.drawing) {
    return receipt.items.map((i) => ({ text: i.text, bars: `[${i.sym} ${i.raw}]`, code: `[${i.kind ?? 'QR'} ${i.data}]`, bitmap: '[image]' })[i.type]).filter(Boolean).join('\n');
  }
  return itemsText(receipt.items);
}

function itemsText(items) {
  return items.map((i) => {
    if (i.type === 'pagemode') return itemsText(i.items);
    if (i.type === 'line') {
      let out = '';
      for (const r of i.runs) {
        if (r.text === undefined) continue;
        const col = Math.round(r.x / (CELL_WIDTH[r.font] ?? 12));
        out = (r.sx === 1 ? out.padEnd(col) : out) + r.text;
      }
      return out;
    }
    if (i.type === 'qr') return `[QR ${i.data}]`;
    if (i.type === 'pdf417') return `[PDF417 ${i.data}]`;
    if (i.type === 'barcode') return `[${i.sym} ${i.data}]`;
    if (i.type === 'image') return '[image]';
    return '';
  }).join('\n').trim();
}

// The short form sent to the viewer's list. The full print is fetched when it is opened.
export const summarise = (receipt) => ({
  id: receipt.id, time: receipt.time, title: title(receipt), problems: receipt.commands.filter((c) => c.unknown).length,
});
