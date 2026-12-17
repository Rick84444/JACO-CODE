// Automatic updates: the signing bootstrap, the idle and retry rules that decide when Windows restarts into a
// new build, the signed Lite path, and (on Windows) the real installer, tar, PowerShell and VBScript pieces.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { autoUpdateOnce, startAutoUpdate, verifyLatest } from '../../lite/auto-update.mjs';
import { attemptState, createAutoInstaller } from '../../runtime/src/server/updates/autoInstall.mjs';
import { createIdleTracker } from '../../runtime/src/server/updates/idleTracker.mjs';
import { pruneOldVersions } from '../../runtime/src/server/updates/activateSignedUpdate.mjs';
import { createSignedUpdateInstaller } from '../../runtime/src/server/updates/signedUpdateInstall.mjs';
import { verifyUpdateManifest } from '../../runtime/src/server/updates/signedWindowsUpdate.mjs';
import { setupUpdateKey } from '../../scripts/setup-update-key.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const onWindows = process.platform === 'win32';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const keys = new Map([['test-key', publicKey]]);
const signed = bytes => sign(null, bytes, privateKey).toString('base64url');
const temp = (t, name) => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), name)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('key bootstrap hands the private key only to the secret and pins the matching public key', t => {
  const pinFile = path.join(temp(t, 'jaco-pin-'), 'keys.mjs');
  fs.writeFileSync(pinFile, 'const PINNED = [\n];\nexport const pins = PINNED;\n');
  assert.throws(() => setupUpdateKey({ keyId: 'k1', pinFile, setSecret: () => { throw new Error('gh failed'); } }), /gh failed/);
  assert.doesNotMatch(fs.readFileSync(pinFile, 'utf8'), /k1/, 'no pin without a stored secret');
  let secret = '';
  setupUpdateKey({ keyId: 'k1', pinFile, setSecret: pem => { secret = pem; } });
  const source = fs.readFileSync(pinFile, 'utf8');
  assert.doesNotMatch(source, /PRIVATE KEY/);
  const pinned = JSON.parse(/publicKeyPem: ("[^"]+")/.exec(source)[1]);
  assert.equal(createPublicKey(createPrivateKey(secret)).export({ type: 'spki', format: 'pem' }), pinned);
  assert.throws(() => setupUpdateKey({ keyId: 'k1', pinFile, setSecret: () => {} }), { code: 'KEY_ID_ALREADY_PINNED' });
});

test('the signing script signs latest.json and a payload manifest that stays valid for months', t => {
  const dir = temp(t, 'jaco-sign-');
  const latest = path.join(dir, 'latest.json');
  fs.writeFileSync(latest, JSON.stringify({ schema: 'jaco.lite-latest/v1', builtAt: '2027-01-01T00:00:00.000Z' }));
  const env = { ...process.env, JACO_UPDATE_SIGNING_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  const script = path.join(root, 'scripts/sign-windows-update.mjs');
  execFileSync(process.execPath, [script, '--latest', latest, '--key-id', 'test-key'], { env });
  const bytes = fs.readFileSync(latest), signature = fs.readFileSync(latest + '.sig', 'utf8').trim();
  assert.equal(verifyLatest({ bytes, signature, keyId: 'test-key', keys }).schema, 'jaco.lite-latest/v1');
  assert.equal(verifyLatest({ bytes: Buffer.concat([bytes, Buffer.from(' ')]), signature, keyId: 'test-key', keys }), null);
  assert.equal(verifyLatest({ bytes, signature, keyId: 'other', keys }), null);

  const zip = path.join(dir, 'JACO-Payload-9.0.0-win-x64.zip');
  fs.writeFileSync(zip, 'payload');
  execFileSync(process.execPath, [script, '--payload', zip, '--version', '9.0.0', '--source-commit', 'a'.repeat(40), '--key-id', 'test-key', '--out-dir', dir], { env });
  const manifest = { bytes: fs.readFileSync(zip.replace(/zip$/, 'manifest.json')), signature: fs.readFileSync(zip.replace(/zip$/, 'manifest.sig'), 'utf8').trim(), keyId: 'test-key', trustedKeys: keys, currentVersion: '1.0.0' };
  assert.equal(verifyUpdateManifest({ ...manifest, now: Date.now() + 300 * 86400_000 }).version, '9.0.0');
  assert.throws(() => verifyUpdateManifest({ ...manifest, now: Date.now() + 366 * 86400_000 }), { code: 'UPDATE_MANIFEST_EXPIRED' });
});

test('idle only after a quiet period with no running request or mission; unknown is busy', () => {
  let clock = 0;
  const tracker = createIdleTracker({ now: () => clock, quietMs: 100 });
  clock = 200;
  assert.equal(tracker.status().idle, true);
  assert.equal(tracker.status(() => 1).reason, 'MISSION_RUNNING');
  assert.equal(tracker.status(() => { throw new Error('db'); }).reason, 'MISSIONS_UNKNOWN');
  const res = new EventEmitter();
  tracker.middleware({ method: 'GET', originalUrl: '/api/aura/plan' }, new EventEmitter(), () => {});
  assert.equal(tracker.status().idle, true, 'reads never block');
  tracker.middleware({ method: 'POST', originalUrl: '/api/aura/chat/session/messages' }, res, () => {});
  clock = 1000;
  assert.equal(tracker.status().reason, 'REQUEST_RUNNING', 'a long streaming answer is not idle');
  res.emit('finish'); res.emit('close');
  assert.equal(tracker.status().reason, 'RECENT_ACTIVITY');
  clock = 1101;
  assert.equal(tracker.status().idle, true);
});

test('retry rules: never back into a rolled-back version, bounded retries otherwise', () => {
  const at = ms => new Date(ms).toISOString();
  const r = (state, ms, extra = {}) => ({ action: 'install', latestVersion: '2.0.0', state, at: at(ms), ...extra });
  const hour = 3600_000;
  assert.equal(attemptState([], '2.0.0', 0), 'READY');
  assert.equal(attemptState([r('FAILED', 0, { rollback: 'VERIFIED' })], '2.0.0', 100 * hour), 'BLOCKED_ROLLED_BACK');
  assert.equal(attemptState([r('RESTARTING', 0)], '2.0.0', 60_000), 'RESTARTING');
  assert.equal(attemptState([r('FAILED', 0)], '2.0.0', hour), 'WAITING');
  assert.equal(attemptState([r('FAILED', 0)], '2.0.0', 7 * hour), 'READY');
  assert.equal(attemptState([r('FAILED', 0), r('FAILED', 1), r('RESTARTING', 2)], '2.0.0', 100 * hour), 'BLOCKED_ATTEMPTS');
  assert.equal(attemptState([r('FAILED', 0, { rollback: 'VERIFIED' })], '2.0.1', hour), 'READY', 'the next version is tried');
});

test('Windows auto-install acts only when enabled, pinned, available and idle', async t => {
  const dataRoot = temp(t, 'jaco-auto-');
  let installs = 0, idle = false;
  const options = {
    dataRoot, installRoot: dataRoot, currentVersion: '1.0.0', platform: 'win32', keys, env: {},
    observe: async () => ({ status: 'available', latestVersion: '2.0.0' }),
    fetchImpl: async url => { assert.match(url, /127\.0\.0\.1:3111\/api\/runtime\/idle$/); return { ok: true, json: async () => ({ idle }) }; },
    port: () => 3111,
    action: { install: async () => { installs += 1; return { state: 'RESTARTING' }; } },
  };
  const tick = extra => createAutoInstaller({ ...options, ...extra }).tick();
  assert.equal((await tick()).state, 'BUSY');
  idle = true;
  assert.equal((await tick({ env: { JACO_AUTO_UPDATE: '0' } })).state, 'DISABLED');
  assert.equal((await tick({ keys: new Map() })).state, 'UNSUPPORTED');
  assert.equal((await tick({ observe: async () => ({ status: 'current' }) })).state, 'NOTHING_NEW');
  assert.equal((await tick({ fetchImpl: async () => { throw new Error('runtime down'); } })).state, 'BUSY');
  assert.equal(installs, 0);
  assert.equal((await tick()).state, 'RESTARTING');
  assert.equal(installs, 1);
  fs.mkdirSync(path.join(dataRoot, 'logs', 'startup'), { recursive: true });
  fs.writeFileSync(path.join(dataRoot, 'logs', 'startup', 'windows-update-action.json'), 'not json');
  await assert.rejects(tick(), SyntaxError, 'an unreadable history never installs');
  assert.equal(installs, 1);
});

test('a verified activation removes older payloads but keeps the running and the previous one', async t => {
  const dataRoot = temp(t, 'jaco-prune-');
  const dir = version => path.join(dataRoot, 'updates', 'versions', version);
  for (const version of ['1.0.1', '1.0.2', '1.0.3']) fs.mkdirSync(dir(version), { recursive: true });
  await pruneOldVersions({ dataRoot, newRoot: dir('1.0.3'), previousRoot: dir('1.0.2') });
  assert.deepEqual(fs.readdirSync(path.join(dataRoot, 'updates', 'versions')).sort(), ['1.0.2', '1.0.3']);
});

test('a real zip payload is verified, extracted with the system tar, and a retry does not trip on the old archive', { skip: !onWindows }, async t => {
  const work = temp(t, 'jaco-real-');
  const commit = 'c'.repeat(40);
  fs.mkdirSync(path.join(work, 'payload', 'runtime'), { recursive: true });
  fs.writeFileSync(path.join(work, 'payload', 'runtime', 'release.json'), JSON.stringify({ version: '2.0.0', sourceCommit: commit }));
  const zip = path.join(work, 'JACO-Payload-2.0.0-win-x64.zip');
  execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-cf', zip, '-C', path.join(work, 'payload'), '.']);
  const payload = fs.readFileSync(zip), now = Date.now();
  const manifest = Buffer.from(JSON.stringify({ schema: 'jaco.windows-auto-update/v1', channel: 'stable', platform: 'win32-x64', version: '2.0.0',
    sourceCommit: commit, file: path.basename(zip), sha256: sha(payload), bytes: payload.length, issuedAt: now, expiresAt: now + 3600_000 }));
  const files = { manifest, signature: Buffer.from(signed(manifest)), keyId: Buffer.from('test-key'), payload };
  const plans = [];
  const install = createSignedUpdateInstaller({ dataRoot: path.join(work, 'data'), installRoot: work, keys,
    fetchImpl: async url => ({ ok: true, status: 200, arrayBuffer: async () => files[url], body: [files[url]] }),
    spawnHelper: async ({ planFile }) => plans.push(JSON.parse(fs.readFileSync(planFile, 'utf8'))) });
  const signedAssets = Object.fromEntries(Object.keys(files).map(name => [name, { url: name }]));
  for (let attempt = 0; attempt < 2; attempt++) await install({ currentVersion: '1.0.0', latestVersion: '2.0.0', signedAssets });
  assert.equal(plans.length, 2);
  assert.ok(fs.existsSync(path.join(plans[0].newRoot, 'runtime', 'release.json')));
  assert.equal(plans[0].port, 3000);
});

test('PowerShell and VBScript launchers follow the pointer only to a newer build', { skip: !onWindows }, t => {
  const work = temp(t, 'jaco-pointer-');
  const make = (name, version) => {
    const dir = path.join(work, name);
    for (const file of ['runtime/dist/server.cjs', 'tools/node/node.exe', 'agents/lib/health-guardian.mjs']) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), '');
    }
    fs.mkdirSync(path.join(dir, 'windows', 'product'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'windows', 'product', 'version.json'), JSON.stringify({ version }, null, 2));
    fs.writeFileSync(path.join(dir, 'runtime', 'release.json'), JSON.stringify({ version, sourceCommit: 'd'.repeat(40) }));
    return dir;
  };
  const base = make('base', '1.2.0');
  const launcher = fs.readFileSync(path.join(root, 'windows/product/Start-JACO.ps1'), 'utf8');
  const block = launcher.slice(launcher.indexOf('try {'), launcher.indexOf('$Node = Join-Path'));
  const vbs = fs.readFileSync(path.join(root, 'windows/product/JACO-guardian-launch.vbs'), 'utf8');
  const versionOf = vbs.slice(vbs.indexOf('Function VersionOf'));
  const probe = path.join(work, 'probe.ps1');
  fs.writeFileSync(probe, `param($Base, $Data)\n$InstallRoot = $Base\n$DataRoot = $Data\n${block}\nWrite-Output $InstallRoot\n`);
  for (const [version, followed] of [['1.10.0', true], ['1.2.0', false], ['1.1.9', false]]) {
    const next = make('next-' + version, version);
    const data = path.join(work, 'data-' + version);
    fs.mkdirSync(path.join(data, 'updates'), { recursive: true });
    fs.writeFileSync(path.join(data, 'updates', 'current.json'), JSON.stringify({ version, root: next }));
    const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', probe, base, data], { encoding: 'utf8' }).trim();
    assert.equal(path.basename(out), followed ? path.basename(next) : 'base', 'PowerShell ' + version);
    const script = path.join(work, 'probe.vbs');
    fs.writeFileSync(script, `Dim fso\nSet fso = CreateObject("Scripting.FileSystemObject")\nWScript.Echo CStr(VersionOf(WScript.Arguments(0)) > VersionOf(WScript.Arguments(1)))\n${versionOf}`);
    const answer = execFileSync('cscript.exe', ['//nologo', script, next, base], { encoding: 'utf8' }).trim();
    assert.match(answer, followed ? /^(True|Sant|-1)$/i : /^(False|Falskt|0)$/i, 'VBScript ' + version);
  }
});

