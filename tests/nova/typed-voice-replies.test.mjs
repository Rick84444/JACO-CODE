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
test('typed submission keeps the independently selected microphone and queues a reply',()=>{
 const begin=source.indexOf("$('composer').addEventListener('submit',");
 const end=source.indexOf("$('input').addEventListener('keydown',",begin);
 assert.ok(begin>=0&&end>begin);
 const events=[],input={value:'Test',style:{height:'10px'}};
 const ctx={talking:true,$:id=>id==='input'?input:{addEventListener:(name,fn)=>fn({preventDefault:()=>events.push('prevent')})},send:text=>events.push(text),setTalking:()=>{throw Error('typed turn must not change microphone selection')}};
 vm.runInNewContext(source.slice(begin,end),ctx);
 assert.equal(ctx.talking,true);assert.equal(input.value,'');assert.deepEqual(events,['prevent','Test']);
 assert.match(source,/if\(voice\.on\)\{listen\(\);await voice\.speak\(plan,perform\);\}/);
});
