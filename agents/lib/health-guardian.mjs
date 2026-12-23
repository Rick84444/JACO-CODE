// JACO installed Windows health guardian. One process, no new agent/runtime/permission.
// Works independently of the browser and only reuses the canonical local-stack launcher.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ROOT, configuration, inspectStatus, activate, processBirth, restartOwnedUnhealthyRuntime } from './local-stack.mjs';

import { createHealthMaintenance, verifyOwnedProcessExit } from './health-maintenance.mjs';
import { backgroundUpdateCheckEnabled, createWindowsUpdateObserver } from './windows-update-observer.mjs';

const INTERVAL_MS = 30_000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const nowIso = () => new Date().toISOString();
const critical = new Set(['runtime', 'workplace', 'nova-supervisor', 'nova-session']);
export function unhealthyServices(snapshot, config = {}) {
  const services = Array.isArray(snapshot?.services) ? snapshot.services : [];
  // Missing observations are not evidence of health: a partially failed health
  // probe used to hide a missing Workplace supervisor in the previous version.
  const expected = [...critical];
  if (config.cdp) expected.push('novaBridge', 'cdp');
  if (config.gateway) expected.push('gateway');
  const byId = new Map(services.map(s => [s.id, s.state]));
  const unhealthy = expected.filter(id => byId.get(id) !== 'READY');
  // A bridge can listen while the Core has no attached tab. Reconcile that
  // through the existing launcher; never force-stop Core for an optional fault.
  if (config.cdp && snapshot?.startup?.browserAttachment !== 'ATTACHED' &&
      !unhealthy.includes('novaBridge') && !unhealthy.includes('cdp')) unhealthy.push('browser-attachment');
  return unhealthy;
}
export function guardianBackoffMs(failures) {
  return Math.min(10 * 60_000, INTERVAL_MS * 2 ** Math.min(Math.max(0, failures - 1), 5));
}

export async function guardianTick(c, state, {
  inspect = inspectStatus,
  activateStack = activate,
  restartCore = restartOwnedUnhealthyRuntime,
  verifyExit = verifyOwnedProcessExit,
  now = Date.now(),
} = {}) {
  const observed = await inspect(c);
  const unhealthy = unhealthyServices(observed, c);
  // Each service owns its own sustained-failure clock. A broken optional worker
  // must not make a later, briefly unhealthy Core appear to have failed for 5 min.
  state.unhealthySinceByService ||= {};
  for (const id of critical) {
    if (unhealthy.includes(id)) state.unhealthySinceByService[id] ??= now;
    else delete state.unhealthySinceByService[id];
  }
  if (!unhealthy.length) {
    state.failures = 0;
    state.nextAttemptAt = 0;
    state.optionalNextLogAt = 0;
    return { kind: 'HEALTHY', unhealthy };
  }
  // Browser attachment alone (bridges READY, no Core tab attached) must not
  // churn the whole stack: on DicksDator this fired 291 guardian events with
  // repeated full activate() / STARTUP_ALREADY_IN_PROGRESS while every
  // critical service was READY, destabilizing the runtime it protects.
  // Degrade visibly instead, logged at most once per 10-minute cooldown.
  if (unhealthy.length === 1 && unhealthy[0] === 'browser-attachment') {
    if (now < (state.optionalNextLogAt || 0)) return { kind: 'COOLDOWN', unhealthy };
    state.optionalNextLogAt = now + 10 * 60_000;
    return { kind: 'DEGRADED_OPTIONAL', unhealthy, recycling: null };
  }
  if (now < (state.nextAttemptAt || 0)) return { kind: 'COOLDOWN', unhealthy };
  // The owner is reverified in local-stack. Never terminate Workplace/Nova: it
  // could orphan an in-flight executor and create duplicate external effects.
  let recycling = null;
  const coreUnhealthyForMs = unhealthy.includes('runtime') ? Math.max(0, now - state.unhealthySinceByService.runtime) : 0;
  if (coreUnhealthyForMs >= 300_000) {
    try {
      recycling = await restartCore(c, { unhealthyForMs: coreUnhealthyForMs });
      // Existing recovery owns authorization and termination. Here we only
      // observe the result; a request is not proof of process exit.
      if (recycling?.restarted === true) {
        const observedExit = Number.isSafeInteger(recycling.pid) && recycling.pid > 4
          ? await verifyExit(recycling.pid, null)
          : { verified: false, reason: 'PROCESS_IDENTITY_UNAVAILABLE' };
        recycling = { ...recycling, stopVerified: observedExit.verified, stopEvidence: observedExit.reason };
      }
    }
    catch (cause) {
      // A failed diagnostic must not suppress the normal recovery attempt.
      recycling = { restarted: false, reason: 'CORE_RECYCLE_DIAGNOSTIC_FAILED', error: String(cause?.message || cause).slice(0, 160) };
    }
  }
  state.failures = (state.failures || 0) + 1;
  state.nextAttemptAt = now + guardianBackoffMs(state.failures);
  try {
    const result = await activateStack(c, { open: false });
    return { kind: result.state === 'READY' ? 'STARTED' : 'DEGRADED', unhealthy, recycling };
  } catch (cause) {
    return { kind: 'RETRY_SCHEDULED', unhealthy, recycling, error: String(cause?.message || cause).slice(0, 240) };
  }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code !== 'ESRCH'; }
}

