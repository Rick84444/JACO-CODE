import test from 'node:test';
import assert from 'node:assert/strict';
import {sampleWalk,samplePresentation,createBodyMotion,WALK_DISTANCE,WALK_TIMING} from './auraBodyMotion.mjs';
test('four alternating swing phases advance and collect the stance',()=>{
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
  let start=WALK_TIMING.backward[0];
  for(let i=0;i<4;i++){
    const duration=WALK_TIMING.backward[i+1];
    const a=sampleWalk(start+duration*.22,WALK_DISTANCE,0),b=sampleWalk(start+duration*.76,WALK_DISTANCE,0);
    const planted=i%2?'right':'left',swing=i%2?'left':'right';
    assert.equal(a[planted+'Z'],b[planted+'Z']);
    assert.equal(a[planted+'Pitch'],0);
    assert.ok(a[swing+'Lift']>0&&Math.abs(a[swing+'Pitch'])>0);
    start+=duration;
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
  assert.ok(sampleWalk(.24).weightX<-.015);
  assert.ok(sampleWalk(.38).weightX<-.02);
  assert.ok(sampleWalk(.80).weightX>.02);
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
 const edges=WALK_TIMING.forward.map((_,i)=>WALK_TIMING.forward.slice(0,i+1).reduce((sum,v)=>sum+v));
 for(const boundary of edges.slice(1,-1)){
  const a=sampleWalk(boundary-.001),b=sampleWalk(boundary),c=sampleWalk(boundary+.001);
  assert.ok((c.rootZ-a.rootZ)/.002>.15,'pelvis velocity');
  assert.ok(Math.abs(a.weightX-b.weightX)<.001&&Math.abs(c.weightX-b.weightX)<.001,'continuous support transfer');
 }
 for(const boundary of [edges[0],edges.at(-1)])assert.ok(Math.abs(sampleWalk(boundary+.001).weightX-sampleWalk(boundary-.001).weightX)<.001);
});
test('idle life: she sways and breathes while she stands, and her hair never freezes',async()=>{
  const {createIdleLife,dampVector}=await import('./auraBodyMotion.mjs');
  const life=createIdleLife(),dt=1/30,sway=new Set(),hair=new Set();
  for(let i=0;i<90;i++){const o=life.update(dt);sway.add(o.swayZ.toFixed(7));hair.add(o.hair.toFixed(7));assert.ok(Math.abs(o.swayZ)<.02&&Math.abs(o.swayX)<.02);}
  assert.ok(sway.size>60&&hair.size>60);
  const working=life.update(dt,{mode:'thinking'});assert.equal(working.activity,'attending');assert.notEqual(working.chestRoll,0);
  const r=life.update(dt,{},true);assert.equal(r.hair,0);assert.equal(r.swayZ,0);assert.equal(r.chestRoll,0);
  const v=[0,0,0];dampVector(v,[1,1,1],.1,.11);assert.ok(v[0]>0&&v[0]<1,'damped, not jumped');
});
test('showing something: forearms up over 0.9 s, held 1.3 s, down over 0.9 s',async()=>{
  const {samplePresentation,PRESENT_TIMING,createBodyMotion}=await import('./auraBodyMotion.mjs');
  assert.deepEqual({...PRESENT_TIMING},{raise:.9,hold:1.3,lower:.9});
  assert.equal(samplePresentation(0),0);
  assert.equal(samplePresentation(.9),1);assert.equal(samplePresentation(2.2),1);
  assert.ok(samplePresentation(3.1)<1e-9);
  const b=createBodyMotion();b.request('explain');let prev=0,maxStep=0,p;
  for(let i=0;i<30*3.5;i++){p=b.update(1/30);maxStep=Math.max(maxStep,Math.abs(p.gesture-prev));prev=p.gesture;}
  assert.ok(maxStep<.1,'smooth: '+maxStep);assert.equal(p.action,null);
});

test('one semantic cue approaches then shows four fingers and never queues arbitrary actions',async()=>{
 const {digitExtended,parseMotionIntent}=await import('./auraBodyLanguage.mjs');
 assert.deepEqual(['Index','Middle','Ring','Pinky','Thumb'].map(d=>digitExtended(d,4)),[true,true,true,true,false]);
 assert.equal(parseMotionIntent('advance+shell'),null);assert.equal(parseMotionIntent('advance+return'),null);
 const b=createBodyMotion();assert.equal(b.request('advance+show-four'),true);assert.equal(b.request('show-two'),false);
 let shown=false,walked=false,p;for(let i=0;i<500;i++){p=b.update(1/60);if(p.action==='advance')walked=true;if(p.fingerCount===4&&p.gesture>.99){shown=true;assert.equal(p.rootZ,WALK_DISTANCE);assert.equal(p.side,-1);}}
 assert.ok(shown&&walked);assert.equal(p.action,null);
 assert.equal(b.request('advance+show-five'),true);assert.equal(b.update(.05).fingerCount,5);assert.equal(b.update(.05,true).fingerCount,null);
});

test('a smile can be shown independently or accompany a counted gesture after the approach',()=>{
 const b=createBodyMotion();assert.equal(b.request('advance+show-four+smile'),true);
 let shown=false;for(let i=0;i<500;i++){const p=b.update(1/60);if(p.action==='advance')assert.equal(p.smileCue,0);if(p.fingerCount===4&&p.gesture>.99){assert.ok(p.smileCue>.99);shown=true;}}
 assert.ok(shown);assert.equal(b.request('smile'),true);
 for(let i=0;i<60;i++){const p=b.update(1/60);assert.equal(p.gesture,0);if(i===59)assert.ok(p.smileCue>.95);}
 assert.equal(b.update(.03,true).smileCue,0);
});

test('social motions are bounded, distinct and return to rest',async()=>{
 const {SOCIAL_MOTIONS,parseMotionIntent}=await import('./auraBodyLanguage.mjs');
 for(const action of SOCIAL_MOTIONS){
  const b=createBodyMotion();assert.ok(b.request(action),action);
  let peak=0,arm=0;const key={wave:'wave',nod:'headNod','shake-head':'headShake',point:'point',shrug:'shrug'}[action];
  for(let i=0;i<300;i++){const p=b.update(1/60);assert.ok(Number.isFinite(p[key]));peak=Math.max(peak,Math.abs(p[key]));arm=Math.max(arm,p.gesture);}
  assert.ok(peak>.03,action);assert.equal(b.update(.03)[key],0);assert.equal(b.update(.03).action,null);
  if(['nod','shake-head'].includes(action))assert.equal(arm,0);
  assert.ok(parseMotionIntent('advance+'+action+'+smile'));
 }
 assert.equal(parseMotionIntent('wave+point'),null);
 assert.equal(parseMotionIntent('wave+smile+shell'),null);
});

test('she is framed closer in conversation and whole when idle or walking',async()=>{
  const {createStageFraming,STAGE_FRAMING}=await import('./auraBodyMotion.mjs');
  const framing=createStageFraming();
  const run=(seconds,state,reduced=false)=>{let v=0;for(let t=0;t<seconds;t+=1/30)v=framing.update(1/30,state,reduced);return v;};
  assert.equal(run(2,{conversing:false}),0,'idle shows the whole figure');
  assert.ok(framing.update(1/30,{conversing:true})<.1,'the camera does not jump');
  assert.ok(run(5,{conversing:true})>.98);
  assert.ok(run(STAGE_FRAMING.linger-1,{conversing:false})>.95,'stays close between turns');
  assert.ok(run(6,{conversing:false})<.02,'returns to the whole figure');
  run(5,{conversing:true});
  assert.ok(run(4,{conversing:true,moving:true})<.02,'walking is seen whole');
  assert.equal(run(1,{conversing:true},true),0,'reduced motion keeps the camera still');
});

test('rest fingers are graded, bounded and relax when presenting',async()=>{
  const {relaxedFingerCurl}=await import('./auraBodyMotion.mjs');
  assert.ok(relaxedFingerCurl('Pinky',1,.15)>relaxedFingerCurl('Index',1,.15));
  assert.ok(relaxedFingerCurl('Thumb',1,.15)<relaxedFingerCurl('Index',1,.15));
  assert.ok(relaxedFingerCurl('Middle',1,.15,1)<relaxedFingerCurl('Middle',1,.15,0));
  for(const digit of ['Index','Middle','Ring','Pinky','Thumb'])for(let j=0;j<3;j++)for(let n=0;n<40;n++){
    const a=relaxedFingerCurl(digit,j,n/20,n/40,Math.sin(n),n);
    assert.ok(Number.isFinite(a)&&a>=-.035&&a<=.31);
  }
});
