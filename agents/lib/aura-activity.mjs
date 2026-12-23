// Display-only signals. Never transmit pixels, task arguments, URLs or model text.
const phases = new Set(['PLANNING','EXECUTING','BROWSER','DESKTOP','CHECKING','VERIFIED','UNVERIFIED','READY']);
const validId = id => typeof id === 'string' && /^mission-[A-Za-z0-9-]{1,140}$/.test(id);
export function createActivityPublisher({ post, vision, now = Date.now, every = setInterval, cancel = clearInterval }) {
  const source = crypto.randomUUID();
  let current = null, timer, sequence = 0;
  function emit() {
    if (!current) return;
    try {
      const feed = vision();
      const at = feed?.running ? Date.parse(feed.latest?.at) : NaN;
      const frameAt = Number.isFinite(at) ? at : null;
      Promise.resolve(post({ ...current, source, sequence: ++sequence, sentAt: now(), frameAt })).catch(() => {});
    } catch { /* telemetry must never block the executor */ }
  }
  return (phase, missionId) => {
    if (phase === 'READY') {
      if (current) { current.phase = phase; emit(); }
      current = null;
      cancel(timer);
      timer = undefined;
    } else if (validId(missionId) && phases.has(phase)) {
      current = { missionId, phase };
      emit();
      if (!timer) {
        timer = every(emit, 2000);
        timer.unref?.();
      }
    }
  };
}

export function createActivityInbox(now = Date.now) {
  const agents = new Map();
  function prune() {
    for (const [key, a] of agents) if (now() - a.sentAt > 15000) agents.delete(key);
  }
  return {
    accept(a) {
      prune();
      if (!validId(a?.missionId) || !phases.has(a.phase) || typeof a.source !== 'string'
        || !/^[a-f0-9-]{36}$/.test(a.source) || !Number.isSafeInteger(a.sentAt)
        || a.sentAt > now() || now() - a.sentAt > 6000 || !Number.isSafeInteger(a.sequence)
        || a.sequence <= (agents.get(a.source)?.sequence ?? 0)
        || (!agents.has(a.source) && agents.size >= 32)) return false;
      const { source, missionId, phase, sequence, sentAt, frameAt } = a;
      agents.set(source, { missionId, phase, sequence, sentAt, frameAt });
      return true;
    },
    snapshot() {
      prune();
      const live = [...agents.values()].filter(a => a.phase !== 'READY' && now() - a.sentAt < 6500);
      if (live.length !== 1) return { missionId: null, phase: live.length ? 'MULTIPLE' : 'READY' };
      const { missionId, phase, frameAt, sentAt } = live[0];
      return { missionId, phase, ttl: 6500 - (now() - sentAt),
        visionMs: Number.isSafeInteger(frameAt) && frameAt <= now() ? Math.max(0, 3000 - (now() - frameAt)) : 0 };
    },
  };
}
