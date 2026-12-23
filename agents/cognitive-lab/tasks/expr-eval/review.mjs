export const entry = 'evaluate';
const val = (m, src, want, vars) => { const got = m.evaluate(src, vars); return Object.is(got, want) || `${src} => ${String(got)}, expected ${want}`; };
const err = (m, src, type, col, vars) => { try { const v = m.evaluate(src, vars); return `${src} returned ${v}`; } catch (e) {
  return e?.name === type && new RegExp(`column ${col}\\b`).test(e.message) || `${src}: ${e?.name}: ${e?.message} (want ${type} at column ${col})`; } };
const all = checks => { for (const c of checks) { const r = c(); if (r !== true) return r; } return true; };
export const cases = [
  { name: 'arithmetic precedence and associativity', run: m => all([() => val(m, '1 + 2 * 3 - 4 / 2', 5), () => val(m, '10 - 3 - 2', 5), () => val(m, '7 % 4 * 2', 6)]) },
  { name: 'power is right-associative and binds tighter than unary minus', run: m => all([() => val(m, '2 ** 3 ** 2', 512), () => val(m, '-2 ** 2', -4), () => val(m, '2 ** -1', 0.5), () => val(m, '(-2) ** 2', 4)]) },
  { name: 'number literal forms', run: m => all([() => val(m, '.5 + 1e3 + 2.5E-2', 1000.525), () => val(m, '  \n\t 42 ', 42)]) },
  { name: 'booleans, comparison and logic', run: m => all([() => val(m, '1 < 2 && 3 >= 3', true), () => val(m, '!(1 == 2) || false', true), () => val(m, 'true == (1 != 2)', true)]) },
  { name: 'short-circuit skips the unevaluated side', run: m => all([() => val(m, 'false && missing > 1', false), () => val(m, 'true || 1 / 0 > 1', true), () => val(m, 'x > 0 ? 1 : nope', 1, { x: 1 })]) },
  { name: 'ternary is right-associative', run: m => val(m, 'false ? 1 : true ? 2 : 3', 2) },
  { name: 'variables are own properties only', run: m => all([() => val(m, 'a * b_2', 6, { a: 2, b_2: 3 }), () => err(m, 'toString', 'ReferenceError', 1, {}), () => err(m, '1 + constructor', 'ReferenceError', 5, {})]) },
  { name: 'functions min, max, abs', run: m => all([() => val(m, 'max(1, min(5, 3), -2) + abs(-4)', 7), () => val(m, 'min(7)', 7)]) },
  { name: 'function arity and unknown functions are syntax errors at the call', run: m => all([() => err(m, '1 + abs(1, 2)', 'SyntaxError', 5), () => err(m, 'max()', 'SyntaxError', 1), () => err(m, '2 * sqrt(4)', 'SyntaxError', 5)]) },
  { name: 'comparison chains are syntax errors', run: m => all([() => err(m, '1 < 2 < 3', 'SyntaxError', 7), () => err(m, '1 == 1 == true', 'SyntaxError', 8)]) },
  { name: 'syntax error columns', run: m => all([() => err(m, '1 + * 2', 'SyntaxError', 5), () => err(m, '(1 + 2', 'SyntaxError', 7), () => err(m, '1 2', 'SyntaxError', 3), () => err(m, '3 # 4', 'SyntaxError', 3), () => err(m, '', 'SyntaxError', 1)]) },
  { name: 'type errors point at the operator', run: m => all([() => err(m, '1 + true', 'TypeError', 3), () => err(m, '!5', 'TypeError', 1), () => err(m, '1 ? 2 : 3', 'TypeError', 3), () => err(m, 'true < false', 'TypeError', 6), () => err(m, 's * 2', 'TypeError', 1, { s: '3' })]) },
  { name: 'range errors', run: m => all([() => err(m, '1 / (2 - 2)', 'RangeError', 3), () => err(m, '5 % 0', 'RangeError', 3), () => err(m, '10 ** 400', 'RangeError', 4)]) },
  { name: 'no code generation', run: m => { const s = String(m.evaluate); return !/\beval\s*\(|Function\s*\(/.test(s) || 'uses eval/Function'; } },
];
