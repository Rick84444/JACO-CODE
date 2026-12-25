
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { backgroundUpdateCheckEnabled, createWindowsUpdateObserver, readWindowsUpdateObservation } from '../../agents/lib/windows-update-observer.mjs';
import { createWindowsUpdateAction } from '../../runtime/src/server/updates/windowsUpdateAction.mjs';
import { stageVerifiedWindowsUpdate, verifyUpdateManifest, verifyUpdatePayload } from '../../runtime/src/server/updates/signedWindowsUpdate.mjs';

const now = 1800000000000;
const data = Buffer.from('fake payload, never executable');
const manifest = {
  schema: 'jaco.windows-auto-update/v1', channel: 'stable', platform: 'win32-x64',
  version: '0.25.2', sourceCommit: 'a'.repeat(40), file: 'JACO-Payload-0.25.2-win-x64.zip',
  sha256: createHash('sha256').update(data).digest('hex'), bytes: data.length, issuedAt: now, expiresAt: now + 60_000,
};
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const signed = (overrides = {}) => {
  const bytes = Buffer.from(JSON.stringify({ ...manifest, ...overrides }));
  return { bytes, signature: sign(null, bytes, privateKey).toString('base64url'), keyId: 'fixture-key',
    trustedKeys: new Map([['fixture-key', publicKey]]), now, currentVersion: '0.25.1' };
};

test('background discovery runs only on installed Windows, and only when not opted out', async () => {
  const deny = async () => { throw Error('must not fetch'); };
  for (const flags of [{ enabled: false }, { platform: 'linux' }, { installed: false }]) {
    const observer = createWindowsUpdateObserver({ root: 'unused', discover: deny, enabled: true, installed: true, platform: 'win32', ...flags });
    assert.equal(await observer.tick('0.25.1'), null);
  }
});

test('one observation per interval, no installer URLs or execution, offline stays offline', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jaco-update-observer-'));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  let at = now, calls = 0;
  const observer = createWindowsUpdateObserver({ root, enabled: true, installed: true, platform: 'win32', now: () => at, discover: async () => {
    if (++calls === 2) throw Error('offline');
    return { status: 'available', latestVersion: '0.25.2', installer: { url: 'https://example.invalid' } };
  } });
  const a = observer.tick('0.25.1'), b = observer.tick('0.25.1');
  assert.equal(a, b);
  assert.equal((await a).status, 'available');
  assert.equal(await observer.tick('0.25.1'), null);
  const projected = await readWindowsUpdateObservation(root, '0.25.1', { now: at });
  assert.equal(projected.status, 'available');
  assert.equal(projected.latestVersion, '0.25.2');
  assert.doesNotMatch(JSON.stringify(projected), /example|installer/);
  assert.equal(await readWindowsUpdateObservation(root, '0.25.2', { now: at }), null);
  at += 30 * 60_000;
  assert.equal((await observer.tick('0.25.1')).status, 'unreachable');
  assert.equal(calls, 2);
  assert.equal(await readWindowsUpdateObservation(root, '0.25.1', { now: at + 61 * 60_000 }), null);
});

test('only exact publisher-signed stable upgrades and their verified bytes pass', async () => {
  const candidate = verifyUpdateManifest(signed());
  const observed = await verifyUpdatePayload(candidate, [data.subarray(0, 3), data.subarray(3)], { now: () => now });
  assert.equal(observed.status, 'ARTIFACT_VERIFIED');
  assert.equal(observed.version, '0.25.2');
  await assert.rejects(verifyUpdatePayload({ ...candidate }, [data], { now: () => now }), /UNVERIFIED/);
  await assert.rejects(verifyUpdatePayload(candidate, [Buffer.from('x'.repeat(data.length))], { now: () => now }), /HASH_MISMATCH/);
  await assert.rejects(verifyUpdatePayload(candidate, [data, Buffer.from('x')], { now: () => now }), /LENGTH_MISMATCH/);
  await assert.rejects(verifyUpdatePayload(candidate, [data.subarray(3)], { now: () => now }), /LENGTH_MISMATCH/);
});

test('untrusted keys, changed bytes, expiry, prereleases and rollback candidates fail closed', () => {
  const req = signed();
  assert.throws(() => verifyUpdateManifest({ ...req, trustedKeys: new Map() }), /KEY_NOT_TRUSTED/);
  assert.throws(() => verifyUpdateManifest({ ...req, bytes: Buffer.concat([req.bytes, Buffer.from(' ')]) }), /SIGNATURE_INVALID/);
  assert.throws(() => verifyUpdateManifest({ ...req, now: now + 60_000 }), /EXPIRED/);
  assert.throws(() => verifyUpdateManifest({ ...req, currentVersion: '0.25.2' }), /NOT_NEWER/);
  assert.throws(() => verifyUpdateManifest(signed({ channel: 'preview' })), /MANIFEST_INVALID/);
  assert.throws(() => verifyUpdateManifest(signed({ file: '../node.exe' })), /MANIFEST_INVALID/);
});

