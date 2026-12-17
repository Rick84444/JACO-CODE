// Reference: Myers O((N+M)D) greedy diff with a trace for backtracking.
export function diffLines(a, b) {
  const n = a.length, m = b.length, max = n + m, off = max + 1;
  const v = new Int32Array(2 * max + 3); const trace = [];
  let found = n === 0 && m === 0;
  for (let d = 0; d <= max && !found; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) { found = true; break; }
    }
  }
  const ops = []; let x = n, y = m;
  for (let d = trace.length - 1; d >= 0 && (x > 0 || y > 0); d--) {
    const vv = trace[d], k = x - y;
    if (d === 0) { while (x > 0) { ops.push(['equal', a[--x]]); y--; } break; }
    const down = k === -d || (k !== d && vv[off + k - 1] < vv[off + k + 1]);
    const pk = down ? k + 1 : k - 1, px = vv[off + pk], py = px - pk;
    while (x > px && y > py) { ops.push(['equal', a[--x]]); y--; }
    if (down) ops.push(['insert', b[--y]]); else ops.push(['delete', a[--x]]);
  }
  ops.reverse();
  const hunks = []; let pending = { delete: [], insert: [] };
  const flush = () => { for (const op of ['delete', 'insert']) if (pending[op].length) hunks.push({ op, lines: pending[op] }); pending = { delete: [], insert: [] }; };
  for (const [op, line] of ops) {
    if (op === 'equal') { flush(); const last = hunks.at(-1); if (last?.op === 'equal') last.lines.push(line); else hunks.push({ op, lines: [line] }); }
    else pending[op].push(line);
  }
  flush();
  return hunks;
}
