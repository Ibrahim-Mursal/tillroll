// Paper the printer can be loaded with. Sizes are in millimetres. Receipt printers are 203 dpi (8 dots
// a millimetre); label printers come in 203 and 300 dpi.
const DOTS_PER_MM = { 203: 8, 300: 300 / 25.4 };

export const GAP = 24; // dots between two labels
export const LIMITS = {
  roll: { width: [40, 112] },
  label: { width: [20, 112], height: [10, 300] },
};
export const PRESETS = {
  roll: [{ width: 58 }, { width: 80 }, { width: 112 }],
  label: [{ width: 40, height: 30 }, { width: 50, height: 30 }, { width: 58, height: 40 }, { width: 100, height: 150 }],
};

// A roll is wider than the print head, so the edges stay blank. 58 mm printers lose a little more.
const rollDots = (mm) => (mm === 58 ? 384 : Math.floor((mm - 8) * DOTS_PER_MM[203]));

function size(type, side, value) {
  const [min, max] = LIMITS[type][side];
  if (typeof value !== 'number' || !(value >= min && value <= max)) throw new Error(`${type === 'label' ? 'Label' : 'Paper'} ${side} must be ${min} to ${max} mm`);
  return value;
}

export function makePaper({ type, width, height, dpi = 203 } = {}) {
  if (!Object.hasOwn(LIMITS, String(type))) throw new Error('Paper type must be roll or label');
  size(type, 'width', width);
  if (type === 'roll') return { type, width, dpi: 203, dots: rollDots(width) };
  size(type, 'height', height);
  if (dpi !== 203 && dpi !== 300) throw new Error('Label resolution must be 203 or 300 dpi');
  return { type, width, height, dpi, dots: Math.round(width * DOTS_PER_MM[dpi]), labelDots: Math.round(height * DOTS_PER_MM[dpi]) };
}

export function parseLabel(text, dpi) {
  const m = /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/i.exec(text);
  if (!m) throw new Error('A label size looks like 50x30');
  return makePaper({ type: 'label', width: Number(m[1]), height: Number(m[2]), dpi });
}

export const paperName = (p) => (p.type === 'label' ? `${p.width} × ${p.height} mm labels` : `${p.width} mm paper`);
export const DEFAULT_PAPER = makePaper({ type: 'roll', width: 80 });
