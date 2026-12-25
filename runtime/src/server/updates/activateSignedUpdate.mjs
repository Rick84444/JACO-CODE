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
import {claimUpdateActivation,persistUpdateReceipt} from './updateReceiptStore.mjs';
import {stopOwnedWindowsProcess} from './ownedWindowsProcess.mjs';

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
  return persistUpdateReceipt(dataRoot,receipt,{fromHelper:true});
}

async function startupRecord(file) {
  try {
    const record=JSON.parse(await fs.readFile(file,'utf8'));
    if(!Number.isSafeInteger(record?.pid)||!record.birth)throw Error('UPDATE_PROCESS_OWNER_UNVERIFIED');
    return record;
  }catch(error){if(error.code==='ENOENT')return null;throw Object.assign(Error('UPDATE_PROCESS_OWNER_UNVERIFIED'),{code:'UPDATE_PROCESS_OWNER_UNVERIFIED'});}
}
export async function stopPreviousRuntime(dataRoot,expectedRoot,{stopOwned=stopOwnedWindowsProcess}={}) {
  if(typeof expectedRoot!=='string'||!expectedRoot)throw Object.assign(Error('UPDATE_PROCESS_OWNER_UNVERIFIED'),{code:'UPDATE_PROCESS_OWNER_UNVERIFIED'});
  const expectedImage=path.join(expectedRoot,'tools','node','node.exe'),records=[];
  // Guardian first, otherwise it may restart the old runtime during the transition.
  for(const name of ['health-guardian.json','runtime.process.json']){
    const record=await startupRecord(path.join(dataRoot,'logs','startup',name));
    if(record)records.push(record);
  }
  if(!records.length)throw Object.assign(Error('UPDATE_PROCESS_OWNER_UNVERIFIED'),{code:'UPDATE_PROCESS_OWNER_UNVERIFIED'});
  const stopped=[];
  for(const record of records){const state=await stopOwned(record,expectedImage);stopped.push({pid:record.pid,state});}
  return stopped;
}

export function startLauncher(root, { spawnImpl = spawn } = {}) {
  const script = path.join(root, 'windows', 'product', 'Start-JACO.ps1');
  const child = spawnImpl('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-NoBrowser'],
    { detached: true, stdio: 'ignore', windowsHide: true, cwd: root });
  return new Promise((resolve,reject)=>{child.once('error',reject);child.once('spawn',()=>{child.unref();resolve();});});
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
  const claimed=await claimUpdateActivation(plan);
  if(!claimed.run)return {...claimed.receipt,duplicate:true};
  const receipt={...claimed.receipt,at:new Date(now()).toISOString()};
  let switched=false;
  try {
    await stop(plan.dataRoot,plan.previousRoot);
    await writeUpdatePointer(plan.dataRoot, {
      version: plan.versionAfter, root: plan.newRoot,
      previousVersion: plan.previousVersion, previousRoot: plan.previousRoot,
      activatedAt: new Date(now()).toISOString(),
    });
    switched=true;
    await start(plan.newRoot);
    const identity=await verify({version:plan.versionAfter,sourceCommit:plan.sourceCommit});
    if(identity?.success!==true||identity.version!==plan.versionAfter||identity.sourceCommit!==plan.sourceCommit)throw Object.assign(Error('UPDATE_RUNTIME_NOT_VERIFIED'),{code:'UPDATE_RUNTIME_NOT_VERIFIED'});
    receipt.state = 'DONE';
    receipt.versionAfter = plan.versionAfter;
    receipt.message = 'Updated JACO from ' + plan.versionBefore + ' to ' + plan.versionAfter +
      ' through the signed update path; identity verified after restart.';
  } catch (error) {
    receipt.state = 'FAILED';
    receipt.error = typeof error?.code === 'string' ? error.code : 'UPDATE_ACTIVATION_FAILED';
    // If the pointer was never changed, do not stop anything again or rewrite the installation pointer.
    if(!switched){receipt.rollback='NOT_REQUIRED';receipt.message='Activation stopped before switching the update pointer ('+receipt.error+'). Check JACO locally.';return persistFinalReceipt(plan.dataRoot,receipt);}
    // Rollback: restore the previous pointer and relaunch the previous root.
    try {
      await stop(plan.dataRoot,plan.newRoot);
      await writeUpdatePointer(plan.dataRoot, {
        version: plan.previousVersion, root: plan.previousRoot,
        rolledBackFrom: plan.versionAfter, activatedAt: new Date(now()).toISOString(),
      });
      await start(plan.previousRoot);
      const identity=await verify({version:plan.previousVersion,sourceCommit:null});
      if(identity?.success!==true||identity.version!==plan.previousVersion)throw Object.assign(Error('UPDATE_ROLLBACK_NOT_VERIFIED'),{code:'UPDATE_ROLLBACK_NOT_VERIFIED'});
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
  return persistFinalReceipt(plan.dataRoot, receipt);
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
