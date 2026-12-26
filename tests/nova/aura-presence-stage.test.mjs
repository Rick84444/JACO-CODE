import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createHumanBehavior} from '../../runtime/src/lib/auraHumanBehavior.mjs';
const stage=fs.readFileSync(new URL('../../runtime/operator-stage/stage.js',import.meta.url),'utf8');
test('presence never asks idle check-in questions and opens terminal only on a fresh receipt',()=>{
 let now=1000000,spoken=[],opens=0,looks=0;
 const el={proactiveAura:{checked:true},input:{value:''}};
 const ctx={desktopText:(en)=>en,Date:{now:()=>now},detached:false,gallery:null,document:{hidden:false},busy:false,chatTurnActive:false,voice:{speaking:false},speechTurn:null,lastOperatorAt:now,lastConversationAt:now,presenceArmed:false,presenceStep:0,lastPresenceAt:0,pendingWorkAt:0,lastAutoWorkAt:0,$:id=>el[id],expand:id=>{assert.equal(id,'tools');opens++;},holo:()=>({el:{}}),aura:{lookAt(){looks++},present(){}},markConversation(){ctx.lastConversationAt=now;},presenceSay(t){spoken.push(t);ctx.lastPresenceAt=now;ctx.lastConversationAt=now;},showWork(){}};
 const start=stage.indexOf('function operatorActivity(){'),end=stage.indexOf('function presenceSay(text){',start);
 assert.ok(start>=0&&end>start);vm.createContext(ctx);vm.runInContext(stage.slice(start,end),ctx);
 now+=200000;ctx.presenceTick();assert.equal(spoken.length,0);
 ctx.operatorActivity();now+=89000;ctx.presenceTick();assert.equal(spoken.length,0);now+=1000;ctx.presenceTick();assert.equal(spoken.length,0);
 now+=600000;ctx.presenceTick();assert.equal(spoken.length,0);assert.doesNotMatch(stage,/Are you still there|Anything else you would like to know/);
 ctx.operatorActivity();ctx.pendingWorkAt=now;now+=8000;ctx.presenceTick();assert.equal(opens,1);assert.equal(looks,1);assert.equal(spoken.length,1);ctx.pendingWorkAt=now;now+=10000;ctx.presenceTick();assert.equal(opens,1);
 ctx.operatorActivity();el.input.value='draft';now+=120000;ctx.presenceTick();assert.equal(spoken.length,1);el.input.value='';ctx.voice.speaking=true;ctx.presenceTick();assert.equal(spoken.length,1);ctx.voice.speaking=false;el.proactiveAura.checked=false;ctx.presenceTick();assert.equal(spoken.length,1);
});
test('idle movement produces varied eye attention, shoulder lift and smile',()=>{
 const b=createHumanBehavior(12);let min=Infinity,max=-Infinity,shoulder=0,smileMin=Infinity,smileMax=0,eyes=0;
 for(let i=0;i<60*180;i++){const p=b.update({},1/60);min=Math.min(min,p.headYaw);max=Math.max(max,p.headYaw);shoulder=Math.max(shoulder,p.shoulderLift);eyes=Math.max(eyes,Math.abs(p.eyeX));if(i>300){smileMin=Math.min(smileMin,p.smile);smileMax=Math.max(smileMax,p.smile);}}
 assert.ok(min<-.15&&max>.15);assert.ok(shoulder>.5);assert.ok(smileMax-smileMin>.08);assert.ok(eyes>.13);
});
test('typed turns wait for speech without erasing queued messages',async()=>{
 const start=stage.indexOf('function drainChatQueue(){'),end=stage.indexOf('async function runChatTurn(text) {',start);assert.ok(start>=0&&end>start);
 let release,done=[];const first=new Promise(r=>release=r);
 const ctx={chatTurnActive:false,queuedSpeech:[],voice:{speaking:false},operatorActivity(){},note(){},listen(){},async runChatTurn(t){if(t==='first'){done.push('start');await first;done.push('finished audio');}else done.push(t);}};
 vm.createContext(ctx);vm.runInContext(stage.slice(start,end),ctx);
 const a=ctx.send('first');await ctx.send('second');assert.deepEqual(done,['start']);assert.equal(ctx.queuedSpeech.length,1);release();await a;await new Promise(r=>setImmediate(r));assert.deepEqual(done,['start','finished audio','second']);
});
test('one failing view is isolated by a per-view boundary instead of blanking the page',()=>{
 const ide=fs.readFileSync(new URL('../../runtime/src/components/JacoAuraComputeIDE.tsx',import.meta.url),'utf8');
 const guard=fs.readFileSync(new URL('../../runtime/src/components/CrashGuard.tsx',import.meta.url),'utf8');
 assert.match(guard,/export class ViewGuard/);assert.match(guard,/getDerivedStateFromError/);
 assert.match(ide,/<ViewGuard label="Gameboard"><StrategyBoard/);assert.match(ide,/<ViewGuard label="Gameboard details">/);
});
