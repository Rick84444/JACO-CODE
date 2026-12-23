// One hand on the computer at a time. Any connected assistant can hold the turn; which model it is does not matter.
// The holder is the authenticated connection, never a name an assistant gives itself.
// Waiting assistants are served in order. A turn ends when it is released, left idle,
// or has lasted SHARE_MS since someone else began to wait. A running action is never cut off.
// Shorter than an offer lasts, so whoever comes back when told still has it.
const RETRY_MS = 10_000;
export const HOLD_MS = 60_000, OFFER_MS = 30_000, WAITING_MS = 5 * 60_000, SHARE_MS = 2 * 60_000, MAX_WAITING = 20;

export function createScreenTurn({ now = Date.now, holdMs = HOLD_MS, offerMs = OFFER_MS, waitingMs = WAITING_MS, shareMs = SHARE_MS } = {}) {
  let owner = null, offered = null, queue = [], contestedAt = null;

  const offerNext = () => {
    const next = queue.shift();
    offered = next ? { holder: next.holder, label: next.label, until: now() + offerMs } : null;
  };
  const settle = () => {
    const at = now();
    queue = queue.filter(entry => at - entry.seenAt <= waitingMs);
    if (!queue.length || !owner) contestedAt = null;
    if (owner && !owner.acting && (owner.until <= at || (contestedAt !== null && at - contestedAt >= shareMs))) {
      contestedAt = null;
      owner = null; offerNext();
    }
    while (offered && offered.until <= at) offerNext();
  };
  const waiting = holder => queue.findIndex(entry => entry.holder === holder);
  const busy = (holder, label) => {
    const at = now(), known = waiting(holder);
    if (known >= 0) queue[known] = { ...queue[known], label, seenAt: at };
    else if (queue.length < MAX_WAITING) queue.push({ holder, label, seenAt: at });
    if (owner && queue.length) contestedAt ??= at;
    const current = owner || offered, place = waiting(holder);
    return { ok: false, heldBy: current.label, position: place < 0 ? null : place + 1, retryAfterMs: Math.min(RETRY_MS, Math.max(1000, current.until - at)) };
  };

  return {
    /** Take or keep the turn for one action. */
    claim(holder, label = 'An assistant') {
      settle();
      if (owner?.holder === holder) {
        if (owner.acting) return { ok: false, heldBy: owner.label, position: null, retryAfterMs: 1000 };
        owner = { ...owner, label, until: now() + holdMs, acting: true };
        return { ok: true };
      }
      if (owner || (offered && offered.holder !== holder)) return busy(holder, label);
      offered = null;
      queue = queue.filter(entry => entry.holder !== holder);
      owner = { holder, label, until: now() + holdMs, acting: true };
      contestedAt = queue.length ? now() : null;
      return { ok: true };
    },
    /** The action ended. The idle time starts now. */
    finish(holder) {
      if (owner?.holder === holder) owner = { ...owner, acting: false, until: now() + holdMs };
    },
    release(holder) {
      settle();
      queue = queue.filter(entry => entry.holder !== holder);
      if (offered?.holder === holder) offerNext();
      if (owner?.holder !== holder || owner.acting) return false;
      owner = null; offerNext();
      return true;
    },
    status(holder) {
      settle();
      const current = owner || offered, place = waiting(holder);
      return { state: !current ? 'FREE' : current.holder === holder ? 'YOURS' : 'TAKEN',
        heldBy: current?.label ?? null, waiting: queue.length, position: place < 0 ? null : place + 1 };
    },
  };
}
