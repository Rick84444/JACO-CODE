// Operator-first control when Aura uses the operator's own computer (host-operator mode).
//
// Aura and the operator share one mouse and keyboard. Whenever the operator touches either,
// Aura yields at once: no new input is dispatched and no new step is planned until the operator
// has been idle for `resumeAfterMs`. Windows reports the time since the last input of any
// source, Aura's own SendInput included, so input counts as the operator's only when it came
// after Aura's last dispatch finished.
export const PRESENCE_SCHEMA = 'jaco.operator-presence/v1';
const OWN_INPUT_MARGIN_MS = 400;

export function operatorPresence({ idleMs, now = Date.now(), auraLastInputAt = 0, resumeAfterMs = 10_000 }) {
  if (!Number.isFinite(idleMs) || idleMs < 0) return { active: true, reason: 'OPERATOR_PRESENCE_UNKNOWN', resumeInMs: null };
  const lastInputAt = now - idleMs;
  const operatorInput = lastInputAt > auraLastInputAt + OWN_INPUT_MARGIN_MS;
  if (operatorInput && idleMs < resumeAfterMs) {
    return { active: true, reason: 'OPERATOR_ACTIVE', resumeInMs: resumeAfterMs - idleMs };
  }
  return { active: false, reason: null, resumeInMs: 0 };
}

// readIdle(): Promise<{ok, idleMs}> from the bridge's read-only input_activity op.
export function createOperatorPresence({ readIdle, resumeAfterMs = 10_000, now = () => Date.now() }) {
  let auraLastInputAt = 0, auraDispatching = false, last = { active: false, reason: null, resumeInMs: 0 };
  return {
    async check() {
      // While Aura's own input is in flight its events are not the operator's.
      if (auraDispatching) return last;
      let result;
      try { result = await readIdle(); } catch { result = null; }
      last = result?.ok === true
        ? operatorPresence({ idleMs: Number(result.idleMs), now: now(), auraLastInputAt, resumeAfterMs })
        : { active: true, reason: 'OPERATOR_PRESENCE_UNKNOWN', resumeInMs: null };
      return last;
    },
    // Wrap one of Aura's own dispatches so its input is not mistaken for the operator's.
    async dispatch(fn) {
      auraDispatching = true;
      try { return await fn(); } finally { auraDispatching = false; auraLastInputAt = now(); }
    },
    get last() { return last; },
  };
}
