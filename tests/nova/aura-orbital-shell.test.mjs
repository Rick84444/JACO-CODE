import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// The rig imports three and browser APIs, so the matcher is read from source and evaluated alone.
const source = fs.readFileSync(new URL('../../runtime/src/lib/auraRigLightform.mjs', import.meta.url), 'utf8');
const pattern = source.match(/const ORBITAL_SHELL=\/(.*)\/;/)?.[1];
const matcher = pattern ? new RegExp(pattern) : /$^/;
const isOrbitalShellNode = name => matcher.test(String(name || ''));

test('orbital shell matcher exists in the rig', () => {
  assert.ok(pattern, 'ORBITAL_SHELL pattern not found');
  assert.match(source, /model\.traverse\(o=>\{if\(o!==model&&isOrbitalShellNode\(o\.name\)\)orbital\.push\(o\);\}\);/);
});

test('V39.1 ring meshes match as authored and as GLTFLoader sanitizes them', () => {
  const authored = ['Orb.outer', 'Orb.inner', 'Orb.orbitA', 'Orb.orbitB', 'Orb.rearDots', 'Orb.node0', 'Orb.node5', 'Aura.OrbitalShell'];
  for (const name of authored) {
    assert.ok(isOrbitalShellNode(name), name);
    assert.ok(isOrbitalShellNode(name.replace(/\./g, '')), `${name} sanitized`);
  }
});

test('figure, hair and clothing are kept', () => {
  for (const name of ['Human', 'Humanhigh-poly', 'Humanlong_platinum_groom', 'AuraV25photo_hair', 'V37L-jacket-front', 'V37button-1', 'Orbit', 'Orbital', 'OrbOuterGlow'])
    assert.equal(isOrbitalShellNode(name), false, name);
});
