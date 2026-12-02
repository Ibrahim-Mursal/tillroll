// A small XML reader for the print requests web POS apps send. Elements come back as
// { name, attrs, children }, where children are elements and text strings. Namespace
// prefixes are dropped from names, since each request uses one vocabulary.

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== '#') return ENTITIES[e] ?? m;
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
}

const localName = (name) => name.slice(name.indexOf(':') + 1);

export function parseXml(source) {
  const root = { name: '#document', attrs: {}, children: [] };
  const stack = [root];
  const tag = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  let last = 0;
  for (const m of source.matchAll(tag)) {
    const parent = stack.at(-1);
    const text = source.slice(last, m.index);
    if (text) parent.children.push(decodeEntities(text));
    last = m.index + m[0].length;
    if (m[1] !== undefined) parent.children.push(m[1]);
    else if (m[2]) {
      if (stack.length > 1 && stack.at(-1).name === localName(m[2])) stack.pop();
      else throw new Error(`Unexpected </${m[2]}>`);
    } else if (m[3]) {
      const attrs = {};
      for (const a of m[4].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[localName(a[1])] = decodeEntities(a[2] ?? a[3]);
      const el = { name: localName(m[3]), attrs, children: [] };
      parent.children.push(el);
      if (!m[5]) {
        if (stack.length > 64) throw new Error('Nested too deeply');
        stack.push(el);
      }
    }
  }
  if (stack.length > 1) throw new Error(`<${stack.at(-1).name}> is not closed`);
  return root;
}

// The first element with this name, searching depth first.
export function find(node, name) {
  for (const c of node.children) {
    if (typeof c === 'string') continue;
    if (c.name === name) return c;
    const inner = find(c, name);
    if (inner) return inner;
  }
  return null;
}

export const textOf = (node) => node.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
export const elements = (node) => node.children.filter((c) => typeof c !== 'string');
