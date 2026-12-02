// Printers tillroll can stand in for. Only models whose language tillroll speaks are listed:
// ESC/POS and StarPRNT for receipts; PPLB, EPL2 (which PPLB follows), TSPL and ZPL for labels.
// `widths` maps paper width in mm to dots per line. `source` says where the numbers come from.
import { makePaper } from './paper.js';

export const MODELS = [
  {
    id: 'generic-receipt', brand: 'Generic', name: 'Receipt printer', kind: 'roll', language: 'auto', dpi: 203,
    widths: { 58: 384, 80: 576, 112: 832 }, custom: true, cutter: true, drawer: true,
    source: 'Typical 203 dpi ESC/POS printer. Also reads labels if a job sends PPLB, EPL2, TSPL or ZPL.',
  },
  {
    id: 'generic-label', brand: 'Generic', name: 'Label printer', kind: 'label', language: 'auto', dpi: 'choose', maxWidth: 112,
    source: 'Any PPLB, EPL2, TSPL or ZPL label printer. Choose its resolution.',
  },
  {
    id: 'argox-cp-3140l', brand: 'Argox', name: 'CP-3140L', kind: 'label', language: 'pplb', languageName: 'PPLB', dpi: 300, maxWidth: 105,
    source: '300 dpi, checked against the output of its Windows driver.',
  },
  {
    id: 'argox-os-214plus', brand: 'Argox', name: 'OS-214plus', kind: 'label', language: 'pplb', languageName: 'PPLB', dpi: 203, maxWidth: 104,
    source: 'User manual: 203 dpi, 104 mm print width.',
  },
  {
    id: 'bixolon-srp-350iii', brand: 'Bixolon', name: 'SRP-350III', kind: 'roll', language: 'escpos', dpi: 180,
    widths: { 80: 512 }, cutter: true, drawer: true,
    source: 'Spec sheet: 180 dpi, 72 mm print width. 512 dots is worked out from those.',
  },
  {
    id: 'epson-tm-t88vii', brand: 'Epson', name: 'TM-T88VII', kind: 'roll', language: 'escpos', dpi: 180,
    widths: { 80: 512 }, cutter: true, drawer: true,
    source: 'Spec sheet: 180 dpi, 72 mm print width.',
  },
  {
    id: 'xprinter-xp-58iih', brand: 'Xprinter', name: 'XP-58IIH', kind: 'roll', language: 'escpos', dpi: 203,
    widths: { 58: 384 }, cutter: false, drawer: true,
    source: 'Manual: 384 dots per line, cash drawer port, tear bar instead of a cutter.',
  },
  {
    id: 'zebra-lp-2844', brand: 'Zebra', name: 'LP 2844', kind: 'label', language: 'pplb', languageName: 'EPL2', dpi: 203, maxWidth: 104,
    source: 'Zebra spec sheet: 203 dpi, 4.09 in (104 mm) print width, EPL2.',
  },
  {
    id: 'argox-os-2140', brand: 'Argox', name: 'OS-2140', kind: 'label', language: 'pplb', languageName: 'PPLB', dpi: 203, maxWidth: 104,
    source: 'Argox OS-214plus/2140 spec sheet: 203 dpi, 104 mm print width.',
  },
  {
    id: 'bixolon-srp-330iii', brand: 'Bixolon', name: 'SRP-330III', kind: 'roll', language: 'escpos', dpi: 180,
    widths: { 80: 512 }, cutter: true, drawer: true,
    source: 'Bixolon datasheet: 180 dpi, 72 mm print width.',
  },
  {
    id: 'bixolon-srp-332iii', brand: 'Bixolon', name: 'SRP-332III', kind: 'roll', language: 'escpos', dpi: 203,
    widths: { 80: 576 }, cutter: true, drawer: true,
    source: 'Bixolon datasheet: 203 dpi, 72 mm print width.',
  },
  {
    id: 'bixolon-srp-e300', brand: 'Bixolon', name: 'SRP-E300', kind: 'roll', language: 'escpos', dpi: 180,
    widths: { 80: 512 }, cutter: true, drawer: true,
    source: 'Bixolon spec sheet: 180 dpi, 72 mm print width.',
  },
  {
    id: 'bixolon-srp-e302', brand: 'Bixolon', name: 'SRP-E302', kind: 'roll', language: 'escpos', dpi: 203,
    widths: { 80: 576 }, cutter: true, drawer: true,
    source: 'Bixolon spec sheet: 203 dpi, 72 mm print width.',
  },
  {
    id: 'citizen-ct-s310ii', brand: 'Citizen', name: 'CT-S310II', kind: 'roll', language: 'escpos', dpi: 203,
    widths: { 58: 384, 80: 576 }, cutter: true, drawer: true,
    source: 'Citizen datasheet: 203 dpi, 576 dots on 80 mm, 384 on 58 mm.',
  },
  {
    id: 'citizen-ct-e351', brand: 'Citizen', name: 'CT-E351', kind: 'roll', language: 'escpos', dpi: 203,
    widths: { 80: 576 }, cutter: true, drawer: true,
    source: 'Citizen datasheet: 203 dpi, 72 mm print width.',
  },
  {
    id: 'epson-tm-t20iii', brand: 'Epson', name: 'TM-T20III', kind: 'roll', language: 'escpos', dpi: 203,
    widths: { 58: 420, 80: 576 }, cutter: true, drawer: true,
    source: 'Epson datasheet: 203 dpi, 48 columns of 12 dots on 80 mm, 35 on 58 mm.',
  },
  {
    id: 'epson-tm-t82iii', brand: 'Epson', name: 'TM-T82III', kind: 'roll', language: 'escpos', dpi: 203,
    widths: { 80: 576 }, cutter: true, drawer: true,
    source: 'Epson brochure: 203 dpi, 72 mm print width.',
  },
  {
    id: 'epson-tm-m30iii', brand: 'Epson', name: 'TM-m30III', kind: 'roll', language: 'escpos', dpi: 203,
    widths: { 80: 576 }, cutter: true, drawer: true,
    source: 'Epson spec sheet: 203 dpi, 48 columns on 80 mm.',
  },
  {
    id: 'epson-tm-t88vi', brand: 'Epson', name: 'TM-T88VI', kind: 'roll', language: 'escpos', dpi: 180,
    widths: { 80: 512 }, cutter: true, drawer: true,
    source: 'Epson spec sheet: 180 dpi, 72 mm print width (512 dots, as on earlier TM-T88 models).',
  },
  {
    id: 'rongta-rp326', brand: 'Rongta', name: 'RP326', kind: 'roll', language: 'escpos', dpi: 203,
    widths: { 58: 384, 80: 576 }, cutter: true, drawer: true,
    source: 'Rongta: 203 dpi, 576 dots on 80 mm, 384 on 58 mm. Some versions have 512.',
  },
  {
    id: 'star-tsp143iv', brand: 'Star', name: 'TSP143IV', kind: 'roll', language: 'star', languageName: 'StarPRNT and Star raster', dpi: 203,
    widths: { 80: 576 }, cutter: true, drawer: true,
    source: 'Star product page: 203 dpi, 72 mm print width on 80 mm paper. Its drivers send Star raster graphics.',
  },
  {
    id: 'star-tsp654ii', brand: 'Star', name: 'TSP654II', kind: 'roll', language: 'star', languageName: 'StarPRNT', dpi: 203,
    widths: { 80: 576 }, cutter: true, drawer: true,
    source: 'Spec sheet: 203 dpi, 72 mm print width on 80 mm paper.',
  },
  {
    id: 'star-mc-print3', brand: 'Star', name: 'mC-Print3', kind: 'roll', language: 'star', languageName: 'StarPRNT', dpi: 203,
    widths: { 80: 576 }, cutter: true, drawer: true,
    source: 'Spec listings: 203 dpi, 72 mm (2.83 in) print width on 80 mm paper.',
  },
  {
    id: 'star-sm-l200', brand: 'Star', name: 'SM-L200', kind: 'roll', language: 'star', languageName: 'StarPRNT', dpi: 203,
    widths: { 58: 384 }, cutter: false, drawer: false,
    source: 'Star product page: mobile printer, 203 dpi, 48 mm print width on 58 mm paper, tear bar.',
  },
  {
    id: 'xprinter-xp-n160ii', brand: 'Xprinter', name: 'XP-N160II', kind: 'roll', language: 'escpos', dpi: 203,
    widths: { 80: 576 }, cutter: true, drawer: true,
    source: 'Xprinter datasheet: 72 mm print width, auto cutter.',
  },
  {
    id: 'zebra-gc420d', brand: 'Zebra', name: 'GC420d', kind: 'label', language: 'zpl|pplb', languageName: 'ZPL and EPL2', dpi: 203, maxWidth: 104,
    source: 'Zebra spec sheet: ZPL and EPL2, 203 dpi, 104 mm.',
  },
  {
    id: 'zebra-gk420d', brand: 'Zebra', name: 'GK420d', kind: 'label', language: 'zpl|pplb', languageName: 'ZPL and EPL2', dpi: 203, maxWidth: 104,
    source: 'Zebra spec sheet: ZPL and EPL2, 203 dpi, 104 mm.',
  },
  {
    id: 'zebra-gx420d', brand: 'Zebra', name: 'GX420d', kind: 'label', language: 'zpl|pplb', languageName: 'ZPL and EPL2', dpi: 203, maxWidth: 104,
    source: 'Zebra spec sheet: ZPL and EPL2, 203 dpi, 104 mm.',
  },
  {
    id: 'zebra-zd220d', brand: 'Zebra', name: 'ZD220d', kind: 'label', language: 'zpl|pplb', languageName: 'ZPL and EPL2', dpi: 203, maxWidth: 104,
    source: 'Zebra spec sheet: ZPL and EPL2, 203 dpi, 104 mm.',
  },
  {
    id: 'zebra-zd421d', brand: 'Zebra', name: 'ZD421d', kind: 'label', language: 'zpl|pplb', languageName: 'ZPL and EPL2', dpi: 203, maxWidth: 104,
    source: 'Zebra spec sheet: ZPL and EPL2, 203 dpi, 4.09 in (104 mm) print width.',
  },
  {
    id: 'tsc-te200', brand: 'TSC', name: 'TE200', kind: 'label', language: 'tspl', languageName: 'TSPL', dpi: 203, maxWidth: 108,
    source: 'TSC spec sheet: 203 dpi, 108 mm (4.25 in) print width, TSPL-EZ.',
  },
  {
    id: 'xprinter-xp-420b', brand: 'Xprinter', name: 'XP-420B', kind: 'label', language: 'tspl|zpl|pplb', languageName: 'TSPL, ZPL and EPL2', dpi: 203, maxWidth: 108,
    source: 'Retailer listings (no Xprinter datasheet found): 203 dpi, 108 mm print width, TSPL, EPL, ZPL and DPL.',
  },
];

