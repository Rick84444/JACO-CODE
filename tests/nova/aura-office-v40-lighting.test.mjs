import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../../runtime/src/lib/auraRigLightform.mjs',import.meta.url),'utf8');
// Execute the actual isolated helper without requiring a browser or loading WebGL.
const start=source.indexOf('export function calibrateOfficeLights(');
const end=source.indexOf('const FRAME_TIME=',start);
assert.ok(start>=0&&end>start,'office calibration helper missing');
const calibrate=runInNewContext('('+source.slice(start,end).trim().replace(/^export /,'')+')');
test('the three imported office point lights are scaled even after GLTFLoader sanitizes names',()=>{
 const lights=[{name:'Desk_warm_key',isPointLight:true,intensity:34},{name:'Window_cool_fill',isPointLight:true,intensity:23},{name:'Soft_frontal_fill',isPointLight:true,intensity:13},{name:'unlit background',intensity:9}];
 const model={traverse(fn){lights.forEach(fn);}};
 const receipt=calibrate(model,.12);
 assert.equal(receipt.length,3);
 for(let i=0;i<3;i++){assert.equal(lights[i].intensity,[34,23,13][i]*.12);assert.equal(receipt[i].after,lights[i].intensity);}
 assert.equal(lights[3].intensity,9);
 assert.throws(()=>calibrate(model,NaN),/AURA_OFFICE_LIGHT_SCALE/);
 assert.throws(()=>calibrate(model,-1),/AURA_OFFICE_LIGHT_SCALE/);
 assert.throws(()=>calibrate(model,2),/AURA_OFFICE_LIGHT_SCALE/);
});
test('only the webcam path selects the office asset and the authored camera is used',()=>{
 assert.match(source,/if\(webcam\)try\{/);
 assert.match(source,/officeCamera\.getWorldQuaternion\(camera\.quaternion\)/);
 assert.match(source,/anatomical&&!office\?createAuraBodyRig/);
 assert.match(source,/AURA_V40_HASH/);
 const stage=readFileSync(new URL('../../runtime/operator-stage/stage.js',import.meta.url),'utf8');
 const html=readFileSync(new URL('../../runtime/operator-stage/index.html',import.meta.url),'utf8');
 assert.match(stage,/aura-rig\.mjs\?v=aura-333e2-g-portrait-1/);
 assert.match(html,/stage\.js\?v=aura-333e2-g-portrait-1/);
});
