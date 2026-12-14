
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createWindowsUpdateObserver, readWindowsUpdateObservation } from '../../agents/lib/windows-update-observer.mjs';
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

test('background discovery is off unless installed Windows opts in', async () => {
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
    assert.deepEqual(await fs.readdir(target), []);
  } finally { await fs.unlink(alias); }
  const name = candidate.version + '-' + candidate.sha256 + '.zip';
  assert.equal(staged.status, 'STAGED_NOT_ACTIVATED');
  assert.deepEqual(await fs.readFile(path.join(updateDir, name)), data);
  await assert.rejects(put([data]), { code: 'EEXIST' });
  assert.deepEqual(await fs.readdir(updateDir), [name]);
});
