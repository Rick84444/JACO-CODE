// Process list with RAM per process, and stopping one process. The mandate check lives in
// linkWorkspace (scope "processes"); this module owns listing, the protected set and the kill
// receipt. Protected processes fail closed: system-critical names, JACO's own names, and this
// process plus its parent can never be stopped through here, mandate or not.
import { execFile } from 'node:child_process';
import { processObservation } from './processObservation.mjs';
import { stopOwnedWindowsProcess } from '../updates/ownedWindowsProcess.mjs';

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
const JACO_IMAGE = /(?:^|[\\/])(?:JACO CODE|JACO-CODE|JACO)(?:[\\/]|$)/i;
const windowsBirth = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/.test(value) ? value : null;
const birthId = value => typeof value === 'string' && /^\d{12,20}$/.test(value) ? value : null;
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
  if (!Number.isSafeInteger(pid) || pid < 0 || !name || (pid===0 && (opts.platform!=='win32'||baseName(name)!=='idle'))) return null;
  const reason = JACO_IMAGE.test(proc?.image||'') ? 'PROCESS_PROTECTED_JACO' : protectedReason({ pid, name }, opts);
  return { pid, name, ramMb, protected: reason !== null, stopIdentityAvailable: opts.platform==='win32' && reason===null && Boolean(birthId(proc.birthId)&&windowsBirth(proc.birthUtc)&&proc.image), ...(birthId(proc.birthId) ? { birthId: proc.birthId } : {}), ...(reason ? { protectedReason: reason } : {}) };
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
    .map(p => ({ pid: typeof p?.Id==='number'?p.Id:NaN, ramBytes: Number(p?.WorkingSet64) || 0, name: String(p?.ProcessName || ''), ...(birthId(p?.Birth) ? { birthId: p.Birth } : {}),
      ...(windowsBirth(p?.BirthUtc)?{birthUtc:p.BirthUtc}:{}),
      ...(typeof p?.Image==='string'&&p.Image&&!p.Image.includes('\0')?{image:p.Image}:{}) }))
    .filter(p => Number.isInteger(p.pid) && p.name);
}

