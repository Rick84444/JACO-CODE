// Computer Health: the shape a computer reports about itself, shared by the local runtime (which builds it)
// and the Cloudflare worker (which validates and stores the latest one per computer).
// It is a small summary of numbers and short labels. It never holds file names, paths, process arguments,
// environment values or tokens, and the worker rebuilds it field by field, so nothing else can pass through.
// The one process detail is topProcesses: name, pid and RAM of the largest processes, so a full memory
// can be explained and acted on; protected marks the ones that can never be stopped through JACO.
export const HEALTH_SCHEMA = 'jaco.computer-health/v1';
export const MAX_HEALTH_BYTES = 12 * 1024;

// The only things a "Run" button can do. Each one is small, reversible and runs only after a user click on the computer.
export const HEALTH_ACTIONS = Object.freeze({
  recheck: 'Check again',
  'reconnect-link': 'Reconnect to jacocode.com',
});
const LEVELS = new Set(['info', 'warn', 'critical']);
const CLIENT_KINDS = new Set(['local', 'cloud']);
const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;

const text = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');
const num = (value, min, max) => (Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value * 10) / 10)) : null);
const pct = value => num(value, 0, 100);
const bool = value => value === true;

// Optional Windows commit/pagefile evidence is numeric only, from a bounded
// sample. Do not silently clamp bad values or invent zero for a missing counter.
export function sanitizeVirtualMemory(value, collectedAt) {
  const sample=Date.parse(value?.sampledAt), collected=Date.parse(collectedAt);
  const fields=['committedMb','limitMb','pageAllocatedMb','pageUsedMb'];
  if(!Number.isFinite(sample)||!Number.isFinite(collected)||sample>collected||collected-sample>120000||
     !fields.every(k=>Number.isFinite(value?.[k])&&value[k]>=0&&value[k]<=1e7)||
     value.limitMb<1||value.committedMb>value.limitMb||value.pageUsedMb>value.pageAllocatedMb)return null;
  return {sampledAt:new Date(sample).toISOString(),
    committedMb:num(value.committedMb,0,1e7),limitMb:num(value.limitMb,0,1e7),
    usedPct:pct(value.committedMb/value.limitMb*100),
    pageAllocatedMb:num(value.pageAllocatedMb,0,1e7),pageUsedMb:num(value.pageUsedMb,0,1e7)};
}

/** Rebuilds a health report from untrusted input. Returns null when it is not a report at all. */
export function sanitizeHealth(value) {
  if (!value || typeof value !== 'object' || value.schema !== HEALTH_SCHEMA) return null;
  const collected = Date.parse(value.collectedAt);
  const out = {
    schema: HEALTH_SCHEMA,
    collectedAt: Number.isFinite(collected) ? new Date(collected).toISOString() : null,
    computer: {
      name: text(value.computer?.name, 80), platform: text(value.computer?.platform, 20), arch: text(value.computer?.arch, 20),
      node: text(value.computer?.node, 20), uptimeHours: num(value.computer?.uptimeHours, 0, 100000),
    },
    memory: { totalMb: num(value.memory?.totalMb, 0, 1e7), freeMb: num(value.memory?.freeMb, 0, 1e7), usedPct: pct(value.memory?.usedPct) },
    cpu: { cores: num(value.cpu?.cores, 0, 1024), loadPct: pct(value.cpu?.loadPct) },
    disk: { totalGb: num(value.disk?.totalGb, 0, 1e6), freeGb: num(value.disk?.freeGb, 0, 1e6), usedPct: pct(value.disk?.usedPct) },
    internet: { ok: bool(value.internet?.ok), latencyMs: num(value.internet?.latencyMs, 0, 600000) },
    link: { state: text(value.link?.state, 40) },
    clients: (Array.isArray(value.clients) ? value.clients : []).slice(0, 16).map(c => ({
      id: text(c?.id, 48), name: text(c?.name, 60), kind: CLIENT_KINDS.has(c?.kind) ? c.kind : 'local',
      connected: bool(c?.connected), lastSeen: Number.isFinite(Date.parse(c?.lastSeen)) ? new Date(Date.parse(c.lastSeen)).toISOString() : null,
    })).filter(c => c.id && c.name),
    recommendations: (Array.isArray(value.recommendations) ? value.recommendations : []).slice(0, 12).map(r => ({
      id: ID.test(r?.id) ? r.id : '', level: LEVELS.has(r?.level) ? r.level : 'info', title: text(r?.title, 120), detail: text(r?.detail, 400),
      action: Object.hasOwn(HEALTH_ACTIONS, r?.action?.id) ? { id: r.action.id, label: HEALTH_ACTIONS[r.action.id] } : null,
    })).filter(r => r.id && r.title),
    topProcesses: (Array.isArray(value.topProcesses) ? value.topProcesses : []).slice(0, 60).map(p => ({
      pid: Number.isInteger(p?.pid) && p.pid > 0 ? p.pid : 0, name: text(p?.name, 80),
      ramMb: num(p?.ramMb, 0, 1e7), protected: bool(p?.protected),
    })).filter(p => p.pid && p.name).slice(0, 15),
    pending: (Array.isArray(value.pending) ? value.pending : []).slice(0, 8).map(p => ({
      id: text(p?.id, 40), action: Object.hasOwn(HEALTH_ACTIONS, p?.action) ? p.action : '', reason: text(p?.reason, 300),
      from: text(p?.from, 60), at: Number.isFinite(Date.parse(p?.at)) ? new Date(Date.parse(p.at)).toISOString() : null,
    })).filter(p => p.id && p.action),
  };
  const virtualMemory=sanitizeVirtualMemory(value.virtualMemory,out.collectedAt);
  if(virtualMemory&&out.computer.platform==='win32')out.virtualMemory=virtualMemory;
  if (value.maintenance && typeof value.maintenance === 'object') {
    const m = value.maintenance;
    out.maintenance = {
      enabled: bool(m.enabled),
      checkedAt: Number.isFinite(Date.parse(m.checkedAt)) ? new Date(m.checkedAt).toISOString() : null,
      lastAction: text(m.lastAction, 40),
      archiveId: /^[a-f0-9-]{36}$/.test(m.archiveId || '') ? m.archiveId : null,
      savedBytes: num(m.savedBytes, 0, 1e12),
      candidateCount: num(m.candidateCount, 0, 5),
      cpuLoadPct: pct(m.cpuLoadPct),
    };
  }
  if (JSON.stringify(out).length > MAX_HEALTH_BYTES) return null;
  return out;
}

