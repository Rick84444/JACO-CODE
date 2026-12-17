// Pinned publisher keys for signed Windows auto-update. Public keys only:
// the private signing key lives in the release environment (GitHub Actions
// secret JACO_UPDATE_SIGNING_KEY), never in this repository.
//
// Owner bootstrap (one time): run
//   node scripts/sign-windows-update.mjs --generate-key --key-id jaco-update-2026
// on a trusted machine. It writes the private key to a local 0600 file for
// the Actions secret and prints the public pin to paste into PINNED below.
// Until a pin exists here, install fails closed with
// UPDATE_SIGNATURE_MISSING and nothing is downloaded.
const PINNED = [
  { keyId: 'jaco-update-2026', publicKeyPem: "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA3BQXIW0D6O4I7JE4DiAlAyi81gE+FtrIwRTBxvmeq5g=\n-----END PUBLIC KEY-----\n" },
  // { keyId: 'jaco-update-2026', publicKeyPem: '-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----\n' },
];

export function trustedUpdateKeys() {
  return new Map(PINNED.map(entry => [entry.keyId, entry.publicKeyPem]));
}

export function hasTrustedUpdateKey() {
  return PINNED.length > 0;
}
