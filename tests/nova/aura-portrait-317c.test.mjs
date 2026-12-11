import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const read=name=>readFileSync(new URL('../../runtime/'+name,import.meta.url));
const buf=read('public/branding/aura-317c.glb');
const gltf=JSON.parse(buf.subarray(20,20+buf.readUInt32LE(12)).toString());
test('portrait is embedded and matches the live loader',()=>{
  const rig=read('src/lib/auraRigLightform.mjs').toString();
  assert.equal(buf.readUInt32LE(8),buf.length);
  assert.ok(rig.includes(createHash('sha256').update(buf).digest('hex')));
  assert.ok(gltf.images.length>8 && gltf.images.every(im=>!im.uri && Number.isInteger(im.bufferView)));
  assert.ok(gltf.meshes.some(m=>['jawOpen','eyeBlinkLeft','eyeBlinkRight','mouthSmileLeft','viseme_PP','viseme_aa'].every(k=>m.extras?.targetNames?.includes(k))));
});
test('hand and temple motion target live bones and return to rest',()=>{
  const {names,poses}=gltf.scenes[0].extras.templeSweep;
  assert.ok(names.includes('RightHandIndex2') && names.includes('RightHandThumb1'));
  assert.ok(names.every(n=>gltf.nodes.some(node=>node.name===n)));
  assert.ok(gltf.meshes.some(m=>m.extras?.targetNames?.includes('TempleSweep')));
  assert.deepEqual(poses[0].slice(1),poses.at(-1).slice(1));
  assert.ok(poses.some(([,weight])=>weight===1));
  for(const [i,[t,w,qs]] of poses.entries()){
    if(i)assert.ok(t>poses[i-1][0]);
    assert.ok(w>=0 && w<=1);
    assert.equal(qs.length,names.length);
    assert.ok(qs.every(q=>Math.abs(Math.hypot(...q)-1)<1e-4));
  }
});
