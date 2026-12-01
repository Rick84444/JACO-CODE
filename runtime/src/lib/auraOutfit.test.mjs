import test from 'node:test';
import assert from 'node:assert/strict';
import {WAIST_HEIGHT,OUTFIT_COLOURS,outfitPart,keepTriangles,boneLooseness,loosenCloth,trimCuffs,sleeveVertices} from './auraOutfitParts.mjs';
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
  assert.ok(light(OUTFIT_COLOURS.sweater)>110&&light(OUTFIT_COLOURS.trousers)>35&&light(OUTFIT_COLOURS.boots)>60);
});
test('stitches stay only where the predicate keeps them',()=>{
  const position=[0,.2,0, .1,.2,0, 0,.3,0, 0,.9,0, .1,.9,0, 0,1,0];
  assert.deepEqual(keepTriangles([0,1,2,3,4,5],position,c=>c[1]<.4),[0,1,2]);
});
test('cloth stands off the body by bone; seams stay closed; hands, neck and feet stay put',()=>{
  assert.equal(boneLooseness('LeftHand'),0);assert.equal(boneLooseness('Neck'),0);assert.equal(boneLooseness('RightFoot'),0);
  assert.ok(boneLooseness('LeftForeArm')>boneLooseness('LeftArm')-.01&&boneLooseness('Spine1')>.005&&boneLooseness('LeftLeg')>.005);
  // Two copies of one torso vertex with split normals, and one hand vertex.
  const position=new Float32Array([0,1.3,.1, 0,1.3,.1, .5,1.0,0]);
  const normal=new Float32Array([0,0,1, 1,0,0, 0,0,1]);
  const joints=new Uint16Array([0,0,0,0, 0,0,0,0, 1,0,0,0]),weights=new Float32Array([1,0,0,0, 1,0,0,0, 1,0,0,0]);
  const out=loosenCloth(position,normal,joints,weights,['Spine1','LeftHand']);
  assert.deepEqual([...out.slice(0,3)],[...out.slice(3,6)],'shared vertex moves as one');
  assert.ok(Math.hypot(out[0]-0,out[1]-1.3,out[2]-.1)>.008,'torso cloth stands off');
  assert.deepEqual([...out.slice(6,9)],[...position.slice(6,9)],'hand untouched');
});
test('sleeves end in a clean cuff at the wrist and nothing else moves',()=>{
  const bones=['LeftForeArm','LeftHand','Spine1','RightForeArm'];
  // Wrist at x=.4, the arm pointing along +x: a vertex 3 cm past it, one before it, and a torso vertex past it.
  const position=new Float32Array([.43,1.1,0, .30,1.1,0, .43,1.1,0, -.43,1.1,0]);
  const joints=new Uint16Array([1,0,0,0, 0,0,0,0, 2,0,0,0, 3,0,0,0]),weights=new Float32Array([1,0,0,0,1,0,0,0,1,0,0,0,1,0,0,0]);
  const moved=trimCuffs(position,joints,weights,bones,[{side:'Left',at:[.4,1.1,0],axis:[1,0,0]}]);
  assert.equal(moved,1);assert.ok(Math.abs(position[0]-.4)<1e-6,'pulled back to the cuff');
  assert.deepEqual([position[3],position[6],position[9]].map(v=>+v.toFixed(2)),[.30,.43,-.43]);
});
test('only the separate sleeve pieces are tucked under the sweater at the upper arm',()=>{
  // A torso triangle that reaches the shoulder, and a sleeve triangle from upper arm to wrist.
  const position=new Float32Array([0,1.3,0, .25,1.3,0, 0,1.2,0,  .15,1.3,.02, .45,1.15,.02, .30,1.2,.05]);
  const mask=sleeveVertices(position,[0,1,2,3,4,5]);
  assert.deepEqual([...mask],[0,0,0,1,1,1]);
});


test('photo fabric fades at the clamped collar and preserves the authored garment',async()=>{
  const {readFile}=await import('node:fs/promises');
  const source=await readFile(new URL('./auraOutfit.mjs',import.meta.url),'utf8');
  assert.match(source,/collarTrust=1\.0-smoothstep\(1\.465,1\.505,vOutfitBind\.y\)/);
  assert.match(source,/uBody\*collarTrust\*sideTrust\*sleeveTrust/);
});

test('tailoring softens the shoulders and leaves exposed extremities unchanged',async()=>{
  const {tailorUpperBody}=await import('./auraOutfitParts.mjs');
  const p=new Float32Array([.19,1.43,.05,.12,1.34,.12,.10,1.17,.06,.5,1.1,.03]);
  const joints=new Uint16Array([0,0,0,0,1,0,0,0,1,0,0,0,2,0,0,0]);
  const weights=new Float32Array([1,0,0,0,1,0,0,0,1,0,0,0,1,0,0,0]);
  const q=tailorUpperBody(p,joints,weights,['LeftShoulder','Spine1','LeftHand']);
  assert.ok(q[0]<p[0]&&q[0]>p[0]*.92);
  assert.ok(q[5]<p[5]&&q[5]>p[5]*.9);
  assert.ok(q[6]<p[6]&&q[6]>p[6]*.90);
  assert.deepEqual([...q.slice(9)],[...p.slice(9)]);
});
