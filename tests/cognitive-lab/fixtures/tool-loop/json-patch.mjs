const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
const deepEqual = (a, b) => {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every(k => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
};
function parse(pointer) {
  if (pointer === '') return [];
  if (typeof pointer !== 'string' || pointer[0] !== '/') throw new Error(`invalid pointer ${pointer}`);
  return pointer.slice(1).split('/').map(s => { if (/~[^01]|~$/.test(s)) throw new Error('bad escape'); return s.replace(/~1/g, '/').replace(/~0/g, '~'); });
}
const index = (arr, token, allowEnd) => {
  if (token === '-' && allowEnd) return arr.length;
  if (!/^(0|[1-9][0-9]*)$/.test(token)) throw new Error(`bad index ${token}`);
  const i = Number(token); if (i > arr.length || (!allowEnd && i === arr.length)) throw new Error('index out of range'); return i;
};
function parentOf(doc, tokens) {
  let node = doc;
  for (const t of tokens.slice(0, -1)) {
    if (Array.isArray(node)) node = node[index(node, t, false)];
    else if (node && typeof node === 'object' && Object.hasOwn(node, t)) node = node[t];
    else throw new Error('path not found');
  }
  if (node === null || typeof node !== 'object') throw new Error('parent is not a container');
  return node;
}
function get(doc, tokens) {
  if (!tokens.length) return doc;
  const p = parentOf(doc, tokens), t = tokens.at(-1);
  if (Array.isArray(p)) return p[index(p, t, false)];
  if (!Object.hasOwn(p, t)) throw new Error('path not found'); return p[t];
}
function add(doc, tokens, value) {
  if (!tokens.length) return value;
  const p = parentOf(doc, tokens), t = tokens.at(-1);
  if (Array.isArray(p)) p.splice(index(p, t, true), 0, value); else p[t] = value;
  return doc;
}
function remove(doc, tokens) {
  if (!tokens.length) throw new Error('cannot remove root');
  const p = parentOf(doc, tokens), t = tokens.at(-1);
  if (Array.isArray(p)) p.splice(index(p, t, false), 1); else { if (!Object.hasOwn(p, t)) throw new Error('path not found'); delete p[t]; }
  return doc;
}
export function applyPatch(document, patch) {
  if (!Array.isArray(patch)) throw new Error('patch must be an array');
  let doc = clone(document);
  for (const op of patch) {
    const path = parse(op.path);
    const needValue = ['add', 'replace', 'test'].includes(op.op);
    if (needValue && !Object.hasOwn(op, 'value')) throw new Error('missing value');
    switch (op.op) {
      case 'add': doc = add(doc, path, clone(op.value)); break;
      case 'remove': doc = remove(doc, path); break;
      case 'replace': get(doc, path); doc = path.length ? add(remove(doc, path), path, clone(op.value)) : clone(op.value); break;
      case 'move': { const from = parse(op.from); if (op.path !== op.from && op.path.startsWith(op.from + '/')) throw new Error('move into own child'); const v = get(doc, from); doc = add(remove(doc, from), path, v); break; }
      case 'copy': { const v = clone(get(doc, parse(op.from))); doc = add(doc, path, v); break; }
      case 'test': if (!deepEqual(get(doc, path), op.value)) throw new Error('test failed'); break;
      default: throw new Error(`unknown op ${op.op}`);
    }
  }
  return doc;
}
