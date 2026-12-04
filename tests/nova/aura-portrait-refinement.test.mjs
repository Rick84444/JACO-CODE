import test from 'node:test';
import assert from 'node:assert/strict';
import {applyPortraitRefinement} from '../../runtime/src/lib/auraOfficeLook.mjs';
const m=(name,extras={})=>({name,roughness:.5,...extras});
const mesh=(...materials)=>({isMesh:true,visible:true,material:materials});
const model=(...objects)=>({traverse(fn){objects.forEach(fn);}});
test('hide only redundant groom when textured photographic hair is present',()=>{
 const photo=mesh(m('V39.2 continuous front photographic hair',{map:{image:{}},alphaTest:.5}));
 const groom=mesh(m('Human.ponytail01'),m('Aura platinum hair cards'));
 const mixed=mesh(m('Human.ponytail01'),m('unknown'));
 const skin=mesh(m('Human.body',{ior:1.5,specularIntensity:1}));
 const eyes=mesh(m('Human.high-poly',{ior:1.5,specularIntensity:1}));
 const r=applyPortraitRefinement(model(photo,groom,mixed,skin,eyes));
 assert.equal(r.photoReady,true);assert.equal(r.hidden,1);assert.equal(groom.visible,false);assert.equal(photo.visible,true);assert.equal(mixed.visible,true);
 assert.equal(eyes.material[0].roughness,.19);assert.equal(skin.material[0].ior,1.42);
 assert.equal(photo.material[0].roughness,.74);
 assert.equal(applyPortraitRefinement(model(photo,groom,mixed,skin,eyes)).hidden,0);
});
test('never hide groom when photographic hair is missing, hidden or untextured',()=>{
 for(const photo of [mesh(m('V39.2 continuous front photographic hair')),Object.assign(mesh(m('V39.2 continuous front photographic hair',{map:{image:{}},alphaTest:.5})),{visible:false})]){
  const groom=mesh(m('Human.ponytail01'));assert.equal(applyPortraitRefinement(model(photo,groom)).hidden,0);assert.equal(groom.visible,true);
 }
});
