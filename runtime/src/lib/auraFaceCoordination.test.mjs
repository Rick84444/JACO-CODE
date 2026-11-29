import test from 'node:test';
import assert from 'node:assert/strict';
import {createFaceCoordination,COORDINATED_CHANNELS} from './auraFaceCoordination.mjs';
const pose={mouthSmileLeft:.32,mouthSmileRight:.28,cheekSquintLeft:.18,cheekSquintRight:.16,eyeSquintLeft:.2,eyeSquintRight:.18,eyeWideLeft:.3,eyeWideRight:.3};
test('smile recruits cheeks and eyes; a full blink removes opposing lid poses',()=>{
 const f=createFaceCoordination();
 const o=f.update({...pose,eyeBlinkLeft:1},{smileCue:1},.033);
 assert.equal(o.eyeBlinkLeft,1);assert.equal(o.eyeWideLeft,0);assert.equal(o.eyeSquintLeft,0);
 assert.ok(o.cheekSquintRight>=o.mouthSmileRight*.55);
 assert.ok(o.eyeSquintRight>0);
});
test('speech closure wins over expressive mouth corners, with gradual release',()=>{
 const f=createFaceCoordination();
 const before=f.update(pose,{speaking:true},.033).mouthSmileLeft;
 let closed;for(let i=0;i<8;i++)closed=f.update(pose,{speaking:true,close:1,smileCue:1},.016).mouthSmileLeft;
 assert.ok(closed<before*.4);
 const release=f.update(pose,{speaking:true,close:0,smileCue:1},.016).mouthSmileLeft;
 assert.ok(release>closed&&release<.3);
 for(const n of ['jawOpen','mouthClose','mouthPressLeft','tongueOut','viseme_PP','eyeLookInLeft'])assert.ok(!COORDINATED_CHANNELS.includes(n));
});
test('rest variation is bounded and repeatable and does not erase captured asymmetry',()=>{
 const a=createFaceCoordination(7),b=createFaceCoordination(7),values=new Set();
 for(let i=0;i<1500;i++){
  const p=a.update(pose,{mode:'idle'},1/60),q=b.update(pose,{mode:'idle'},1/60);
  assert.deepEqual(p,q);assert.ok(Object.values(p).every(x=>Number.isFinite(x)&&x>=0&&x<=1));
  values.add(p.mouthSmileLeft.toFixed(3));
 }
 assert.ok(values.size>30);
 const c=a.update({...pose,mouthSmileLeft:.2,mouthSmileRight:.04},{capturedBlend:1},.033);
 assert.equal(c.mouthSmileLeft,.2);assert.equal(c.mouthSmileRight,.04);
 assert.ok(Object.values(a.update(pose,{},.033,true)).every(x=>x===0));
});

test('a closure already wins on the first rendered sample',()=>{
 const f=createFaceCoordination();
 const o=f.update(pose,{speaking:true,close:1,smileCue:1},.008);
 assert.ok(o.mouthSmileLeft<.09);
 assert.ok(o.mouthSmileRight<.09);
});
