export const entry = 'createLruCache';
const clock = () => { const c = { t: 0, now: () => c.t }; return c; };
export const cases = [
  { name: 'set/get/has/size', run: m => { const c = m.createLruCache({ maxEntries: 3 }); c.set('a', 1); c.set('b', 2); return c.get('a') === 1 && c.has('b') && c.size === 2 && c.get('z') === undefined; } },
  { name: 'evicts least recently used, get refreshes', run: m => { const ev = []; const c = m.createLruCache({ maxEntries: 2, onEvict: (k, v, r) => ev.push([k, r]) });
    c.set('a', 1); c.set('b', 2); c.get('a'); c.set('c', 3); return !c.has('b') && c.has('a') && c.has('c') && JSON.stringify(ev) === '[["b","capacity"]]' || JSON.stringify(ev); } },
  { name: 'has does not refresh recency', run: m => { const c = m.createLruCache({ maxEntries: 2 }); c.set('a', 1); c.set('b', 2); c.has('a'); c.set('c', 3); return !c.has('a') && c.has('b'); } },
  { name: 'object keys use identity', run: m => { const k = {}; const c = m.createLruCache({ maxEntries: 2 }); c.set(k, 1); return c.get(k) === 1 && c.get({}) === undefined; } },
  { name: 'default ttl expires at boundary', run: m => { const t = clock(); const c = m.createLruCache({ maxEntries: 5, ttlMs: 100, now: t.now }); c.set('a', 1); t.t = 99; const before = c.get('a'); t.t = 100; return before === 1 && c.get('a') === undefined; } },
  { name: 'per-call ttl overrides default', run: m => { const t = clock(); const c = m.createLruCache({ maxEntries: 5, ttlMs: 100, now: t.now }); c.set('a', 1, { ttlMs: 1000 }); t.t = 500; return c.get('a') === 1; } },
  { name: 'expired entries are not counted and report expired', run: m => { const t = clock(); const ev = []; const c = m.createLruCache({ maxEntries: 5, ttlMs: 10, now: t.now, onEvict: (k, v, r) => ev.push(r) });
    c.set('a', 1); c.set('b', 2, { ttlMs: 1000 }); t.t = 10; const s = c.size; c.get('a'); return s === 1 && ev.filter(r => r === 'expired').length === 1 || `size=${s} ev=${JSON.stringify(ev)}`; } },
  { name: 'replacing a value is not an eviction', run: m => { const ev = []; const c = m.createLruCache({ maxEntries: 2, onEvict: (...a) => ev.push(a) }); c.set('a', 1); c.set('a', 2); return c.get('a') === 2 && c.size === 1 && ev.length === 0; } },
  { name: 'delete and clear report reasons', run: m => { const ev = []; const c = m.createLruCache({ maxEntries: 5, onEvict: (k, v, r) => ev.push(`${k}:${r}`) });
    c.set('a', 1); c.set('b', 2); c.set('c', 3); const d = c.delete('a'); c.clear(); return d === true && c.size === 0 && JSON.stringify(ev.sort()) === JSON.stringify(['a:deleted', 'b:cleared', 'c:cleared']) || JSON.stringify(ev); } },
  { name: 'invalid configuration throws RangeError', run: m => { let n = 0;
    for (const cfg of [{ maxEntries: 0 }, { maxEntries: 1.5 }, { maxEntries: 2, ttlMs: 0 }, { maxEntries: 2, ttlMs: -5 }]) { try { m.createLruCache(cfg); } catch (e) { if (e instanceof RangeError) n++; } }
    try { m.createLruCache({ maxEntries: 2 }).set('a', 1, { ttlMs: 0 }); } catch (e) { if (e instanceof RangeError) n++; }
    return n === 5 || `${n}/5 rejected`; } },
];
