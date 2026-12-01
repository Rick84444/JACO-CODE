import test from 'node:test';
import assert from 'node:assert/strict';
import {createSpeechTurn} from '../../runtime/src/lib/speechParts.mjs';
function fixture(){let timer,starts=0;const submitted=[];const turn=createSpeechTurn({onStart:()=>starts++,onText:()=>{},onSubmit:t=>submitted.push(t),schedule:fn=>(timer=fn,1),unschedule:()=>{timer=null;}});return {turn,submitted,starts:()=>starts,tick:()=>timer?.()};}
test('interim interrupts but cannot be submitted',()=>{const f=fixture();f.turn.result('wait',{},{final:false});f.tick();assert.equal(f.starts(),1);assert.deepEqual(f.submitted,[]);f.turn.finish();assert.deepEqual(f.submitted,[]);});
test('final transcript is sent once after interruption',()=>{const f=fixture();f.turn.result('wait','',{final:false});f.turn.result('wait please','',{final:true});f.tick();f.turn.finish();assert.deepEqual(f.submitted,['wait please']);});
test('playback echo cannot overwrite accepted operator speech',()=>{const f=fixture();f.turn.result('stop please','',{final:false});assert.equal(f.turn.result('I understand your question','I understand your question now',{final:true}),false);f.turn.finish();assert.deepEqual(f.submitted,[]);});
