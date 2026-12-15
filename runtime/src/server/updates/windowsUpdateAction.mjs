// Update check/status/install for chats, on top of the existing discovery and
// signed-update engines. Every call returns and persists an action receipt:
// version before/after and the exact error when it fails. Never silent, and
// never an unsigned install: without a publisher-signed manifest verified by
// signedWindowsUpdate.mjs the install fails closed.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { githubWindowsReleaseStatus, releaseVersion } from './githubRelease.mjs';
import { backgroundUpdateCheckEnabled } from '../../../../agents/lib/windows-update-observer.mjs';

const schema = 'jaco.windows-update-action/v1';
const receiptFile = root => path.join(root, 'logs', 'startup', 'windows-update-action.json');
const fail = (code, message) => Object.assign(new Error(message), { code });

/**
 * installSigned({ currentVersion, latestVersion, installer, signedAssets })
 * is the only way an install can succeed. It must verify the publisher-signed
 * manifest and payload (signedWindowsUpdate.mjs) before activating anything,
 * and return { versionAfter, sha256? } once the new version is verified, or
 * { pendingRestart: true, versionAfter: currentVersion, sha256 } when the
 * verified payload is staged and a detached helper performs the restart and
 * writes the final DONE/FAILED receipt. Without a pinned trusted key or a
 * signed manifest it throws UPDATE_SIGNATURE_MISSING and changes nothing.
 */
