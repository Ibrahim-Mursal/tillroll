// A test page made for the chosen printer, in its own language, using only what it can do.
const ascii = (s) => Array.from(s, (c) => c.charCodeAt(0) & 255);

function receiptPage(model, paper) {
  const columns = Math.floor(paper.dots / 12);
  const out = [];
  const raw = (...b) => out.push(...b);
  const text = (s) => out.push(...ascii(s));
  const ruler = (n) => Array.from({ length: n }, (_, i) => (i + 1) % 10).join('');

  raw(0x1b, 0x40, 0x1b, 0x61, 1);
  raw(0x1d, 0x21, 0x11); text('TEST PAGE\n'); raw(0x1d, 0x21, 0);
  text(`${model.brand} ${model.name}\n`);
  text(`${paper.width} mm paper, ${paper.dots} dots, ${paper.dpi} dpi\n\n`);
  raw(0x1b, 0x61, 0);
  text(`${ruler(columns)}\n`);
  raw(0x1b, 0x4d, 1); text(`${ruler(Math.floor(paper.dots / 9))}\n`); raw(0x1b, 0x4d, 0);
  text(`Font A: ${columns} columns\n`);
  raw(0x1b, 0x45, 1); text('Bold'); raw(0x1b, 0x45, 0); text('  ');
  raw(0x1b, 0x2d, 1); text('Underline'); raw(0x1b, 0x2d, 0); text('  ');
  raw(0x1d, 0x42, 1); text(' Inverse '); raw(0x1d, 0x42, 0); text('\n');
  raw(0x1d, 0x21, 0x11); text('Double\n'); raw(0x1d, 0x21, 0);
  raw(0x1b, 0x74, 0); text('Code page 437: caf'); raw(0x82); text(' '); raw(0x9c, 0xab); text('\n\n');
  raw(0x1b, 0x61, 1, 0x1d, 0x68, 60, 0x1d, 0x77, 2, 0x1d, 0x48, 2, 0x1d, 0x6b, 73, 10); text('{BTEST-123');
  text('\n\n');
  const qr = 'https://github.com/Ibrahim-Mursal/tillroll';
  raw(0x1d, 0x28, 0x6b, 3, 0, 49, 67, 5, 0x1d, 0x28, 0x6b, qr.length + 3, 0, 49, 80, 48, ...ascii(qr), 0x1d, 0x28, 0x6b, 3, 0, 49, 81, 48);
  text('\n');
  raw(0x1b, 0x61, 0);
  text(`Cutter: ${model.cutter ? 'yes' : 'no, tear here'}\nCash drawer: ${model.drawer ? 'yes' : 'no'}\n`);
  if (model.cutter) raw(0x1d, 0x56, 0x42, 3);
  else raw(0x1b, 0x64, 4);
  return Uint8Array.from(out);
}

// The same page in Star commands, for Star printers.
function starPage(model, paper) {
  const columns = Math.floor(paper.dots / 12);
  const out = [];
  const raw = (...b) => out.push(...b);
  const text = (s) => out.push(...ascii(s));
  const ruler = (n) => Array.from({ length: n }, (_, i) => (i + 1) % 10).join('');
  const ESC = 0x1b, GS = 0x1d;

  raw(ESC, 0x40, ESC, GS, 0x61, 1);
  raw(ESC, 0x69, 1, 1); text('TEST PAGE\n'); raw(ESC, 0x69, 0, 0);
  text(`${model.brand} ${model.name}\n`);
  text(`${paper.width} mm paper, ${paper.dots} dots, ${paper.dpi} dpi\n\n`);
  raw(ESC, GS, 0x61, 0);
  text(`${ruler(columns)}\n`);
  text(`Font A: ${columns} columns\n`);
  raw(ESC, 0x45); text('Bold'); raw(ESC, 0x46); text('  ');
  raw(ESC, 0x2d, 1); text('Underline'); raw(ESC, 0x2d, 0); text('  ');
  raw(ESC, 0x34); text(' Inverse '); raw(ESC, 0x35); text('\n');
  raw(ESC, 0x69, 1, 1); text('Double\n'); raw(ESC, 0x69, 0, 0);
  raw(ESC, GS, 0x74, 1); text('Code page 437: caf'); raw(0x82); text(' '); raw(0x9c, 0xab); text('\n\n');
  raw(ESC, GS, 0x61, 1, ESC, 0x62, 6, 2, 2, 60); text('TEST-123'); raw(0x1e);
  text('\n');
  const qr = 'https://github.com/Ibrahim-Mursal/tillroll';
  raw(ESC, GS, 0x79, 0x53, 0x32, 5, ESC, GS, 0x79, 0x44, 0x31, 0, qr.length, 0, ...ascii(qr), ESC, GS, 0x79, 0x50);
  text('\n');
  raw(ESC, GS, 0x61, 0);
  text(`Cutter: ${model.cutter ? 'yes' : 'no, tear here'}\nCash drawer: ${model.drawer ? 'yes' : 'no'}\n`);
  if (model.cutter) raw(ESC, 0x64, 3);
  else raw(ESC, 0x61, 4);
  return Uint8Array.from(out);
}

