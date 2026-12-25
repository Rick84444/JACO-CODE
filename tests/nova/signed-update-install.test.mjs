import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runActivationPlan } from '../../runtime/src/server/updates/activateSignedUpdate.mjs';
import { signedWindowsAssets } from '../../runtime/src/server/updates/githubRelease.mjs';
import { createSignedUpdateInstaller,createSignedUpdateReviewer } from '../../runtime/src/server/updates/signedUpdateInstall.mjs';
import { verifyUpdateManifest } from '../../runtime/src/server/updates/signedWindowsUpdate.mjs';
import { createWindowsUpdateAction } from '../../runtime/src/server/updates/windowsUpdateAction.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const now = 1800000000000;
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const payload = Buffer.from('fake signed payload bytes');
const manifest = {
  schema: 'jaco.windows-auto-update/v1', channel: 'stable', platform: 'win32-x64',
  version: '0.25.4', sourceCommit: 'b'.repeat(40), file: 'JACO-Payload-0.25.4-win-x64.zip',
  sha256: createHash('sha256').update(payload).digest('hex'), bytes: payload.length,
  issuedAt: now, expiresAt: now + 3600_000,
};
const manifestBytes = Buffer.from(JSON.stringify(manifest));
const signature = sign(null, manifestBytes, privateKey).toString('base64url');
const assets = {
  payload: { url: 'https://github.com/Rick84444/JACO-CODE/releases/download/v0.25.4/JACO-Payload-0.25.4-win-x64.zip' },
  manifest: { url: 'https://github.com/Rick84444/JACO-CODE/releases/download/v0.25.4/JACO-Payload-0.25.4-win-x64.manifest.json' },
  signature: { url: 'https://github.com/Rick84444/JACO-CODE/releases/download/v0.25.4/JACO-Payload-0.25.4-win-x64.manifest.sig' },
  keyId: { url: 'https://github.com/Rick84444/JACO-CODE/releases/download/v0.25.4/JACO-Payload-0.25.4-win-x64.manifest.keyid' },
};
const fetchImpl = async url => {
  const body = url.endsWith('.manifest.json') ? manifestBytes
    : url.endsWith('.manifest.sig') ? Buffer.from(signature + '\n')
    : url.endsWith('.manifest.keyid') ? Buffer.from('fixture-key\n')
    : payload;
  return { ok: true, status: 200, arrayBuffer: async () => body, body: [body] };
};

test('sign script produces a manifest the verifier accepts, key only from env', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jaco-sign-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const zip = path.join(dir, 'JACO-Payload-0.25.4-win-x64.zip');
  await fs.writeFile(zip, payload);
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const out = execFileSync(process.execPath, [path.join(root, 'scripts/sign-windows-update.mjs'),
    '--payload', zip, '--version', '0.25.4', '--source-commit', 'b'.repeat(40),
    '--key-id', 'fixture-key', '--out-dir', dir],
    { env: { ...process.env, JACO_UPDATE_SIGNING_KEY: pem }, encoding: 'utf8' });
  assert.match(out, /UPDATE_MANIFEST_SIGNED/);
  assert.doesNotMatch(out, /PRIVATE KEY/);
  const bytes = await fs.readFile(path.join(dir, 'JACO-Payload-0.25.4-win-x64.manifest.json'));
  const sig = (await fs.readFile(path.join(dir, 'JACO-Payload-0.25.4-win-x64.manifest.sig'), 'utf8')).trim();
  const candidate = verifyUpdateManifest({ bytes, signature: sig, keyId: 'fixture-key',
    trustedKeys: new Map([['fixture-key', publicKey]]), currentVersion: '0.25.3', now: Date.now() });
  assert.equal(candidate.version, '0.25.4');
  // A generated but untrusted fixture key is never enough for a stable release.
  assert.throws(() => execFileSync(process.execPath, [path.join(root, 'scripts/sign-windows-update.mjs'),
    '--payload', zip, '--version', '0.25.4', '--source-commit', 'b'.repeat(40),
    '--key-id', 'unpublished-local-fixture', '--require-pinned-key'],
    { env: { ...process.env, JACO_UPDATE_SIGNING_KEY: pem }, encoding: 'utf8', stdio: 'pipe' }),
  /UPDATE_SIGNING_PUBLIC_KEY_NOT_PINNED/);
  // The actual public pin rejects a different signing secret, without creating an artifact.
  const before = (await fs.readdir(dir)).sort();
  assert.throws(() => execFileSync(process.execPath, [path.join(root, 'scripts/sign-windows-update.mjs'),
    '--check-pinned-key', '--key-id', 'jaco-update-2026'],
    { cwd: dir, env: { ...process.env, JACO_UPDATE_SIGNING_KEY: pem }, encoding: 'utf8', stdio: 'pipe' }),
  /UPDATE_SIGNING_PUBLIC_KEY_MISMATCH/);
  assert.deepEqual((await fs.readdir(dir)).sort(), before);
  // Without the env key the script refuses and writes nothing new.
  assert.throws(() => execFileSync(process.execPath, [path.join(root, 'scripts/sign-windows-update.mjs'),
    '--payload', zip, '--version', '0.25.4', '--source-commit', 'b'.repeat(40), '--key-id', 'fixture-key'],
    { env: { ...process.env, JACO_UPDATE_SIGNING_KEY: '' }, encoding: 'utf8', stdio: 'pipe' }), /UPDATE_SIGNING_KEY_MISSING/);
});