/** @param {{root:string, currentVersion:string|(()=>string), env?:object, platform?:string, installed?:boolean, discover?:Function, installSigned?:Function|null, now?:()=>number}} options */
export function createWindowsUpdateAction({
  root,
  currentVersion,
  env = process.env,
  platform = process.platform,
  installed = false,
  discover = githubWindowsReleaseStatus,
  installSigned = null,
  now = Date.now,
} = {}) {
  const version = () => String(typeof currentVersion === 'function' ? currentVersion() : currentVersion || '');
  const discovery = () => (backgroundUpdateCheckEnabled(env) ? 'on' : 'off');

  async function readStore() {
    try {
      const parsed = JSON.parse(await fs.readFile(receiptFile(root), 'utf8'));
      if (parsed?.schema === schema && Array.isArray(parsed.receipts)) return parsed;
    } catch { /* no receipt yet is a state, not an error */ }
    return { schema, receipts: [] };
  }
  async function persist(receipt) {
    const store = await readStore();
    store.receipts = [...store.receipts.filter(r => r.actionId !== receipt.actionId), receipt].slice(-20);
    const target = receiptFile(root);
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    const temp = target + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(temp, JSON.stringify(store) + '\n', { mode: 0o600, flag: 'wx' });
      await fs.rename(temp, target);
    } finally { await fs.unlink(temp).catch(() => {}); }
    return receipt;
  }
  const base = (action, before) => ({
    schema, actionId: 'update-' + now() + '-' + randomUUID().slice(0, 8), action,
    at: new Date(now()).toISOString(), versionBefore: before, versionAfter: before,
    backgroundDiscovery: discovery(), installed: installed === true, platform,
  });

  async function check() {
    const before = version();
    const receipt = base('check', before);
    try {
      const result = await discover({ currentVersion: before, platform, installed });
      receipt.status = typeof result?.status === 'string' ? result.status : 'unreachable';
      if (releaseVersion(result?.latestVersion)) receipt.latestVersion = result.latestVersion;
      if (typeof result?.releaseUrl === 'string') receipt.releaseUrl = result.releaseUrl;
      receipt.state = result?.success === false ? 'FAILED' : 'CHECKED';
      if (receipt.state === 'FAILED') {
        receipt.error = 'UPDATE_CHECK_' + receipt.status.toUpperCase();
        receipt.message = 'Update discovery did not complete: ' + receipt.status + '. Nothing was changed.';
      }
    } catch (error) {
      receipt.state = 'FAILED'; receipt.status = 'unreachable';
      receipt.error = 'UPDATE_CHECK_UNREACHABLE';
      receipt.message = 'Update discovery failed: ' + String(error?.message || error).slice(0, 200);
    }
    return persist(receipt);
  }

  async function status() {
    const store = await readStore();
    const last = store.receipts.at(-1) || null;
    return {
      schema, state: last ? last.state : 'NO_RECEIPT_YET',
      versionBefore: version(), versionAfter: version(), backgroundDiscovery: discovery(),
      installed: installed === true, platform, lastReceipt: last,
      ...(last ? {} : { message: 'No update check or install has run on this computer yet. Run a check first.' }),
    };
  }

  async function install({ requestId = '', chat = '' } = {}) {
    const store = await readStore();
    // Idempotent per requestId: a repeat returns the original receipt, never a second install.
    const prior = requestId && store.receipts.find(r => r.action === 'install' && r.requestId === requestId);
    if (prior) return { ...prior, duplicate: true };
    const before = version();
    const receipt = { ...base('install', before), ...(requestId ? { requestId } : {}), ...(chat ? { chat: String(chat).slice(0, 60) } : {}) };
    try {
      if (platform !== 'win32' || !installed) {
        throw fail('UPDATE_NOT_INSTALLED_WINDOWS', 'Automatic update needs the installed Windows product. Nothing was changed.');
      }
      const result = await discover({ currentVersion: before, platform, installed });
      receipt.status = typeof result?.status === 'string' ? result.status : 'unreachable';
      if (releaseVersion(result?.latestVersion)) receipt.latestVersion = result.latestVersion;
      if (typeof result?.releaseUrl === 'string') receipt.releaseUrl = result.releaseUrl;
      if (receipt.status === 'current') {
        receipt.state = 'ALREADY_CURRENT';
        receipt.message = 'JACO ' + before + ' is already the latest published release. Nothing was changed.';
        return persist(receipt);
      }
      if (receipt.status !== 'available') {
        throw fail('UPDATE_NOT_AVAILABLE', 'No installable update: discovery reported "' + receipt.status + '". Nothing was changed.');
      }
      if (typeof installSigned !== 'function') {
        throw fail('UPDATE_SIGNATURE_MISSING',
          'JACO ' + receipt.latestVersion + ' is published, but no publisher-signed update manifest is available to verify, ' +
          'so nothing was downloaded or installed. Use the manual installer from the release page, or wait for signed updates.');
      }
      const done = await installSigned({ currentVersion: before, latestVersion: receipt.latestVersion,
        installer: result.installer || null, signedAssets: result.signedAssets || null });
      if (done?.pendingRestart === true) {
        receipt.state = 'RESTARTING';
        receipt.versionAfter = before;
        if (/^[a-f0-9]{64}$/.test(done.sha256 || '')) receipt.sha256 = done.sha256;
        receipt.message = 'Verified signed payload for JACO ' + receipt.latestVersion +
          ' is staged; JACO now restarts into it. The final receipt (DONE, or FAILED with rollback) ' +
          'is written after the new version answers; ask for update status after the restart.';
        return persist(receipt);
      }
      if (!releaseVersion(done?.versionAfter) || done.versionAfter !== receipt.latestVersion) {
        throw fail('UPDATE_VERSION_NOT_VERIFIED',
          'The signed installer did not verify version ' + receipt.latestVersion + ' after installing. ' +
          'Reported version after: ' + String(done?.versionAfter || 'none') + '.');
      }
      receipt.state = 'DONE';
      receipt.versionAfter = done.versionAfter;
      if (/^[a-f0-9]{64}$/.test(done.sha256 || '')) receipt.sha256 = done.sha256;
      receipt.message = 'Updated JACO from ' + before + ' to ' + done.versionAfter + ' through the signed update path.';
    } catch (error) {
      receipt.state = 'FAILED';
      receipt.error = typeof error?.code === 'string' && /^[A-Z0-9_]{3,60}$/.test(error.code) ? error.code : 'UPDATE_INSTALL_FAILED';
      receipt.message = String(error?.message || error).slice(0, 400);
      receipt.versionAfter = before;
    }
    return persist(receipt);
  }

  return { check, status, install };
}
