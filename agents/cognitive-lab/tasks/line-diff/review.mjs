export const entry = 'diffLines';
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
function lcsLength(a, b) { const prev = new Array(b.length + 1).fill(0); for (let i = 1; i <= a.length; i++) { let diag = 0; for (let j = 1; j <= b.length; j++) { const tmp = prev[j]; prev[j] = a[i - 1] === b[j - 1] ? diag + 1 : Math.max(prev[j], prev[j - 1]); diag = tmp; } } return prev[b.length]; }
function check(a, b, hunks, { maxEdits } = {}) {
  if (!Array.isArray(hunks)) return 'result is not an array';
  const ra = [], rb = []; let edits = 0, prev = null;
  for (const [i, h] of hunks.entries()) {
    if (!h || !['equal', 'delete', 'insert'].includes(h.op) || !Array.isArray(h.lines) || h.lines.length === 0) return `hunk ${i} is invalid`;
    if (prev === h.op) return `hunks ${i - 1} and ${i} have the same op`;
    if (prev === 'insert' && h.op === 'delete') return `insert before delete at hunk ${i}`;
    prev = h.op;
    if (h.op !== 'insert') ra.push(...h.lines); if (h.op !== 'delete') rb.push(...h.lines); if (h.op !== 'equal') edits += h.lines.length;
  }
  if (ra.length !== a.length || ra.some((x, i) => x !== a[i])) return 'equal+delete lines do not rebuild a';
  if (rb.length !== b.length || rb.some((x, i) => x !== b[i])) return 'equal+insert lines do not rebuild b';
  const min = maxEdits ?? a.length + b.length - 2 * lcsLength(a, b);
  if (edits > min) return `${edits} edits, minimum is ${min}`;
  return true;
}
const t = (m, a, b) => check(a, b, m.diffLines(a, b));
const timed = (m, a, b, ms, opts) => { const t0 = performance.now(); const h = m.diffLines(a, b); const dt = performance.now() - t0; const r = check(a, b, h, opts); return r !== true ? r : dt < ms || `took ${Math.round(dt)} ms (limit ${ms})`; };
const L = s => s === '' ? [] : s.split('');
export const cases = [
  { name: 'identical, empty and one-sided inputs', run: m => [t(m, [], []), t(m, ['a'], ['a']), t(m, [], ['a', 'b']), t(m, ['a', 'b'], [])].find(r => r !== true) ?? true },
  { name: 'empty input gives an empty script', run: m => JSON.stringify(m.diffLines([], [])) === '[]' || 'expected []' },
  { name: 'classic example ABCABBA to CBABAC', run: m => t(m, L('ABCABBA'), L('CBABAC')) },
  { name: 'replacement is delete then insert', run: m => { const h = m.diffLines(['a', 'x', 'c'], ['a', 'y', 'c']); return JSON.stringify(h) === JSON.stringify([{ op: 'equal', lines: ['a'] }, { op: 'delete', lines: ['x'] }, { op: 'insert', lines: ['y'] }, { op: 'equal', lines: ['c'] }]) || JSON.stringify(h); } },
  { name: 'repeated lines', run: m => t(m, L('aaabaaa'), L('aabaaaa')) },
  { name: 'random small inputs are minimal (seeded)', run: m => { const r = rng(42); for (let k = 0; k < 300; k++) { const gen = () => Array.from({ length: Math.floor(r() * 12) }, () => 'abc'[Math.floor(r() * 3)]); const res = t(m, gen(), gen()); if (res !== true) return `case ${k}: ${res}`; } return true; } },
  { name: 'large similar inputs are fast', run: m => { const r = rng(7); const a = Array.from({ length: 20000 }, (_, i) => `line ${i} ${Math.floor(r() * 1e6)}`); const b = a.slice(); let changes = 0; for (let k = 0; k < 30; k++) { const i = Math.floor(r() * b.length); const kind = k % 3; if (kind === 0) b.splice(i, 1); else if (kind === 1) b.splice(i, 0, `new ${k}`); else b[i] = `changed ${k}`; changes += kind === 2 ? 2 : 1; } return timed(m, a, b, 2000, { maxEdits: changes }); } },
  { name: 'large different inputs finish', run: m => { const a = Array.from({ length: 2000 }, (_, i) => `a${i}`); const b = Array.from({ length: 2000 }, (_, i) => `b${i}`); return timed(m, a, b, 2000, { maxEdits: 4000 }); } },
  { name: 'does not modify its inputs', run: m => { const a = ['x', 'y'], b = ['y', 'z']; m.diffLines(a, b); return JSON.stringify([a, b]) === '[["x","y"],["y","z"]]'; } },
];
