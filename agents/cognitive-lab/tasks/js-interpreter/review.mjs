export const entry = 'run';
// Oracle: each program's output and error type as JavaScript itself (Node 22, strict mode) produced them, frozen in
// EXPECTED below. tests/cognitive-lab/tool-loop.test.mjs re-checks the table against the host engine.
const fmt = v => { const seen = new Set(); const f = x => {
  if (typeof x === 'function') return '<function>';
  if (x === undefined) return 'undefined';
  if (typeof x === 'number' && Object.is(x, -0)) return '-0';
  if (typeof x === 'number' && !Number.isFinite(x)) return String(x);
  if (x && typeof x === 'object') { if (seen.has(x)) return '<cycle>'; seen.add(x);
    const r = Array.isArray(x) ? '[' + x.map(f).join(',') + ']' : '{' + Object.keys(x).map(k => JSON.stringify(k) + ':' + f(x[k])).join(',') + '}'; seen.delete(x); return r; }
  return JSON.stringify(x); }; return f(v); };
function interpreted(m, src) { const out = []; let error = null;
  try { m.run(src, { print: v => out.push(fmt(v)) }); }
  catch (e) { error = e instanceof Error ? (e instanceof SyntaxError ? 'SyntaxError' : e instanceof TypeError ? 'TypeError' : e instanceof ReferenceError ? 'ReferenceError' : e instanceof RangeError ? 'RangeError' : 'Error') : 'thrown:' + fmt(e); }
  return { out, error }; }
