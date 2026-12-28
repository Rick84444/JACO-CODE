import test from 'node:test';
import assert from 'node:assert/strict';
import {createScreenViewGrants} from '../../runtime/src/server/screen/screenViewGrants.mjs';
import {createGrantStore} from '../../site/jacocode.com/oauth-grant-store.mjs';
import {validateOwnerScreenIntent,validateOwnerScreenIntentRevoke} from '../../site/jacocode.com/link-protocol.mjs';

const holder='b'.repeat(32),deviceId='d'.repeat(22),revision=crypto.randomUUID();
const task={actions:['click','type'],actionLimit:1,allowNavigation:false};
const request={id:'a'.repeat(22),ownerBinding:'o'.repeat(43),deviceId,holder,scope:'task-image',task};
function fixture(){
  let t=1800000000;
  const db=new Map([['oauth:v2:grant:'+request.id,{codeUsed:true,exempt:true,refresh:['r'],expiresAt:t+7200,idleUntil:t+7200,scopes:['jaco.read','jaco.tools','jaco.write']}]]);
  const store=createGrantStore({transaction:fn=>fn({get:k=>db.get(k),put:(k,v)=>db.set(k,v)})},{now:()=>t});
  return {store,tick:n=>{t+=n;}};
}
test('legacy stays short, no implicit extension',async()=>{
  const {store}=fixture();
  const intent=await store.requestScreenView(request);
  assert.equal(intent.expiresAtMs,1800000900000);
  assert.equal(await store.requestScreenView({...request,sessionTask:true}),null);
});
test('session task survives 15 min but replay cannot renew it',async()=>{
  const {store,tick}=fixture();
  const args={...request,sessionTask:true};
  const intent=await store.requestScreenView(args);
  assert.equal(intent.expiresAtMs,1800003600000);
  tick(901);assert.deepEqual(await store.requestScreenView(args),intent);
  tick(2699);assert.equal(await store.readScreenViewIntent(request),null);
});
test('no long read choices or arbitrary durations',async()=>{
  const {store}=fixture();
  assert.equal(await store.requestScreenView({...request,scope:'read',task:undefined,sessionTask:true}),null);
  const m={type:'owner_screen_intent',holder,deviceId,revision,scope:'task-image',task,issuedAtMs:1000,expiresAtMs:3601000};
  assert.ok(validateOwnerScreenIntent(m,1000));
  assert.equal(validateOwnerScreenIntent({...m,expiresAtMs:3601001},1000),null);
  const {task:unused,...rest}=m;
  assert.equal(validateOwnerScreenIntent({...rest,scope:'read-image'},1000),null);
  assert.ok(validateOwnerScreenIntentRevoke({type:'owner_screen_intent_revoke',revision,deviceId,expiresAtMs:m.expiresAtMs},1000));
});
test('same window remains revocable, scoped and action-limited past minute 15',()=>{
  let t=1;
  const {operator,reader}=createScreenViewGrants({now:()=>t});
  const args={holder,device:deviceId,image:true,ttlMs:3600000,admission:()=>{},selectedWindow:{
    name:'Test',hwnd:123,processId:1,processName:'chrome',processBirth:'2026-01-01T00:00:00.000Z',
    windowRuntimeId:'1,2',className:'Test',rect:{x:0,y:0,width:400,height:300}}};
  assert.throws(()=>operator.approveLocalSelection(args));
  assert.throws(()=>operator.approveLocalTask({...args,...task,ttlMs:3600001}));
  const id=operator.approveLocalTask({...args,...task});
  t+=900001;
  const auth={id,holder,device:deviceId,image:true};
  assert.throws(()=>reader.authorize({...auth,action:'toggle'}));
  assert.equal(reader.reserveAction({...auth,action:'click'}).remaining,0);
  assert.throws(()=>reader.reserveAction({...auth,action:'type'}));
  operator.revoke(id);
  assert.throws(()=>reader.authorize(auth));
});
