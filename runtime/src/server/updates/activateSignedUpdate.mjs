// Detached activation helper for signed Windows auto-update. It runs from
// the NEW payload with its bundled Node, outside the old runtime it stops:
//   stop old guardian + runtime -> swap pointer -> start new launcher ->
//   verify identity (version + source commit) -> DONE receipt.
// If the new runtime does not answer, the pointer is restored, the previous
// launcher is started and verified, and the receipt says FAILED with the
// rollback result. User data under the data root is never touched.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function writeJsonAtomic(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.tmp';
  await fs.writeFile(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  await fs.rename(temp, file);
}

export async function writeUpdatePointer(dataRoot, pointer) {
  await writeJsonAtomic(path.join(dataRoot, 'updates', 'current.json'),
    { schema: 'jaco.windows-update-pointer/v1', ...pointer });
}

/** Append/replace the final receipt in the update-action store the chats read. */
export async function persistFinalReceipt(dataRoot, receipt) {
  const file = path.join(dataRoot, 'logs', 'startup', 'windows-update-action.json');
  let store = { schema: 'jaco.windows-update-action/v1', receipts: [] };
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
    if (parsed?.schema === store.schema && Array.isArray(parsed.receipts)) store = parsed;
  } catch { /* first receipt */ }
  store.receipts = [...store.receipts.filter(r => r.actionId !== receipt.actionId), receipt].slice(-20);
  await writeJsonAtomic(file, store);
}

async function pidFromReceipt(file) {
  try {
    const record = JSON.parse(await fs.readFile(file, 'utf8'));
    return Number.isInteger(record.pid) && record.pid > 0 ? record.pid : null;
  } catch { return null; }
}

export async function stopPreviousRuntime(dataRoot, { kill = pid => process.kill(pid), waitMs = 15_000 } = {}) {
  // Guardian first, otherwise it restarts the old runtime mid-switch.
  const pids = [];
  for (const name of ['health-guardian.json', 'runtime.process.json']) {
    const pid = await pidFromReceipt(path.join(dataRoot, 'logs', 'startup', name));
    if (pid && pid !== process.pid) pids.push(pid);
  }
  for (const pid of pids) { try { kill(pid); } catch { /* already gone */ } }
  const deadline = Date.now() + waitMs;
  for (const pid of pids) {
    while (Date.now() < deadline) {
      try { process.kill(pid, 0); } catch { break; }
      await sleep(250);
    }
  }
  return pids;
}

export function startLauncher(root, { spawnImpl = spawn } = {}) {
  const script = path.join(root, 'windows', 'product', 'Start-JACO.ps1');
  const child = spawnImpl('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-NoBrowser'],
    { detached: true, stdio: 'ignore', windowsHide: true, cwd: root });
  child.unref();
}

export async function waitForIdentity({ version, sourceCommit, fetchImpl = fetch, timeoutMs = 120_000, port = 3000 }) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const response = await fetchImpl('http://127.0.0.1:' + port + '/api/runtime/identity',
        { signal: AbortSignal.timeout(3000) });
      if (response.ok) {
        const identity = await response.json();
        last = String(identity.version || '');
        if (identity.success === true && identity.version === version &&
            (!sourceCommit || identity.sourceCommit === sourceCommit)) return identity;
      }
    } catch { /* not up yet */ }
    await sleep(2000);
  }
  throw Object.assign(new Error('Runtime did not answer as ' + version + (last ? ' (last seen ' + last + ')' : '')),
    { code: 'UPDATE_RUNTIME_NOT_VERIFIED' });
}

/** Keep the running and the previous build; older payloads and archives are program files, not user data. */
export async function pruneOldVersions(plan) {
  const updates = path.join(plan.dataRoot, 'updates');
  const keep = new Set([plan.newRoot, plan.previousRoot].map(root => path.resolve(root)));
  const versions = path.join(updates, 'versions');
  for (const name of await fs.readdir(versions).catch(() => [])) {
    const dir = path.resolve(versions, name);
    if (!keep.has(dir)) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  await fs.rm(path.join(updates, 'staging'), { recursive: true, force: true }).catch(() => {});
}

/**
 * Run one activation plan. Seams are injectable for tests; production uses
 * the defaults above. Always writes a final receipt and returns it.
 */
export async function runActivationPlan(plan, {
  stop = stopPreviousRuntime,
  start = startLauncher,
  verify = waitForIdentity,
  now = Date.now,
} = {}) {
  const receipt = {
    schema: 'jaco.windows-update-action/v1',
    actionId: 'update-activation-' + now(),
    action: 'install',
    at: new Date(now()).toISOString(),
    versionBefore: plan.versionBefore,
    versionAfter: plan.versionBefore,
    latestVersion: plan.versionAfter,
    sha256: plan.sha256,
    installed: true,
    platform: 'win32',
  };
  try {
    await stop(plan.dataRoot);
    await writeUpdatePointer(plan.dataRoot, {
      version: plan.versionAfter, root: plan.newRoot,
      previousVersion: plan.previousVersion, previousRoot: plan.previousRoot,
      activatedAt: new Date(now()).toISOString(),
    });
    start(plan.newRoot);
    await verify({ version: plan.versionAfter, sourceCommit: plan.sourceCommit, port: plan.port });
    receipt.state = 'DONE';
    receipt.versionAfter = plan.versionAfter;
    receipt.message = 'Updated JACO from ' + plan.versionBefore + ' to ' + plan.versionAfter +
      ' through the signed update path; identity verified after restart.';
  } catch (error) {
    receipt.state = 'FAILED';
    receipt.error = typeof error?.code === 'string' ? error.code : 'UPDATE_ACTIVATION_FAILED';
    // Rollback: restore the previous pointer and relaunch the previous root.
    try {
      await stop(plan.dataRoot);
      await writeUpdatePointer(plan.dataRoot, {
        version: plan.previousVersion, root: plan.previousRoot,
        rolledBackFrom: plan.versionAfter, activatedAt: new Date(now()).toISOString(),
      });
      start(plan.previousRoot);
      await verify({ version: plan.previousVersion, sourceCommit: null, port: plan.port });
      receipt.rollback = 'VERIFIED';
      receipt.message = 'Update to ' + plan.versionAfter + ' did not verify (' + receipt.error +
        '); rolled back to ' + plan.previousVersion + ' and verified it answers.';
    } catch (rollbackError) {
      receipt.rollback = 'FAILED';
      receipt.message = 'Update to ' + plan.versionAfter + ' did not verify (' + receipt.error +
        ') and rollback to ' + plan.previousVersion + ' also failed: ' +
        String(rollbackError?.message || rollbackError).slice(0, 200) +
        '. Start JACO manually; user data was not touched.';
    }
  }
  await persistFinalReceipt(plan.dataRoot, receipt);
  if (receipt.state === 'DONE') await pruneOldVersions(plan);
  return receipt;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const planFile = process.argv[2];
  const plan = JSON.parse(await fs.readFile(planFile, 'utf8'));
  if (plan?.schema !== 'jaco.windows-update-activation/v1') throw new Error('UPDATE_PLAN_INVALID');
  // Give the old runtime a moment to answer the chat with RESTARTING first.
  await sleep(1500);
  const receipt = await runActivationPlan(plan);
  console.log('JACO_UPDATE_ACTIVATION_' + receipt.state + ' ' + receipt.versionBefore + '->' + receipt.versionAfter);
}
