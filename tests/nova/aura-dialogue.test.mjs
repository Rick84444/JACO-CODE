import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createSpeechTurn,recognitionText,isPlaybackEcho} from '../../runtime/src/lib/speechParts.mjs';

function fixture(){
  let next=0, callbacks=new Map(), starts=0, submitted=[], seen=[];
  const turn=createSpeechTurn({onStart:()=>starts++,onText:t=>seen.push(t),onSubmit:t=>submitted.push(t),
    schedule:fn=>{callbacks.set(++next,fn);return next;},unschedule:id=>callbacks.delete(id)});
  return {turn,submitted,seen,starts:()=>starts, tick:()=>{for(const fn of [...callbacks.values()])fn();}};
}
test('interim speech interrupts once, waits for silence and submits only the complete turn',()=>{
  const f=fixture();
  f.turn.result('wait');f.turn.result('wait I have a question');
  assert.equal(f.starts(),1);assert.deepEqual(f.submitted,[]);
  f.tick();f.turn.finish();
  assert.deepEqual(f.submitted,['wait I have a question']);
});
test('speaker echo is ignored while real interruption is accepted',()=>{
  const f=fixture();
  assert.equal(f.turn.result('I am checking the logs','I am checking the logs now.'),false);
  assert.equal(f.starts(),0);
  assert.equal(f.turn.result('stop for a second','I am checking the logs now.'),true);
  assert.equal(f.starts(),1);f.tick();assert.deepEqual(f.submitted,['stop for a second']);
  assert.equal(isPlaybackEcho('yes','I am checking the logs'),false);
});
test('recognition end submits once; explicit cancel discards pending speech',()=>{
  const f=fixture();f.turn.result('hello');f.turn.finish();f.tick();
  assert.deepEqual(f.submitted,['hello']);
  const c=fixture();c.turn.result('discard');c.turn.cancel();c.tick();c.turn.finish();assert.deepEqual(c.submitted,[]);
});
test('browser result segments do not concatenate words',()=>{
  assert.equal(recognitionText([[{transcript:'first'}],[{transcript:'second'}]]),'first second');
});
test('stage keeps listening while speaking and queues conversation without stopping missions',()=>{
  const s=fs.readFileSync(new URL('../../runtime/operator-stage/stage.js',import.meta.url),'utf8');
  assert.match(s,/if \(!talking \|\| !Recognition \|\| recognition \|\| document.hidden\) return/);
  assert.match(s,/if\(chatTurnActive\|\|voice\.speaking\)\{queuedSpeech\.push\(text\);/);
  assert.match(s,/if\(voice.on\)\{listen\(\);await voice.speak/);
  assert.match(s,/if\(!chatTurnActive&&!voice\.speaking&&queuedSpeech\.length\)void send\(queuedSpeech\.shift\(\)\)/);
  assert.match(s,/current = handle;[\s\S]{0,300}listen\(\);/);
  assert.doesNotMatch(s,/if\(!readAloud\|\|current\)return;\s*stopListening\(\)/);
});


test('recognized operator speech during playback waits in the real chat queue without cancelling playback or a mission', async()=>{
  const s=fs.readFileSync(new URL('../../runtime/operator-stage/stage.js',import.meta.url),'utf8');
  const slice=(a,b)=>{const start=s.indexOf(a),end=s.indexOf(b,start);assert.ok(start>=0&&end>start);return s.slice(start,end);};
  const received=[];
  const ctx=vm.createContext({talking:true,chatTurnActive:false,queuedSpeech:[],voice:{speaking:true},operatorActivity(){},note(){},listen(){},async runChatTurn(text){received.push(text);}});
  vm.runInContext(slice('function submitSpoken(text)', 'function listen()')+slice('function drainChatQueue(){','async function runChatTurn(text) {'),ctx);
  ctx.submitSpoken('Vad händer nu?');
  assert.equal(ctx.queuedSpeech.length,1);
  assert.deepEqual(received,[]);
  ctx.voice.speaking=false;
  ctx.drainChatQueue();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(received,['Vad händer nu?']);
  assert.equal(ctx.queuedSpeech.length,0);
});
