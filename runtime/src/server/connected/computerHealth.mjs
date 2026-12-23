import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { HEALTH_SCHEMA, HEALTH_ACTIONS, sanitizeHealth } from '../../../../site/jacocode.com/computer-health.mjs';
import { createProcessTools } from './processTools.mjs';

// Computer Health: a read-only summary of this computer (internet, memory, disk, CPU, which AI clients are
// connected) with recommendations. Local run() also controls the opt-in guardian policy.
// Only the existing same-origin local UI can change that policy.
// A chat (through JACO Link) can only queue a suggestion with suggest(); it never runs one.
const MB = 1024 * 1024, GB = 1024 * MB;
const MAX_PENDING = 8;
const CLIENTS = [
  { id: 'claude-desktop', name: 'Claude Desktop' },
  { id: 'claude-code', name: 'Claude Code' },
  { id: 'gemini', name: 'Gemini CLI' },
];

function readJson(file, { fsImpl = fs } = {}) {
  try {
    const stat = fsImpl.statSync(file);
    if (!stat.isFile() || stat.size > 4 * MB) return null;
    return JSON.parse(fsImpl.readFileSync(file, 'utf8'));
  } catch { return null; }
}

// A client counts as set up when its own settings hold the "jaco-editor" entry that `jaco-lite connect` writes.
// This says "configured", not "running": only the client itself can confirm it is open and using the tools.
export function localClients({ home = os.homedir(), env = process.env, platform = process.platform, fsImpl = fs } = {}) {
  const desktopDir = platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Claude')
    : platform === 'win32' ? path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude') : path.join(home, '.config', 'Claude');
  const files = {
    'claude-desktop': path.join(desktopDir, 'claude_desktop_config.json'),
    'claude-code': path.join(home, '.claude.json'),
    gemini: path.join(home, '.gemini', 'settings.json'),
  };
  return CLIENTS.map(client => {
    const doc = readJson(files[client.id], { fsImpl });
    const stat = (() => { try { return fsImpl.statSync(files[client.id]); } catch { return null; } })();
    return { id: client.id, name: client.name, kind: 'local', connected: Boolean(doc?.mcpServers?.['jaco-editor']), lastSeen: stat ? stat.mtime.toISOString() : null };
  }).filter(c => c.connected || fsImpl.existsSync(files[c.id]));
}

async function internet({ fetchImpl, url, now }) {
  const started = now();
  try {
    const response = await fetchImpl(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(5000) });
    return { ok: response.status < 500, latencyMs: Math.max(0, now() - started) };
  } catch { return { ok: false, latencyMs: null }; }
}

function diskOf(dir, fsImpl) {
  try {
    const s = fsImpl.statfsSync(dir);
    const total = s.blocks * s.bsize, free = s.bavail * s.bsize;
    return { totalGb: total / GB, freeGb: free / GB, usedPct: total ? (1 - free / total) * 100 : null };
  } catch { return { totalGb: null, freeGb: null, usedPct: null }; }
}

export function recommend(h) {
  const out = [];
  const add = (id, level, title, detail, action = null) => out.push({ id, level, title, detail, action: action ? { id: action, label: HEALTH_ACTIONS[action] } : null });
  if (!h.internet.ok) add('internet-down', 'critical', 'No internet connection', 'JACO could not reach jacocode.com. Chats that use JACO Link cannot reach this computer until the connection is back.', 'recheck');
  else if (h.internet.latencyMs > 1500) add('internet-slow', 'warn', 'Slow internet', `jacocode.com answered in ${Math.round(h.internet.latencyMs)} ms. Chat actions on this computer will feel slow. A wired connection or a closer Wi-Fi spot usually helps.`, 'recheck');
  const top = (h.topProcesses || []).find(p => !p.protected);
  const topNote = top ? ` Largest stoppable process: ${top.name} (pid ${top.pid}, ${Math.round(top.ramMb)} MB). A chat can stop it inside a mandate with the "processes" scope.` : '';
  if (h.memory.usedPct >= 90) add('memory-critical', 'critical', 'Memory is almost full', `${Math.round(h.memory.usedPct)}% of memory is in use. Close large programs and browser tabs you do not need.${topNote}`);
  else if (h.memory.usedPct >= 80) add('memory-high', 'warn', 'Memory use is high', `${Math.round(h.memory.usedPct)}% of memory is in use. Closing unused browser tabs and programs keeps JACO responsive.${topNote}`);
  if (h.disk.usedPct >= 95) add('disk-critical', 'critical', 'Disk is almost full', `${h.disk.freeGb.toFixed(1)} GB free. Free some space; builds, updates and model downloads can fail without it.`);
  else if (h.disk.usedPct >= 85) add('disk-high', 'warn', 'Disk space is getting low', `${h.disk.freeGb.toFixed(1)} GB free. Plan to clear downloads or old projects.`);
  if (h.cpu.loadPct !== null && h.cpu.loadPct >= 90) add('cpu-high', 'warn', 'The processor is busy', `Load is about ${Math.round(h.cpu.loadPct)}% of ${h.cpu.cores} cores. Heavy background programs slow JACO down.`);
  if (h.computer.uptimeHours >= 24 * 14) add('long-uptime', 'info', 'Not restarted for a while', `This computer has been on for ${Math.floor(h.computer.uptimeHours / 24)} days. A restart clears memory leaks and applies pending system updates.`);
  const major = Number(String(h.computer.node).replace(/^v/, '').split('.')[0]);
  if (Number.isFinite(major) && major > 0 && major < 22) add('node-old', 'warn', 'Node.js is older than JACO needs', `Node.js ${h.computer.node} is running JACO. Run jaco-lite update, which brings a supported Node.js.`);
  if (!['CONNECTED'].includes(h.link.state) && h.link.state && !['NOT_PAIRED', 'STOPPED'].includes(h.link.state)) add('link-down', 'warn', 'Not connected to jacocode.com', `JACO Link state: ${h.link.state}. Chats in the cloud cannot reach this computer right now.`, 'reconnect-link');
  if (!h.clients.some(c => c.connected)) add('no-clients', 'info', 'No AI client is set up on this computer', 'Run jaco-lite connect to add JACO to Claude Desktop, Claude Code and Gemini CLI. Web chats connect through JACO Link instead.');
  if (!out.some(r => r.level !== 'info')) out.unshift({ id: 'all-good', level: 'info', title: 'Everything looks healthy', detail: 'No problems found with internet, memory, disk or processor.', action: null });
  return out;
}