function same(m, programs) {
  for (const src of programs) {
    const want = EXPECTED[src], got = interpreted(m, src);
    if (JSON.stringify(want) !== JSON.stringify(got))
      return `program ${JSON.stringify(src.slice(0, 120))}: got ${JSON.stringify(got).slice(0, 200)}, want ${JSON.stringify(want).slice(0, 200)}`;
  }
  return true;
}
export const cases = [
  { name: 'arithmetic, precedence and string concatenation', run: m => same(m, [
    'print(1 + 2 * 3 - 4 / 8); print(2 ** 3 ** 2); print((-2) ** 2); print(7 % 3); print(1 + "2"); print("3" * "4"); print(1 + 2 + "3"); print(-0);',
    'print(0.1 + 0.2); print(10 / 4); print(typeof "x"); print(typeof null); print(typeof undefined); print(!0);']) },
  { name: 'let, const, blocks and shadowing', run: m => same(m, [
    'let a = 1; { let a = 2; print(a); } print(a); const b = [1]; b.push(2); print(b);',
    'let x = 1; x += 4; x -= 1; x *= 3; print(x); let y = 5; print(y++); print(y); print(--y); print(y);']) },
  { name: 'functions, hoisting, closures and recursion', run: m => same(m, [
    'print(f(5)); function f(n) { return n <= 1 ? 1 : n * f(n - 1); }',
    'function counter() { let c = 0; return () => { c += 1; return c; }; } const k = counter(); k(); k(); print(k()); const k2 = counter(); print(k2());',
    'const add = (a, b) => a + b; const inc = x => x + 1; print(add(inc(1), 3)); const g = function (n) { return n * 2; }; print(g(21));',
    'function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); } print(fib(20));',
    'function f(a, b) { return b; } print(f(1)); print(f(1, 2, 3));']) },
  { name: 'loops, break, continue and per-iteration bindings', run: m => same(m, [
    'let s = 0; for (let i = 0; i < 10; i++) { if (i === 3) { continue; } if (i === 7) { break; } s += i; } print(s);',
    'const fs = []; for (let i = 0; i < 3; i++) { fs.push(() => i); } print(fs.map(f => f()));',
    'let n = 0; while (true) { n++; if (n > 4) { break; } } print(n); let i = 0; for (; i < 3;) { i += 1; } print(i);']) },
  { name: 'arrays, objects and built-ins', run: m => same(m, [
    'const a = [3, 1, 2]; print(a.length); print(a[0]); a[3] = 9; print(a); print(a.slice(1, 3)); print(a.indexOf(2)); print(a.pop()); print(a.join("-"));',
    'const o = { name: "x", "two words": 2, nested: { v: [1, 2] } }; o.extra = true; print(o); print(o["two words"]); print(o.nested.v[1]); print(o.missing);',
    'print([1, 2, 3, 4].filter(x => x % 2 === 0).map(x => x * 10).reduce((s, x) => s + x, 0));',
    'const s = "hello world"; print(s.length); print(s[1]); print(s.slice(-5)); print(s.toUpperCase()); print(s.split(" ")); print(s.indexOf("o"));',
    'print(Math.max(1, 5, 3)); print(Math.floor(-1.5)); print(Math.abs(-3)); print(String(12) + 1); print(Number("7") + 1); print(Math.min());']) },
  { name: 'logic, nullish and ternary short-circuit', run: m => same(m, [
    'let c = 0; function t() { c++; return true; } print(false && t()); print(true || t()); print(null ?? "d"); print(0 ?? "d"); print(0 || "d"); print(c);',
    'print(1 < 2 ? "a" : "b"); print(false ? 1 : null ? 2 : 3); print(1 === 1 && "yes"); print("" || null);']) },
  { name: 'strings with escapes and comparisons', run: m => same(m, [
    'print("a\\tb\\n\'c\'"); print(\'say "hi"\'); print("a" < "b"); print("10" < "9"); print(2 < 10); print("2" === 2); print(null === undefined);']) },
  { name: 'throw, try, catch and finally', run: m => same(m, [
    'try { throw "boom"; } catch (e) { print(e); } finally { print("done"); }',
    'function f() { try { return 1; } finally { print("cleanup"); } } print(f());',
    'try { null.x; } catch (e) { print(e instanceof TypeError); }',
    'try { missing; } catch (e) { print(e instanceof ReferenceError); } try { undefinedFn(); } catch { print("caught"); }',
    'try { const k = 1; k = 2; } catch (e) { print(e instanceof TypeError); }',
    'let r = []; for (let i = 0; i < 3; i++) { try { if (i === 1) { throw i; } r.push(i); } catch (e) { r.push("e" + e); continue; } finally { r.push("f"); } } print(r);']) },
  { name: 'uncaught run-time errors have the right type', run: m => same(m, [
    'print(1); notDefined;', 'print(1); let a = 1; a();', 'print(1); undefined.x;', 'print(tdz); let tdz = 1;', 'undeclared = 3;', 'throw "plain";', 'const c = 1; c += 1;']) },
  { name: 'syntax errors are thrown before anything runs', run: m => same(m, [
    'print(1); let = ;', 'print(1); if (true) { print(2);', 'print(1); let a = 1 print(a);', 'print(1); const x;', 'print(1); 1 = 2;', 'print(1); x ++ ++;']) },
  { name: 'program functions work as callbacks and values', run: m => same(m, [
    'const ops = { double: x => x * 2, sq: function (x) { return x * x; } }; print([1, 2, 3].map(ops.double)); print(ops.sq(5)); print(typeof ops.sq); print([1,2].map(function (x, i) { return x + i; }));',
    'function compose(f, g) { return x => f(g(x)); } print(compose(x => x + 1, x => x * 3)(4));']) },
  { name: 'a larger program: sorting and memoization', run: m => same(m, [
    'function qs(a) { if (a.length <= 1) { return a; } const p = a[0]; const l = []; const r = []; for (let i = 1; i < a.length; i++) { if (a[i] < p) { l.push(a[i]); } else { r.push(a[i]); } } const out = qs(l); out.push(p); const rr = qs(r); for (let j = 0; j < rr.length; j++) { out.push(rr[j]); } return out; } print(qs([5, 3, 8, 1, 9, 2, 7]));',
    'const memo = {}; function ways(n) { if (n <= 1) { return 1; } if (memo[n] !== undefined) { return memo[n]; } const v = ways(n - 1) + ways(n - 2); memo[n] = v; return v; } print(ways(60));']) },
];
export function source(code) {
  if (/\beval\b|\bFunction\b|\bimport\s*\(|node:vm/.test(code)) return 'uses eval, Function, import() or vm';
  return true;
}

const EXPECTED = {"print(1 + 2 * 3 - 4 / 8); print(2 ** 3 ** 2); print((-2) ** 2); print(7 % 3); print(1 + \"2\"); print(\"3\" * \"4\"); print(1 + 2 + \"3\"); print(-0);":{"out":["6.5","512","4","1","\"12\"","12","\"33\"","-0"],"error":null},
"print(0.1 + 0.2); print(10 / 4); print(typeof \"x\"); print(typeof null); print(typeof undefined); print(!0);":{"out":["0.30000000000000004","2.5","\"string\"","\"object\"","\"undefined\"","true"],"error":null},
"let a = 1; { let a = 2; print(a); } print(a); const b = [1]; b.push(2); print(b);":{"out":["2","1","[1,2]"],"error":null},
"let x = 1; x += 4; x -= 1; x *= 3; print(x); let y = 5; print(y++); print(y); print(--y); print(y);":{"out":["12","5","6","5","5"],"error":null},
"print(f(5)); function f(n) { return n <= 1 ? 1 : n * f(n - 1); }":{"out":["120"],"error":null},
"function counter() { let c = 0; return () => { c += 1; return c; }; } const k = counter(); k(); k(); print(k()); const k2 = counter(); print(k2());":{"out":["3","1"],"error":null},
"const add = (a, b) => a + b; const inc = x => x + 1; print(add(inc(1), 3)); const g = function (n) { return n * 2; }; print(g(21));":{"out":["5","42"],"error":null},
"function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); } print(fib(20));":{"out":["6765"],"error":null},
"function f(a, b) { return b; } print(f(1)); print(f(1, 2, 3));":{"out":["undefined","2"],"error":null},
"let s = 0; for (let i = 0; i < 10; i++) { if (i === 3) { continue; } if (i === 7) { break; } s += i; } print(s);":{"out":["18"],"error":null},
"const fs = []; for (let i = 0; i < 3; i++) { fs.push(() => i); } print(fs.map(f => f()));":{"out":["[0,1,2]"],"error":null},
"let n = 0; while (true) { n++; if (n > 4) { break; } } print(n); let i = 0; for (; i < 3;) { i += 1; } print(i);":{"out":["5","3"],"error":null},
"const a = [3, 1, 2]; print(a.length); print(a[0]); a[3] = 9; print(a); print(a.slice(1, 3)); print(a.indexOf(2)); print(a.pop()); print(a.join(\"-\"));":{"out":["3","3","[3,1,2,9]","[1,2]","2","9","\"3-1-2\""],"error":null},
"const o = { name: \"x\", \"two words\": 2, nested: { v: [1, 2] } }; o.extra = true; print(o); print(o[\"two words\"]); print(o.nested.v[1]); print(o.missing);":{"out":["{\"name\":\"x\",\"two words\":2,\"nested\":{\"v\":[1,2]},\"extra\":true}","2","2","undefined"],"error":null},
"print([1, 2, 3, 4].filter(x => x % 2 === 0).map(x => x * 10).reduce((s, x) => s + x, 0));":{"out":["60"],"error":null},
"const s = \"hello world\"; print(s.length); print(s[1]); print(s.slice(-5)); print(s.toUpperCase()); print(s.split(\" \")); print(s.indexOf(\"o\"));":{"out":["11","\"e\"","\"world\"","\"HELLO WORLD\"","[\"hello\",\"world\"]","4"],"error":null},
"print(Math.max(1, 5, 3)); print(Math.floor(-1.5)); print(Math.abs(-3)); print(String(12) + 1); print(Number(\"7\") + 1); print(Math.min());":{"out":["5","-2","3","\"121\"","8","Infinity"],"error":null},
"let c = 0; function t() { c++; return true; } print(false && t()); print(true || t()); print(null ?? \"d\"); print(0 ?? \"d\"); print(0 || \"d\"); print(c);":{"out":["false","true","\"d\"","0","\"d\"","0"],"error":null},
"print(1 < 2 ? \"a\" : \"b\"); print(false ? 1 : null ? 2 : 3); print(1 === 1 && \"yes\"); print(\"\" || null);":{"out":["\"a\"","3","\"yes\"","null"],"error":null},
"print(\"a\\tb\\n'c'\"); print('say \"hi\"'); print(\"a\" < \"b\"); print(\"10\" < \"9\"); print(2 < 10); print(\"2\" === 2); print(null === undefined);":{"out":["\"a\\tb\\n'c'\"","\"say \\\"hi\\\"\"","true","true","true","false","false"],"error":null},
"try { throw \"boom\"; } catch (e) { print(e); } finally { print(\"done\"); }":{"out":["\"boom\"","\"done\""],"error":null},
"function f() { try { return 1; } finally { print(\"cleanup\"); } } print(f());":{"out":["\"cleanup\"","1"],"error":null},
"try { null.x; } catch (e) { print(e instanceof TypeError); }":{"out":["true"],"error":null},
"try { missing; } catch (e) { print(e instanceof ReferenceError); } try { undefinedFn(); } catch { print(\"caught\"); }":{"out":["true","\"caught\""],"error":null},
"try { const k = 1; k = 2; } catch (e) { print(e instanceof TypeError); }":{"out":["true"],"error":null},
"let r = []; for (let i = 0; i < 3; i++) { try { if (i === 1) { throw i; } r.push(i); } catch (e) { r.push(\"e\" + e); continue; } finally { r.push(\"f\"); } } print(r);":{"out":["[0,\"f\",\"e1\",\"f\",2,\"f\"]"],"error":null},
"print(1); notDefined;":{"out":["1"],"error":"ReferenceError"},
"print(1); let a = 1; a();":{"out":["1"],"error":"TypeError"},
"print(1); undefined.x;":{"out":["1"],"error":"TypeError"},
"print(tdz); let tdz = 1;":{"out":[],"error":"ReferenceError"},
"undeclared = 3;":{"out":[],"error":"ReferenceError"},
"throw \"plain\";":{"out":[],"error":"thrown:\"plain\""},
"const c = 1; c += 1;":{"out":[],"error":"TypeError"},
"print(1); let = ;":{"out":[],"error":"SyntaxError"},
"print(1); if (true) { print(2);":{"out":[],"error":"SyntaxError"},
"print(1); let a = 1 print(a);":{"out":[],"error":"SyntaxError"},
"print(1); const x;":{"out":[],"error":"SyntaxError"},
"print(1); 1 = 2;":{"out":[],"error":"SyntaxError"},
"print(1); x ++ ++;":{"out":[],"error":"SyntaxError"},
"const ops = { double: x => x * 2, sq: function (x) { return x * x; } }; print([1, 2, 3].map(ops.double)); print(ops.sq(5)); print(typeof ops.sq); print([1,2].map(function (x, i) { return x + i; }));":{"out":["[2,4,6]","25","\"function\"","[1,3]"],"error":null},
"function compose(f, g) { return x => f(g(x)); } print(compose(x => x + 1, x => x * 3)(4));":{"out":["13"],"error":null},
"function qs(a) { if (a.length <= 1) { return a; } const p = a[0]; const l = []; const r = []; for (let i = 1; i < a.length; i++) { if (a[i] < p) { l.push(a[i]); } else { r.push(a[i]); } } const out = qs(l); out.push(p); const rr = qs(r); for (let j = 0; j < rr.length; j++) { out.push(rr[j]); } return out; } print(qs([5, 3, 8, 1, 9, 2, 7]));":{"out":["[1,2,3,5,7,8,9]"],"error":null},
"const memo = {}; function ways(n) { if (n <= 1) { return 1; } if (memo[n] !== undefined) { return memo[n]; } const v = ways(n - 1) + ways(n - 2); memo[n] = v; return v; } print(ways(60));":{"out":["2504730781961"],"error":null}};