function liteFixture(t, { builtAt = '2027-01-02T00:00:00.000Z' } = {}) {
  const home = temp(t, 'jaco-lite-home-'), installDir = temp(t, 'jaco-lite-build-');
  fs.writeFileSync(path.join(installDir, 'release.json'), JSON.stringify({ builtAt: '2027-01-01T00:00:00.000Z' }));
  fs.mkdirSync(path.join(installDir, 'installer'));
  for (const file of ['install.ps1', 'install.sh']) fs.copyFileSync(path.join(root, 'lite', file), path.join(installDir, 'installer', file));
  const entry = { file: 'jaco-lite-windows.zip', sha256: 'e'.repeat(64) };
  const latest = Buffer.from(JSON.stringify({ schema: 'jaco.lite-latest/v1', version: '2.0.0', builtAt, files: { windows: entry, universal: entry } }));
  const files = { 'latest.json': latest, 'latest.json.sig': Buffer.from(signed(latest) + '\n'), 'latest.json.keyid': Buffer.from('test-key\n') };
  const fetchImpl = async url => { const body = files[url.split('/').pop()]; return { ok: Boolean(body), arrayBuffer: async () => body }; };
  return { home, installDir, files, options: { installDir, env: { JACO_LITE_HOME: home }, fetchImpl, keys, platform: 'win32' } };
}

