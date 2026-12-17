# Tool: createLruCache

Write an ES module that exports `function createLruCache({ maxEntries, ttlMs = Infinity, now = () => Date.now(), onEvict })`.
It returns an object with `get(key)`, `set(key, value, { ttlMs } = {})`, `has(key)`, `delete(key)`, `clear()` and a
`size` getter.

- Keys may be any value (compare with `Map` semantics). `get` returns `undefined` for missing or expired keys.
- `get` and `set` make a key the most recently used; `has` does not change recency.
- When a `set` makes the cache exceed `maxEntries`, evict the least recently used entry.
- An entry expires when `now() >= setTime + ttl`, where a per-call `ttlMs` overrides the default. Expired entries
  are never returned and are not counted by `size` (remove them lazily).
- `onEvict(key, value, reason)` is called with reason `'capacity'`, `'expired'` (when an expired entry is
  removed), `'deleted'` (explicit `delete`) or `'cleared'` (once per entry on `clear`). Replacing a value with `set`
  is not an eviction.
- Throw a `RangeError` when `maxEntries` is not a positive integer or a TTL is not a positive number.