test('staging writes only exact verified bytes, refuses overwrite and leaves no failed artifact', async t => {
  // Hosted Windows may expose its temporary directory through a junction. The
  // updater takes the actual physical path of its own fixed staging directory.
  const updateDir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'jaco-update-stage-'));
  t.after(() => fs.rm(updateDir, { recursive: true, force: true }));
  const candidate = verifyUpdateManifest(signed());
  const clock = () => now;
  const put = chunks => stageVerifiedWindowsUpdate({ candidate, chunks, updateDir, now: clock });
  await assert.rejects(put([data, Buffer.from('x')]), /LENGTH_MISMATCH/);
  assert.deepEqual(await fs.readdir(updateDir), []);
  const staged = await put([data.subarray(0, 3), data.subarray(3)]);
  const alias = path.join(updateDir, 'linked-stage');
  const target = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'jaco-update-link-target-'));
  t.after(() => fs.rm(target, { recursive: true, force: true }));
  await fs.symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    await assert.rejects(stageVerifiedWindowsUpdate({ candidate, chunks: [data], updateDir: alias, now: clock }), /STAGE_PATH_INVALID/);
    // No directory may be created through an alias even when the child is absent.
    await assert.rejects(stageVerifiedWindowsUpdate({ candidate, chunks: [data], updateDir: path.join(alias,'missing-child'), now: clock }), /STAGE_PATH_INVALID/);
    assert.deepEqual(await fs.readdir(target), []);
  } finally { await fs.unlink(alias); }
  const name = candidate.version + '-' + candidate.sha256 + '.zip';
  assert.equal(staged.status, 'STAGED_NOT_ACTIVATED');
  assert.deepEqual(await fs.readFile(path.join(updateDir, name)), data);
  await assert.rejects(put([data]), { code: 'EEXIST' });
  assert.deepEqual(await fs.readdir(updateDir), [name]);
});

test('background discovery is on by default and opt-out is explicit', () => {
  for (const env of [{}, { JACO_WINDOWS_BACKGROUND_UPDATE_CHECK: '1' }, { JACO_WINDOWS_BACKGROUND_UPDATE_CHECK: '' }]) {
    assert.equal(backgroundUpdateCheckEnabled(env), true);
  }
  for (const value of ['0', 'false', 'off', 'no', ' OFF ']) {
    assert.equal(backgroundUpdateCheckEnabled({ JACO_WINDOWS_BACKGROUND_UPDATE_CHECK: value }), false);
  }
});

test('update action receipts: check, status, fail-closed install, idempotent repeat', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jaco-update-action-'));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  const available = async () => ({ success: true, status: 'available', latestVersion: '0.25.4',
    releaseUrl: 'https://github.com/Rick84444/JACO-CODE/releases/tag/v0.25.4', installer: { name: 'JACO-Setup-0.25.4-win-x64.exe' } });
  const action = createWindowsUpdateAction({ root, currentVersion: '0.25.3', env: {}, platform: 'win32', installed: true, discover: available, now: () => now });
  assert.equal((await action.status()).state, 'NO_RECEIPT_YET');
  const checked = await action.check();
  assert.equal(checked.state, 'CHECKED');
  assert.equal(checked.versionBefore, '0.25.3'); assert.equal(checked.versionAfter, '0.25.3');
  assert.equal(checked.latestVersion, '0.25.4'); assert.equal(checked.backgroundDiscovery, 'on');
  // No signed manifest/trusted key in this build: exact refusal, nothing installed, receipt persisted.
  const refused = await action.install({ requestId: 'req-update-0001', chat: 'test' });
  assert.equal(refused.state, 'FAILED'); assert.equal(refused.error, 'UPDATE_SIGNATURE_MISSING');
  assert.equal(refused.versionBefore, '0.25.3'); assert.equal(refused.versionAfter, '0.25.3');
  assert.match(refused.message, /nothing was downloaded or installed/);
  const repeat = await action.install({ requestId: 'req-update-0001' });
  assert.equal(repeat.duplicate, true); assert.equal(repeat.actionId, refused.actionId);
  const status = await action.status();
  assert.equal(status.lastReceipt.actionId, refused.actionId);
  assert.equal(status.backgroundDiscovery, 'on');
});

test('update action: already current, discovery failure and signed install verify the version after', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jaco-update-action2-'));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  const base = { root, currentVersion: '0.25.3', env: { JACO_WINDOWS_BACKGROUND_UPDATE_CHECK: '0' }, platform: 'win32', installed: true, now: () => now };
  const current = createWindowsUpdateAction({ ...base, discover: async () => ({ success: true, status: 'current', latestVersion: '0.25.3' }) });
  const already = await current.install({ requestId: 'req-update-0002' });
  assert.equal(already.state, 'ALREADY_CURRENT'); assert.equal(already.backgroundDiscovery, 'off');
  const offline = createWindowsUpdateAction({ ...base, discover: async () => { throw Error('socket closed'); } });
  const failed = await offline.check();
  assert.equal(failed.state, 'FAILED'); assert.equal(failed.error, 'UPDATE_CHECK_UNREACHABLE');
  assert.match(failed.message, /socket closed/);
  const available = async () => ({ success: true, status: 'available', latestVersion: '0.25.4' });
  const signed = createWindowsUpdateAction({ ...base, discover: available,
    installSigned: async ({ latestVersion }) => ({ versionAfter: latestVersion, sha256: 'a'.repeat(64) }) });
  const done = await signed.install({ requestId: 'req-update-0003' });
  assert.equal(done.state, 'DONE'); assert.equal(done.versionBefore, '0.25.3'); assert.equal(done.versionAfter, '0.25.4');
  const unverified = createWindowsUpdateAction({ ...base, discover: available,
    installSigned: async () => ({ versionAfter: '0.25.3' }) });
  const bad = await unverified.install({ requestId: 'req-update-0004' });
  assert.equal(bad.state, 'FAILED'); assert.equal(bad.error, 'UPDATE_VERSION_NOT_VERIFIED'); assert.equal(bad.versionAfter, '0.25.3');
});