test('Lite stages a signed newer build once, checks it, and pins the installer to the signed checksum', async t => {
  const f = liteFixture(t), calls = [];
  const runner = async (command, args, env) => { calls.push({ command, args, env }); return 0; };
  assert.equal((await autoUpdateOnce({ ...f.options, env: { ...f.options.env, PSModulePath: 'C:\\pwsh7\\Modules' }, runner })).state, 'STAGED');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].env.PSModulePath, undefined, 'Windows PowerShell must not inherit the PowerShell 7 module path');
  assert.equal(calls[0].env.JACO_LITE_EXPECTED_SHA256, 'e'.repeat(64));
  assert.equal(calls[0].env.JACO_LITE_ACTION, 'update');
  assert.equal(calls[1].args.at(-1), '--check');
  assert.equal((await autoUpdateOnce({ ...f.options, runner })).state, 'SKIPPED', 'a rolled back build is not forced back');
  assert.equal(calls.length, 2);
});

test('Lite installs nothing without a valid signature, never downgrades, and rolls back a build that fails its check', async t => {
  let runs = 0;
  const runner = async () => { runs += 1; return 0; };
  const forged = liteFixture(t);
  forged.files['latest.json'] = Buffer.from(forged.files['latest.json'].toString().replace('2.0.0', '6.6.6'));
  assert.equal((await autoUpdateOnce({ ...forged.options, runner })).state, 'SIGNATURE_INVALID');
  const unsigned = liteFixture(t);
  delete unsigned.files['latest.json.sig'];
  assert.equal((await autoUpdateOnce({ ...unsigned.options, runner })).state, 'UNSIGNED');
  const old = liteFixture(t, { builtAt: '2026-01-01T00:00:00.000Z' });
  assert.equal((await autoUpdateOnce({ ...old.options, runner })).state, 'CURRENT');
  assert.equal(runs, 0);
  const broken = liteFixture(t), actions = [];
  const result = await autoUpdateOnce({ ...broken.options, runner: async (command, args, env) => { actions.push(env.JACO_LITE_ACTION); return args.includes('--check') ? 1 : 0; } });
  assert.equal(result.state, 'ROLLED_BACK');
  assert.deepEqual(actions, ['update', 'update', 'rollback']);
});

