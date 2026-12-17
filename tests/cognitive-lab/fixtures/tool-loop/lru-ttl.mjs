const posTtl = t => typeof t === 'number' && t > 0;
export function createLruCache({ maxEntries, ttlMs = Infinity, now = () => Date.now(), onEvict } = {}) {
  if (!Number.isInteger(maxEntries) || maxEntries < 1) throw new RangeError('maxEntries');
  if (!posTtl(ttlMs)) throw new RangeError('ttlMs');
  const map = new Map();
  const evict = (k, e, reason) => { map.delete(k); onEvict?.(k, e.value, reason); };
  const live = (k, e) => { if (now() >= e.expires) { evict(k, e, 'expired'); return false; } return true; };
  const sweep = () => { for (const [k, e] of [...map]) live(k, e); };
  return {
    get(k) { const e = map.get(k); if (!e || !live(k, e)) return undefined; map.delete(k); map.set(k, e); return e.value; },
    set(k, value, { ttlMs: ttl = ttlMs } = {}) {
      if (!posTtl(ttl)) throw new RangeError('ttlMs');
      map.delete(k); map.set(k, { value, expires: now() + ttl });
      sweep();
      while (map.size > maxEntries) { const [ok, oe] = map.entries().next().value; evict(ok, oe, 'capacity'); }
      return this;
    },
    has(k) { const e = map.get(k); return Boolean(e && live(k, e)); },
    delete(k) { const e = map.get(k); if (!e) return false; evict(k, e, 'deleted'); return true; },
    clear() { for (const [k, e] of [...map]) evict(k, e, 'cleared'); },
    get size() { sweep(); return map.size; },
  };
}
