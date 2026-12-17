// SEER inside the runtime process. The runtime owns the planner: it runs gateway/src/seer-start.mjs in a
// worker thread, so there is no separate SEER process and every existing SEER_URL caller keeps working.
// A failure in SEER (uncaught error, process.exit in its code) ends only the worker; the runtime keeps
// serving and restarts SEER with a growing pause. When something already answers on SEER_URL (an older
// Workplace-owned SEER), the runtime does not start a second one.
import path from 'node:path';
import { Worker } from 'node:worker_threads';

const SEER_HEALTH = body => body?.ok === true && body?.service === 'seer';

/** Where SEER runs, from the environment: 'runtime' (this process) or anything else (someone else owns it). */
export const seerHostedByRuntime = (env = process.env) => env.JACO_SEER_HOST === 'runtime';

export const seerUrlFrom = (env = process.env) => String(env.SEER_URL || 'http://127.0.0.1:2997').replace(/\/+$/, '');

export async function seerAnswers(url, fetchImpl = fetch, timeoutMs = 1500) {
  try {
    const response = await fetchImpl(`${url}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return response.ok && SEER_HEALTH(await response.json());
  } catch {
    return false;
  }
}

export const restartDelay = (attempt, baseMs = 1000, maxMs = 60_000) => Math.min(maxMs, baseMs * 2 ** Math.min(attempt, 6));

/**
 * @param {{ repoRoot: string, env?: Record<string,string|undefined>, fetchImpl?: typeof fetch,
 *   startWorker?: (entry: string, options: object) => any, log?: (line: string) => void,
 *   readyTimeoutMs?: number, pollMs?: number, baseDelayMs?: number }} options
 */
export function createSeerHost({
  repoRoot, env = process.env, fetchImpl = fetch,
  startWorker = (entry, options) => new Worker(entry, options),
  log = line => console.log(line), readyTimeoutMs = 120_000, pollMs = 500, baseDelayMs = 1000,
}) {
  // A packaged build (Lite) ships SEER as one bundled file and names it in JACO_SEER_ENTRY.
  const entry = env.JACO_SEER_ENTRY || path.join(repoRoot, 'gateway', 'src', 'seer-start.mjs');
  const url = seerUrlFrom(env);
  let worker = null, state = 'STOPPED', ownership = 'none', attempts = 0, timer = null, stopping = false;
  let lastExit = null, startedAt = null, readyAt = null;

  const status = () => ({ service: 'seer', host: 'runtime', state, ownership, url, startedAt, readyAt, restarts: attempts, lastExit });

  const waitReady = async (current) => {
    const deadline = Date.now() + readyTimeoutMs;
    while (!stopping && worker === current && Date.now() < deadline) {
      if (await seerAnswers(url, fetchImpl)) return true;
      await new Promise(resolve => setTimeout(resolve, pollMs));
    }
    return false;
  };

  const schedule = () => {
    if (stopping || timer) return;
    const delay = restartDelay(attempts++, baseDelayMs);
    state = 'RESTARTING';
    timer = setTimeout(() => { timer = null; void launch(); }, delay);
    timer.unref?.();
  };

  async function launch() {
    if (stopping || worker) return status();
    if (await seerAnswers(url, fetchImpl)) {
      // Another owner already serves SEER on this address; never start a second planner on the same state.
      state = 'READY'; ownership = 'external';
      return status();
    }
    state = 'STARTING'; ownership = 'runtime'; startedAt = new Date().toISOString(); readyAt = null;
    const current = startWorker(entry, { env: { ...env }, argv: [], stdout: false, stderr: false });
    worker = current;
    current.on('error', cause => { log(`[SEER] stopped by an error inside SEER: ${String(cause?.message || cause).slice(0, 200)}`); });
    current.on('exit', code => {
      if (worker !== current) return;
      worker = null;
      lastExit = { code, at: new Date().toISOString() };
      if (stopping) { state = 'STOPPED'; return; }
      log(`[SEER] exited (code ${code}); restarting SEER only, the runtime keeps running`);
      schedule();
    });
    if (await waitReady(current)) {
      if (worker === current) { state = 'READY'; readyAt = new Date().toISOString(); attempts = 0; }
    } else if (worker === current && !stopping) {
      log('[SEER] did not answer in time; restarting it');
      await current.terminate().catch(() => {});
    }
    return status();
  }

  return {
    start: () => { stopping = false; return launch(); },
    stop: async () => {
      stopping = true;
      if (timer) { clearTimeout(timer); timer = null; }
      const current = worker;
      worker = null;
      state = 'STOPPED';
      if (current) await current.terminate().catch(() => {});
    },
    status,
  };
}
