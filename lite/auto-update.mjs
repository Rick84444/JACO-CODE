// Installed JACO Lite updates itself. A newer latest.json is used only when its exact bytes carry a signature
// from a pinned publisher key; the bundled installer then stages that build (SHA-256 checked) next to the
// running one, which is checked with --check and rolled back if it does not pass. It is used from the next
// start, so a running session is never interrupted. JACO_AUTO_UPDATE=0 turns this off.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createPublicKey, verify } from 'node:crypto';
import { trustedUpdateKeys } from '../runtime/src/server/updates/trustedUpdateKeys.mjs';

const INTERVAL_MS = 6 * 3600_000;
const STALE_LOCK_MS = 3600_000;
const BASE_URL = 'https://jacocode.com/download';
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return null; } };

export function verifyLatest({ bytes, signature, keyId, keys }) {
  const pin = keys.get(keyId);
  if (!pin || !/^[A-Za-z0-9_-]{86}$/.test(signature)) return null;
  try {
    const key = typeof pin === 'object' && pin.type === 'public' ? pin : createPublicKey(pin);
    if (key.asymmetricKeyType !== 'ed25519' || !verify(null, bytes, key, Buffer.from(signature, 'base64url'))) return null;
    const latest = JSON.parse(bytes.toString('utf8'));
    return latest?.schema === 'jaco.lite-latest/v1' ? latest : null;
  } catch { return null; }
}

function run(command, args, env) {
  return new Promise(resolve => {
    const child = spawn(command, args, { env, stdio: 'ignore', windowsHide: true });
    const timer = setTimeout(() => child.kill(), 30 * 60_000);
    child.on('error', () => { clearTimeout(timer); resolve(1); });
    child.on('close', code => { clearTimeout(timer); resolve(code ?? 1); });
  });
}

export async function autoUpdateOnce({ installDir, env = process.env, platform = process.platform, fetchImpl = fetch,
  keys = trustedUpdateKeys(), runner = run, execPath = process.execPath, now = Date.now } = {}) {
  const home = env.JACO_LITE_HOME && path.resolve(env.JACO_LITE_HOME);
  if (!home || !keys.size) return { state: 'UNSUPPORTED' };
  const release = readJson(path.join(installDir, 'release.json'));
  const windows = platform === 'win32';
  const script = path.join(installDir, 'installer', windows ? 'install.ps1' : 'install.sh');
  if (!release || !fs.existsSync(script)) return { state: 'UNSUPPORTED' };

  const base = String(env.JACO_LITE_BASE_URL || BASE_URL).replace(/\/+$/, '');
  const get = async (name, limit) => {
    const response = await fetchImpl(base + '/' + name, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    return bytes.length <= limit ? bytes : null;
  };
  const [bytes, signature, keyId] = await Promise.all([get('latest.json', 65536), get('latest.json.sig', 512), get('latest.json.keyid', 128)]);
  if (!bytes || !signature || !keyId) return { state: 'UNSIGNED' };
  const latest = verifyLatest({ bytes, signature: signature.toString('utf8').trim(), keyId: keyId.toString('utf8').trim(), keys });
  if (!latest) return { state: 'SIGNATURE_INVALID' };

  // Built later than the running build, never a downgrade.
  const had = Date.parse(release.builtAt), has = Date.parse(latest.builtAt);
  if (!Number.isFinite(had) || !Number.isFinite(has) || has <= had) return { state: 'CURRENT' };
  const installed = readJson(path.join(home, 'install.json'));
  const kind = windows ? 'windows' : installed?.kind === 'android' || env.TERMUX_VERSION ? 'android' : 'universal';
  const entry = latest.files?.[kind];
  if (!/^[a-f0-9]{64}$/.test(entry?.sha256 || '')) return { state: 'NO_DOWNLOAD_LISTED' };
  if (installed?.sha256 === entry.sha256) return { state: 'STAGED', version: latest.version };
  // A build that was staged once is not forced back after a rollback.
  const stateFile = path.join(home, 'auto-update.json');
  const attempted = readJson(stateFile)?.attempted || [];
  if (attempted.includes(entry.sha256)) return { state: 'SKIPPED', version: latest.version };

  const lock = path.join(home, 'auto-update.lock');
  try { if (now() - fs.statSync(lock).mtimeMs > STALE_LOCK_MS) fs.rmSync(lock, { force: true }); } catch { /* no lock */ }
  try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); } catch { return { state: 'ALREADY_RUNNING' }; }
  try {
    const childEnv = { ...env, JACO_LITE_HOME: home, JACO_LITE_ACTION: 'update', JACO_LITE_EXPECTED_SHA256: entry.sha256,
      JACO_LITE_NO_MODIFY_PATH: '1', JACO_LITE_NO_SHORTCUT: '1' };
    // A module path inherited from PowerShell 7 makes Windows PowerShell load modules it cannot use (Get-FileHash).
    if (windows) for (const key of Object.keys(childEnv)) if (/^psmodulepath$/i.test(key)) delete childEnv[key];
    const shell = windows ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script]] : ['sh', [script]];
    if (await runner(shell[0], shell[1], childEnv) !== 0) return { state: 'FAILED', version: latest.version };
    fs.writeFileSync(stateFile, JSON.stringify({ attempted: [...attempted, entry.sha256].slice(-20) }) + '\n');
    if (await runner(execPath, [path.join(home, 'current', 'start.mjs'), '--check'], childEnv) !== 0) {
      const back = windows ? [shell[0], shell[1], { ...childEnv, JACO_LITE_ACTION: 'rollback' }]
        : ['sh', [path.join(home, 'bin', 'jaco-lite'), 'rollback'], childEnv];
      const rolledBack = await runner(...back) === 0;
      return { state: rolledBack ? 'ROLLED_BACK' : 'ROLLBACK_FAILED', version: latest.version };
    }
    return { state: 'STAGED', version: latest.version, updated: true };
  } finally { fs.rmSync(lock, { force: true }); }
}

export function startAutoUpdate({ installDir, env, out, fallback, once = autoUpdateOnce }) {
  let told = '';
  const tick = async () => {
    let result;
    try { result = await once({ installDir, env }); } catch { return; }
    if (result.version && told !== result.version + result.state) {
      told = result.version + result.state;
      if (result.state === 'STAGED') out(`JACO Lite ${result.version} is downloaded and verified. It is used from the next start.`);
      if (result.state === 'ROLLED_BACK') out(`JACO Lite ${result.version} did not pass its self-check; kept the current build.`);
      if (result.state === 'ROLLBACK_FAILED') out(`JACO Lite ${result.version} did not pass its self-check. Run: jaco-lite rollback`);
      if (result.state === 'FAILED') out('JACO Lite could not download the update; it tries again later.');
    }
    // Without a signature there is nothing to install by itself; say that a newer build exists instead.
    if (['UNSIGNED', 'UNSUPPORTED', 'SIGNATURE_INVALID'].includes(result.state) && !told) { told = result.state; await fallback?.(); }
  };
  void tick();
  setInterval(tick, INTERVAL_MS).unref();
}
