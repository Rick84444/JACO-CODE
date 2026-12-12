// At-most-once admission of goals and changes sent by assistants, stored in the account's Link room. Only a hash of the
// content is stored. The reservation exists before the computer is contacted, so a lost answer never becomes a second one.
export const GOALS = { prefix: 'goal:v1:', keepMs: 7 * 86400_000, perHour: 20, kept: 500 };
export const CHANGES = { prefix: 'change:v1:', keepMs: 86400_000, perHour: 60, kept: 1440 };
export const REQUEST_ID = /^[A-Za-z0-9_-]{8,100}$/;

export function createGoalAdmission(storage, { now = () => Date.now(), limits = GOALS } = {}) {
  const { prefix: PREFIX, keepMs: KEEP_MS, perHour: MAX_PER_HOUR, kept: MAX_KEPT } = limits;
  return {
    async reserve({ requestId, goalHash }) {
      if (!REQUEST_ID.test(String(requestId || '')) || typeof goalHash !== 'string') return { state: 'INVALID' };
      const t = now();
      return storage.transaction(async tx => {
        const prior = await tx.get(PREFIX + requestId);
        if (prior && prior.at > t - KEEP_MS) return prior.goalHash === goalHash ? { state: 'DUPLICATE', outcome: prior.outcome, goalId: prior.goalId } : { state: 'CONFLICT' };
        let recent = 0, kept = 0;
        for (const [key, value] of await tx.list({ prefix: PREFIX })) {
          if (value.at <= t - KEEP_MS) { await tx.delete(key); continue; }
          kept++; if (value.at > t - 3600_000) recent++;
        }
        if (recent >= MAX_PER_HOUR || kept >= MAX_KEPT) return { state: 'RATE_LIMITED' };
        await tx.put(PREFIX + requestId, { goalHash, at: t, outcome: 'UNKNOWN', goalId: null });
        return { state: 'RESERVED' };
      });
    },
    /** outcome NOT_SENT removes the reservation: only for failures that prove the computer received nothing. */
    async settle({ requestId, outcome, goalId = null }) {
      const key = PREFIX + requestId;
      return storage.transaction(async tx => {
        const prior = REQUEST_ID.test(String(requestId || '')) && await tx.get(key);
        if (!prior) return false;
        if (outcome === 'NOT_SENT') await tx.delete(key);
        else if (['ACCEPTED', 'REJECTED'].includes(outcome)) await tx.put(key, { ...prior, outcome, goalId: goalId ? String(goalId).slice(0, 160) : null });
        return true;
      });
    },
  };
}
