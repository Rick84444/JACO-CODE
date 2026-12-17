export const entry = 'compileRegex';
// Oracle: JavaScript's own RegExp. The candidate must not use it (checked on its source).
const show = v => JSON.stringify(v, (k, x) => x === undefined ? '<undef>' : x);
function compare(m, pattern, flags, input, start = 0) {
  const re = new RegExp(pattern, flags); re.lastIndex = 0;
  let want = null;
  { const g = new RegExp(pattern, flags + 'g'); g.lastIndex = start; const r = g.exec(input); want = r && { index: r.index, match: r[0], groups: r.slice(1) }; }
  const c = m.compileRegex(pattern, flags);
  const got = c.exec(input, start);
  const norm = got && { index: got.index, match: got.match, groups: [...got.groups] };
  if (show(norm) !== show(want)) return `/${pattern}/${flags} on ${show(input)} from ${start}: got ${show(norm)}, want ${show(want)}`;
  if (start === 0 && c.test(input) !== re.test(input)) return `/${pattern}/${flags} test(${show(input)}) differs`;
  return true;
}
const all = (m, list) => { for (const [p, f, s, st] of list) { const r = compare(m, p, f, s, st); if (r !== true) return r; } return true; };
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
function randomPattern(r, depth = 0) {
  const atoms = ['a', 'b', 'c', '.', '\\d', '\\w', '[ab]', '[^a]', '[a-c]', 'x'];
  const pick = list => list[Math.floor(r() * list.length)];
  let out = '';
  const n = 1 + Math.floor(r() * 3);
  for (let i = 0; i < n; i++) {
    let atom = depth < 2 && r() < 0.25 ? `(${randomPattern(r, depth + 1)}${r() < 0.3 ? '|' + randomPattern(r, depth + 1) : ''})` : pick(atoms);
    if (r() < 0.4) atom += pick(['*', '+', '?', '{1,2}', '*?', '+?', '{2}']);
    out += atom;
  }
  return out;
}
export const cases = [
  { name: 'literals, dot and classes', run: m => all(m, [['abc', '', 'xxabcx'], ['a.c', '', 'a\nc abc'], ['[a-c]+', '', 'zzbcaz'], ['[^0-9]+', '', '123abc4'], ['[\\d.]+', '', 'v1.25x'], ['\\w+\\s\\W', '', 'hi !'], ['a\\.b\\*', '', 'a.b*'], ['[\\]a]+', '', 'x]a]'], ['[-a]+', '', 'b-a-']]) },
  { name: 'anchors and word boundaries', run: m => all(m, [['^ab', '', 'ab ab'], ['ab$', '', 'ab ab'], ['^b', '', 'ab'], ['\\bcat\\b', '', 'concat cat'], ['\\Bat', '', 'at cat'], ['^$', '', '']]) },
  { name: 'greedy and lazy quantifiers', run: m => all(m, [['a+', '', 'baaa'], ['a+?', '', 'baaa'], ['<.*>', '', '<a><b>'], ['<.*?>', '', '<a><b>'], ['a{2,3}', '', 'aaaa'], ['a{2,}?', '', 'aaaa'], ['ba??', '', 'baa'], ['x{0}y', '', 'xy']]) },
  { name: 'groups, alternation and captures', run: m => all(m, [['(a|ab)(c|bcd)(d*)', '', 'abcd'], ['(?:ab)+', '', 'ababa'], ['(a)|(b)', '', 'b'], ['(a)?b', '', 'b'], ['((a)|b)+', '', 'ab'], ['(a*)+b', '', 'aab'], ['(|a)+', '', 'aa']]) },
  { name: 'backreferences', run: m => all(m, [['(\\w)\\1', '', 'abccd'], ['(a)|\\1b', '', 'b'], ['(["\'])(.*?)\\1', '', 'say "hi" \'x\''], ['(a)(b)(c)(d)(e)(f)(g)(h)(i)\\9', '', 'abcdefghii']]) },
  { name: 'lookahead', run: m => all(m, [['\\d+(?=px)', '', '10em 20px'], ['a(?!b)', '', 'abac'], ['(?=(a+))a*b\\1', '', 'baaabac']]) },
  { name: 'flags i, m and s', run: m => all(m, [['HeLLo', 'i', 'say hello'], ['[a-z]+', 'i', '12ABc'], ['^b$', 'm', 'a\nb\nc'], ['a$', 'm', 'a\r\nb'], ['a.b', 's', 'a\nb'], ['a.b', '', 'a\u2028b'], ['\\s+', '', 'a\u00a0\ufeff\u3000b']]) },
  { name: 'exec from a start index', run: m => all(m, [['a', '', 'aXa', 1], ['^a', '', 'aa', 1], ['^a', 'm', 'b\na', 1]]) },
  { name: 'no infinite loop on empty iterations', run: m => all(m, [['(a*)*b', '', 'aaac'], ['(?:)*x', '', 'yx'], ['(a?)*?$', '', 'aa']]) },
  { name: 'catastrophic patterns still answer on short input', run: m => all(m, [['(a+)+b', '', 'aaaaaaaaaaaaaaaa'], ['(x|x)*y', '', 'xxxxxxxxxxxxxxx']]) },
  { name: 'syntax errors', run: m => { const bad = [['(a', ''], ['a)', ''], ['[a', ''], ['*a', ''], ['a{3,1}', ''], ['[z-a]', ''], ['a', 'q'], ['a**', '']]; const ok = bad.filter(([p, f]) => { try { m.compileRegex(p, f); return false; } catch (e) { return e instanceof SyntaxError; } }); return ok.length === bad.length || `rejected ${ok.length}/${bad.length}`; } },
  { name: 'random patterns agree with RegExp (seeded)', run: m => { const r = rng(20261217); const inputs = ['', 'a', 'ab', 'abc', 'aabbcc', 'x1a', 'ba9cab', 'cccaaa', 'axbxc', '1234']; for (let i = 0; i < 400; i++) { const p = randomPattern(r); const s = inputs[i % inputs.length]; const res = compare(m, p, i % 7 === 0 ? 'i' : '', s); if (res !== true) return res; } return true; } },
];
export function source(code) {
  if (/\bRegExp\b/.test(code)) return 'uses RegExp';
  if (/(?:[=(,:!&|?{};[]|\breturn|\btypeof)\s*\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[dgimsuyv]*/.test(code)) return 'uses a regular expression literal';
  return true;
}
