// When may an automatic update restart JACO? Only when nothing is being done: no request that changes
// something is running or recent, and no mission ticket is claimed or running. Unknown means busy.
const QUIET_MS = 10 * 60_000;
// GET requests never count: an open but unused page must not block updates forever.
const COUNTED = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function createIdleTracker({ now = Date.now, quietMs = QUIET_MS } = {}) {
  let inFlight = 0, last = now();
  return {
    middleware(req, res, next) {
      if (COUNTED.has(req.method) && String(req.originalUrl || req.url).startsWith('/api/')) {
        inFlight += 1; last = now();
        let ended = false;
        const end = () => { if (ended) return; ended = true; inFlight -= 1; last = now(); };
        res.once('finish', end); res.once('close', end);
      }
      next();
    },
    status(runningTickets = () => 0) {
      let tickets;
      try { tickets = runningTickets(); } catch { return { idle: false, reason: 'MISSIONS_UNKNOWN' }; }
      if (tickets > 0) return { idle: false, reason: 'MISSION_RUNNING' };
      if (inFlight > 0) return { idle: false, reason: 'REQUEST_RUNNING' };
      if (now() - last < quietMs) return { idle: false, reason: 'RECENT_ACTIVITY' };
      return { idle: true, reason: 'QUIET' };
    },
  };
}
