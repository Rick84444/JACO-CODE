const ID = /^[A-Za-z0-9_.:-]{1,120}$/;
const terminal = new Set(['CANCELLED', 'DONE', 'FAILED']);
const status = new Set(['ACTIVE', 'BLOCKED', 'AWAITING_VERIFICATION', ...terminal]);

export function taskManagerSnapshot(data) {
  if (!Array.isArray(data?.missions)) return { supported: false, buckets: {}, total: 0 };
  const names = new Map();
  for (const graph of (Array.isArray(data.plans) ? data.plans : []).slice(0, 10)) {
    for (const node of (Array.isArray(graph?.nodes) ? graph.nodes : []).slice(0, 60)) {
      if (typeof node?.missionId === 'string' && ID.test(node.missionId) && typeof node.title === 'string' && !names.has(node.missionId))
        names.set(node.missionId, node.title.slice(0, 160));
    }
  }
  const buckets = { working: [], queued: [], waiting: [], history: [] };
  const seen = new Set();
  for (const row of data.missions.slice(0, 25)) {
    if (!row || typeof row.id !== 'string' || !ID.test(row.id) || !status.has(row.status) || seen.has(row.id)) continue;
    seen.add(row.id);
    const paused = row.paused === true;
    const pending = row.cancelRequested === true;
    const ended = terminal.has(row.status);
    const running = ['PLANNING', 'EXECUTING'].includes(row.phase);
    const bucket = ended ? 'history' : pending || paused || row.status !== 'ACTIVE' ? 'waiting' : running ? 'working' : 'queued';
    buckets[bucket].push({
      id: row.id, name: names.get(row.id) || row.id, status: row.status,
      phase: typeof row.phase === 'string' && /^[A-Z_]{1,40}$/.test(row.phase) ? row.phase : null,
      paused, cancelRequested: pending,
      verifiedActions: Number.isSafeInteger(row.verifiedActions) && row.verifiedActions > 0 ? row.verifiedActions : 0,
      controls: Object.fromEntries(['pause','resume','steer','cancel'].map(key => [key, !ended && !pending && row.controls?.[key] === true])),
    });
  }
  return { supported: true, buckets, total: seen.size, graphUnavailable: data.graphUnavailable === true };
}
