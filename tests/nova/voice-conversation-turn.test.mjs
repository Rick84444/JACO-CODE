import test from 'node:test';
import assert from 'node:assert/strict';
import {acceptDuringPlayback,createConversationSpeech} from '../../runtime/src/lib/speechParts.mjs';
function fixture(){let timer;let starts=0;const submitted=[],drafts=[];const turn=createConversationSpeech({onStart:()=>starts++,onText:t=>drafts.push(t),onSubmit:t=>submitted.push(t),schedule:f=>(timer=f,1),unschedule:()=>timer=null});return {turn,submitted,drafts,tick:()=>timer?.(),starts:()=>starts};}
test('short echoes and all interim playback guesses cannot interrupt or send',()=>{
 assert.equal(acceptDuringPlayback('menar','Menar du smor?',true),false);
 assert.equal(acceptDuringPlayback('butter','Menar du smor?',true),false);
 assert.equal(acceptDuringPlayback('jag vill fraga','menar du smor?',false),false);
 assert.equal(acceptDuringPlayback('stopp','jag arbetar nu',true),true);
 assert.equal(acceptDuringPlayback('beratta om projektet','jag arbetar nu',true),true);
 const f=fixture();f.turn.result('menar',{final:false,playback:'Menar du smor?'});f.turn.result('menar',{final:true,playback:'Menar du smor?'});f.tick();assert.equal(f.starts(),0);assert.deepEqual(f.submitted,[]);
});
test('multiple final segments and browser restart form one utterance',()=>{
 const f=fixture();f.turn.speechStart();f.turn.result('Kan du',{final:true});f.turn.sessionEnded();
 f.turn.speechStart();f.tick();assert.deepEqual(f.submitted,[]);
 f.turn.result('beskriva systemet',{final:true});f.turn.speechEnd();f.tick();f.tick();assert.deepEqual(f.submitted,['Kan du beskriva systemet']);assert.equal(f.starts(),1);
});
test('interim after a final prevents submission until final arrives',()=>{
 const f=fixture();f.turn.result('kan du',{final:true});f.turn.result('beratta',{final:false});f.turn.sessionEnded();f.tick();assert.deepEqual(f.submitted,[]);
 f.turn.result('beratta mer',{final:true});f.tick();assert.deepEqual(f.submitted,['kan du beratta mer']);
});
test('cancellation never submits unfinished or already buffered text',()=>{
 const f=fixture();f.turn.result('hej',{final:true});f.turn.cancel();f.tick();assert.deepEqual(f.submitted,[]);
});
