// Durable bridge state under ~/.jaco-agent (JACO_AGENT_HOME overrides): config.json and jobs.json.
// Every write is atomic (temp file + rename). No secret, payment token or task body is stored here.
import * as nodeFs from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export function agentHome(env = process.env) {
  return env.JACO_AGENT_HOME || join(homedir(), '.jaco-agent');
}

export function ensureHome(home) {
  nodeFs.mkdirSync(home, { recursive: true, mode: 0o700 });
  return home;
}

export function readJson(path, fallback) {
  if (!nodeFs.existsSync(path)) return fallback;
  try { return JSON.parse(nodeFs.readFileSync(path, 'utf8')); } catch { throw new Error(`STATE_FILE_CORRUPT: ${path}`); }
}

const RETRYABLE = new Set(['EPERM', 'EBUSY']);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Windows can refuse a rename briefly while another process (antivirus, indexer) holds the target open.
export function writeJsonAtomic(path, value, mode = 0o600, fs = nodeFs) {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode });
  for (let attempt = 1; ; attempt++) {
    try { fs.renameSync(tmp, path); break; } catch (e) {
      if (attempt >= 5 || !RETRYABLE.has(e.code)) {
        try { fs.unlinkSync(tmp); } catch { /* best effort */ }
        throw e;
      }
      pause(20 * attempt);
    }
  }
  if (process.platform !== 'win32') fs.chmodSync(path, mode);
}

// Job states per offer: ACCEPTED -> RUNNING -> DONE -> CHARGING -> CHARGED | CHARGE_FAILED | CHARGE_REFUSED;
// CLOSED when the cloud closes an offer before it finished.
// The new state is written to disk first and assigned in memory only after the write succeeded, so memory never
// holds a state that a restart would lose.
export function createJobStore(home, { fs = nodeFs } = {}) {
  ensureHome(home);
  const path = join(home, 'jobs.json');
  const data = readJson(path, { version: 1, jobs: {} });
  if (!data || typeof data.jobs !== 'object') throw new Error(`STATE_FILE_CORRUPT: ${path}`);
  const commit = (id, entry) => {
    writeJsonAtomic(path, { ...data, jobs: { ...data.jobs, [id]: entry } }, 0o600, fs);
    data.jobs[id] = entry;
    return entry;
  };
  return {
    path,
    all: () => data.jobs,
    get: (id) => data.jobs[id] || null,
    put: (id, entry) => commit(id, entry),
    update(id, patch) {
      const next = { ...(data.jobs[id] || {}), ...patch };
      for (const [k, v] of Object.entries(next)) if (v === undefined) delete next[k];
      return commit(id, next);
    },
  };
}

export function loadConfig(home) {
  return readJson(join(home, 'config.json'), {});
}

export function saveConfig(home, config) {
  ensureHome(home);
  writeJsonAtomic(join(home, 'config.json'), config);
}
