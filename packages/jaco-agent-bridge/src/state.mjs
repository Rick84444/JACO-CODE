// Durable bridge state under ~/.jaco-agent (JACO_AGENT_HOME overrides): config.json and jobs.json.
// Every write is atomic (temp file + rename). No secret, payment token or task body is stored here.
import { mkdirSync, readFileSync, writeFileSync, renameSync, chmodSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export function agentHome(env = process.env) {
  return env.JACO_AGENT_HOME || join(homedir(), '.jaco-agent');
}

export function ensureHome(home) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  return home;
}

export function readJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { throw new Error(`STATE_FILE_CORRUPT: ${path}`); }
}

export function writeJsonAtomic(path, value, mode = 0o600) {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode });
  renameSync(tmp, path);
  if (process.platform !== 'win32') chmodSync(path, mode);
}

// Job states per offer: ACCEPTED -> RUNNING -> DONE -> CHARGING -> CHARGED | CHARGE_FAILED; CLOSED when the cloud
// closes an offer before it ran.
export function createJobStore(home) {
  ensureHome(home);
  const path = join(home, 'jobs.json');
  const data = readJson(path, { version: 1, jobs: {} });
  if (!data || typeof data.jobs !== 'object') throw new Error(`STATE_FILE_CORRUPT: ${path}`);
  const save = () => writeJsonAtomic(path, data);
  return {
    path,
    all: () => data.jobs,
    get: (id) => data.jobs[id] || null,
    put(id, entry) { data.jobs[id] = entry; save(); return entry; },
    update(id, patch) {
      const next = { ...(data.jobs[id] || {}), ...patch };
      for (const [k, v] of Object.entries(next)) if (v === undefined) delete next[k];
      data.jobs[id] = next; save(); return next;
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
