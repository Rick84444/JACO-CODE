/**
 * Bounded replay nonce cache for authenticated A2A requests.
 *
 * A nonce must remain reserved for the entire replay window. Never evict a live
 * nonce to make room: doing so would turn a resource-pressure event into a
 * replay bypass. When all slots are occupied, fail closed until an entry expires.
 *
 * This module is deliberately independent of HTTP so the boundary behavior can
 * be tested with a deterministic clock.
 */
export class ReplayNonceCache {
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries: number,
    private readonly now: () => number = Date.now,
  ) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 ||
        !Number.isSafeInteger(maxEntries) || maxEntries <= 0) {
      throw new RangeError('nonce cache TTL and capacity must be positive integers');
    }
  }

  remember(nonce: string): boolean {
    const current = this.now();
    const recorded = this.seen.get(nonce);
    if (recorded !== undefined) {
      if (current - recorded < this.ttlMs) return false;
      this.seen.delete(nonce);
    }

    // Ordinary requests are O(1). Under pressure, remove *only* expired
    // entries; retaining live ones is necessary for anti-replay correctness.
    if (this.seen.size >= this.maxEntries) {
      for (const [key, seenAt] of this.seen) {
        if (current - seenAt >= this.ttlMs) this.seen.delete(key);
      }
    }
    if (this.seen.size >= this.maxEntries) return false;

    this.seen.set(nonce, current);
    return true;
  }

  get size(): number {
    return this.seen.size;
  }
}
