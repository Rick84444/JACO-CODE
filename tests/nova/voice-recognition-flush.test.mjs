import test from 'node:test';
import assert from 'node:assert/strict';
import {createRecognitionFlush,createSpeechTurn} from '../../runtime/src/lib/speechParts.mjs';
function fixture(){let timer;let stops=0;const flush=createRecognitionFlush({stop:()=>stops++,schedule:f=>(timer=f,1),unschedule:()=>timer=null});return {flush,tick:()=>timer?.(),stops:()=>stops};}
test('interim silence requests a final browser result exactly once',()=>{const f=fixture();f.flush.result({final:false});f.tick();f.tick();f.flush.speechEnd();f.tick();assert.equal(f.stops(),1);});
test('continued speech cancels the silence timer and final response is not prematurely stopped',()=>{const f=fixture();f.flush.result({final:false});f.flush.speechStart();f.tick();assert.equal(f.stops(),0);f.flush.result({final:true});f.tick();assert.equal(f.stops(),0);f.flush.speechEnd();f.tick();assert.equal(f.stops(),1);});
test('turn waits for actual final transcript after browser stop',()=>{let submitted=[];const turn=createSpeechTurn({onStart:()=>{},onText:()=>{},onSubmit:t=>submitted.push(t)});turn.result('hello', '',{final:false});const flush=createRecognitionFlush({stop:()=>{turn.result('hello Aura','',{final:true});turn.finish();},schedule:fn=>(fn(),1),unschedule:()=>{}});flush.result({final:false});assert.deepEqual(submitted,['hello Aura']);});
test('cancelled recognition cannot flush or submit',()=>{const f=fixture();f.flush.result({final:false});f.flush.close();f.tick();assert.equal(f.stops(),0);});
