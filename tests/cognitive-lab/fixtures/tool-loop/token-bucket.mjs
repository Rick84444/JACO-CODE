const pos = n => typeof n === 'number' && Number.isFinite(n) && n > 0;
export function createTokenBucket({ capacity, refillPerSecond, now = () => Date.now() } = {}) {
  if (!pos(capacity)) throw new RangeError('capacity');
  if (typeof refillPerSecond !== 'number' || !Number.isFinite(refillPerSecond) || refillPerSecond < 0) throw new RangeError('refillPerSecond');
  let tokens = capacity, last = now();
  const refill = () => { const t = now(); if (t > last) { tokens = Math.min(capacity, tokens + (t - last) / 1000 * refillPerSecond); last = t; } };
  const check = n => { if (!pos(n)) throw new RangeError('n'); };
  return {
    tryTake(n = 1) { check(n); refill(); if (tokens >= n) { tokens -= n; return true; } return false; },
    available() { refill(); return tokens; },
    msUntil(n = 1) { check(n); if (n > capacity) return Infinity; refill(); if (tokens >= n) return 0; return refillPerSecond === 0 ? Infinity : (n - tokens) / refillPerSecond * 1000; },
  };
}
