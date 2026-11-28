import test from 'node:test';
import assert from 'node:assert/strict';
import {sampleWalk,samplePresentation,createBodyMotion,WALK_DISTANCE} from './auraBodyMotion.mjs';
test('four alternating swing phases advance three strides and collect the stance',()=>{
  let prior=0;
  for(let t=0;t<=3;t+=.005){
    const p=sampleWalk(t);
    assert.ok(p.rootZ>=prior-1e-8&&p.rootZ<=WALK_DISTANCE);
    assert.ok(p.leftLift>=0&&p.rightLift>=0&&Math.min(p.leftLift,p.rightLift)<1e-8);
    assert.ok(p.leftLift<=.065&&p.rightLift<=.065);
    prior=p.rootZ;
  }
  const p=sampleWalk(3);
  assert.equal(p.leftZ,WALK_DISTANCE);assert.equal(p.rightZ,WALK_DISTANCE);assert.equal(p.rootZ,WALK_DISTANCE);assert.equal(p.done,true);
});
test('return is a bounded reverse walk; a planted foot never moves during the other swing',()=>{
  for(let i=0;i<4;i++){
    const a=sampleWalk(.65+i*.5+.1,WALK_DISTANCE,0),b=sampleWalk(.65+i*.5+.4,WALK_DISTANCE,0);
    assert.equal(i%2?a.leftZ:a.rightZ,i%2?b.leftZ:b.rightZ);
  }
  assert.equal(sampleWalk(3,WALK_DISTANCE,0).rootZ,0);
});
test('presentation has smooth entry and exit, and requests cannot interrupt a walk',()=>{
  assert.equal(samplePresentation(0),0);assert.equal(samplePresentation(1),1);assert.equal(samplePresentation(4),0);
  const m=createBodyMotion();
  assert.equal(m.request('shell'),false);assert.equal(m.request('advance'),true);assert.equal(m.request('present-left'),false);
  for(let i=0;i<100;i++)m.update(.04);
  assert.equal(m.request('advance'),false);assert.equal(m.request('return'),true);
  assert.equal(m.update(.02,true).rootZ,0);
});

test('weight moves to support side before swing and is bounded',()=>{
  assert.ok(sampleWalk(.55).weightX<-.025);
  assert.ok(sampleWalk(.90).weightX<-.02);
  assert.ok(sampleWalk(1.40).weightX>.02);
  assert.equal(sampleWalk(3).weightX,0);
  for(let t=0;t<3;t+=.01)assert.ok(Math.abs(sampleWalk(t).weightX)<=.035001);
});

// Operator 2026-11-28: "why does she stand like a doll?" The model's rest pose holds the arms out (A-pose).
test('at rest the hands hang beside the thighs, within reach and outside the body',async()=>{
  const {relaxedHandTarget}=await import('./auraBodyMotion.mjs');
  const shoulder={x:.17,y:1.42,z:0},aPoseHand={x:.62,y:1.05,z:.02},reach=.56;
  const h=relaxedHandTarget(shoulder,aPoseHand,reach);
  assert.ok(h.x>shoulder.x&&h.x-shoulder.x<.2,'beside the body on the same side: '+h.x);
  assert.ok(shoulder.y-h.y>.85*reach&&Math.hypot(h.x-shoulder.x,h.y-shoulder.y,h.z-shoulder.z)<reach,'hanging, within reach');
  assert.ok(h.z>shoulder.z,'a little in front of the hip, not behind it');
  const mirrored=relaxedHandTarget({x:-.17,y:1.42,z:0},{x:-.62,y:1.05,z:.02},reach);
  assert.ok(Math.abs(mirrored.x+h.x)<1e-9&&mirrored.y===h.y);
});

test('pelvis does not stop at each foot change; support transfer is continuous',()=>{
 for(const boundary of [.65+ .5,.65+1,.65+1.5]){
  const a=sampleWalk(boundary-.001),b=sampleWalk(boundary),c=sampleWalk(boundary+.001);
  assert.ok((c.rootZ-a.rootZ)/.002>.15,'pelvis velocity');
  assert.ok(Math.abs(a.weightX-b.weightX)<.001&&Math.abs(c.weightX-b.weightX)<.001,'continuous support transfer');
 }
 for(const boundary of [.65,2.65])assert.ok(Math.abs(sampleWalk(boundary+.001).weightX-sampleWalk(boundary-.001).weightX)<.001);
});
test('idle life: she does something on her own within seconds, and stops while she talks or walks',async()=>{
  const {createIdleLife,IDLE_ACTIVITIES,idleEnvelope,dampVector}=await import('./auraBodyMotion.mjs');
  const life=createIdleLife(7),dt=1/30,seen=new Set();
  let prev=null,maxStep=0;
  for(let i=0;i<30*40;i++){
    const o=life.update(dt,{mode:'idle'});
    seen.add(o.activity);
    for(const k of ['clasp','behind','shift'])assert.ok(Math.abs(o[k])<=1);
    if(prev)maxStep=Math.max(maxStep,Math.abs(o.clasp-prev.clasp),Math.abs(o.behind-prev.behind),Math.abs(o.shift-prev.shift));
    prev={clasp:o.clasp,behind:o.behind,shift:o.shift};
  }
  for(const k of IDLE_ACTIVITIES)assert.ok(seen.has(k),k+' happens within 40 s');
  assert.ok(maxStep<.06,'activities fade in and out, no snaps: '+maxStep);
  // Speaking fades the current activity out within a second and starts no new one.
  for(let i=0;i<30*2;i++)life.update(dt,{mode:'speaking'});
  for(let i=0;i<30*8;i++){const o=life.update(dt,{mode:'speaking'});assert.equal(o.activity,'rest');}
  // A walk or gesture blocks activities as well.
  for(let i=0;i<30*8;i++){const o=life.update(dt,{mode:'idle',busy:true});assert.equal(o.activity,'rest');}
  // Thinking soon brings her hands together.
  let clasped=false;for(let i=0;i<30*3;i++)clasped||=life.update(dt,{mode:'thinking'}).activity==='clasp';
  assert.ok(clasped);
  // Hair is never frozen while she stands still.
  const h=new Set();for(let i=0;i<30;i++)h.add(life.update(dt,{mode:'idle'}).hair.toFixed(4));
  assert.ok(h.size>20);
  const r=life.update(dt,{mode:'idle'},true);assert.equal(r.activity,'rest');assert.equal(r.hair,0);
  assert.equal(idleEnvelope(0,5),0);assert.equal(idleEnvelope(2.5,5),1);assert.ok(idleEnvelope(5,5)<1e-9);
  const v=[0,0,0];dampVector(v,[1,1,1],.1,.11);assert.ok(v[0]>0&&v[0]<1,'damped, not jumped');
});