// Grouped for the picker: generic first, then brands A to Z, each brand's models A to Z.
MODELS.sort((a, b) => (b.brand === 'Generic') - (a.brand === 'Generic') || a.brand.localeCompare(b.brand) || a.name.localeCompare(b.name, 'en', { numeric: true }));

export const BRANDS = [...new Set(MODELS.map((m) => m.brand))];
export const modelsOf = (brand) => MODELS.filter((m) => m.brand === brand);

export const DEFAULT_MODEL = MODELS.find((m) => m.id === 'generic-receipt');
export const findModel = (id) => MODELS.find((m) => m.id === id) ?? null;

// Common label sizes, in mm.
const LABEL_SIZES = [[40, 30], [50, 30], [58, 40], [100, 50], [100, 150]];

export function sizesFor(model) {
  if (model.kind === 'roll') return Object.keys(model.widths).map((width) => ({ type: 'roll', width: Number(width) }));
  return LABEL_SIZES.filter(([w]) => w <= model.maxWidth).map(([width, height]) => ({ type: 'label', width, height }));
}

export const defaultPaper = (model) => makePaper({ ...(sizesFor(model).find((p) => p.width === 80) ?? sizesFor(model).at(model.kind === 'roll' ? -1 : 1)), dpi: model.dpi === 'choose' ? 203 : model.dpi }, model);

export function describe(model) {
  const parts = [model.kind === 'roll' ? 'Receipts' : 'Labels'];
  if (model.language === 'auto') parts.push('reads ESC/POS, PPLB, TSPL and ZPL');
  else parts.push(model.languageName ?? 'ESC/POS');
  if (model.dpi !== 'choose') parts.push(`${model.dpi} dpi`);
  if (model.kind === 'roll') {
    parts.push(model.cutter ? 'cutter' : 'no cutter');
    parts.push(model.drawer ? 'cash drawer' : 'no cash drawer');
  } else parts.push(`up to ${model.maxWidth} mm wide`);
  return parts.join(' · ');
}
