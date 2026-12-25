// At-most-once admission of goals and changes sent by assistants, stored in the account's Link room. Only a hash of the
// content is stored. The reservation exists before the computer is contacted, so a lost answer never becomes a second
// one. Records live as long as the longest grant: an old id asked about again is answered, not run.
const DAY = 86400_000, HOUR = 3600_000, KEEP_MS = 90 * DAY;
export const GOALS = { prefix: 'goal:v1:', perHour: 20, kept: 10_000 };
export const CHANGES = { prefix: 'change:v1:', perHour: 60, kept: 20_000 };
export const REQUEST_ID = /^[A-Za-z0-9_-]{8,100}$/;
const GOAL_ID = /^[A-Za-z0-9_.:-]{1,160}$/;
const INTAKE_LIMIT = 40;

export function createGoalAdmission(storage, { now = () => Date.now(), limits = GOALS } = {}) {
  const { prefix, perHour, kept } = limits, USAGE = 'usage:' + prefix;
  return {
    async reserve({ requestId, goalHash, target = null, exempt = false }) {
      if (!REQUEST_ID.test(String(requestId || '')) || typeof goalHash !== 'string' || (target !== null && !REQUEST_ID.test(target))) return { state: 'INVALID' };
      const t = now(), hour = Math.floor(t / HOUR);
      return storage.transaction(async tx => {
        const prior = await tx.get(prefix + requestId);
        if (prior && prior.at > t - KEEP_MS) {
          if (target && prior.target && target !== prior.target) return { state: 'CONFLICT' };
          if (target && !prior.target) return { state: 'DUPLICATE', outcome: 'UNKNOWN', goalId: null };
          return { state: prior.goalHash === goalHash ? 'DUPLICATE' : 'CONFLICT', outcome: prior.outcome, goalId: prior.goalId };
        }
        const usage = await tx.get(USAGE) || { hour, used: 0, kept: 0, sweptAt: t };
        if (usage.hour !== hour) { usage.hour = hour; usage.used = 0; }
        if (t - usage.sweptAt > DAY || usage.kept >= kept) {
          usage.kept = 0; usage.sweptAt = t;
          for (const [key, value] of await tx.list({ prefix })) if (value.at <= t - KEEP_MS) await tx.delete(key); else usage.kept++;
        }
        // Owner/admin accounts are exempt from the hourly admission limit (free owner quota):
        // their own assistants working on their own computer are never throttled here. The
        // at-most-once record and the 90-day sweep still apply; other accounts keep the limit.
        if (!exempt && (usage.used >= perHour || usage.kept >= kept)) { await tx.put(USAGE, usage); return { state: 'RATE_LIMITED' }; }
        usage.used++; usage.kept++;
        await tx.put(USAGE, usage);
        await tx.put(prefix + requestId, { goalHash, at: t, outcome: 'UNKNOWN', goalId: null, ...(target ? { target } : {}) });
        return { state: 'RESERVED' };
      });
    },
    /** outcome NOT_SENT removes the reservation: only for failures that prove the computer received nothing. */
    async settle({ requestId, outcome, goalId = null }) {
      const key = prefix + requestId;
      return storage.transaction(async tx => {
        const prior = REQUEST_ID.test(String(requestId || '')) && await tx.get(key);
        if (!prior) return false;
        if (outcome === 'NOT_SENT') {
          await tx.delete(key);
          const usage = await tx.get(USAGE);
          if (usage) await tx.put(USAGE, { ...usage, used: Math.max(0, usage.used - 1), kept: Math.max(0, usage.kept - 1) });
        } else if (['ACCEPTED', 'REJECTED', 'TOOL_ERROR'].includes(outcome)) {
          if (outcome === 'ACCEPTED' && prior.target) {
            if (prior.outcome !== 'UNKNOWN' || !GOAL_ID.test(goalId ?? '')) return false;
            if (prefix === GOALS.prefix) {
              const intakeKey = 'accepted-intake:v1:' + prior.target;
              const recent = await tx.get(intakeKey) || [];
              const at = now();
              // Store only actual goal IDs and times. A file receipt is not a goal.
              await tx.put(intakeKey, [{ id: goalId, at }, ...recent.filter(row => row.id !== goalId && row.at > at - KEEP_MS)].slice(0, INTAKE_LIMIT));
            }
          }
          await tx.put(key, { ...prior, outcome, goalId: goalId ? String(goalId).slice(0, 160) : null });
        }
        return true;
      });
    },
    async intake({ target }) {
      if (!REQUEST_ID.test(String(target || ''))) return [];
      const rows = await storage.get('accepted-intake:v1:' + target) || [];
      return rows.filter(row => row.at > now() - KEEP_MS);
    },
  };
}
