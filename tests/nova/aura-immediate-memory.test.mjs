import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import {eyesTopic,desktopFacts} from '../../agents/lib/aura-immediate-context.mjs';
import {buildAuraSeerPrompts,continueAsMission} from '../../agents/lib/aura-seer-chat.mjs';
const user=content=>({role:'user',content});
const subject=user('Koppla eyas och hands, vänta på mig. PRIVATE_NOTE');
test('recognize spoken aliases and resolve only adjacent operator references',()=>{
  for(const name of ['Eyes & Hands','eyas och hands','jaco_eyes_hands','ögon och händer','Lazer vison','HandsOff'])
    assert.equal(eyesTopic(name),'explicit',name);
  for(const msg of ['använd dem här','starta','funkar de nu?','use them here','koppla ihop dom'])
    assert.equal(eyesTopic(msg,[subject,{role:'assistant',content:'ok'},user(msg)]),'reference',msg);
  for(const history of [[],[subject,user('öppna mejlen')],[{...subject,role:'assistant'}],[subject,...Array(3).fill(user('kör'))]])
    assert.equal(eyesTopic('använd dem här',history),null);
  assert.equal(eyesTopic('skriv ett brev',[subject]),null);
  assert.equal(eyesTopic('hands off my laptop'),null);
});
test('compact and full prompt keep the referent while isolating operator text and authority',()=>{
  for(const compactRules of [true,false]){
    const {system,user:prompt}=buildAuraSeerPrompts({message:'använd dem här',messagesHistory:[subject],compactRules,chatMode:'planning',desktopSnapshot:{supported:true,grantActive:false}});
    assert.match(system,/Eyes & Hands = JACO Witness/);
    assert.match(system,/grant active=false/);
    assert.match(system,/PLANNING/);
    assert.doesNotMatch(system,/PRIVATE_NOTE/);
    assert.ok(prompt.endsWith('använd dem här'));
  }
});
test('no secrets or screenshots, expired and malformed grants stay inactive',()=>{
  for(const expires_at of ['bad','2001-01-01'])
    assert.deepEqual(desktopFacts({getGrant:()=>({enabled:true,expires_at,secret:'never'}),isSupported:()=>true}),{frame:'UNKNOWN',supported:true,grantActive:false});
  assert.equal(desktopFacts({}),null);
});
test('explicit mission continuation carries a topic without private chat history',async()=>{
  let goal;
  const tools={start_goal:{run:async args=>{goal=args.goal;return {goalId:'one'};}}};
  await continueAsMission({chatMode:'action',message:'använd dem här',messagesHistory:[subject]},tools,[]);
  assert.match(goal,/JACO Eyes & Hands/);
  assert.doesNotMatch(goal,/PRIVATE_NOTE/);
});
const stage=fs.readFileSync('runtime/operator-stage/stage.js','utf8');
test('first turn waits for one restore and board commands bypass the model',async()=>{
  const ready=Promise.withResolvers();
  let calls=0,boards=0,request;
  const ctx=vm.createContext({history:[],fetch:()=>{calls++;return ready.promise;},AbortSignal,crypto,performance,
    log:{},message:()=>({classList:{add(){}},remove(){}}),workspaceReplyText:t=>t,desktopText:t=>t,
    markConversation(){},openBoardWindow(){boards++},listen(){},stageIdeIntent:()=>null,$:()=>({value:''}),
    aura:{hold(){}},unfocus(){},MENTIONS:{mission:/never/},desktopAppCatalog:()=>[],DESKTOP_CONTROL_INSTRUCTION:'',
    api:async(path,body)=>{if(path==='/api/aura/chat'){request=body;throw Error('fixture ends here');}}});
  vm.runInContext(stage.slice(stage.indexOf('let restoringHistory;'),stage.indexOf('// ---------- Voice:'))+
    stage.slice(stage.indexOf('async function runChatTurn(text)'),stage.indexOf("for(const button of document.querySelectorAll('[data-motion-feedback]")) ,ctx);
  await ctx.runChatTurn('Aura, öppna Gameboard!');
  assert.equal(boards,1);
  ctx.loadHistory();
  const turn=ctx.runChatTurn('använd dem här');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(request,undefined);
  ready.resolve({ok:true,json:async()=>({messages:[subject]})});
  await turn;
  assert.equal(calls,1);
  assert.deepEqual(Array.from(request.messagesHistory,m=>m.content),[subject.content,'använd dem här']);
});
test('a live grant is independent of stale vision and no image is copied to chat',()=>{
  const desktop={getGrant:()=>({enabled:true,expires_at:'2099-01-01'}),isSupported:()=>true};
  const snapshot=desktopFacts(desktop,()=>({state:'STALE',png:'PRIVATE_IMAGE',regions:['PRIVATE_TEXT']}));
  assert.deepEqual(snapshot,{frame:'STALE',supported:true,grantActive:true});
  const {system}=buildAuraSeerPrompts({message:'koppla eyas och hands',desktopSnapshot:snapshot});
  assert.match(system,/frame at request time: STALE/);
  assert.match(system,/grant active=true/);
  assert.doesNotMatch(system,/PRIVATE_/);
  assert.equal(desktopFacts(desktop,()=>{throw Error('offline')}).frame,'UNKNOWN');
});
test('a failed startup read can recover on the next send without duplicating history',async()=>{
  let reads=0;
  const ctx=vm.createContext({history:[],busy:false,fetch:async()=>({ok:++reads>1,json:async()=>({messages:[subject]})}),
    AbortSignal,log:{},message(){},desktopText:t=>t});
  vm.runInContext(stage.slice(stage.indexOf('let restoringHistory;'),stage.indexOf('// ---------- Voice:')),ctx);
  await ctx.loadHistory();
  assert.equal(ctx.history.length,0);
  ctx.busy=true;
  await Promise.all([ctx.loadHistory(),ctx.loadHistory()]);
  assert.equal(reads,2);
  assert.equal(ctx.history.length,1);
});
