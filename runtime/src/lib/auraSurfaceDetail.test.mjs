import test from 'node:test';
import assert from 'node:assert/strict';
import {PHOTO_HAIR,HAIR_CUTOFF,SKIN_WRAP,isPhotoHair,wrappedDiffuse,fiberDetail,patchSkinLighting,patchHairMap,shaderPatch,alignWindingToNormals,fillCheeks,cheekFillWeight,CHEEK_FILL,HAIR_DEPTH,narrowJaw,jawNarrowWeight,JAW_NARROW,evenFaceSkin,patchFaceSkin,FACE_TONE} from './auraSurfaceDetail.mjs';
test('only visible V31 photo hair is changed; legacy hidden cards remain untouched',()=>{
  assert.equal(isPhotoHair(PHOTO_HAIR),true);
  for(const name of ['Human.ponytail01','Aura platinum hair cards','Human.mindfront_eyebrows_02','Human.high-poly'])assert.equal(isPhotoHair(name),false);
  assert.ok(HAIR_CUTOFF>.3&&HAIR_CUTOFF<.42);
});
test('skin wrap is bounded and preserves head-on illumination with restrained red terminator',()=>{
  for(const w of SKIN_WRAP){
    assert.equal(wrappedDiffuse(1,w),1);
    assert.equal(wrappedDiffuse(-1,w),0);
    for(let n=-1;n<=1;n+=.01)assert.ok(wrappedDiffuse(n,w)>=0&&wrappedDiffuse(n,w)<=1);
  }
  assert.ok(wrappedDiffuse(0,SKIN_WRAP[0])>wrappedDiffuse(0,SKIN_WRAP[2]));
});
test('fiber contrast is bounded and vanishes at distant/subpixel scale',()=>{
  for(let i=0;i<1000;i++){const f=fiberDetail(i/1000,.4,0);assert.ok(f>=.945-1e-8&&f<=1.055+1e-8);}
  assert.equal(fiberDetail(.22,.4,.01),1);
  assert.equal(fiberDetail(NaN,0,0),1);
});
test('shader replacement is exact and fails closed on upstream anchor changes',()=>{
  const skin='reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseContribution ) * ( 1.0 - F );';
  const hair='diffuseColor *= sampledDiffuseColor;';
  assert.match(patchSkinLighting(skin),/auraWrapped/);
  assert.match(patchHairMap(hair),/fwidth/);
  assert.equal(patchSkinLighting('different version'),null);
  assert.equal(patchHairMap(hair+hair),null);
  assert.equal(shaderPatch('#include <map_fragment>','map_fragment',patchHairMap(hair)),patchHairMap(hair));
  assert.equal(shaderPatch('no include','map_fragment',patchHairMap(hair)),null);
});
test('winding that contradicts the authored normals is reversed, so double-sided hair is lit from the front',()=>{
  // One triangle in the z=0 plane whose winding faces -z while its normals face +z (toward the camera).
  const position=new Float32Array([0,0,0, 0,1,0, 1,0,0]);
  const normal=new Float32Array([0,0,1, 0,0,1, 0,0,1]);
  const index=new Uint16Array([0,1,2]);
  assert.equal(alignWindingToNormals(index,position,normal),true);
  assert.deepEqual([...index],[0,2,1]);
  // Already consistent: left alone.
  assert.equal(alignWindingToNormals(index,position,normal),false);
  assert.deepEqual([...index],[0,2,1]);
  assert.equal(alignWindingToNormals(null,position,normal),false);
});
test('cheeks are filled outward by a few millimetres; nose, eyes and mouth stay put',()=>{
  assert.ok(Math.abs(cheekFillWeight(CHEEK_FILL.x,CHEEK_FILL.y,CHEEK_FILL.z)-1)<1e-9);
  assert.ok(cheekFillWeight(0,1.61,.177)*CHEEK_FILL.amount<.0005,'nose tip moves under half a millimetre');
  assert.ok(cheekFillWeight(.03,1.65,.15)<.25,'eye');
  assert.equal(cheekFillWeight(CHEEK_FILL.x,CHEEK_FILL.y,-.05),0,'back of the head');
  const position=new Float32Array([CHEEK_FILL.x,CHEEK_FILL.y,CHEEK_FILL.z, -CHEEK_FILL.x,CHEEK_FILL.y,CHEEK_FILL.z, 0,1.2,.1]);
  const normal=new Float32Array([.6,0,.8, -.6,0,.8, 0,0,1]);
  assert.equal(fillCheeks(position,normal),2);
  assert.ok(position[0]>CHEEK_FILL.x&&position[3]<-CHEEK_FILL.x,'both cheeks move outward');
  assert.ok(Math.hypot(position[0]-CHEEK_FILL.x,position[2]-CHEEK_FILL.z)<=CHEEK_FILL.amount+1e-6);
  assert.equal(position[8],Math.fround(.1),'body untouched');
  assert.ok(CHEEK_FILL.amount<=.01&&HAIR_DEPTH>0&&HAIR_DEPTH<1);
});

