# Tool: createTokenBucket

Write an ES module that exports `function createTokenBucket({ capacity, refillPerSecond, now = () => Date.now() })`.
It returns an object with:

- `tryTake(n = 1)`: if at least `n` tokens are available, remove them and return `true`; otherwise return `false`
  and remove nothing.
- `available()`: the current number of tokens (may be fractional), never above `capacity`.
- `msUntil(n = 1)`: milliseconds until `n` tokens will be available (0 if available now). Return `Infinity` when
  `n > capacity`.

Rules:
- The bucket starts full. Tokens refill continuously at `refillPerSecond` per second, computed from `now()` on
  each call (no timers). A clock that goes backwards must not add or remove tokens.
- Throw a `RangeError` when `capacity` is not a positive finite number, when `refillPerSecond` is negative or not
  finite, or when `n` in `tryTake`/`msUntil` is not a positive finite number.