test('signed assets are exact-name, exact-URL only', () => {
  const mk = name => ({ name, state: 'uploaded',
    browser_download_url: 'https://github.com/Rick84444/JACO-CODE/releases/download/v0.25.4/' + name });
  const release = { assets: Object.values(assets).map(a => mk(path.basename(a.url))) };
  assert.equal(signedWindowsAssets(release, 'v0.25.4').payload.name, 'JACO-Payload-0.25.4-win-x64.zip');
  release.assets[0].browser_download_url = 'https://example.invalid/JACO-Payload-0.25.4-win-x64.zip';
  assert.equal(signedWindowsAssets(release, 'v0.25.4'), null);
});

test('installer fails closed without pin or signed assets, stages verified payload otherwise', async t => {
  const dataRoot = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'jaco-signed-install-'));
  t.after(() => fs.rm(dataRoot, { recursive: true, force: true }));
  const noPin = createSignedUpdateInstaller({ dataRoot, installRoot: '/base', fetchImpl, keys: new Map(), now: () => now });
  await assert.rejects(noPin({ currentVersion: '0.25.3', latestVersion: '0.25.4', signedAssets: assets }),
    { code: 'UPDATE_SIGNATURE_MISSING' });
  const pinned = createSignedUpdateInstaller({
    dataRoot, installRoot: '/base', fetchImpl, now: () => now,
    keys: new Map([['fixture-key', publicKey]]),
    extract: async (zip, dest) => {
      assert.match(zip, /0\.25\.4-[a-f0-9]{64}\.zip$/);
      await fs.mkdir(path.join(dest, 'runtime'), { recursive: true });
      await fs.writeFile(path.join(dest, 'runtime', 'release.json'),
        JSON.stringify({ schema: 'jaco.full-release/v1', version: '0.25.4', sourceCommit: 'b'.repeat(40) }));
    },
    spawnHelper: async ({ planFile }) => {
      const plan = JSON.parse(await fs.readFile(planFile, 'utf8'));
      assert.equal(plan.versionBefore, '0.25.3'); assert.equal(plan.versionAfter, '0.25.4');
      assert.equal(plan.previousRoot, '/base');
    },
  });
  await assert.rejects(pinned({ currentVersion: '0.25.3', latestVersion: '0.25.4', signedAssets: null }),
    { code: 'UPDATE_SIGNATURE_MISSING' });
  await assert.rejects(pinned({currentVersion:'0.25.3',latestVersion:'0.25.4',signedAssets:assets}),{code:'UPDATE_ADMISSION_REQUIRED'});
  const action=createWindowsUpdateAction({root:dataRoot,currentVersion:'0.25.3',platform:'win32',installed:true,env:{},now:()=>now,
    discover:async()=>({status:'available',latestVersion:'0.25.4',signedAssets:assets}),installSigned:pinned});
  const done = await action.install({requestId:'fixture-signed-admission'});
  assert.equal(done.state, 'RESTARTING');
  assert.equal(done.sha256, manifest.sha256);
});

test('update action reports RESTARTING with receipt, never DONE before verification', async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jaco-update-restarting-'));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const action = createWindowsUpdateAction({
    root: rootDir, currentVersion: '0.25.3', env: {}, platform: 'win32', installed: true, now: () => now,
    discover: async () => ({ success: true, status: 'available', latestVersion: '0.25.4', signedAssets: assets }),
    installSigned: async ({ signedAssets }) => {
      assert.equal(signedAssets, assets);
      return { pendingRestart: true, versionAfter: '0.25.3', sha256: manifest.sha256 };
    },
  });
  const receipt = await action.install({ requestId: 'req-signed-1' });
  assert.equal(receipt.state, 'RESTARTING');
  assert.equal(receipt.versionBefore, '0.25.3'); assert.equal(receipt.versionAfter, '0.25.3');
  assert.equal(receipt.latestVersion, '0.25.4');
});

