// Process list with RAM per process, and stopping one process. The mandate check lives in
// linkWorkspace (scope "processes"); this module owns listing, the protected set and the kill
// receipt. Protected processes fail closed: system-critical names, JACO's own names, and this
// process plus its parent can never be stopped through here, mandate or not.
import { execFile } from 'node:child_process';

const MB = 1024 * 1024;
// Above what a normal computer runs. A list that is cut short makes a small process look closed when it is not.
export const MAX_PROCESSES = 1000;

// Windows system-critical + security + shell, POSIX init/supervisors, and JACO itself.
// Compared lower-case without a trailing .exe.
const PROTECTED_NAMES = new Set([
  'system', 'registry', 'idle', 'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass',
  'svchost', 'dwm', 'explorer', 'fontdrvhost', 'sihost', 'ctfmon', 'conhost', 'dllhost',
  'msmpeng', 'nissrv', 'securityhealthservice', 'searchindexer', 'spoolsv', 'wmiprvse',
  'memory compression', 'secure system', 'system interrupts',
  'init', 'systemd', 'launchd', 'kernel_task', 'windowserver', 'loginwindow',
]);
const JACO_NAME = /jaco|aura/i;
const baseName = name => String(name || '').trim().toLowerCase().replace(/\.exe$/, '');

/** Why a process may not be stopped, or null when it may. Fail closed on anything unreadable. */
export function protectedReason(proc, { selfPid = process.pid, parentPid = process.ppid } = {}) {
  const pid = Number(proc?.pid), name = baseName(proc?.name);
  if (!Number.isInteger(pid) || pid <= 4) return 'PROCESS_PROTECTED'; // 0/4 are Idle/System on Windows, 1 is init
  if (pid === selfPid || pid === parentPid) return 'PROCESS_PROTECTED_JACO';
  if (!name) return 'PROCESS_PROTECTED';
  if (PROTECTED_NAMES.has(name)) return 'PROCESS_PROTECTED';
  if (JACO_NAME.test(name)) return 'PROCESS_PROTECTED_JACO';
  return null;
}

const clean = (proc, opts) => {
  const pid = Number(proc?.pid), ramMb = Math.round((Number(proc?.ramBytes) || 0) / MB * 10) / 10;
  const name = String(proc?.name || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80);
  if (!Number.isInteger(pid) || pid <= 0 || !name) return null;
  const reason = protectedReason({ pid, name }, opts);
  return { pid, name, ramMb, protected: reason !== null, ...(reason ? { protectedReason: reason } : {}) };
};

/** Parse `ps -axo pid=,rss=,comm=` output (rss in KiB). comm is a name only, never arguments. */
export function parsePs(text) {
  return String(text || '').split('\n').map(line => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (!m) return null;
    const name = m[3].split('/').pop();
    return { pid: Number(m[1]), ramBytes: Number(m[2]) * 1024, name };
  }).filter(Boolean);
}

/** Parse PowerShell Get-Process JSON: [{Id,ProcessName,WorkingSet64}] (a single object when one row). */
export function parseWindowsProcesses(text) {
  let parsed;
  try { parsed = JSON.parse(String(text || '')); } catch { return []; }
  return (Array.isArray(parsed) ? parsed : [parsed])
    .map(p => ({ pid: Number(p?.Id), ramBytes: Number(p?.WorkingSet64) || 0, name: String(p?.ProcessName || '') }))
    .filter(p => Number.isInteger(p.pid) && p.name);
}

function defaultListRaw(platform) {
  return new Promise((resolve, reject) => {
    const done = (error, stdout) => error ? reject(Object.assign(Error('PROCESS_LIST_FAILED'), { detail: String(error.message || error).slice(0, 200) })) : resolve(stdout);
    if (platform === 'win32') {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-Process | Select-Object Id,ProcessName,WorkingSet64 | ConvertTo-Json -Compress'],
        { timeout: 20_000, maxBuffer: 4 * MB, windowsHide: true }, done);
    } else {
      execFile('ps', ['-axo', 'pid=,rss=,comm='], { timeout: 20_000, maxBuffer: 4 * MB }, done);
    }
  });
}

