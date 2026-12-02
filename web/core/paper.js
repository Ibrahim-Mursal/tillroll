// Paper the printer can be loaded with. Sizes are in millimetres. Receipt printers are 180 or 203 dpi;
// label printers come in 203 and 300 dpi.
const DOTS_PER_MM = { 203: 8, 300: 300 / 25.4 };

export const GAP = 24; // dots between two labels
export const LIMITS = {
  roll: { width: [40, 112] },
  label: { width: [20, 112], height: [10, 300] },
};

// A roll is wider than the print head, so the edges stay blank. 58 mm printers lose a little more.
const rollDots = (mm) => (mm === 58 ? 384 : Math.floor((mm - 8) * DOTS_PER_MM[203]));

function size(type, side, value, max = LIMITS[type][side][1]) {
  const min = LIMITS[type][side][0];
  if (typeof value !== 'number' || !(value >= min && value <= max)) throw new Error(`${type === 'label' ? 'Label' : 'Paper'} ${side} must be ${min} to ${max} mm`);
  return value;
}

// Without a model, any size within the limits is allowed, as on a generic printer.
export function makePaper(input, model = null) {
  const { type, width, height, dpi = 203 } = input ?? {};
  if (!Object.hasOwn(LIMITS, String(type))) throw new Error('Paper type must be roll or label');
  if (model && model.kind !== type) throw new Error(`The ${model.brand} ${model.name} prints ${model.kind === 'roll' ? 'receipts' : 'labels'}`);
  if (type === 'roll') {
    if (model && !model.custom) {
      if (typeof width !== 'number' || !Object.hasOwn(model.widths, width)) throw new Error(`The ${model.brand} ${model.name} takes ${Object.keys(model.widths).join(' or ')} mm paper`);
      return { type, width, dpi: model.dpi, dots: model.widths[width] };
    }
    size(type, 'width', width);
    return { type, width, dpi: 203, dots: model?.widths[width] ?? rollDots(width) };
  }
  size(type, 'width', width, model?.maxWidth);
  size(type, 'height', height);
  const d = model && model.dpi !== 'choose' ? model.dpi : dpi;
  if (d !== 203 && d !== 300) throw new Error('Label resolution must be 203 or 300 dpi');
  return { type, width, height, dpi: d, dots: Math.round(width * DOTS_PER_MM[d]), labelDots: Math.round(height * DOTS_PER_MM[d]) };
}

export function parseLabel(text, dpi, model) {
  const m = /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/i.exec(text);
  if (!m) throw new Error('A label size looks like 50x30');
  return makePaper({ type: 'label', width: Number(m[1]), height: Number(m[2]), dpi }, model);
}

export const paperName = (p) => (p.type === 'label' ? `${p.width} × ${p.height} mm labels` : `${p.width} mm paper`);
export const DEFAULT_PAPER = makePaper({ type: 'roll', width: 80 });