function defaultListRaw(platform) {
  return new Promise((resolve, reject) => {
    const done = (error, stdout) => error ? reject(Object.assign(Error('PROCESS_LIST_FAILED'), { detail: String(error.message || error).slice(0, 200) })) : resolve(stdout);
    if (platform === 'win32') {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        "Get-Process | Select-Object Id,ProcessName,WorkingSet64,@{Name='Birth';Expression={try {$_.StartTime.ToUniversalTime().Ticks.ToString()} catch {$null}}},@{Name='BirthUtc';Expression={try {$_.StartTime.ToUniversalTime().ToString('o')} catch {$null}}},@{Name='Image';Expression={try {$_.Path} catch {$null}}} | ConvertTo-Json -Compress"],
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
export function createProcessTools({ platform = process.platform, listRaw, killImpl, ownedStopImpl=stopOwnedWindowsProcess,
  selfPid = process.pid, parentPid = process.ppid, sleep = ms => new Promise(r => setTimeout(r, ms)), cacheMs = 5_000 } = {}) {
  const raw = listRaw || (() => defaultListRaw(platform));
  let cache = null;
  async function list({ limit = 60, fresh = false } = {}) {
    if (!fresh && cache && Date.now() - cache.at < cacheMs) return slice(cache.rows, limit);
    const text = await raw();
    const parsed = platform === 'win32' ? parseWindowsProcesses(text) : parsePs(text);
    let sourceCount = 0;
    if (platform === 'win32') {
      try { const json = JSON.parse(String(text || '')); sourceCount = Array.isArray(json) ? json.length : json && typeof json === 'object' ? 1 : 0; } catch {}
    } else sourceCount = String(text || '').split('\n').filter(line => line.trim()).length;
    const rows = parsed
      .map(p => clean(p, { selfPid, parentPid,platform })).filter(Boolean)
      .sort((a, b) => b.ramMb - a.ramMb);
    cache = { at: Date.now(), rows, identities:new Map(parsed.map(p=>[p.pid,p])), complete: sourceCount > 0 && rows.length === sourceCount && new Set(rows.map(p=>p.pid)).size === rows.length };
    return slice(rows, limit);
  }
  const slice = (rows, limit) => {
    const n = Math.min(MAX_PROCESSES, Math.max(1, Number(limit) || 60));
    return { processes: rows.slice(0, n), total: rows.length,
      totalRamMb: Math.round(rows.reduce((s, p) => s + p.ramMb, 0) * 10) / 10,
      truncated: rows.length > n || cache?.complete !== true, complete: cache?.complete === true && rows.length <= n, collectedAt: new Date(cache?.at || Date.now()).toISOString() };
  };

  /**
   * Stop one process by pid and expected name. A supplied birth identity guards against same-name
   * PID reuse before an initial signal; no blind force retry is attempted. This is not an atomic
   * OS handle guarantee, so remote preview remains gated until stronger identity proof. Returns a receipt either way;
   * throws only for protected / mismatched / unknown pids, with the exact code.
   */
  async function kill({ pid, expectedName = '', expectedBirth, requireIdentity = false, authorize = () => {} } = {}) {
    const target = Number(pid);
    if (!Number.isInteger(target) || target <= 0) throw Object.assign(Error('PROCESS_PID_INVALID'), { status: 400 });
    if (!baseName(expectedName) || (requireIdentity && !birthId(expectedBirth))) throw Object.assign(Error('PROCESS_IDENTITY_REQUIRED'), { status: 400, pid: target });
    if(requireIdentity && (platform!=='win32'||killImpl))throw Object.assign(Error('PROCESS_ATOMIC_STOP_UNAVAILABLE'),{status:409,pid:target});
    const snapshot = await list({ limit: MAX_PROCESSES, fresh: true });
    if (!snapshot.complete) throw Object.assign(Error('PROCESS_LIST_INCOMPLETE'), { status: 409, pid: target });
    const before = snapshot.processes.find(p => p.pid === target);
    if (!before) throw Object.assign(Error('PROCESS_NOT_FOUND'), { status: 404, pid: target });
    if (expectedName && baseName(expectedName) !== baseName(before.name)) {
      throw Object.assign(Error('PROCESS_CHANGED'), { status: 409, pid: target, name: before.name, ramMbBefore: before.ramMb });
    }
    if (expectedBirth !== undefined && (!birthId(expectedBirth) || before.birthId !== expectedBirth))
      throw Object.assign(Error('PROCESS_CHANGED'), { status: 409, pid: target, name: before.name, ramMbBefore: before.ramMb });
    const reason = before.protectedReason || protectedReason(before, { selfPid, parentPid });
    if (reason) throw Object.assign(Error(reason), { status: 403, pid: target, name: before.name, ramMbBefore: before.ramMb });
    const receipt = { pid: target, name: before.name, ...(before.birthId?{birthId:before.birthId}:{}), ramMbBefore: before.ramMb, at: new Date().toISOString() };
    // Listing is asynchronous; revoke/replacement must stop dispatch, not just admission.
    authorize();
    // Default Windows execution uses a single native handle, never a PID-only
    // signal. Image paths are local-only; only PID/name/birth token leave list().
    if(platform==='win32'&&!killImpl){
      const identity=cache?.identities?.get(target);
      if(!identity?.birthUtc||!identity?.image||!before.birthId||identity.birthId!==before.birthId)
        throw Object.assign(Error('PROCESS_OWNER_UNVERIFIED'),{status:409,pid:target});
      try{
        const result=await ownedStopImpl({pid:target,birth:identity.birthUtc},identity.image);
        cache=null;
        if(result==='STOPPED')return {...receipt,result:'terminated',verified:true,error:null};
        return {...receipt,result:'unknown',verified:false,error:'PROCESS_ALREADY_EXITED'};
      }catch(error){
        cache=null;const code=String(error?.code||'');
        if(code==='UPDATE_PROCESS_OWNER_CHANGED'||code==='UPDATE_PROCESS_OWNER_UNVERIFIED')
          throw Object.assign(Error(code==='UPDATE_PROCESS_OWNER_CHANGED'?'PROCESS_CHANGED':'PROCESS_OWNER_UNVERIFIED'),{status:409,pid:target});
        return {...receipt,result:'unknown',verified:false,error:'PROCESS_STOP_UNVERIFIED'};
      }
    }
    let error = null;
    try { (killImpl||((pid,signal)=>process.kill(pid,signal)))(target,'SIGTERM'); } catch (e) { error = e; }
    // Never force-kill on a delayed retry: the numeric pid may now be a different process.
    // Only a complete, successful observation can establish that the original target is gone.
    let stillRunning = false;
    for (let i = 0; i < 10; i++) {
      await sleep(200);
      cache = null;
      let observed;
      try { observed = await list({ limit: MAX_PROCESSES, fresh: true }); } catch { observed = null; }
      const state = processObservation(before, observed, error === null);
      if (state === 'terminated') return { ...receipt, result: state, verified: true, error: null };
      stillRunning = state === 'still-running';
    }
    if (!stillRunning) return { ...receipt, result: 'unknown', verified: false, error: 'PROCESS_STATE_UNKNOWN' };
    return { ...receipt, result: 'still-running', verified: false,
      error: error ? `${error.code || 'KILL_FAILED'}: ${String(error.message || error).slice(0, 200)}` : 'PROCESS_STILL_RUNNING after SIGTERM; no force retry' };
  }
  return { list, kill };
}
