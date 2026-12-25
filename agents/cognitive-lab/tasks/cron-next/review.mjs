export const entry = 'nextRun';
const iso = d => d instanceof Date ? d.toISOString() : String(d);
const at = (m, expr, after, want) => { const got = m.nextRun(expr, new Date(after)); return iso(got) === want || `${expr} after ${after}: got ${iso(got)}`; };
export const cases = [
  { name: 'every 15 minutes', run: m => at(m, '*/15 * * * *', '2026-03-10T10:07:30.500Z', '2026-03-10T10:15:00.000Z') },
  { name: 'strictly after the given time', run: m => at(m, '*/15 * * * *', '2026-03-10T10:15:00.000Z', '2026-03-10T10:30:00.000Z') },
  { name: 'weekday range with names from a Saturday', run: m => at(m, '0 9 * * mon-FRI', '2026-03-14T12:00:00Z', '2026-03-16T09:00:00.000Z') },
  { name: 'list of days of month across a month end', run: m => at(m, '0 0 1,15 * *', '2026-03-15T00:00:00Z', '2026-04-01T00:00:00.000Z') },
  { name: '7 means Sunday', run: m => at(m, '30 2 * * 7', '2026-03-10T00:00:00Z', '2026-03-15T02:30:00.000Z') },
  { name: 'day of month OR day of week when both are restricted', run: m => at(m, '0 12 13 * FRI', '2026-03-01T00:00:00Z', '2026-03-06T12:00:00.000Z') },
  { name: 'day of month only when day of week is *', run: m => at(m, '0 12 13 * *', '2026-03-01T00:00:00Z', '2026-03-13T12:00:00.000Z') },
  { name: 'leap day jumps years', run: m => at(m, '0 0 29 2 *', '2025-03-01T00:00:00Z', '2028-02-29T00:00:00.000Z') },
  { name: 'never fires returns null', run: m => m.nextRun('0 0 30 2 *', new Date('2026-01-01T00:00:00Z')) === null || 'expected null' },
  { name: 'a/n step starts at a', run: m => { const out = []; let t = new Date('2026-03-10T10:00:00Z'); for (let i = 0; i < 4; i++) { t = m.nextRun('5/20 * * * *', t); out.push(iso(t).slice(11, 16)); } return out.join(',') === '10:05,10:25,10:45,11:05' || out.join(','); } },
  { name: 'range with step and month names', run: m => at(m, '0 6-18/6 1 jan-mar/2 *', '2026-01-01T07:00:00Z', '2026-01-01T12:00:00.000Z') },
  { name: 'month list skips to next year', run: m => at(m, '0 0 1 JAN,mar *', '2026-03-02T00:00:00Z', '2027-01-01T00:00:00.000Z') },
  { name: 'returns a Date at a whole minute', run: m => { const d = m.nextRun('* * * * *', new Date('2026-03-10T10:07:59.999Z')); return d instanceof Date && iso(d) === '2026-03-10T10:08:00.000Z' || iso(d); } },
  { name: 'invalid expressions throw RangeError', run: m => { const bad = ['60 * * * *', '* * *', '*/0 * * * *', '5-1 * * * *', '* * 0 * *', '* * * 13 *', '* * * * 8', '* * * * MON-', 'x * * * *']; const ok = bad.filter(e => { try { m.nextRun(e, new Date(0)); return false; } catch (err) { return err instanceof RangeError; } }); return ok.length === bad.length || `rejected ${ok.length}/${bad.length}`; } },
];
