// Installs a published, publisher-signed update without anyone asking, from the health guardian.
// It only decides *when*; verification, activation and rollback are the existing signed update path.
// JACO_AUTO_UPDATE=0 turns it off (the update is then still offered in the app and to chats).
import fs from 'node:fs/promises';
import path from 'node:path';
import { createSignedUpdateInstaller } from './signedUpdateInstall.mjs';
import { createWindowsUpdateAction } from './windowsUpdateAction.mjs';
import { trustedUpdateKeys } from './trustedUpdateKeys.mjs';

const RETRY_MS = 6 * 3600_000;
const RESTART_WINDOW_MS = 30 * 60_000;
const MAX_ATTEMPTS = 3;

export const autoUpdateEnabled = (env = process.env) => !/^(0|false|off|no)$/i.test(String(env?.JACO_AUTO_UPDATE ?? '').trim());

/** Whether this version may be tried now, given the persisted install receipts. */
export function attemptState(receipts, version, now) {
  const own = receipts.filter(r => r.action === 'install' && r.latestVersion === version);
  // A version that started but did not answer was rolled back; never restart into it again by itself.
  if (own.some(r => r.state === 'FAILED' && r.rollback)) return 'BLOCKED_ROLLED_BACK';
  if (own.filter(r => r.state === 'FAILED' || r.state === 'RESTARTING').length >= MAX_ATTEMPTS) return 'BLOCKED_ATTEMPTS';
  const last = own.at(-1);
  if (last?.state === 'RESTARTING' && now - Date.parse(last.at) < RESTART_WINDOW_MS) return 'RESTARTING';
  if (last?.state === 'FAILED' && now - Date.parse(last.at) < RETRY_MS) return 'WAITING';
  return 'READY';
}

async function readReceipts(dataRoot) {
  try {
    const store = JSON.parse(await fs.readFile(path.join(dataRoot, 'logs', 'startup', 'windows-update-action.json'), 'utf8'));
    return Array.isArray(store.receipts) ? store.receipts : [];
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error; // an unreadable history means an unknown outcome: do not install
  }
}

async function runtimeIdle(port, fetchImpl) {
  try {
    const response = await fetchImpl('http://127.0.0.1:' + port + '/api/runtime/idle', { signal: AbortSignal.timeout(5000) });
    return response.ok && (await response.json()).idle === true;
  } catch { return false; }
}

export function createAutoInstaller({ dataRoot, installRoot, env = process.env, currentVersion, observe, port = () => 3000,
  platform = process.platform, keys = trustedUpdateKeys(), fetchImpl = fetch, now = Date.now,
  action = createWindowsUpdateAction({ root: dataRoot, installed: true, platform, env, currentVersion,
    installSigned: createSignedUpdateInstaller({ dataRoot, installRoot, keys }) }),
} = {}) {
  let pending = null;
  async function run() {
    if (!autoUpdateEnabled(env)) return { state: 'DISABLED' };
    if (platform !== 'win32' || !keys.size) return { state: 'UNSUPPORTED' };
    const seen = await observe();
    if (seen?.status !== 'available' || !seen.latestVersion) return { state: 'NOTHING_NEW' };
    const state = attemptState(await readReceipts(dataRoot), seen.latestVersion, now());
    if (state !== 'READY') return { state };
    if (!(await runtimeIdle(port(), fetchImpl))) return { state: 'BUSY' };
    const receipt = await action.install({ requestId: 'auto-' + seen.latestVersion + '-' + now(), chat: 'auto-update' });
    return { state: receipt.state, receipt };
  }
  return {
    tick() {
      pending ||= run().finally(() => { pending = null; });
      return pending;
    },
  };
}
