import test from 'node:test';
import assert from 'node:assert/strict';
import {WAIST_HEIGHT,OUTFIT_COLOURS,outfitPart,keepTriangles,boneLooseness,loosenCloth} from './auraOutfitParts.mjs';
test('the suit add-ons are hidden; fabric, boots and laces are dressed; the person is untouched',()=>{
  for(const name of ['Aura suit / reinforced_textile','Aura suit / brushed_titanium','Aura suit / light_insert','Aura seam graphite','Aura cyan narrow light guide'])assert.equal(outfitPart(name),'hidden',name);
  assert.equal(outfitPart('Aura suit / technical_textile'),'garment');
  assert.equal(outfitPart('Aura suit / boot_upper'),'boot');
  assert.equal(outfitPart('Aura suit / boot_outsole'),'sole');
  assert.equal(outfitPart('Aura stitch thread'),'thread');
  for(const name of ['Human.body','Human.high-poly','Aura V26 neutral platinum photo hair','Human.mindfront_eyebrows_02'])assert.equal(outfitPart(name),null,name);
});
test('the sweater meets the trousers at the waist and the clothes are visible on a black stage',()=>{
  assert.ok(WAIST_HEIGHT>1.0&&WAIST_HEIGHT<1.1);
  const light=c=>((c>>16&255)+(c>>8&255)+(c&255))/3;
  assert.ok(light(OUTFIT_COLOURS.sweater)>150&&light(OUTFIT_COLOURS.trousers)>60&&light(OUTFIT_COLOURS.boots)>60);
});
test('stitches stay only where the predicate keeps them',()=>{
  const position=[0,.2,0, .1,.2,0, 0,.3,0, 0,.9,0, .1,.9,0, 0,1,0];
  assert.deepEqual(keepTriangles([0,1,2,3,4,5],position,c=>c[1]<.4),[0,1,2]);
});
test('cloth stands off the body by bone; seams stay closed; hands, neck and feet stay put',()=>{
  assert.equal(boneLooseness('LeftHand'),0);assert.equal(boneLooseness('Neck'),0);assert.equal(boneLooseness('RightFoot'),0);
  assert.ok(boneLooseness('LeftForeArm')>boneLooseness('LeftArm')-.01&&boneLooseness('Spine1')>.01&&boneLooseness('LeftLeg')>.01);
  // Two copies of one torso vertex with split normals, and one hand vertex.
  const position=new Float32Array([0,1.3,.1, 0,1.3,.1, .5,1.0,0]);
  const normal=new Float32Array([0,0,1, 1,0,0, 0,0,1]);
  const joints=new Uint16Array([0,0,0,0, 0,0,0,0, 1,0,0,0]),weights=new Float32Array([1,0,0,0, 1,0,0,0, 1,0,0,0]);
  const out=loosenCloth(position,normal,joints,weights,['Spine1','LeftHand']);
  assert.deepEqual([...out.slice(0,3)],[...out.slice(3,6)],'shared vertex moves as one');
  assert.ok(Math.hypot(out[0]-0,out[1]-1.3,out[2]-.1)>.015,'torso cloth stands off');
  assert.deepEqual([...out.slice(6,9)],[...position.slice(6,9)],'hand untouched');
});
