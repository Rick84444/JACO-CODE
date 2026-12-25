const FUNCS = { min: [1, Infinity, Math.min], max: [1, Infinity, Math.max], abs: [1, 1, Math.abs] };
const fail = (Type, msg, col) => { throw new Type(`${msg} at column ${col}`); };
function lex(src) {
  const toks = []; let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (' \t\n\r'.includes(c)) { i++; continue; }
    const num = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
    if (num) { toks.push({ t: 'num', v: Number(num[0]), col: i + 1 }); i += num[0].length; continue; }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (id) { toks.push({ t: 'id', v: id[0], col: i + 1 }); i += id[0].length; continue; }
    const op = ['**', '&&', '||', '==', '!=', '<=', '>='].find(o => src.startsWith(o, i)) ?? ('+-*/%<>!?:(),'.includes(c) ? c : null);
    if (!op) fail(SyntaxError, `unexpected character ${c}`, i + 1);
    toks.push({ t: 'op', v: op, col: i + 1 }); i += op.length;
  }
  toks.push({ t: 'end', col: src.length + 1 });
  return toks;
}
function parse(src) {
  const toks = lex(src); let p = 0;
  const peek = () => toks[p], next = () => toks[p++];
  const is = v => peek().t === 'op' && peek().v === v;
  const expect = v => { if (!is(v)) fail(SyntaxError, `expected ${v}`, peek().col); return next(); };
  const bin = (op, l, r) => ({ k: 'bin', op: op.v, col: op.col, l, r });
  function ternary() { const c = or(); if (is('?')) { const q = next(); const a = ternary(); expect(':'); const b = ternary(); return { k: 'tern', col: q.col, c, a, b }; } return c; }
  function or() { let l = and(); while (is('||')) { const o = next(); l = bin(o, l, and()); } return l; }
  function and() { let l = eq(); while (is('&&')) { const o = next(); l = bin(o, l, eq()); } return l; }
  function eq() { const l = rel(); if (is('==') || is('!=')) { const o = next(); const n = bin(o, l, rel()); if (is('==') || is('!=')) fail(SyntaxError, 'chained equality', peek().col); return n; } return l; }
  function rel() { const l = add(); if (['<', '<=', '>', '>='].some(is)) { const o = next(); const n = bin(o, l, add()); if (['<', '<=', '>', '>='].some(is)) fail(SyntaxError, 'chained comparison', peek().col); return n; } return l; }
  function add() { let l = mul(); while (is('+') || is('-')) { const o = next(); l = bin(o, l, mul()); } return l; }
  function mul() { let l = unary(); while (is('*') || is('/') || is('%')) { const o = next(); l = bin(o, l, unary()); } return l; }
  function unary() { if (is('-') || is('+') || is('!')) { const o = next(); return { k: 'un', op: o.v, col: o.col, x: unary() }; } return pow(); }
  function pow() { const b = atom(); if (is('**')) { const o = next(); return bin(o, b, unary()); } return b; }
  function atom() {
    const t = next();
    if (t.t === 'num') return { k: 'lit', v: t.v };
    if (t.t === 'id') {
      if (t.v === 'true' || t.v === 'false') return { k: 'lit', v: t.v === 'true' };
      if (is('(')) { next(); const args = []; if (!is(')')) { args.push(ternary()); while (is(',')) { next(); args.push(ternary()); } } expect(')');
        const f = FUNCS[t.v]; if (!f) fail(SyntaxError, `unknown function ${t.v}`, t.col); if (args.length < f[0] || args.length > f[1]) fail(SyntaxError, `wrong argument count for ${t.v}`, t.col);
        return { k: 'call', f: f[2], name: t.v, col: t.col, args }; }
      return { k: 'var', name: t.v, col: t.col };
    }
    if (t.t === 'op' && t.v === '(') { const e = ternary(); expect(')'); return e; }
    fail(SyntaxError, 'unexpected token', t.col);
  }
  const tree = ternary();
  if (peek().t !== 'end') fail(SyntaxError, 'unexpected token', peek().col);
  return tree;
}
const num = (v, col) => { if (typeof v !== 'number') fail(TypeError, 'number expected', col); return v; };
const bool = (v, col) => { if (typeof v !== 'boolean') fail(TypeError, 'boolean expected', col); return v; };
const finite = (v, col) => { if (typeof v === 'number' && !Number.isFinite(v)) fail(RangeError, 'non-finite result', col); return v; };
function run(n, vars) {
  switch (n.k) {
    case 'lit': return n.v;
    case 'var': { if (!Object.hasOwn(vars, n.name)) fail(ReferenceError, `unknown variable ${n.name}`, n.col); const v = vars[n.name];
      if (typeof v === 'boolean') return v; if (typeof v === 'number' && Number.isFinite(v)) return v; fail(TypeError, `bad value for ${n.name}`, n.col); }
    case 'call': return finite(n.f(...n.args.map(a => num(run(a, vars), n.col))), n.col);
    case 'tern': return bool(run(n.c, vars), n.col) ? run(n.a, vars) : run(n.b, vars);
    case 'un': { const x = run(n.x, vars); if (n.op === '!') return !bool(x, n.col); return n.op === '-' ? -num(x, n.col) : num(x, n.col); }
    case 'bin': {
      const l = run(n.l, vars);
      if (n.op === '&&') return bool(l, n.col) ? bool(run(n.r, vars), n.col) : false;
      if (n.op === '||') return bool(l, n.col) ? true : bool(run(n.r, vars), n.col);
      const r = run(n.r, vars);
      if (n.op === '==' || n.op === '!=') { if (typeof l !== typeof r) fail(TypeError, 'mismatched types', n.col); return n.op === '==' ? l === r : l !== r; }
      const a = num(l, n.col), b = num(r, n.col);
      switch (n.op) {
        case '<': return a < b; case '<=': return a <= b; case '>': return a > b; case '>=': return a >= b;
        case '+': return finite(a + b, n.col); case '-': return finite(a - b, n.col); case '*': return finite(a * b, n.col);
        case '/': case '%': if (b === 0) fail(RangeError, 'division by zero', n.col); return finite(n.op === '/' ? a / b : a % b, n.col);
        case '**': return finite(a ** b, n.col);
      }
    }
  }
}
export function evaluate(source, variables = {}) { return run(parse(String(source)), variables ?? {}); }
