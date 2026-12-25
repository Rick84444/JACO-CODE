// Update check/status/install for chats, on top of the existing discovery and
// signed-update engines. Every call returns and persists an action receipt:
// version before/after and the exact error when it fails. Never silent, and
// never an unsigned install: without a publisher-signed manifest verified by
// signedWindowsUpdate.mjs the install fails closed.
import { randomUUID } from 'node:crypto';
import { githubWindowsReleaseStatus, releaseVersion } from './githubRelease.mjs';
import { backgroundUpdateCheckEnabled } from '../../../../agents/lib/windows-update-observer.mjs';
import {UPDATE_RECEIPT_SCHEMA as schema,updatePending as isPending,readUpdateReceiptStore,withUpdateReceiptLock,writeUpdateReceiptLocked,persistUpdateReceipt} from './updateReceiptStore.mjs';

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
/** @param {{root:string, currentVersion:string|(()=>string), env?:object, platform?:string, installed?:boolean, discover?:Function, installSigned?:Function|null, reviewSigned?:Function|null, now?:()=>number}} options */
export function createWindowsUpdateAction({
  root,
  currentVersion,
  env = process.env,
  platform = process.platform,
  installed = false,
  discover = githubWindowsReleaseStatus,
  installSigned = null,
  reviewSigned = null,
  now = Date.now,
} = {}) {
  const version = () => String(typeof currentVersion === 'function' ? currentVersion() : currentVersion || '');
  const discovery = () => (backgroundUpdateCheckEnabled(env) ? 'on' : 'off');

  const readStore=()=>readUpdateReceiptStore(root);
  const persistUnlocked=receipt=>writeUpdateReceiptLocked(root,receipt);
  const persist=receipt=>persistUpdateReceipt(root,receipt);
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

  async function review({expectedVersion}={}){
    const before=version(),receipt={...base('review',before),payloadVerified:false,activation:'NOT_STARTED'};
    try{
      if(!/^\d+\.\d+\.\d+$/.test(expectedVersion||''))throw fail('UPDATE_EXPECTED_VERSION_REQUIRED','Choose the exact published version to review.');
      receipt.expectedVersion=expectedVersion;
      if(env.JACO_STORE_MANAGED==='1')throw fail('UPDATE_STORE_MANAGED','Microsoft Store manages this package.');
      if(platform!=='win32'||!installed)throw fail('UPDATE_NOT_INSTALLED_WINDOWS','Review requires the installed Windows product.');
      const result=await discover({currentVersion:before,platform,installed});
      receipt.status=typeof result?.status==='string'?result.status:'unreachable';
      if(releaseVersion(result?.latestVersion))receipt.latestVersion=result.latestVersion;
      if(receipt.status!=='available')throw fail('UPDATE_NOT_AVAILABLE','No newer published installable release.');
      if(receipt.latestVersion!==expectedVersion)throw fail('UPDATE_VERSION_CHANGED','The published version differs from the requested version; review was not continued.');
      if(typeof reviewSigned!=='function')throw fail('UPDATE_SIGNATURE_MISSING','A publisher-pinned verifier is unavailable.');
      const proof=await reviewSigned({currentVersion:before,latestVersion:expectedVersion,signedAssets:result.signedAssets});
      if(proof?.version!==expectedVersion||!/^[a-f0-9]{64}$/.test(proof.sha256||'')||!/^[a-f0-9]{40}$/.test(proof.sourceCommit||''))
        throw fail('UPDATE_MANIFEST_PROOF_INVALID','The manifest proof did not match the requested release.');
      receipt.state='MANIFEST_VERIFIED';receipt.sha256=proof.sha256;receipt.sourceCommit=proof.sourceCommit;
      receipt.message='Publisher-signed manifest verified. Payload bytes were not downloaded, and no activation or installation was started.';
    }catch(error){
      receipt.state='FAILED';receipt.error=typeof error?.code==='string'&&/^[A-Z0-9_]{3,60}$/.test(error.code)?error.code:'UPDATE_REVIEW_FAILED';
      receipt.message=String(error?.message||error).slice(0,200);
    }
    return persist(receipt);
  }
  async function refuseRemoteInstall({expectedVersion}={}){
    const before=version(),receipt={...base('install-request',before),state:'BLOCKED',payloadVerified:false,activation:'NOT_STARTED',
      error:env.JACO_STORE_MANAGED==='1'?'UPDATE_STORE_MANAGED':'UPDATE_LOCAL_APPROVAL_REQUIRED',
      message:env.JACO_STORE_MANAGED==='1'?'Microsoft Store manages updates. Nothing was started.':'An install restarts the running computer agent. Open the local update UI and choose the exact release. No remote installation was started.'};
    if(/^\d+\.\d+\.\d+$/.test(expectedVersion||''))receipt.expectedVersion=expectedVersion;
    return persist(receipt);
  }

  async function status() {
    const store = await readStore();
    const last = store.receipts.find(isPending) || store.receipts.filter(r=>r.action==='install').at(-1) || store.receipts.at(-1) || null;
    return {
      schema, state: last ? last.state : 'NO_RECEIPT_YET',
      versionBefore: version(), versionAfter: version(), backgroundDiscovery: discovery(),
      installed: installed === true, platform, lastReceipt: last,
      ...(last ? {} : { message: 'No update check or install has run on this computer yet. Run a check first.' }),
    };
  }

  async function install({ requestId = '', chat = '', expectedVersion } = {}) {
    if(expectedVersion!==undefined&&!/^\d+\.\d+\.\d+$/.test(expectedVersion))throw fail('UPDATE_EXPECTED_VERSION_REQUIRED','Choose an exact published version.');
    if(!/^[A-Za-z0-9_-]{8,100}$/.test(requestId))throw fail('UPDATE_REQUEST_ID_INVALID','A stable update request ID is required.');
    const admitted=await withUpdateReceiptLock(root,async()=>{
      const store=await readStore(),before=version();
      const prior=requestId&&store.receipts.find(r=>r.action==='install'&&r.requestId===requestId);
      if(prior){if(prior.expectedVersion!==expectedVersion)throw fail('UPDATE_REQUEST_CONFLICT','The request belongs to a different version. Nothing was started.');return {receipt:{...prior,duplicate:true},run:false};}
      const active=store.receipts.find(isPending);
      if(active)return {receipt:{...base('install',before),state:'BLOCKED',error:'UPDATE_ALREADY_PENDING',
        pendingActionId:active.actionId,message:'Another update is awaiting a terminal receipt. No new install started.'},run:false};
      const receipt={...base('install',before),state:'INSTALLING',...(expectedVersion?{expectedVersion}:{}),...(requestId?{requestId}:{}),...(chat?{chat:String(chat).slice(0,60)}:{})};
      await persistUnlocked(receipt);
      return {receipt,run:true};
    });
    const receipt=admitted.receipt,before=receipt.versionBefore;
    if(!admitted.run)return receipt;
    try {
      if(env.JACO_STORE_MANAGED==='1')throw fail('UPDATE_STORE_MANAGED','Microsoft Store manages this package. No standalone download or install was started.');
      if (platform !== 'win32' || !installed) {
        throw fail('UPDATE_NOT_INSTALLED_WINDOWS', 'Automatic update needs the installed Windows product. Nothing was changed.');
      }
      const result = await discover({ currentVersion: before, platform, installed });
      receipt.status = typeof result?.status === 'string' ? result.status : 'unreachable';
      if (releaseVersion(result?.latestVersion)) receipt.latestVersion = result.latestVersion;
      if (typeof result?.releaseUrl === 'string') receipt.releaseUrl = result.releaseUrl;
      if(expectedVersion!==undefined&&receipt.latestVersion!==expectedVersion)throw fail('UPDATE_VERSION_CHANGED','The published version differs from the approved version. Nothing was started.');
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
      const stage = async ({sha256,sourceCommit,activation}) => {
        if(!/^[a-f0-9]{64}$/.test(sha256||'')||!/^[a-f0-9]{40}$/.test(sourceCommit||''))
          throw fail('UPDATE_STAGE_PROOF_INVALID','The signed release proof is invalid; no activation was started.');
        receipt.state='RESTARTING';receipt.sha256=sha256;receipt.sourceCommit=sourceCommit;
        if(activation)receipt.activation=activation;
        receipt.message='Verified signed payload staged. Waiting for the new runtime to prove its identity.';
        return persist(receipt);
      };
      const done = await installSigned({ currentVersion: before, latestVersion: receipt.latestVersion,
        installer: result.installer || null, signedAssets: result.signedAssets || null, actionId:receipt.actionId,
        requestId:receipt.requestId, beforeActivation:stage });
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

  return { check, status, review, refuseRemoteInstall, install };
}
