import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { auraAvatarGate, AURA_AVATAR_EXPECTED_SHA256 } from '../../runtime/src/lib/auraAvatarGate.mjs';

const root = path.resolve(process.cwd());
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('avatar is off by default: no pinned Blender hash, no fallback', () => {
  assert.equal(AURA_AVATAR_EXPECTED_SHA256, null);
  assert.deepEqual(auraAvatarGate(), { enabled: false, reason: 'not-hash-verified' });
  assert.deepEqual(auraAvatarGate({ verifiedSha256: 'abc' }), { enabled: false, reason: 'not-hash-verified' });
});

test('avatar stays off on hash mismatch and only opens on exact verified hash', () => {
  assert.deepEqual(auraAvatarGate({ expectedSha256: 'AA11', verifiedSha256: 'bb22' }), { enabled: false, reason: 'hash-mismatch' });
  assert.deepEqual(auraAvatarGate({ expectedSha256: 'AA11', verifiedSha256: null }), { enabled: false, reason: 'hash-mismatch' });
  assert.deepEqual(auraAvatarGate({ expectedSha256: 'AA11', verifiedSha256: 'aa11' }), { enabled: true, reason: 'hash-verified' });
});

test('IDE portrait fails closed with visible reason and never loads the rig when off', () => {
  const portrait = read('runtime/src/components/AuraPortrait.tsx');
  assert.match(portrait, /auraAvatarGate\(\)/);
  assert.match(portrait, /data-avatar="off"/);
  assert.match(portrait, /3D-avatar avstängd: rätt Blender-Aura är inte hash-verifierad/);
  assert.match(portrait, /Den valda 2D-avatarens bild och filmer påverkas inte/);
  // With the avatar off the scene holds the selected 2D Aura button, never the rig or a canvas; call host is not gated.
  assert.match(portrait, /<div className="aura-portrait-scene">\s*<AuraButton size="large"/);
  assert.doesNotMatch(portrait, /auraRigLightform|<canvas/);
  assert.match(portrait, /createAuraCallHost/);
  assert.doesNotMatch(portrait, /avatar\.enabled[^\n]*createAuraCallHost/);
});

test('call host answers without a portrait canvas instead of declining', () => {
  const host = read('runtime/src/lib/auraCallHost.mjs');
  assert.doesNotMatch(host, /AURA_PORTRAIT_UNAVAILABLE/);
  assert.match(host, /audio-only/);
  assert.match(host, /AURA_WEBRTC_UNAVAILABLE/);
});

test('browser gate asserts avatar-off, never accepts V40 or a rendered fallback', () => {
  const gate = read('tests/nova/cognitive-workspace.browser.mjs');
  assert.doesNotMatch(gate, /V40/);
  assert.doesNotMatch(gate, /rigged-anatomical|rigged-particle-field|jawPeakMm|blinkPeakMm/);
  assert.match(gate, /data-avatar="off"|data-avatar=.off./);
  assert.match(gate, /3D-avatar avstängd/);
});