/**
 * @param {{platform?:string, listRaw?:()=>Promise<string>, killImpl?:(pid:number,signal:string)=>void,
 *   selfPid?:number, parentPid?:number, sleep?:(ms:number)=>Promise<void>, cacheMs?:number}} [options]
 */
export function createProcessTools({ platform = process.platform, listRaw, killImpl = (pid, signal) => process.kill(pid, signal),
  selfPid = process.pid, parentPid = process.ppid, sleep = ms => new Promise(r => setTimeout(r, ms)), cacheMs = 5_000 } = {}) {
  const raw = listRaw || (() => defaultListRaw(platform));
  let cache = null;
  async function list({ limit = 60, fresh = false } = {}) {
    if (!fresh && cache && Date.now() - cache.at < cacheMs) return slice(cache.rows, limit);
    const text = await raw();
    const rows = (platform === 'win32' ? parseWindowsProcesses(text) : parsePs(text))
      .map(p => clean(p, { selfPid, parentPid })).filter(Boolean)
      .sort((a, b) => b.ramMb - a.ramMb);
    cache = { at: Date.now(), rows };
    return slice(rows, limit);
  }
  const slice = (rows, limit) => {
    const n = Math.min(MAX_PROCESSES, Math.max(1, Number(limit) || 60));
    return { processes: rows.slice(0, n), total: rows.length,
      totalRamMb: Math.round(rows.reduce((s, p) => s + p.ramMb, 0) * 10) / 10,
      truncated: rows.length > n, collectedAt: new Date(cache?.at || Date.now()).toISOString() };
  };

  /**
   * Stop one process by pid. expectedName (from the list the caller saw) guards against pid reuse:
   * if the pid now belongs to another name, nothing is stopped. Returns a receipt either way;
   * throws only for protected / mismatched / unknown pids, with the exact code.
   */
  async function kill({ pid, expectedName = '' } = {}) {
    const target = Number(pid);
    if (!Number.isInteger(target) || target <= 0) throw Object.assign(Error('PROCESS_PID_INVALID'), { status: 400 });
    const before = (await list({ limit: MAX_PROCESSES, fresh: true })).processes.find(p => p.pid === target);
    if (!before) throw Object.assign(Error('PROCESS_NOT_FOUND'), { status: 404, pid: target });
    if (expectedName && baseName(expectedName) !== baseName(before.name)) {
      throw Object.assign(Error('PROCESS_CHANGED'), { status: 409, pid: target, name: before.name, ramMbBefore: before.ramMb });
    }
    const reason = protectedReason(before, { selfPid, parentPid });
    if (reason) throw Object.assign(Error(reason), { status: 403, pid: target, name: before.name, ramMbBefore: before.ramMb });
    const receipt = { pid: target, name: before.name, ramMbBefore: before.ramMb, at: new Date().toISOString() };
    let error = null;
    try { killImpl(target, 'SIGTERM'); } catch (e) { error = e; }
    // Verify, do not assume: re-list until the pid is gone (or clearly still there).
    let gone = false;
    for (let i = 0; i < 10 && !gone; i++) {
      await sleep(200);
      cache = null;
      const now = (await list({ limit: MAX_PROCESSES, fresh: true })).processes.find(p => p.pid === target);
      gone = !now || baseName(now.name) !== baseName(before.name);
      if (!gone && i === 4 && !error) { try { killImpl(target, 'SIGKILL'); } catch (e) { error = e; } }
    }
    if (gone) return { ...receipt, result: 'terminated', verified: true, error: null };
    return { ...receipt, result: 'still-running', verified: false,
      error: error ? `${error.code || 'KILL_FAILED'}: ${String(error.message || error).slice(0, 200)}` : 'PROCESS_STILL_RUNNING after SIGTERM and SIGKILL' };
  }
  return { list, kill };
}
