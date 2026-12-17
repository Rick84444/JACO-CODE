// One-time owner bootstrap for signed auto-update: node scripts/setup-update-key.mjs
//
// Generates an Ed25519 key pair, hands the private key to the GitHub Actions secret
// JACO_UPDATE_SIGNING_KEY over stdin (it is never written to disk or printed) and pins the
// public key in trustedUpdateKeys.mjs. Commit that file afterwards. To rotate, pass a new
// --key-id; old pins stay so installed builds keep verifying until they have the new one.
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DEFAULT_KEY_ID = 'jaco-update-2026';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PIN_FILE = path.join(root, 'runtime', 'src', 'server', 'updates', 'trustedUpdateKeys.mjs');
const fail = code => Object.assign(new Error(code), { code });

export function setupUpdateKey({
  keyId = DEFAULT_KEY_ID,
  pinFile = PIN_FILE,
  setSecret = pem => execFileSync('gh', ['secret', 'set', 'JACO_UPDATE_SIGNING_KEY'], { cwd: root, input: pem, stdio: ['pipe', 'ignore', 'inherit'] }),
} = {}) {
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(keyId)) throw fail('KEY_ID_INVALID');
  const source = fs.readFileSync(pinFile, 'utf8');
  const open = /const PINNED = \[\r?\n/.exec(source);
  if (!open) throw fail('PIN_FILE_UNRECOGNIZED');
  if (source.includes("{ keyId: '" + keyId + "', publicKeyPem: \"")) throw fail('KEY_ID_ALREADY_PINNED');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  // Secret first: a failed upload must not leave a pin that nothing can sign for.
  setSecret(privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).trim() + '\n';
  const at = open.index + open[0].length;
  const eol = open[0].endsWith('\r\n') ? '\r\n' : '\n';
  fs.writeFileSync(pinFile, source.slice(0, at) + "  { keyId: '" + keyId + "', publicKeyPem: " + JSON.stringify(pem) + ' },' + eol + source.slice(at));
  return { keyId };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--key-id');
  const { keyId } = setupUpdateKey(i >= 0 ? { keyId: process.argv[i + 1] } : {});
  console.log('UPDATE_KEY_READY keyId=' + keyId + ' (secret set, public key pinned; commit trustedUpdateKeys.mjs)');
}