/**
 * @param {{ linkState?: ()=>string, reconnectLink?: ()=>void|Promise<void>, stateFile?: string, dir?: string,
 *   fetchImpl?: typeof fetch, pingUrl?: string, now?: ()=>number, osImpl?: typeof os, fsImpl?: typeof fs,
 *   home?: string, env?: NodeJS.ProcessEnv, platform?: string }} options
 */
export function createComputerHealth({ linkState = () => '', reconnectLink = async () => { throw Error('LINK_HOST_UNAVAILABLE'); }, stateFile, dir = process.cwd(),
  fetchImpl = fetch, pingUrl = 'https://jacocode.com/', now = Date.now, osImpl = os, fsImpl = fs, home = osImpl.homedir(), env = process.env, platform = process.platform,
  processTools = createProcessTools({ platform }) } = {}) {
  let pending = [];
  try { const saved = stateFile && readJson(stateFile, { fsImpl }); if (Array.isArray(saved?.pending)) pending = saved.pending.slice(-MAX_PENDING); } catch { /* start empty */ }
  const save = () => {
    if (!stateFile) return;
    try { fsImpl.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 }); fsImpl.writeFileSync(stateFile, JSON.stringify({ pending }), { mode: 0o600 }); } catch { /* the queue still works in memory */ }
  };

  function maintenanceStatus() {
    if (env.JACO_INSTALLED !== '1' || !env.JACO_DATA_DIR) return null;
    const root = path.join(env.JACO_DATA_DIR, 'health-maintenance');
    const policy = readJson(path.join(root,'policy.json'), { fsImpl });
    const report = readJson(path.join(root,'status.json'), { fsImpl });
    const enabled = env.JACO_AUTONOMOUS_HEALTH !== '0' && (policy?.schema === 'jaco.health-maintenance/v1' && typeof policy.enabled === 'boolean' ? policy.enabled : env.JACO_AUTONOMOUS_HEALTH === '1');
    const valid = report?.schema === 'jaco.health-maintenance/v1';
    return { enabled, checkedAt: valid ? report.checkedAt : null, lastAction: valid ? report.lastAction : '',
      archiveId: valid ? report.latestArchive?.id : null, savedBytes: valid ? report.latestArchive?.savedBytes : null,
      candidateCount: valid && Array.isArray(report.candidates) ? report.candidates.length : 0,
      cpuLoadPct: valid ? report.cpuLoadPct : null };
  }
  // Existing local route only; suggestions and the Link allowlist cannot execute this.
  function setMaintenancePolicy(enabled) {
    if (env.JACO_INSTALLED !== '1' || !env.JACO_DATA_DIR || env.JACO_AUTONOMOUS_HEALTH === '0') throw Object.assign(Error('MAINTENANCE_DISABLED_BY_OPERATOR'), {status:403});
    const root = path.resolve(env.JACO_DATA_DIR), target = path.join(root,'health-maintenance');
    const safeDir = dir => { const s=fsImpl.lstatSync(dir); if (!s.isDirectory() || s.isSymbolicLink() || path.relative(dir,fsImpl.realpathSync(dir)) !== '') throw Error('UNSAFE_MAINTENANCE_DIRECTORY'); };
    safeDir(root);
    try { fsImpl.mkdirSync(target,{mode:0o700}); } catch(e) { if(e.code !== 'EEXIST') throw e; }
    safeDir(target);
    const file=path.join(target,'policy.json'), tmp=file+'.'+crypto.randomUUID()+'.tmp';
    try { fsImpl.writeFileSync(tmp,JSON.stringify({schema:'jaco.health-maintenance/v1',enabled})+'\n',{flag:'wx',mode:0o600}); fsImpl.renameSync(tmp,file); }
    finally { try {fsImpl.unlinkSync(tmp);} catch {} }
  }

  async function snapshot() {
    const total = osImpl.totalmem(), free = osImpl.freemem(), cores = osImpl.cpus().length || 1;
    // loadavg() is always 0 on Windows, so load is unknown there rather than reported as idle.
    const load = platform === 'win32' ? null : Math.min(100, (osImpl.loadavg()[0] / cores) * 100);
    const raw = {
      schema: HEALTH_SCHEMA, collectedAt: new Date(now()).toISOString(),
      computer: { name: osImpl.hostname(), platform, arch: osImpl.arch(), node: process.version, uptimeHours: osImpl.uptime() / 3600 },
      memory: { totalMb: total / MB, freeMb: free / MB, usedPct: total ? (1 - free / total) * 100 : null },
      cpu: { cores, loadPct: load },
      disk: diskOf(dir, fsImpl),
      internet: await internet({ fetchImpl, url: pingUrl, now }),
      link: { state: String(linkState() || '') },
      clients: localClients({ home, env, platform, fsImpl }),
      // Largest processes by RAM, so critical memory names its cause. A failed list never blocks health.
      topProcesses: await processTools.list({ limit: 15 }).then(r => r.processes).catch(() => []),
      pending,
    };
    const maintenance = maintenanceStatus();
    if (maintenance) {
      raw.maintenance = maintenance;
      const age = now() - Date.parse(maintenance.checkedAt);
      if (raw.cpu.loadPct === null && maintenance.enabled && age >= 0 && age < 30 * 60_000 && Number.isFinite(maintenance.cpuLoadPct)) raw.cpu.loadPct = maintenance.cpuLoadPct;
    }
    raw.recommendations = recommend(raw);
    const clean = sanitizeHealth(raw);
    if (!clean) throw Error('HEALTH_UNAVAILABLE');
    return clean;
  }

  /** A chat asks for an action. This only records the request; nothing runs until the user clicks Run on this computer. */
  function suggest({ action, reason, from }) {
    if (!Object.hasOwn(HEALTH_ACTIONS, action)) throw Object.assign(Error('UNKNOWN_HEALTH_ACTION'), { status: 400 });
    const existing = pending.find(p => p.action === action);
    if (existing) return { id: existing.id, duplicate: true };
    if (pending.length >= MAX_PENDING) throw Object.assign(Error('TOO_MANY_SUGGESTIONS'), { status: 429 });
    const item = { id: crypto.randomUUID().slice(0, 12), action, reason: String(reason || '').slice(0, 300), from: String(from || 'chat').slice(0, 60), at: new Date(now()).toISOString() };
    pending.push(item); save();
    return { id: item.id, duplicate: false };
  }
  function dismiss(id) { const before = pending.length; pending = pending.filter(p => p.id !== id); if (pending.length !== before) save(); return pending.length !== before; }

  /** Runs one named action. Only called from the local UI after a click. */
  async function run(action) {
    if (action === 'enable-health-maintenance' || action === 'disable-health-maintenance') {
      const enabled = action === 'enable-health-maintenance';
      setMaintenancePolicy(enabled);
      return {action, detail: enabled ? 'Local autonomous maintenance enabled.' : 'Local autonomous maintenance paused.', health: await snapshot()};
    }
    if (!Object.hasOwn(HEALTH_ACTIONS, action)) throw Object.assign(Error('UNKNOWN_HEALTH_ACTION'), { status: 400 });
    let detail = 'Checked again.';
    if (action === 'reconnect-link') {
      try { await reconnectLink(); detail = 'Reconnecting to jacocode.com. The status updates in a few seconds.'; }
      catch (error) { throw Object.assign(Error(String(error?.message || 'RECONNECT_FAILED').slice(0, 80)), { status: 503 }); }
    }
    const done = pending.filter(p => p.action === action).map(p => p.id);
    pending = pending.filter(p => p.action !== action); if (done.length) save();
    return { action, detail, health: await snapshot() };
  }

  return { snapshot, suggest, dismiss, run, get pending() { return pending; } };
}

