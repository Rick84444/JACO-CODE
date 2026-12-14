import path from 'node:path';
import { lstat, realpath, opendir } from 'node:fs/promises';

export const LOCAL_READ_OPERATIONS = Object.freeze(['node_version', 'fixture_list', 'fixture_stat', 'owned_health']);
const maxEntries = 50;
const maxScanned = 128;
const healthTimeoutMs = 2_500;
const versionPattern = /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:[-+][A-Za-z0-9][A-Za-z0-9.-]{0,40})?$/;
const reservedName = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/i;
const healthStates = new Set(['READY', 'DEGRADED', 'BLOCKED', 'UNAVAILABLE']);
const success = data => ({ ok: true, data });
const failure = error => ({ ok: false, error });
const statOpts = { bigint: true };

function exactArgs(input, keys) {
  return input !== null && typeof input === 'object' &&
    (Object.getPrototypeOf(input) === Object.prototype || Object.getPrototypeOf(input) === null) &&
    Reflect.ownKeys(input).length === keys.length && keys.every(key => Object.hasOwn(input, key));
}

function fixtureName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(name) &&
    !name.endsWith('.') && !reservedName.test(name);
}

function comparablePath(value) {
  const clean = path.normalize(value);
  return process.platform === 'win32' ? clean.toLowerCase() : clean;
}
function samePath(a, b) { return comparablePath(a) === comparablePath(b); }
function sameIdentity(a, b) { return a.ino > 0n && a.ino === b.ino && a.dev === b.dev; }

function fixtureConfig(value) {
  if (typeof value !== 'string' || value.includes('\0') || /^(?:\\\\|\/\/)/.test(value) || !path.isAbsolute(value)) return null;
  const root = path.resolve(value);
  const anchor = path.parse(root).root;
  return samePath(root, anchor) ? null : root;
}

async function assertFixtureRoot(root, prior = null) {
  if (!root) throw new Error('LOCAL_READ_FIXTURE_ROOT_UNAVAILABLE');
  // Do not open a directory reached through a symlink/junction in any component.
  let dir = path.parse(root).root;
  for (const component of path.relative(dir, root).split(path.sep)) {
    dir = path.join(dir, component);
    const st = await lstat(dir, statOpts);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('LOCAL_READ_FIXTURE_ROOT_UNAVAILABLE');
  }
  const stat = await lstat(root, statOpts);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.ino <= 0n || !samePath(await realpath(root), root) ||
      (prior && !sameIdentity(prior, stat))) throw new Error('LOCAL_READ_FIXTURE_ROOT_UNAVAILABLE');
  return stat;
}

async function inspectFixtureFile(root, name) {
  if (!fixtureName(name)) return null;
  const file = path.join(root, name);
  try {
    const initial = await lstat(file, statOpts);
    if (!initial.isFile() || initial.isSymbolicLink() || initial.nlink !== 1n ||
        initial.size < 0n || initial.size > BigInt(Number.MAX_SAFE_INTEGER) ||
        !samePath(await realpath(file), file)) return null;
    const final = await lstat(file, statOpts);
    if (!final.isFile() || !sameIdentity(initial, final) || final.nlink !== 1n || final.size !== initial.size) return null;
    return { name, kind: 'file', bytes: Number(final.size) };
  } catch { return null; }
}

function callHealth(read) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error('TIMEOUT')); }, healthTimeoutMs);
  });
  return Promise.race([Promise.resolve().then(() => read(controller.signal)), deadline]).finally(() => clearTimeout(timer));
}

/** Host-local typed handlers; caller authorization, routing and receipts are separate concerns. */
export function createLocalReadToolHandlers({ fixtureRoot, readOwnHealth, nodeVersion = process.versions.node } = {}) {
  const root = fixtureConfig(fixtureRoot);
  return Object.freeze({
    async node_version(args) {
      if (!exactArgs(args, [])) return failure('LOCAL_READ_ARGS_INVALID');
      return typeof nodeVersion === 'string' && versionPattern.test(nodeVersion)
        ? success({ version: nodeVersion }) : failure('LOCAL_READ_NODE_UNAVAILABLE');
    },
    async fixture_list(args) {
      if (!exactArgs(args, [])) return failure('LOCAL_READ_ARGS_INVALID');
      try {
        const original = await assertFixtureRoot(root);
        const dir = await opendir(root);
        const entries = [];
        let scanned = 0;
        let truncated = false;
        try {
          for (;;) {
            const entry = await dir.read();
            if (!entry) break;
            if (++scanned > maxScanned || entries.length >= maxEntries) {
              truncated = true;
              break;
            }
            if (!entry.isFile() || entry.isSymbolicLink()) continue;
            const candidate = await inspectFixtureFile(root, entry.name);
            if (candidate) entries.push(candidate);
          }
        } finally { await dir.close(); }
        await assertFixtureRoot(root, original);
        entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
        return success({ entries, truncated });
      } catch { return failure('LOCAL_READ_FIXTURE_ROOT_UNAVAILABLE'); }
    },
    async fixture_stat(args) {
      if (!exactArgs(args, ['name']) || !fixtureName(args.name)) return failure('LOCAL_READ_ARGS_INVALID');
      try {
        const original = await assertFixtureRoot(root);
        const candidate = await inspectFixtureFile(root, args.name);
        await assertFixtureRoot(root, original);
        return candidate ? success(candidate) : failure('LOCAL_READ_FIXTURE_FILE_UNAVAILABLE');
      } catch { return failure('LOCAL_READ_FIXTURE_ROOT_UNAVAILABLE'); }
    },
    async owned_health(args) {
      if (!exactArgs(args, [])) return failure('LOCAL_READ_ARGS_INVALID');
      if (typeof readOwnHealth !== 'function') return failure('LOCAL_READ_HEALTH_UNAVAILABLE');
      try {
        const observation = await callHealth(readOwnHealth);
        if (!healthStates.has(observation?.state) || typeof observation?.version !== 'string' ||
            !versionPattern.test(observation.version)) return failure('LOCAL_READ_HEALTH_UNAVAILABLE');
        return success({ state: observation.state, version: observation.version });
      } catch { return failure('LOCAL_READ_HEALTH_UNAVAILABLE'); }
    },
  });
}
