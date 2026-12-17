// Signed auto-install: verify, stage, extract side-by-side, then hand the
// restart to a detached activation helper (this process is the old runtime
// and will be stopped by the switch). Nothing unsigned is ever downloaded
// for activation: the manifest signature is verified against the pinned
// publisher keys before the payload is fetched, and the payload bytes are
// hash-verified while staging (signedWindowsUpdate.mjs).
//
// Layout under the data root (user data itself is never touched):
//   updates/staging/<version>-<sha256>.zip   verified payload bytes
//   updates/versions/<version>/              extracted side-by-side payload
//   updates/current.json                     pointer the launcher reads
//   updates/activation-plan.json             plan for the detached helper
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { stageVerifiedWindowsUpdate, verifyUpdateManifest } from './signedWindowsUpdate.mjs';
import { trustedUpdateKeys } from './trustedUpdateKeys.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code });
const MAX_MANIFEST_BYTES = 8192;

async function fetchBounded(fetchImpl, url, maxBytes) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(30_000), redirect: 'follow' });
  if (!response.ok) throw fail('UPDATE_DOWNLOAD_FAILED', 'Download failed with HTTP ' + response.status + ' for ' + path.basename(new URL(url).pathname) + '. Nothing was installed.');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > maxBytes) throw fail('UPDATE_DOWNLOAD_TOO_LARGE', 'Download exceeded its bound. Nothing was installed.');
  return bytes;
}

/** Default extractor: Windows ships tar.exe (bsdtar). Entry names are listed
 * and rejected when absolute or escaping before anything is extracted. */
export async function extractPayloadZip(zipFile, destDir, { run = defaultRun } = {}) {
  // The Windows tar (bsdtar) reads zip files; a GNU tar earlier in PATH would not.
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const listing = await run(tar, ['-tf', zipFile]);
  for (const entry of listing.split(/\r?\n/).filter(Boolean)) {
    const name = entry.replace(/\\/g, '/');
    if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.split('/').includes('..')) {
      throw fail('UPDATE_PAYLOAD_PATH_INVALID', 'Payload contains an unsafe path. Nothing was installed.');
    }
  }
  await fs.mkdir(destDir, { recursive: true, mode: 0o700 });
  await run(tar, ['-xf', zipFile, '-C', destDir]);
}

function defaultRun(command, argv) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, { windowsHide: true });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(out)
      : reject(fail('UPDATE_EXTRACT_FAILED', command + ' exited ' + code + ': ' + err.slice(0, 200))));
  });
}