test('the jaw and the ears come in a little; the cheekbones, the eyes and the back of the head stay',()=>{
  assert.ok(JAW_NARROW>0&&JAW_NARROW<=.08);
  assert.equal(jawNarrowWeight(.05,1.57,.06),1,'jaw');
  assert.equal(jawNarrowWeight(.075,1.63,.0),1,'ear');
  assert.equal(jawNarrowWeight(.04,1.66,.12),0,'eyes and cheekbones');
  assert.equal(jawNarrowWeight(.05,1.57,-.12),0,'back of the head');
  const p=new Float32Array([.05,1.57,.06, -.05,1.57,.06, .05,1.20,.06]);
  assert.equal(narrowJaw(p),2);
  assert.ok(Math.abs(p[0]-.05*(1-JAW_NARROW))<1e-6&&Math.abs(p[3]+.05*(1-JAW_NARROW))<1e-6,'symmetric');
  assert.equal(p[6],Math.fround(.05),'body untouched');
});
test('grey cheek shading on the face is evened toward her own tone; lips and the body stay as authored',()=>{
  const L=c=>.2126*c[0]+.7152*c[1]+.0722*c[2];
  const grey=[.17,.15,.15],face=evenFaceSkin(grey,.8);
  assert.ok(L(face)>L(grey)*1.5&&face[0]-face[2]>grey[0]-grey[2],'lifted and warmer on the face');
  assert.deepEqual(evenFaceSkin(grey,.3),grey,'body part of the atlas untouched');
  assert.deepEqual(evenFaceSkin([.6,.08,.07],.8),[.6,.08,.07],'saturated lips untouched');
  const tone=evenFaceSkin([...FACE_TONE],.8);for(let i=0;i<3;i++)assert.ok(Math.abs(tone[i]-FACE_TONE[i])<1e-9);
  assert.equal(patchFaceSkin('no anchor'),null);
  const glsl=patchFaceSkin('a\ndiffuseColor *= sampledDiffuseColor;\nb');
  assert.match(glsl,/auraLift/);assert.match(glsl,/vec2\(0\.909,0\.515\)/,'lip mask present');
});

test('hand refinement reduces radial girth without moving axial positions or other anatomy',async()=>{
  const {refineHandGirth}=await import('./auraSurfaceDetail.mjs');
  const p=new Float32Array([.02,.08,.01, .02,.08,.01,0,.1,0]);
  const j=new Uint16Array([0,0,0,0,1,0,0,0,0,0,0,0]);
  const w=new Float32Array([1,0,0,0,1,0,0,0,1,0,0,0]);
  const q=refineHandGirth(p,j,w,[{origin:[0,0,0],axis:[0,1,0],amount:.16},null]);
  assert.ok(Math.abs(q[0]-p[0]*.84)<1e-7);
  assert.equal(q[1],p[1]);assert.ok(Math.abs(q[2]-p[2]*.84)<1e-7);
  assert.deepEqual([...q.slice(3)],[...p.slice(3)]);
});
