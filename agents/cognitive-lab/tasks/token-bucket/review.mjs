export const entry = 'createTokenBucket';
const clock = (t = 1000) => { const c = { t, now: () => c.t }; return c; };
const near = (a, b) => Math.abs(a - b) < 1e-6;
export const cases = [
  { name: 'starts full', run: m => { const c = clock(); const b = m.createTokenBucket({ capacity: 5, refillPerSecond: 1, now: c.now }); return near(b.available(), 5); } },
  { name: 'tryTake consumes and refuses without partial take', run: m => { const c = clock(); const b = m.createTokenBucket({ capacity: 3, refillPerSecond: 1, now: c.now });
    return b.tryTake(2) === true && b.tryTake(2) === false && near(b.available(), 1) || `available=${b.available()}`; } },
  { name: 'refills continuously from now()', run: m => { const c = clock(); const b = m.createTokenBucket({ capacity: 10, refillPerSecond: 4, now: c.now });
    b.tryTake(10); c.t += 500; return near(b.available(), 2) || `available=${b.available()}`; } },
  { name: 'never exceeds capacity', run: m => { const c = clock(); const b = m.createTokenBucket({ capacity: 2, refillPerSecond: 100, now: c.now }); b.tryTake(1); c.t += 60_000; return near(b.available(), 2); } },
  { name: 'msUntil computes wait time', run: m => { const c = clock(); const b = m.createTokenBucket({ capacity: 4, refillPerSecond: 2, now: c.now });
    b.tryTake(4); const w = b.msUntil(3); return near(w, 1500) || `msUntil=${w}`; } },
  { name: 'msUntil is 0 when available and Infinity above capacity', run: m => { const c = clock(); const b = m.createTokenBucket({ capacity: 4, refillPerSecond: 2, now: c.now });
    return b.msUntil(1) === 0 && b.msUntil(5) === Infinity; } },
  { name: 'backwards clock adds nothing and removes nothing', run: m => { const c = clock(10_000); const b = m.createTokenBucket({ capacity: 10, refillPerSecond: 1, now: c.now });
    b.tryTake(5); c.t -= 5_000; const a1 = b.available(); c.t += 5_000; const a2 = b.available(); return near(a1, 5) && near(a2, 5) || `a1=${a1} a2=${a2}`; } },
  { name: 'invalid configuration throws RangeError', run: m => { let n = 0;
    for (const cfg of [{ capacity: 0, refillPerSecond: 1 }, { capacity: Infinity, refillPerSecond: 1 }, { capacity: 1, refillPerSecond: -1 }, { capacity: 1, refillPerSecond: NaN }])
      try { m.createTokenBucket(cfg); } catch (e) { if (e instanceof RangeError) n++; }
    return n === 4 || `${n}/4 configurations rejected`; } },
  { name: 'invalid n throws RangeError', run: m => { const b = m.createTokenBucket({ capacity: 3, refillPerSecond: 1, now: clock().now }); let n = 0;
    for (const bad of [0, -1, NaN, Infinity]) { try { b.tryTake(bad); } catch (e) { if (e instanceof RangeError) n++; } try { b.msUntil(bad); } catch (e) { if (e instanceof RangeError) n++; } }
    return n === 8 || `${n}/8 invalid calls rejected`; } },
];