function acquire(root) {
  const file = path.join(root, 'logs', 'startup', 'health-guardian.json');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const record = { pid: process.pid, birth: processBirth(process.pid) };
  if (!record.birth) throw Error('GUARDIAN_BIRTH_UNVERIFIED');
  try { fs.writeFileSync(file, JSON.stringify(record), { flag: 'wx', mode: 0o600 }); return { file, record }; }
  catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    let previous;
    try { previous = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw Error('GUARDIAN_LOCK_INVALID'); }
    if (!Number.isInteger(previous.pid) || !previous.birth) throw Error('GUARDIAN_LOCK_INVALID');
    const live = alive(previous.pid);
    if (live) {
      const actualBirth = processBirth(previous.pid);
      if (!actualBirth) throw Error('GUARDIAN_LOCK_OWNER_UNVERIFIED');
      if (actualBirth === previous.birth) return null;
      // Windows reused the PID for another process: the prior guardian is gone.
      // Never kill that unrelated process; only reclaim our stale lock file.
    }
    fs.unlinkSync(file);
    try { fs.writeFileSync(file, JSON.stringify(record), { flag: 'wx', mode: 0o600 }); return { file, record }; }
    catch (again) { if (again?.code === 'EEXIST') return null; throw again; }
  }
}

export async function main() {
  if (process.platform !== 'win32' || process.env.JACO_INSTALLED !== '1') throw Error('INSTALLED_WINDOWS_ONLY');
  const c = configuration(ROOT, process.env);
  if (c.dataRoot === c.root) throw Error('GUARDIAN_DATA_ROOT_REQUIRED');
  const updates = createWindowsUpdateObserver({ root: c.dataRoot, installed: true, enabled: backgroundUpdateCheckEnabled(c.env) });
  const checkUpdates = () => { void updates.tick(c.version).catch(() => {}); };
  const lock = acquire(c.dataRoot);
  if (!lock) return;
  const logPath = path.join(c.dataRoot, 'logs/startup/guardian.log');
  const log = event => {
    try { fs.appendFileSync(logPath, JSON.stringify({ at: nowIso(), ...event }) + '\n'); } catch {}
  };
  const maintenance = createHealthMaintenance({ root: c.dataRoot });
  const state = { unhealthySinceByService: {}, failures: 0, nextAttemptAt: 0 };
  try {
    checkUpdates();
    // The launcher already performed the first activation; do not race its lock.
    while (fs.existsSync(path.join(c.runtime, 'dist/server.cjs')) &&
           !fs.existsSync(path.join(c.dataRoot, '.jaco-emergency-stop.json'))) {
      await sleep(INTERVAL_MS);
      if (fs.existsSync(path.join(c.dataRoot, '.jaco-emergency-stop.json'))) break;
      checkUpdates();
      // Re-read the persisted ports and operator settings on every tick.
      const result = await Promise.resolve().then(() => guardianTick(configuration(ROOT, process.env), state)).catch(error => ({ kind: 'ERROR', error: String(error?.message || error).slice(0, 240) }));
      if (result.kind !== 'HEALTHY' && result.kind !== 'COOLDOWN') log(result);
      // Same guardian lock and cadence; never add a second supervisor.
      if (result.kind === 'HEALTHY') await maintenance.tick(configuration(ROOT, process.env)).catch(error => log({kind:'MAINTENANCE_FAILED',error:String(error?.message||error).slice(0,100)}));
    }
  } finally {
    try {
      const owner = JSON.parse(fs.readFileSync(lock.file, 'utf8'));
      if (owner.pid === lock.record.pid && owner.birth === lock.record.birth) fs.rmSync(lock.file, { force: true });
    } catch {}
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error('JACO_GUARDIAN_FAILED:' + String(error?.message || error).slice(0, 200)); process.exitCode = 1; });
}

