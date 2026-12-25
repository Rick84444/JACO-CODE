// Read-only observer: no tools, downloads, install actions or job scheduling.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { githubWindowsReleaseStatus, releaseVersion } from '../../runtime/src/server/updates/githubRelease.mjs';

const schema = 'jaco.windows-release-observation/v1';
const states = new Set(['available', 'current', 'unpublished', 'installer_missing', 'unreachable', 'invalid_release', 'invalid_version']);
const cadenceMs = 30 * 60_000;
const receiptFile = root => path.join(root, 'logs', 'startup', 'windows-update-observation.json');

/** Background discovery is on by default; only an explicit opt-out turns it off. */
export function backgroundUpdateCheckEnabled(env = process.env) {
  return env?.JACO_STORE_MANAGED !== '1' && !/^(0|false|off|no)$/i.test(String(env?.JACO_WINDOWS_BACKGROUND_UPDATE_CHECK ?? '').trim());
}

export function createWindowsUpdateObserver({ root, discover = githubWindowsReleaseStatus, now = Date.now, enabled = true,
  platform = process.platform, installed = false }) {
  let due = 0, pending = null;
  return {
    tick(currentVersion) {
      if (!enabled || platform !== 'win32' || !installed || !releaseVersion(currentVersion)) return Promise.resolve(null);
      if (pending) return pending;
      const at = now();
      if (at < due) return Promise.resolve(null);
      due = at + cadenceMs;
      pending = (async () => {
        let result;
        try { result = await discover({ currentVersion, platform, installed }); } catch { result = null; }
        const status = states.has(result?.status) ? result.status : 'unreachable';
        const receipt = { schema, checkedAt: new Date(at).toISOString(), status, currentVersion,
          ...(releaseVersion(result?.latestVersion) ? { latestVersion: result.latestVersion } : {}) };
        const target = receiptFile(root);
        await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        const temp = target + '.' + randomUUID() + '.tmp';
        try {
          await fs.writeFile(temp, JSON.stringify(receipt) + '\n', { mode: 0o600, flag: 'wx' });
          await fs.rename(temp, target);
        } finally { await fs.unlink(temp).catch(() => {}); }
        return receipt;
      })().finally(() => { pending = null; });
      return pending;
    },
  };
}

export async function readWindowsUpdateObservation(root, currentVersion, { now = Date.now() } = {}) {
  try {
    const file = await fs.open(receiptFile(root), 'r');
    let receipt;
    try {
      if ((await file.stat()).size > 2048) return null;
      const bytes = Buffer.alloc(2049);
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
      if (bytesRead > 2048) return null;
      receipt = JSON.parse(bytes.subarray(0, bytesRead).toString('utf8'));
    } finally { await file.close(); }
    const checkedAt = Date.parse(receipt.checkedAt);
    if (receipt.schema !== schema || receipt.currentVersion !== currentVersion || !states.has(receipt.status) ||
        !Number.isFinite(checkedAt) || checkedAt > now || now - checkedAt > 2 * cadenceMs) return null;
    return { checkedAt: receipt.checkedAt, currentVersion, status: receipt.status,
      ...(releaseVersion(receipt.latestVersion) ? { latestVersion: receipt.latestVersion } : {}) };
  } catch { return null; }
}