test('activation verifies identity, and rolls back with receipt when it does not answer', async t => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jaco-activate-'));
  t.after(() => fs.rm(dataRoot, { recursive: true, force: true }));
  const plan = {
    schema: 'jaco.windows-update-activation/v1', versionBefore: '0.25.3', versionAfter: '0.25.4',
    sourceCommit: 'b'.repeat(40), sha256: manifest.sha256, dataRoot,
    newRoot: '/versions/0.25.4', previousRoot: '/base', previousVersion: '0.25.3',
  };
  const stage=(requestId)=>createWindowsUpdateAction({root:dataRoot,currentVersion:'0.25.3',platform:'win32',installed:true,env:{},now:()=>now,
    discover:async()=>({status:'available',latestVersion:'0.25.4'}),
    installSigned:async({beforeActivation,actionId,requestId})=>{
      plan.actionId=actionId;plan.requestId=requestId;
      await beforeActivation({sha256:manifest.sha256,sourceCommit:plan.sourceCommit,activation:{newRoot:plan.newRoot,previousRoot:plan.previousRoot,previousVersion:plan.previousVersion}});
      return {pendingRestart:true,sha256:manifest.sha256};
    }}).install({requestId});
  const admitted=await stage('activation-fixture-1');
  let invalidStops=0;
  await assert.rejects(runActivationPlan({...plan,newRoot:'/foreign'},{stop:async()=>{invalidStops++;}}),{code:'UPDATE_ACTIVATION_RECEIPT_MISMATCH'});
  assert.equal(invalidStops,0);
  const started = [];
  const ok = await runActivationPlan(plan, {
    stop: async () => [], start: r => started.push(r),
    verify: async ({ version,sourceCommit }) => ({ success: true, version,sourceCommit }), now: () => now,
  });
  assert.equal(ok.state, 'DONE'); assert.equal(ok.versionAfter, '0.25.4');
  assert.equal(ok.actionId,admitted.actionId);assert.equal(ok.requestId,admitted.requestId);
  assert.deepEqual(started, ['/versions/0.25.4']);
  const duplicate=await runActivationPlan(plan,{stop:async()=>{throw Error('must not stop twice');}});
  assert.equal(duplicate.duplicate,true);
  const pointer = JSON.parse(await fs.readFile(path.join(dataRoot, 'updates', 'current.json'), 'utf8'));
  assert.equal(pointer.version, '0.25.4'); assert.equal(pointer.root, '/versions/0.25.4');
  await stage('activation-fixture-2');

  const started2 = [];
  const bad = await runActivationPlan(plan, {
    stop: async () => [], start: r => started2.push(r), now: () => now + 1,
    verify: async ({ version }) => {
      if (version === '0.25.4') throw Object.assign(new Error('no answer'), { code: 'UPDATE_RUNTIME_NOT_VERIFIED' });
      return { success: true, version,sourceCommit:null };
    },
  });
  assert.equal(bad.state, 'FAILED'); assert.equal(bad.rollback, 'VERIFIED');
  assert.equal(bad.versionAfter, '0.25.3');
  assert.deepEqual(started2, ['/versions/0.25.4', '/base']);
  const pointer2 = JSON.parse(await fs.readFile(path.join(dataRoot, 'updates', 'current.json'), 'utf8'));
  assert.equal(pointer2.version, '0.25.3'); assert.equal(pointer2.root, '/base');
  const store = JSON.parse(await fs.readFile(
    path.join(dataRoot, 'logs', 'startup', 'windows-update-action.json'), 'utf8'));
  assert.equal(store.receipts.find(r=>r.requestId==='activation-fixture-2').state, 'FAILED');
});

test('real signed fixture: helper may finish before old runtime returns, same receipt survives, no replay',async t=>{
 const dataRoot=await fs.mkdtemp(path.join(os.tmpdir(),'jaco-signed-helper-race-'));t.after(()=>fs.rm(dataRoot,{recursive:true,force:true}));
 let stops=0,starts=0;
 const signed=createSignedUpdateInstaller({dataRoot,installRoot:path.join(dataRoot,'base'),fetchImpl,keys:new Map([['fixture-key',publicKey]]),now:()=>now,
  extract:async(zip,dest)=>{await fs.mkdir(path.join(dest,'runtime'),{recursive:true});await fs.writeFile(path.join(dest,'runtime','release.json'),JSON.stringify({version:manifest.version,sourceCommit:manifest.sourceCommit}));},
  spawnHelper:async({planFile})=>{
   const plan=JSON.parse(await fs.readFile(planFile,'utf8'));
   const result=await runActivationPlan(plan,{stop:async()=>{stops++;},start:()=>{starts++;},verify:async({version,sourceCommit})=>({success:true,version,sourceCommit}),now:()=>now+1});
   assert.equal(result.state,'DONE');assert.equal(result.actionId,plan.actionId);
  }});
 const action=createWindowsUpdateAction({root:dataRoot,currentVersion:'0.25.3',platform:'win32',installed:true,env:{},now:()=>now,discover:async()=>({status:'available',latestVersion:manifest.version,signedAssets:assets}),installSigned:signed});
 const result=await action.install({requestId:'signed-helper-fast-01'});
 assert.equal(result.state,'DONE');assert.equal(result.versionAfter,manifest.version);
 const repeat=await action.install({requestId:'signed-helper-fast-01'});
 assert.equal(repeat.actionId,result.actionId);assert.equal(repeat.state,'DONE');assert.equal(repeat.duplicate,true);
 assert.equal(stops,1);assert.equal(starts,1);
 const store=JSON.parse(await fs.readFile(path.join(dataRoot,'logs','startup','windows-update-action.json'),'utf8'));
 assert.equal(store.receipts.filter(r=>r.requestId==='signed-helper-fast-01').length,1);
});