function labelPage(model, paper) {
  const k = paper.dpi / 203;
  const w = paper.dots, h = paper.labelDots;
  const at = (n) => Math.round(n * k);
  const lines = [
    'N', `q${w}`, `Q${h},24`,
    `X${at(4)},${at(4)},${at(2)},${w - at(4)},${h - at(4)}`,
    `A${at(14)},${at(12)},0,3,1,1,N,"TEST LABEL"`,
    `A${at(14)},${at(38)},0,2,1,1,N,"${model.brand} ${model.name}"`,
    `A${at(14)},${at(58)},0,2,1,1,N,"${paper.width} x ${paper.height} mm, ${paper.dpi} dpi"`,
  ];
  const barTop = at(82);
  const barHeight = Math.min(at(60), h - barTop - at(34));
  if (barHeight > at(16)) lines.push(`B${at(14)},${barTop},0,1,${at(2)},${at(4)},${barHeight},B,"TEST123"`);
  const qrSize = Math.max(2, at(3));
  if (w > at(330) && h > at(110)) lines.push(`b${w - at(14) - 25 * qrSize},${at(14)},Q,s${qrSize},"tillroll"`);
  lines.push('P1', '');
  return Uint8Array.from(ascii(lines.join('\r\n')));
}

// The same label in TSPL, for printers that read only TSPL.
function tsplPage(model, paper) {
  const k = paper.dpi / 203;
  const w = paper.dots, h = paper.labelDots;
  const at = (n) => Math.round(n * k);
  const lines = [
    `SIZE ${paper.width} mm,${paper.height} mm`, 'GAP 3 mm,0 mm', 'DIRECTION 1', 'CLS',
    `BOX ${at(4)},${at(4)},${w - at(4)},${h - at(4)},${at(2)}`,
    `TEXT ${at(14)},${at(12)},"3",0,1,1,"TEST LABEL"`,
    `TEXT ${at(14)},${at(40)},"2",0,1,1,"${model.brand} ${model.name}"`,
    `TEXT ${at(14)},${at(62)},"2",0,1,1,"${paper.width} x ${paper.height} mm, ${paper.dpi} dpi"`,
  ];
  const barTop = at(88);
  const barHeight = Math.min(at(60), h - barTop - at(34));
  if (barHeight > at(16)) lines.push(`BARCODE ${at(14)},${barTop},"128",${barHeight},1,0,${at(2)},${at(4)},"TEST123"`);
  const qrSize = Math.max(2, at(3));
  if (w > at(330) && h > at(110)) lines.push(`QRCODE ${w - at(14) - 25 * qrSize},${at(14)},M,${qrSize},A,0,"tillroll"`);
  lines.push('PRINT 1,1', '');
  return Uint8Array.from(ascii(lines.join('\r\n')));
}

export function testPage(model, paper) {
  if (paper.type === 'label') return model.language.split('|').includes('pplb') || model.language === 'auto' ? labelPage(model, paper) : tsplPage(model, paper);
  return model.language === 'star' ? starPage(model, paper) : receiptPage(model, paper);
}
