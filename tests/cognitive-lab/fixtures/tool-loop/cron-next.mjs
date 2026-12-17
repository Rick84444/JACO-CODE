const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
function field(text, min, max, names = [], offset = 0) {
  const set = new Set();
  const num = s => { const u = s.toUpperCase(); const n = names.indexOf(u); if (n >= 0) return n + offset; if (!/^\d+$/.test(s)) throw new RangeError(`bad value ${s}`); return Number(s); };
  for (const part of text.split(',')) {
    const m = /^([^/]+)(?:\/(\d+))?$/.exec(part); if (!m) throw new RangeError(`bad field ${text}`);
    const step = m[2] === undefined ? 1 : Number(m[2]); if (step < 1) throw new RangeError('bad step');
    let lo, hi;
    if (m[1] === '*') { lo = min; hi = max; }
    else if (m[1].includes('-')) { const [a, b, ...rest] = m[1].split('-'); if (rest.length || !a || !b) throw new RangeError('bad range'); lo = num(a); hi = num(b); }
    else { lo = num(m[1]); hi = m[2] === undefined ? lo : max; }
    if (lo < min || hi > max || lo > hi) throw new RangeError(`out of range ${part}`);
    for (let v = lo; v <= hi; v += step) set.add(v);
  }
  return set;
}
export function nextRun(expression, after) {
  const parts = String(expression).trim().split(/\s+/);
  if (parts.length !== 5) throw new RangeError('need five fields');
  const [mi, ho, dom, mon, dow] = parts;
  const minutes = field(mi, 0, 59), hours = field(ho, 0, 23), days = field(dom, 1, 31), months = field(mon, 1, 12, MONTHS, 1);
  const wd = field(dow, 0, 7, DAYS); if (wd.has(7)) wd.add(0);
  const domStar = dom.startsWith('*'), dowStar = dow.startsWith('*');
  const dayOk = d => { const a = days.has(d.getUTCDate()), b = wd.has(d.getUTCDay()); return domStar && dowStar ? true : domStar ? b : dowStar ? a : a || b; };
  const t = new Date(Math.floor(after.getTime() / 60000) * 60000 + 60000);
  const limit = after.getTime() + 5 * 366 * 86400000;
  while (t.getTime() <= limit) {
    if (!months.has(t.getUTCMonth() + 1)) { t.setUTCMonth(t.getUTCMonth() + 1, 1); t.setUTCHours(0, 0, 0, 0); continue; }
    if (!dayOk(t)) { t.setUTCDate(t.getUTCDate() + 1); t.setUTCHours(0, 0, 0, 0); continue; }
    if (!hours.has(t.getUTCHours())) { t.setUTCHours(t.getUTCHours() + 1, 0, 0, 0); continue; }
    if (!minutes.has(t.getUTCMinutes())) { t.setUTCMinutes(t.getUTCMinutes() + 1, 0, 0); continue; }
    return new Date(t);
  }
  return null;
}
