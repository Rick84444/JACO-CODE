import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as THREE from 'three';
import {createSecondaryRig} from './auraSecondaryRig.mjs';

test('the operator studio keeps one grounded stage without requiring a reflection renderer', t => {
  const pending = [];
  t.mock.method(THREE.TextureLoader.prototype, 'load', (url, loaded) => {
    const map = new THREE.Texture();
    pending.push({url, loaded, map});
    return map;
  });
  const scene = new THREE.Scene();
  let updates = 0;
  const rig = createSecondaryRig(scene, new THREE.Group(), new Map(), null, false, {
    operatorStudio: true,
    onStudioReady: () => { updates++; },
  });
  assert.deepEqual(rig.update({wide: 0, quality: 1}, 1 / 30, true), {
    hairMeshes: 0, textileMaterials: 0, front: 0, back: 0, side: 0, ground: true, reflection: false, studioLogo: false,
  });
  const room = scene.getObjectByName('Operator Studio');
  assert.equal(room.children.length, 5);
  assert.equal(room.children[0].material.roughness, .28);
  assert.ok(room.children[0].material.clearcoat > .65);
  assert.ok(room.children[0].material.metalness >= .2);
  assert.equal(room.children[4].visible, false);
  assert.deepEqual(pending.map(x => x.url), ['/branding/studio-concrete.jpg', '/branding/jaco-logo.png']);
  pending[1].loaded(pending[1].map);
  assert.equal(room.children[4].visible, true);
  const logo = scene.getObjectByName('JACO Studio Logo');
  const restingDepth = logo.position.z;
  for (let frame = 0; frame < 90; frame++) rig.update({wide: 1}, 1 / 30, false);
  assert.ok(logo.position.z > restingDepth);
  rig.update({wide: 1}, 1 / 30, true);
  assert.equal(logo.position.z, restingDepth);
  rig.dispose();
  assert.equal(scene.children.length, 0);
  pending[0].loaded(pending[0].map);
  assert.equal(updates, 1);
});

test('the studio shadow follows the avatar root over the glossy floor', t => {
  t.mock.method(THREE.TextureLoader.prototype, 'load', () => new THREE.Texture());
  const scene = new THREE.Scene(), model = new THREE.Group();
  const left = new THREE.Bone(), right = new THREE.Bone();
  model.add(left, right);
  scene.add(model);
  const rig = createSecondaryRig(scene, model, new Map([['LeftFoot',{bone:left}],['RightFoot',{bone:right}]]),
    null, false, {operatorStudio:true});
  rig.update({wide:1}, 1 / 30, false);
  const shadow = scene.getObjectByName('Aura Floor Shadow');
  const starting = shadow.position.clone();
  model.position.set(.1, 0, .48);
  rig.update({wide:1}, 1 / 30, false);
  assert.ok(shadow.position.distanceTo(starting.add(new THREE.Vector3(.1, 0, .48))) < 1e-6);
  rig.dispose();
  assert.equal(scene.getObjectByName('Aura Floor Shadow'), undefined);
});
