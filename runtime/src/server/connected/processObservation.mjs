// A process-list observation can establish the original target's absence, not
// that a failed signal caused it. No execution or OS access is allowed here.
const nameOf = value => String(value || '').trim().toLowerCase().replace(/\.exe$/, '');
export function processObservation(before, observed, signalAccepted) {
  if (!Number.isSafeInteger(before?.pid) || before.pid <= 0 || !nameOf(before.name) ||
      observed?.complete !== true || !Array.isArray(observed.processes)) return 'unknown';
  const matches = observed.processes.filter(p => p?.pid === before.pid);
  if (matches.length > 1 || (matches.length === 1 && !nameOf(matches[0].name))) return 'unknown';
  const current = matches[0];
  if (!current || nameOf(current.name) !== nameOf(before.name) ||
      (before.birthId && current.birthId && before.birthId !== current.birthId))
    return signalAccepted === true ? 'terminated' : 'unknown';
  if (before.birthId && current.birthId !== before.birthId) return 'unknown';
  return 'still-running';
}