test('read-only exact release verification authenticates manifest, never downloads payload or restarts',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jaco-update-review-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const requests=[];let discoverCount=0,installCount=0;
 const reviewer=createSignedUpdateReviewer({fetchImpl:async url=>{requests.push(url);assert.notEqual(url,assets.payload.url);return fetchImpl(url);},keys:new Map([['fixture-key',publicKey]]),now:()=>now});
 const action=createWindowsUpdateAction({root:dir,currentVersion:'0.25.3',platform:'win32',installed:true,env:{},now:()=>now,
  discover:async()=>{discoverCount++;return {status:'available',latestVersion:'0.25.4',signedAssets:assets};},reviewSigned:reviewer,installSigned:async()=>{installCount++;throw Error('must never enter');}});
 const refused=await action.refuseRemoteInstall({expectedVersion:'0.25.4'});assert.equal(refused.state,'BLOCKED');assert.equal(refused.error,'UPDATE_LOCAL_APPROVAL_REQUIRED');assert.equal(discoverCount,0);
 const wrong=await action.review({expectedVersion:'0.25.5'});assert.equal(wrong.error,'UPDATE_VERSION_CHANGED');assert.equal(requests.length,0);
 const proof=await action.review({expectedVersion:'0.25.4'});assert.equal(proof.state,'MANIFEST_VERIFIED');assert.equal(proof.versionAfter,'0.25.3');assert.equal(proof.sha256,manifest.sha256);assert.equal(proof.sourceCommit,manifest.sourceCommit);assert.equal(proof.payloadVerified,false);assert.equal(proof.activation,'NOT_STARTED');assert.equal(installCount,0);assert.equal(requests.length,3);
 assert.deepEqual((await fs.readdir(dir)).sort(),['logs']);
 const status=await action.status();assert.equal(status.lastReceipt.state,'MANIFEST_VERIFIED');
 assert.equal(status.lastReceipt.activation,'NOT_STARTED');
 const tampered=createSignedUpdateReviewer({fetchImpl:async url=>url.endsWith('manifest.sig')?{ok:true,body:[Buffer.from('bad')]}:fetchImpl(url),keys:new Map([['fixture-key',publicKey]]),now:()=>now});
 await assert.rejects(tampered({currentVersion:'0.25.3',latestVersion:'0.25.4',signedAssets:assets}));
});
test('approved install request cannot silently drift to a newly published version or reuse ID for another version',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jaco-update-exact-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 let calls=0;
 const action=createWindowsUpdateAction({root:dir,currentVersion:'0.25.3',platform:'win32',installed:true,env:{},now:()=>now,
  discover:async()=>({status:'available',latestVersion:'0.25.5'}),installSigned:async()=>{calls++;throw Error('unexpected');}});
 const first=await action.install({requestId:'fixture-version-001',expectedVersion:'0.25.4'});assert.equal(first.error,'UPDATE_VERSION_CHANGED');assert.equal(calls,0);
 await assert.rejects(action.install({requestId:'fixture-version-001',expectedVersion:'0.25.5'}),{code:'UPDATE_REQUEST_CONFLICT'});
 assert.equal((await action.install({requestId:'fixture-version-001',expectedVersion:'0.25.4'})).duplicate,true);assert.equal(calls,0);
});
test('remote Link route can verify a release but never enter signed activation by itself',()=>{
 const source=execFileSync(process.execPath,['-e',"process.stdout.write(require('fs').readFileSync('runtime/server.ts','utf8'))"],{cwd:root,encoding:'utf8'});
 const route=source.slice(source.indexOf("app.post('/api/aura/workbench/link/update'"),source.indexOf("app.post('/api/aura/workbench/link/workspace/activate'"));
 assert.match(route,/action.review/);assert.match(route,/action.refuseRemoteInstall/);assert.doesNotMatch(route,/action.install\(/);
});
