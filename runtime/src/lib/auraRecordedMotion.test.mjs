import test from 'node:test';
import assert from 'node:assert/strict';
import {RECORDED_CHANNELS as C,parseRecordedMotion,createRecordedMotion} from './auraRecordedMotion.mjs';
function fixture(mode='idle',id=mode,offset=0){return {id,mode,frames:Array.from({length:121},(_,i)=>[i/30,...C.map((_,j)=>.2+offset+.15*Math.sin(i/120*2*Math.PI+j*.05))])};}
function raw(clips=[fixture()]){return {schema:'jaco.recorded-motion.v1',source:'authorized-video',channels:[...C],clips};}
test('reject bad names, malformed frames, duplicate IDs and gaps',()=>{
 assert.ok(parseRecordedMotion(raw()));
 assert.equal(parseRecordedMotion({...raw(),channels:[...C].reverse()}),null);
 assert.equal(parseRecordedMotion(raw([fixture(),fixture()])),null);
 const bad=fixture();bad.frames[10][1]=NaN;assert.equal(parseRecordedMotion(raw([bad])),null);
 const gap=fixture();gap.frames.splice(10,10);assert.equal(parseRecordedMotion(raw([gap])),null);
});
test('captured clip interpolation, looping and mode transition remain bounded',()=>{
 const m=createRecordedMotion(parseRecordedMotion(raw([fixture(),fixture('idle','idle2',.2),fixture('listening','listen',.1)])));
 let before=0;
 for(let i=0;i<1200;i++){
  const out=m.update(i<650?'idle':'listening',1/60);
  assert.ok(out.weights.every(x=>Number.isFinite(x)&&x>=0&&x<=1));
  assert.ok(Math.abs(out.weights[0]-before)<.08,'frame discontinuity');
  before=out.weights[0];
 }
 assert.equal(m.update('listening',.03).id,'listen');
});
test('missing mode or explicit gesture releases capture; reduced motion immediately disables it',()=>{
 const m=createRecordedMotion(parseRecordedMotion(raw()));
 for(let i=0;i<120;i++)m.update('idle',1/60);
 assert.ok(m.update('idle',.03).blend>.95);
 for(let i=0;i<120;i++)m.update('speaking',1/60);
 assert.equal(m.update('speaking',.03).blend,0);
 assert.equal(m.update('idle',.03,true).active,false);
 assert.ok(m.update('idle',.03,true).weights.every(x=>x===0));
});