test('without a signature Lite still tells the operator that a newer build exists', async () => {
  let told = 0;
  startAutoUpdate({ installDir: '.', env: {}, out: () => {}, fallback: async () => { told += 1; }, once: async () => ({ state: 'UNSIGNED' }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(told, 1);
});

test('the real Windows installer: install, sign a newer build, update itself, and refuse a swapped build', { skip: !onWindows }, async t => {
  const work = temp(t, 'jaco-e2e-'), home = path.join(work, 'home');
  const tar = path.join(process.env.SystemRoot, 'System32', 'tar.exe');
  const files = {};
  const publish = (version, builtAt) => {
    const top = path.join(work, 'stage-' + version, 'jaco-lite');
    fs.mkdirSync(path.join(top, 'installer'), { recursive: true });
    fs.writeFileSync(path.join(top, 'start.mjs'), `console.log('${version}');\n`);
    fs.writeFileSync(path.join(top, 'release.json'), JSON.stringify({ builtAt }));
    for (const file of ['install.ps1', 'install.sh']) fs.copyFileSync(path.join(root, 'lite', file), path.join(top, 'installer', file));
    const zip = path.join(work, version + '.zip');
    execFileSync(tar, ['-a', '-cf', zip, '-C', path.dirname(top), 'jaco-lite']);
    const bytes = fs.readFileSync(zip);
    const latest = Buffer.from(JSON.stringify({ schema: 'jaco.lite-latest/v1', version, builtAt,
      files: { windows: { file: 'jaco-lite-windows.zip', bytes: bytes.length, sha256: sha(bytes) } } }, null, 2));
    Object.assign(files, { 'jaco-lite-windows.zip': bytes, 'latest.json': latest, 'latest.json.sig': Buffer.from(signed(latest)), 'latest.json.keyid': Buffer.from('test-key') });
  };
  const server = http.createServer((req, res) => { const body = files[req.url.slice(1)]; res.statusCode = body ? 200 : 404; res.end(body); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const env = { ...process.env, JACO_LITE_HOME: home, JACO_LITE_BASE_URL: `http://127.0.0.1:${server.address().port}`, JACO_LITE_NO_MODIFY_PATH: '1', JACO_LITE_NO_SHORTCUT: '1' };
  delete env.JACO_LITE_ACTION; delete env.JACO_LITE_EXPECTED_SHA256;
  for (const key of Object.keys(env)) if (/^psmodulepath$/i.test(key)) delete env[key];
  // asynchronous: the release server above answers from this process
  const { spawn } = await import('node:child_process');
  const installer = extra => new Promise(resolve => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'lite', 'install.ps1')], { env: { ...env, ...extra }, windowsHide: true });
    let out = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { out += d; });
    child.on('close', code => resolve({ code, out }));
  });
  const installed = () => spawnSync(process.execPath, [path.join(home, 'current', 'start.mjs')], { encoding: 'utf8' }).stdout.trim();

  publish('1.0.0', '2027-01-01T00:00:00.000Z');
  const first = await installer();
  assert.equal(first.code, 0, first.out);
  assert.equal(installed(), '1.0.0');

  publish('2.0.0', '2027-01-02T00:00:00.000Z');
  const current = fs.realpathSync(path.join(home, 'current'));
  const result = await autoUpdateOnce({ installDir: current, env, keys });
  assert.equal(result.state, 'STAGED', JSON.stringify(result));
  assert.equal(installed(), '2.0.0');
  assert.ok(fs.existsSync(path.join(current, 'start.mjs')), 'the running build is left in place');

  publish('3.0.0', '2027-01-03T00:00:00.000Z');
  const refused = await installer({ JACO_LITE_ACTION: 'update', JACO_LITE_EXPECTED_SHA256: '0'.repeat(64) });
  assert.equal(refused.code, 1, refused.out);
  assert.match(refused.out, /no longer names the signed build/);
  assert.equal(installed(), '2.0.0');
});
