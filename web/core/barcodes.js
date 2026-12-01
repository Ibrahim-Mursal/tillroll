// Barcode encoders. Each returns { bars: '1011...', text } where every character is one module,
// or null if the data is not valid for that symbology (a real printer prints nothing useful).
const C128 = '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112'.split(' ');
const C39 = {
  0: 'nnnwwnwnn', 1: 'wnnwnnnnw', 2: 'nnwwnnnnw', 3: 'wnwwnnnnn', 4: 'nnnwwnnnw', 5: 'wnnwwnnnn', 6: 'nnwwwnnnn', 7: 'nnnwnnwnw', 8: 'wnnwnnwnn', 9: 'nnwwnnwnn',
  A: 'wnnnnwnnw', B: 'nnwnnwnnw', C: 'wnwnnwnnn', D: 'nnnnwwnnw', E: 'wnnnwwnnn', F: 'nnwnwwnnn', G: 'nnnnnwwnw', H: 'wnnnnwwnn', I: 'nnwnnwwnn', J: 'nnnnwwwnn',
  K: 'wnnnnnnww', L: 'nnwnnnnww', M: 'wnwnnnnwn', N: 'nnnnwnnww', O: 'wnnnwnnwn', P: 'nnwnwnnwn', Q: 'nnnnnnwww', R: 'wnnnnnwwn', S: 'nnwnnnwwn', T: 'nnnnwnwwn',
  U: 'wwnnnnnnw', V: 'nwwnnnnnw', W: 'wwwnnnnnn', X: 'nwnnwnnnw', Y: 'wwnnwnnnn', Z: 'nwwnwnnnn', '-': 'nwnnnnwnw', '.': 'wwnnnnwnn', ' ': 'nwwnnnwnn', '*': 'nwnnwnwnn',
  $: 'nwnwnwnnn', '/': 'nwnwnnnwn', '+': 'nwnnnwnwn', '%': 'nnnwnwnwn',
};
const CODABAR = {
  0: 'nnnnnww', 1: 'nnnnwwn', 2: 'nnnwnnw', 3: 'wwnnnnn', 4: 'nnwnnwn', 5: 'wnnnnwn', 6: 'nwnnnnw', 7: 'nwnnwnn', 8: 'nwwnnnn', 9: 'wnnwnnn',
  '-': 'nnnwwnn', $: 'nnwwnnn', ':': 'wnnnwnw', '/': 'wnwnnnw', '.': 'wnwnwnn', '+': 'nnwnwnw', A: 'nnwwnwn', B: 'nwnwnnw', C: 'nnnwnww', D: 'nnnwwwn',
};
const ITF = ['nnwwn', 'wnnnw', 'nwnnw', 'wwnnn', 'nnwnw', 'wnwnn', 'nwwnn', 'nnnww', 'wnnwn', 'nwnwn'];
const EAN_L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const EAN_PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
const invert = (s) => s.replace(/[01]/g, (c) => (c === '0' ? '1' : '0'));
const R = (d) => invert(EAN_L[d]);
const G = (d) => [...R(d)].reverse().join('');

const fromWidths = (w) => [...w].map((n, i) => (i % 2 ? '0' : '1').repeat(Number(n))).join('');
const fromNarrowWide = (p) => [...p].map((c, i) => (i % 2 ? '0' : '1').repeat(c === 'w' ? 3 : 1)).join('');

const checkDigit = (s) => {
  const sum = [...s].reverse().reduce((t, c, i) => t + Number(c) * (i % 2 ? 1 : 3), 0);
  return String((10 - (sum % 10)) % 10);
};

function eanDigits(data, length) {
  if (!/^\d+$/.test(data)) return null;
  if (data.length === length - 1) return data + checkDigit(data);
  return data.length === length && checkDigit(data.slice(0, -1)) === data.at(-1) ? data : null;
}

function ean13(data) {
  const d = eanDigits(data, 13);
  if (!d) return null;
  const left = [...d.slice(1, 7)].map((c, i) => (EAN_PARITY[d[0]][i] === 'L' ? EAN_L[c] : G(c))).join('');
  return { bars: `101${left}01010${[...d.slice(7)].map(R).join('')}101`, text: d };
}

function code128(data) {
  const start = { '{A': 103, '{B': 104, '{C': 105 }[data.slice(0, 2)];
  if (start === undefined) return null;
  const codes = [start];
  let set = 'ABC'[start - 103];
  let text = '';
  for (let i = 2; i < data.length; i++) {
    if (data[i] === '{') {
      const c = data[++i];
      if ('ABC'.includes(c ?? '-')) {
        if (c !== set) codes.push({ A: 101, B: 100, C: 99 }[c]);
        set = c;
      } else if (c === '1') codes.push(102);
      else if (c === '2') codes.push(97);
      else if (c === '3') codes.push(96);
      else if (c === '{' && set === 'B') { codes.push(91); text += '{'; }
      else return null;
      continue;
    }
    const n = data.charCodeAt(i);
    if (set === 'C') {
      // One byte (0-99) per pair of digits, as Epson specifies.
      if (n > 99) return null;
      codes.push(n);
      text += String(n).padStart(2, '0');
    } else if (set === 'A' ? n < 96 : n >= 32 && n < 128) {
      codes.push(n < 32 ? n + 64 : n - 32);
      text += n < 32 ? ' ' : data[i];
    } else return null;
  }
  if (codes.length < 2) return null;
  codes.push(codes.reduce((t, c, i) => t + c * (i || 1), 0) % 103, 106);
  return { bars: codes.map((c) => fromWidths(C128[c])).join(''), text };
}

const ENCODERS = {
  EAN13: ean13,
  'UPC-A': (data) => {
    const d = eanDigits(data, 12);
    return d && { ...ean13('0' + d), text: d };
  },
  EAN8: (data) => {
    const d = eanDigits(data, 8);
    return d && { bars: `101${[...d.slice(0, 4)].map((c) => EAN_L[c]).join('')}01010${[...d.slice(4)].map(R).join('')}101`, text: d };
  },
  CODE39: (data) => {
    const body = data.replace(/^\*|\*$/g, '');
    if (!body || [...body].some((c) => !C39[c] || c === '*')) return null;
    return { bars: [...`*${body}*`].map((c) => fromNarrowWide(C39[c])).join('0'), text: body };
  },
  CODABAR: (data) => {
    const s = data.toUpperCase();
    if (!/^[ABCD][0-9\-$:/.+]+[ABCD]$/.test(s)) return null;
    return { bars: [...s].map((c) => fromNarrowWide(CODABAR[c])).join('0'), text: s };
  },
  ITF: (data) => {
    if (!/^(\d\d)+$/.test(data)) return null;
    let bars = '1010';
    for (let i = 0; i < data.length; i += 2) {
      const a = ITF[data[i]], b = ITF[data[i + 1]];
      for (let k = 0; k < 5; k++) bars += '1'.repeat(a[k] === 'w' ? 3 : 1) + '0'.repeat(b[k] === 'w' ? 3 : 1);
    }
    return { bars: bars + '11101', text: data };
  },
  CODE128: code128,
};

export const supported = (sym) => sym in ENCODERS;
export const encodeBarcode = (sym, data) => ENCODERS[sym]?.(data) ?? null;
