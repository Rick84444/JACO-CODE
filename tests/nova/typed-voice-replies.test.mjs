import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync(new URL('../../runtime/operator-stage/stage.js',import.meta.url),'utf8');
test('typed reply voice defaults on but respects explicit mute',()=>{
 const line=source.match(/const stored = .*?;\s*\n/)[0];
 for(const [saved,expected] of [[null,true],['0',false],['1',true]]){
  assert.equal(vm.runInNewContext(line+"stored('jaco.stage.voiceReplies',true)",{localStorage:{getItem:()=>saved}}),expected);
 }
});
test('switching microphone off leaves playback and pending responses alone',async()=>{
 const begin=source.indexOf('async function setTalking(on) {'),end=source.indexOf("\n$('talk').addEventListener",begin);
 const events=[];const ctx={recognitionGeneration:0,recognitionRetry:null,clearTimeout(){},talking:true,$:()=>({dataset:{},setAttribute(){}}),stopListening(){events.push('mic off')},speechStatus(s){events.push(s)}};
 vm.createContext(ctx);
 await vm.runInContext(source.slice(begin,end)+';setTalking(false)',ctx);
 assert.equal(ctx.talking,false);assert.deepEqual(events,['mic off','off']);
});
test('keyboard entry turns microphone off and keeps independent reply playback',()=>{
 assert.match(source,/if\(talking\)void setTalking\(false\);\s*\$\('input'\)\.value = '';.*send\(text\)/);
 assert.match(source,/if\(voice\.on\)\{listen\(\);await voice\.speak\(plan,perform\);\}/);
 assert.match(source,/if\(voice\.on&&!queuedSpeech\.length\)await voice\.speak\(createPerformancePlan\(reply/);
});
