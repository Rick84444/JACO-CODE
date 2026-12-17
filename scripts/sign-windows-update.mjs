// Sign the Windows auto-update manifest for one release payload.
//
// Release CI (private key only from the environment, never printed):
//   JACO_UPDATE_SIGNING_KEY=<PKCS8 PEM or base64 PKCS8> \
//   node scripts/sign-windows-update.mjs --payload build/windows/output/JACO-Payload-0.25.4-win-x64.zip \
//     --version 0.25.4 --source-commit <40-hex> --key-id jaco-update-2026 \
//     --out-dir build/windows/output
// Writes JACO-Payload-<version>-win-x64.manifest.json and .manifest.sig
// (base64url Ed25519 over the exact manifest bytes), the exact contract
// runtime/src/server/updates/signedWindowsUpdate.mjs verifies.
//
// Owner bootstrap (one time, trusted machine):
//   node scripts/sign-windows-update.mjs --generate-key --key-id jaco-update-2026
// Writes the private key to ./jaco-update-signing-key.pem (0600, git-ignored
// name pattern *.pem) for the GitHub Actions secret JACO_UPDATE_SIGNING_KEY
// and prints the public pin for trustedUpdateKeys.mjs. The private key is
// never printed.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { trustedUpdateKeys } from '../runtime/src/server/updates/trustedUpdateKeys.mjs';

const fail = code => { console.error(code); process.exit(1); };
const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : ''; };

if (args.includes('--generate-key')) {
  const keyId = opt('key-id');
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(keyId)) fail('KEY_ID_INVALID');
  const target = path.resolve(opt('private-key-out') || 'jaco-update-signing-key.pem');
  if (fs.existsSync(target)) fail('PRIVATE_KEY_FILE_EXISTS');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  fs.writeFileSync(target, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).trim();
  console.log('Private key written to ' + target + ' (0600). Put its contents in the GitHub Actions secret JACO_UPDATE_SIGNING_KEY, then delete the file.');
  console.log('Pin this in runtime/src/server/updates/trustedUpdateKeys.mjs:');
  console.log("  { keyId: '" + keyId + "', publicKeyPem: " + JSON.stringify(pem + '\n') + ' },');
  process.exit(0);
}

const checkPinnedOnly = args.includes('--check-pinned-key');
const keyId = opt('key-id');
if (!/^[A-Za-z0-9_.-]{1,64}$/.test(keyId)) fail('KEY_ID_INVALID');
const rawKey = String(process.env.JACO_UPDATE_SIGNING_KEY || '').trim();
if (!rawKey) fail('UPDATE_SIGNING_KEY_MISSING');
let privateKey;
try {
  privateKey = createPrivateKey(rawKey.includes('BEGIN') ? rawKey : Buffer.from(rawKey, 'base64'));
} catch { fail('UPDATE_SIGNING_KEY_INVALID'); }
if (privateKey.asymmetricKeyType !== 'ed25519') fail('UPDATE_SIGNING_KEY_NOT_ED25519');
if (checkPinnedOnly || args.includes('--require-pinned-key')) {
  const pin = trustedUpdateKeys().get(keyId);
  if (!pin) fail('UPDATE_SIGNING_PUBLIC_KEY_NOT_PINNED');
  try {
    const pinned = createPublicKey(pin).export({ type: 'spki', format: 'der' });
    const derived = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
    if (!pinned.equals(derived)) fail('UPDATE_SIGNING_PUBLIC_KEY_MISMATCH');
  } catch { fail('UPDATE_SIGNING_PUBLIC_KEY_INVALID'); }
}

if (checkPinnedOnly) {
  console.log('UPDATE_SIGNING_PIN_VERIFIED keyId=' + keyId);
  process.exit(0);
}

const payload = opt('payload');
const version = opt('version');
const sourceCommit = opt('source-commit');
const outDir = opt('out-dir') || path.dirname(path.resolve(payload || '.'));
if (!payload || !fs.existsSync(payload)) fail('PAYLOAD_MISSING');
if (!/^\d+\.\d+\.\d+$/.test(version)) fail('VERSION_INVALID');
if (!/^[a-f0-9]{40}$/.test(sourceCommit)) fail('SOURCE_COMMIT_INVALID');
const file = 'JACO-Payload-' + version + '-win-x64.zip';
if (path.basename(payload) !== file) fail('PAYLOAD_NAME_INVALID expected=' + file);

const bytes = fs.readFileSync(payload);
const now = Date.now();
const manifest = {
  schema: 'jaco.windows-auto-update/v1',
  channel: 'stable',
  platform: 'win32-x64',
  version,
  sourceCommit,
  file,
  sha256: createHash('sha256').update(bytes).digest('hex'),
  bytes: bytes.length,
  issuedAt: now,
  // The verifier bounds manifest lifetime to 7 days: a signed release can
  // auto-install within that window; after it, re-sign by re-running the
  // release workflow or use the manual installer.
  expiresAt: now + 7 * 86400_000 - 60_000,
};
const manifestBytes = Buffer.from(JSON.stringify(manifest));
const signature = sign(null, manifestBytes, privateKey).toString('base64url');
fs.mkdirSync(outDir, { recursive: true });
const base = path.join(outDir, 'JACO-Payload-' + version + '-win-x64');
fs.writeFileSync(base + '.manifest.json', manifestBytes);
fs.writeFileSync(base + '.manifest.sig', signature + '\n');
fs.writeFileSync(base + '.manifest.keyid', keyId + '\n');
console.log('UPDATE_MANIFEST_SIGNED version=' + version + ' bytes=' + bytes.length + ' keyId=' + keyId);
