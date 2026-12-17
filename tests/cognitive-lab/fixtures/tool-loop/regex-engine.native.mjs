// Positive control only: wraps the built-in engine, so every behavioural case must pass and "source rules" must fail.
export function compileRegex(pattern, flags = '') {
  if (/[^ims]/.test(flags)) throw new SyntaxError('flags');
  const re = new RegExp(pattern, flags);
  return { test: s => new RegExp(pattern, flags).test(s),
    exec(s, start = 0) { const g = new RegExp(pattern, flags + 'g'); g.lastIndex = start; const r = g.exec(s); return r && { index: r.index, match: r[0], groups: r.slice(1) }; } };
}
