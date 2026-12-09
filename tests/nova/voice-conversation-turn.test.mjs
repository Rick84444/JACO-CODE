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

test('accepted final speech interrupts audio before starting the next turn; echo and interim do not',()=>{
 const events=[], submitted=[];
 const turn=createConversationSpeech({onPlaybackInterrupt:e=>events.push(e.stopOnly?'stop-only':'interrupt'),onStart:()=>events.push('start'),onText:()=>{},onSubmit:t=>submitted.push(t),schedule:()=>1,unschedule:()=>{}});
 const playback={playback:'Jag arbetar med systemet just nu.',playbackActive:true};
 assert.equal(turn.result('jag arbetar',{...playback,final:true}),false);
 assert.equal(turn.result('beratta om projektet',{...playback,final:false}),false);
 assert.deepEqual(events,[]);
 assert.equal(turn.result('beratta om projektet',{...playback,final:true}),true);
 assert.deepEqual(events,['interrupt','start']);
 turn.sessionEnded();
 // A browser recognition restart must not duplicate the accepted text.
 assert.equal(turn.active,true);
 turn.cancel();
 assert.deepEqual(submitted,[]);
});
test('isolated stop command during playback controls audio only; the same command outside playback remains chat input',()=>{
 let timer, interrupts=0;
 const submitted=[];
 const turn=createConversationSpeech({onPlaybackInterrupt:({stopOnly})=>{assert.equal(stopOnly,true);interrupts++;},onStart:()=>{},onText:()=>{},onSubmit:t=>submitted.push(t),schedule:f=>(timer=f,1),unschedule:()=>{timer=null;}});
 assert.equal(turn.result('stopp Aura',{final:true,playback:'Jag arbetar nu.',playbackActive:true}),true);
 timer?.();
 assert.equal(interrupts,1);
 assert.equal(turn.active,false);
 assert.deepEqual(submitted,[]);
 turn.result('stopp Aura',{final:true});
 timer?.();
 assert.deepEqual(submitted,['stopp Aura']);
});
test('accepted interruption remains one submitted utterance',()=>{
 let timer, interrupts=0;
 const submitted=[];
 const turn=createConversationSpeech({onPlaybackInterrupt:()=>interrupts++,onStart:()=>{},onText:()=>{},onSubmit:t=>submitted.push(t),schedule:f=>(timer=f,1),unschedule:()=>{timer=null;}});
 turn.result('beratta om projektet',{final:true,playback:'Jag arbetar nu.',playbackActive:true});
 turn.sessionEnded();
 turn.speechStart();
 turn.result('och hur det fungerar',{final:true});
 turn.speechEnd();
 timer?.();timer?.();
 assert.equal(interrupts,1);
 assert.deepEqual(submitted,['beratta om projektet och hur det fungerar']);
});
