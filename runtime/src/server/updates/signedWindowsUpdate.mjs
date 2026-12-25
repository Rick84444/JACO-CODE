// Pure verification primitives for the future separately installed Windows updater.
// Never fetch a signing key from a manifest and never execute or unpack a candidate here.
import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { compareReleaseVersions } from './githubRelease.mjs';

const maxBytes = 1024 * 1024 * 1024;
const sha = /^[a-f0-9]{64}$/;
const versionPattern = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const verified = new WeakSet();
const refuse = code => { throw Object.assign(new Error(code), { code }); };
const validVersion = v => typeof v === 'string' && versionPattern.test(v);

export function verifyUpdateManifest({ bytes, signature, keyId, trustedKeys, currentVersion, now = Date.now() }) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 8192 || !/^[A-Za-z0-9_.-]{1,64}$/.test(keyId) ||
      typeof signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(signature)) refuse('UPDATE_MANIFEST_INVALID');
  const pin = trustedKeys instanceof Map ? trustedKeys.get(keyId) : null;
  if (!pin) refuse('UPDATE_KEY_NOT_TRUSTED');
  let key;
  try { key = typeof pin === 'object' && pin.type === 'public' ? pin : createPublicKey(pin); }
  catch { refuse('UPDATE_KEY_NOT_TRUSTED'); }
  const sig = Buffer.from(signature, 'base64url');
  if (key.asymmetricKeyType !== 'ed25519' || sig.toString('base64url') !== signature ||
      !verify(null, bytes, key, sig)) refuse('UPDATE_SIGNATURE_INVALID');
  let m;
  try { m = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { refuse('UPDATE_MANIFEST_INVALID'); }
  if (m?.schema !== 'jaco.windows-auto-update/v1' || m.channel !== 'stable' || m.platform !== 'win32-x64' ||
      !validVersion(currentVersion) || !validVersion(m.version) || !/^[a-f0-9]{40}$/.test(m.sourceCommit) ||
      m.file !== 'JACO-Payload-' + m.version + '-win-x64.zip' || !Number.isSafeInteger(m.bytes) || m.bytes < 1 ||
      m.bytes > maxBytes || !sha.test(m.sha256) || !Number.isSafeInteger(m.issuedAt) || !Number.isSafeInteger(m.expiresAt) ||
      m.expiresAt <= m.issuedAt || m.expiresAt - m.issuedAt > 7 * 86400_000 || !Number.isSafeInteger(now)) refuse('UPDATE_MANIFEST_INVALID');
  if (m.issuedAt > now + 5 * 60_000 || m.expiresAt <= now) refuse('UPDATE_MANIFEST_EXPIRED');
  if (compareReleaseVersions(m.version, currentVersion) !== 1) refuse('UPDATE_NOT_NEWER');
  const candidate = Object.freeze({ version: m.version, sourceCommit: m.sourceCommit, file: m.file, bytes: m.bytes,
    sha256: m.sha256, keyId, expiresAt: m.expiresAt });
  verified.add(candidate);
  return candidate;
}

export async function verifyUpdatePayload(candidate, chunks, { now = Date.now } = {}) {
  if (!verified.has(candidate)) refuse('UPDATE_MANIFEST_UNVERIFIED');
  if (now() >= candidate.expiresAt) refuse('UPDATE_MANIFEST_EXPIRED');
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of chunks) {
    if (!(chunk instanceof Uint8Array)) refuse('UPDATE_PAYLOAD_INVALID');
    size += chunk.byteLength;
    if (size > candidate.bytes) refuse('UPDATE_PAYLOAD_LENGTH_MISMATCH');
    hash.update(chunk);
  }
  if (size !== candidate.bytes) refuse('UPDATE_PAYLOAD_LENGTH_MISMATCH');
  if (hash.digest('hex') !== candidate.sha256) refuse('UPDATE_PAYLOAD_HASH_MISMATCH');
  if (now() >= candidate.expiresAt) refuse('UPDATE_MANIFEST_EXPIRED');
  return { version: candidate.version, sourceCommit: candidate.sourceCommit, bytes: size, sha256: candidate.sha256, status: 'ARTIFACT_VERIFIED' };
}

/** Stage the original archive bytes in an updater-owned per-user directory. No extraction or execution. */
export async function stageVerifiedWindowsUpdate({ candidate, chunks, updateDir, now = Date.now }) {
  if (!verified.has(candidate)) refuse('UPDATE_MANIFEST_UNVERIFIED');
  // Caller must supply the fixed updater state directory; reject links at that boundary.
  if (!path.isAbsolute(updateDir)) refuse('UPDATE_STAGE_PATH_INVALID');
  const root = path.resolve(updateDir);
  // On Windows mkdir of an existing junction may throw UNKNOWN before the
  // intended link check. Also refuse a missing child of a linked ancestor
  // before creating anything outside the physical updater directory.
  const assertPhysical = async (target, allowMissing = false) => {
    let current = path.parse(target).root;
    for (const component of path.relative(current, target).split(path.sep).filter(Boolean)) {
      current = path.join(current, component);
      let stat;
      try { stat = await fs.lstat(current); }
      catch (error) {
        if (error.code === 'ENOENT' && allowMissing) {
          const parent = path.dirname(current), actualParent = await fs.realpath(parent);
          if (process.platform === 'win32' ? actualParent.toLowerCase() !== parent.toLowerCase() : actualParent !== parent) refuse('UPDATE_STAGE_PATH_INVALID');
          return;
        }
        throw error;
      }
      if (!stat.isDirectory() || stat.isSymbolicLink()) refuse('UPDATE_STAGE_PATH_INVALID');
    }
    const actual = await fs.realpath(target);
    if (process.platform === 'win32' ? actual.toLowerCase() !== target.toLowerCase() : actual !== target) {
      refuse('UPDATE_STAGE_PATH_INVALID');
    }
  };
  await assertPhysical(root, true);
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  await assertPhysical(root);
  const temp = path.join(root, '.incoming-' + randomUUID());
  const dest = path.join(root, candidate.version + '-' + candidate.sha256 + '.zip');
  const handle = await fs.open(temp, 'wx', 0o600);
  try {
    try {
      const tee = async function* () {
        for await (const input of chunks) {
          if (!(input instanceof Uint8Array)) refuse('UPDATE_PAYLOAD_INVALID');
          // Immutable local snapshot of the yielded chunk: caller buffers cannot change after hashing.
          if (input.byteLength > candidate.bytes) refuse('UPDATE_PAYLOAD_LENGTH_MISMATCH');
          const snapshot = Buffer.from(input);
          yield snapshot;
          await handle.writeFile(snapshot);
        }
      };
      await verifyUpdatePayload(candidate, tee(), { now });
      await handle.sync();
    } finally { await handle.close(); }
    if (now() >= candidate.expiresAt) refuse('UPDATE_MANIFEST_EXPIRED');
    // Atomic no-overwrite publication; the temporary inode is removed on success or failure.
    await assertPhysical(root);
    await fs.link(temp, dest);
    return { version: candidate.version, sourceCommit: candidate.sourceCommit, bytes: candidate.bytes,
      sha256: candidate.sha256, status: 'STAGED_NOT_ACTIVATED' };
  } finally { await fs.unlink(temp).catch(() => {}); }
}
