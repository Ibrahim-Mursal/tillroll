// A small synchronous inflate (RFC 1951, with or without a zlib header), for the
// compressed graphics in ZPL. Browsers only decompress asynchronously, and decoders
// here run synchronously, byte by byte.

const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

// Canonical Huffman table: how many codes of each length, and the symbols in code order.
function table(lengths) {
  const counts = new Uint16Array(16);
  for (const l of lengths) counts[l]++;
  counts[0] = 0;
  const offsets = new Uint16Array(16);
  for (let i = 1; i < 16; i++) offsets[i] = offsets[i - 1] + counts[i - 1];
  const symbols = new Uint16Array(lengths.length);
  lengths.forEach((l, s) => { if (l) symbols[offsets[l]++] = s; });
  return { counts, symbols };
}

const FIXED_LIT = table(Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)));
const FIXED_DIST = table(new Array(30).fill(5));

export function inflate(src, max = 64 * 1024 * 1024) {
  let pos = 0;
  let hold = 0;
  let held = 0;
  if (src.length > 2 && (src[0] & 15) === 8 && ((src[0] << 8) | src[1]) % 31 === 0) pos = 2;
  let out = new Uint8Array(Math.max(1024, src.length * 4));
  let n = 0;
  const put = (b) => {
    if (n === out.length) {
      if (n >= max) throw new Error('Too large');
      const next = new Uint8Array(n * 2);
      next.set(out);
      out = next;
    }
    out[n++] = b;
  };
  const get = (k) => {
    while (held < k) {
      if (pos >= src.length) throw new Error('The data ends early');
      hold |= src[pos++] << held;
      held += 8;
    }
    const v = hold & ((1 << k) - 1);
    hold >>>= k;
    held -= k;
    return v;
  };
  const decode = (t) => {
    let code = 0, first = 0, index = 0;
    for (let len = 1; len < 16; len++) {
      code |= get(1);
      const count = t.counts[len];
      if (code - count < first) return t.symbols[index + (code - first)];
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error('Bad code');
  };

  let last;
  do {
    last = get(1);
    const type = get(2);
    if (type === 0) {
      hold = held = 0;
      if (pos + 4 > src.length) throw new Error('The data ends early');
      const len = src[pos] | (src[pos + 1] << 8);
      pos += 4;
      if (pos + len > src.length) throw new Error('The data ends early');
      for (let i = 0; i < len; i++) put(src[pos++]);
      continue;
    }
    if (type === 3) throw new Error('Bad block');
    let lit = FIXED_LIT, dist = FIXED_DIST;
    if (type === 2) {
      const nlit = get(5) + 257, ndist = get(5) + 1, ncode = get(4) + 4;
      const code = new Array(19).fill(0);
      for (let i = 0; i < ncode; i++) code[ORDER[i]] = get(3);
      const ct = table(code);
      const lengths = [];
      while (lengths.length < nlit + ndist) {
        const sym = decode(ct);
        if (sym < 16) lengths.push(sym);
        else if (sym === 16) {
          if (!lengths.length) throw new Error('Bad lengths');
          const prev = lengths.at(-1);
          for (let r = 3 + get(2); r > 0; r--) lengths.push(prev);
        } else for (let r = sym === 17 ? 3 + get(3) : 11 + get(7); r > 0; r--) lengths.push(0);
      }
      if (lengths.length > nlit + ndist) throw new Error('Bad lengths');
      lit = table(lengths.slice(0, nlit));
      dist = table(lengths.slice(nlit));
    }
    for (;;) {
      const sym = decode(lit);
      if (sym < 256) put(sym);
      else if (sym === 256) break;
      else {
        const i = sym - 257;
        if (i >= 29) throw new Error('Bad length');
        const len = LBASE[i] + get(LEXT[i]);
        const d = decode(dist);
        if (d >= 30) throw new Error('Bad distance');
        const back = DBASE[d] + get(DEXT[d]);
        if (back > n) throw new Error('Bad distance');
        for (let k = 0; k < len; k++) put(out[n - back]);
      }
    }
  } while (!last);
  return out.subarray(0, n);
}
