// Source proxies, never a proof of equivalence. Ignore formatting-only reductions.
export function sourceMetrics(source) {
  const tokens = source.match(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[\w$]+|=>|[^\s]/g) ?? [];
  const code = tokens.filter(t => !t.startsWith('//') && !t.startsWith('/*'));
  const seen = new Set();
  let duplicates = 0;
  // Non-overlapping copies of a substantial exact sequence.
  for (let i = 0; i + 24 <= code.length; i++) {
    const key = JSON.stringify(code.slice(i, i + 24));
    if (seen.has(key)) { duplicates++; i += 23; }
    else seen.add(key);
  }
  return {
    tokens: code.length, duplicates,
    layers: code.filter(t => t === 'class' || t === 'function' || t === '=>').length,
  };
}

export function scoreConsolidation(before, after, baseline, review) {
  const valid = r => r?.accepted === true && Number.isSafeInteger(r.total) && r.total > 0 &&
    r.total === r.passed && Array.isArray(r.cases) && r.cases.length === r.total &&
    r.cases.every(c => c.passed === true && typeof c.name === 'string') &&
    /^[a-f0-9]{64}$/.test(r.reviewHash) && /^[a-f0-9]{64}$/.test(r.codeHash);
  if (!valid(baseline) || !valid(review) || baseline.task !== review.task ||
      baseline.reviewHash !== review.reviewHash || baseline.total !== review.total ||
      baseline.cases.some((c, i) => c.name !== review.cases[i].name))
    return { eligible: false, points: null, reason: 'review' };
  const breakdown = {};
  for (const [key, weight] of Object.entries({ tokens: 10, duplicates: 15, processes: 15, userSteps: 20, layers: 20 })) {
    const a = before[key], b = after[key];
    if (a === undefined && b === undefined && ['processes', 'userSteps'].includes(key)) continue;
    if (![a,b].every(n => Number.isSafeInteger(n) && n >= 0))
      return { eligible: false, points: null, reason: key };
    breakdown[key] = b > a ? -weight : b < a && key !== 'layers' ? weight : 0;
  }
  return { eligible: true, points: Object.values(breakdown).reduce((a,b) => a+b, 0), breakdown };
}