async function writeJsonAtomic(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.tmp';
  await fs.writeFile(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  await fs.rename(temp, file);
}

export async function readUpdatePointer(dataRoot) {
  try {
    const pointer = JSON.parse(await fs.readFile(path.join(dataRoot, 'updates', 'current.json'), 'utf8'));
    if (pointer?.schema === 'jaco.windows-update-pointer/v1' && typeof pointer.root === 'string' &&
        /^\d+\.\d+\.\d+$/.test(pointer.version || '')) return pointer;
  } catch { /* no pointer yet: the base installation runs */ }
  return null;
}

/**
 * Build the installSigned callback for createWindowsUpdateAction.
 * Returns { pendingRestart: true, versionAfter: currentVersion, sha256 }
 * after the verified payload is staged side-by-side and the detached
 * activation helper is spawned; the helper writes the final DONE/FAILED
 * receipt (with rollback) into the same receipt store.
 */
/** @param {{dataRoot:string, installRoot:string, fetchImpl?:Function, keys?:Map<string,any>, extract?:Function, spawnHelper?:Function, now?:()=>number}} options */
export function createSignedUpdateInstaller({
  dataRoot,
  installRoot,
  fetchImpl = fetch,
  keys = trustedUpdateKeys(),
  extract = extractPayloadZip,
  spawnHelper = defaultSpawnHelper,
  now = Date.now,
} = {}) {
  return async function installSigned({ currentVersion, latestVersion, signedAssets }) {
    if (!keys.size) {
      throw fail('UPDATE_SIGNATURE_MISSING',
        'JACO ' + latestVersion + ' is published, but this build pins no trusted update key, ' +
        'so nothing was downloaded or installed. Use the manual installer from the release page.');
    }
    if (!signedAssets?.manifest?.url || !signedAssets?.signature?.url || !signedAssets?.payload?.url) {
      throw fail('UPDATE_SIGNATURE_MISSING',
        'JACO ' + latestVersion + ' is published without a publisher-signed update manifest, ' +
        'so nothing was downloaded or installed. Use the manual installer from the release page.');
    }
    const [manifestBytes, signatureBytes, keyIdBytes] = await Promise.all([
      fetchBounded(fetchImpl, signedAssets.manifest.url, MAX_MANIFEST_BYTES),
      fetchBounded(fetchImpl, signedAssets.signature.url, 512),
      signedAssets.keyId?.url ? fetchBounded(fetchImpl, signedAssets.keyId.url, 128) : Promise.resolve(Buffer.from('')),
    ]);
    const candidate = verifyUpdateManifest({
      bytes: manifestBytes,
      signature: signatureBytes.toString('utf8').trim(),
      keyId: keyIdBytes.toString('utf8').trim(),
      trustedKeys: keys,
      currentVersion,
      now: now(),
    });
    if (candidate.version !== latestVersion) {
      throw fail('UPDATE_VERSION_MISMATCH', 'Signed manifest is for ' + candidate.version + ', discovery reported ' + latestVersion + '. Nothing was installed.');
    }
    const updatesDir = path.join(dataRoot, 'updates');
    const stagingDir = path.join(updatesDir, 'staging');
    const response = await fetchImpl(signedAssets.payload.url, { signal: AbortSignal.timeout(10 * 60_000), redirect: 'follow' });
    if (!response.ok || !response.body) {
      throw fail('UPDATE_DOWNLOAD_FAILED', 'Payload download failed with HTTP ' + response.status + '. Nothing was installed.');
    }
    // A retry after a failed attempt finds its old archive; staging never overwrites, so remove it.
    await fs.rm(path.join(stagingDir, candidate.version + '-' + candidate.sha256 + '.zip'), { force: true });
    const staged = await stageVerifiedWindowsUpdate({ candidate, chunks: response.body, updateDir: stagingDir, now });
    const zipFile = path.join(stagingDir, candidate.version + '-' + candidate.sha256 + '.zip');
    const versionRoot = path.join(updatesDir, 'versions', candidate.version);
    await fs.rm(versionRoot, { recursive: true, force: true });
    await extract(zipFile, versionRoot);
    // The extracted payload must identify itself as exactly this release.
    let release;
    try { release = JSON.parse(await fs.readFile(path.join(versionRoot, 'runtime', 'release.json'), 'utf8')); }
    catch { throw fail('UPDATE_PAYLOAD_IDENTITY_MISSING', 'Extracted payload has no release identity. Nothing was activated.'); }
    if (release.version !== candidate.version || release.sourceCommit !== candidate.sourceCommit) {
      throw fail('UPDATE_PAYLOAD_IDENTITY_MISMATCH', 'Extracted payload identity does not match the signed manifest. Nothing was activated.');
    }
    const previous = await readUpdatePointer(dataRoot);
    const plan = {
      schema: 'jaco.windows-update-activation/v1',
      at: new Date(now()).toISOString(),
      versionBefore: currentVersion,
      versionAfter: candidate.version,
      sourceCommit: candidate.sourceCommit,
      sha256: staged.sha256,
      dataRoot,
      newRoot: versionRoot,
      previousRoot: previous?.root || installRoot,
      previousVersion: previous?.version || currentVersion,
      port: Number(process.env.PORT) || 3000,
    };
    const planFile = path.join(updatesDir, 'activation-plan.json');
    await writeJsonAtomic(planFile, plan);
    await spawnHelper({ planFile, newRoot: versionRoot });
    return { pendingRestart: true, versionAfter: currentVersion, sha256: staged.sha256 };
  };
}

function defaultSpawnHelper({ planFile, newRoot }) {
  const node = path.join(newRoot, 'tools', 'node', 'node.exe');
  const helper = path.join(newRoot, 'runtime', 'src', 'server', 'updates', 'activateSignedUpdate.mjs');
  const child = spawn(node, [helper, planFile], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
}
