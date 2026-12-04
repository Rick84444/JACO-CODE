import test from 'node:test';
import assert from 'node:assert/strict';
import {createHumanBehavior} from './auraHumanBehavior.mjs';
test('eyes lead head and presentation target releases to neutral',()=>{
  const b=createHumanBehavior();
  const first={...b.update({speaking:true,x:1},.033)};
  assert.ok(first.eyeX>first.headYaw*2);
  let p;for(let i=0;i<60;i++)p=b.update({speaking:true,x:1},.033);
  assert.ok(p.headYaw>.2);
  for(let i=0;i<45;i++)p=b.update({speaking:true},.033);
  assert.ok(Math.abs(p.headYaw)<.035);
});
test('listening overrides speaking and stale panel target',()=>{
  const b=createHumanBehavior();b.cue('present-right');
  let p;for(let i=0;i<20;i++)p=b.update({speaking:true,x:1,level:.8},.033);
  for(let i=0;i<40;i++)p=b.update({listening:true,speaking:true,x:1,level:1},.033);
  assert.equal(p.mode,'listening');assert.equal(p.handBeat,0);assert.equal(p.accent,0);assert.ok(Math.abs(p.headYaw)<.025);
});
test('speech emphasis requires real onset and is refractory',()=>{
  const b=createHumanBehavior();
  let p=b.update({speaking:true,level:0},.033);
  assert.equal(p.handBeat,0);
  p=b.update({speaking:true,level:.8},.033);assert.ok(p.accent>.5);
  let max=0;for(let i=0;i<14;i++){p=b.update({speaking:true,level:.8},.033);max=Math.max(max,p.handBeat);}
  assert.ok(max>.4);
  for(let i=0;i<60;i++)p=b.update({speaking:true,level:0},.033);
  assert.equal(p.handBeat,0);
});
test('reduced motion resets all channels and invalid input stays finite',()=>{
  const b=createHumanBehavior();b.cue('present-right');b.update({x:1,level:1,speaking:true},.1);
  const p=b.update({},.033,true);
  for(const [k,v] of Object.entries(p))if(k!=='mode')assert.equal(v,0,k);
  assert.equal(b.cue('shell'),false);
  for(const v of Object.values(b.update({x:NaN,y:Infinity,level:NaN},NaN)))if(typeof v==='number')assert.ok(Number.isFinite(v));
});
test('idle avoids talk beats, breath and weight remain bounded',()=>{
  const b=createHumanBehavior();for(let i=0;i<3000;i++){const p=b.update({},.033);assert.equal(p.handBeat,0);assert.ok(Math.abs(p.breath)<=1);assert.ok(Math.abs(p.weight)<=.013);}
});

test('facial expression and head roll ease across rapid mode changes',()=>{
 const b=createHumanBehavior();let before;
 for(let i=0;i<60;i++)before={...b.update({speaking:true,presentationTone:'concerned'},.016)};
 const after={...b.update({listening:true},.016)};
 for(const k of ['smile','brow','cheek','headRoll','headPitch'])assert.ok(Math.abs(after[k]-before[k])<.012,k);
 for(let i=0;i<100;i++)before={...b.update({listening:true},.016)};
 assert.ok(before.smile>.048);assert.ok(before.headRoll>.017);
});

test('her resting expression is friendly with smiling eyes, and concern still reads as serious',async()=>{
  const {createHumanBehavior}=await import('./auraHumanBehavior.mjs');
  const b=createHumanBehavior();let o;
  for(let i=0;i<120;i++)o=b.update({},1/30);
  assert.ok(o.smile>.25,'idle smile '+o.smile);assert.ok(o.cheek>.15,'smiling eyes '+o.cheek);
  const idle=o.smile;
  for(let i=0;i<120;i++)o=b.update({speaking:true,presentationTone:'concerned',level:.2},1/30);
  assert.ok(o.smile<idle/3,'concerned speech smiles far less');
});

test('eye fixation compensates for actual rendered head lag and rejects invalid angles',async()=>{
 const {resolveEyeFixation}=await import('./auraHumanBehavior.mjs');
 assert.ok(resolveEyeFixation(0,0,.2,0).x<-.30);
 assert.ok(resolveEyeFixation(0,0,0,.1).y<-.15);
 assert.ok(Math.abs(resolveEyeFixation(.208,0,.2,0).x)<1e-8);
 assert.deepEqual(resolveEyeFixation(0,0,0,0),{x:0,y:0});
 for(const v of Object.values(resolveEyeFixation(NaN,Infinity,-Infinity,NaN)))assert.ok(Number.isFinite(v));
});
test('listening returns attention to viewer, allows brief glances, and has a bounded orienting response',()=>{
 const b=createHumanBehavior(7);
 for(let i=0;i<60;i++)b.update({speaking:true,x:1},1/60);
 let peakBrow=0,briefBreak=false,restored=false;
 for(let i=0;i<1800;i++){
  const p=b.update({listening:true,x:1,level:1},1/60);
  assert.equal(p.accent,0);assert.equal(p.handBeat,0);
  assert.ok(p.brow<=.15);
  if(i<110)peakBrow=Math.max(peakBrow,p.brow);
  if(i>150&&Math.abs(p.attentionX)>.025)briefBreak=true;
  if(briefBreak&&Math.abs(p.attentionX)<.005)restored=true;
 }
 assert.ok(peakBrow>.05);assert.ok(briefBreak&&restored);
});

test('V42 conversation handoff preserves viewer fixation before thinking glances',()=>{
 const b=createHumanBehavior(7);let p;
 for(let i=0;i<60;i++)p=b.update({listening:true},1/60);
 for(let i=0;i<45;i++){p=b.update({phase:'analyzing',active:true},1/60);assert.ok(Math.abs(p.attentionX)<.01);assert.equal(p.handBeat,0);}
 for(let i=0;i<28;i++)p=b.update({phase:'analyzing',active:true},1/60);
 assert.ok(p.attentionX>.05);
});
test('V42 explicit presentation release settles across multiple deterministic seeds',()=>{
 for(const seed of [1,7,23,0xa031,0x5acc]){
  const b=createHumanBehavior(seed);let p;
  for(let i=0;i<60;i++)p=b.update({speaking:true,x:1},.033);
  for(let i=0;i<45;i++)p=b.update({speaking:true},.033);
  assert.ok(Math.abs(p.headYaw)<.035,'seed '+seed+' yaw '+p.headYaw);
 }
});