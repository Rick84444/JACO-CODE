import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createJacoLinkHost} from '../../runtime/src/server/connected/jacoLinkHost.mjs';
import {createGrantStore} from '../../site/jacocode.com/oauth-grant-store.mjs';

const start=1800000000000, deviceId='D'.repeat(22), revision='12345678-1234-1234-1234-123456789abc';
const intent={type:'owner_screen_intent',revision,deviceId,holder:'a'.repeat(32),scope:'read-image',issuedAtMs:start,expiresAtMs:start+900000};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(t){
  t.mock.timers.enable({apis:['Date','setTimeout'],now:start});
  const dir=mkdtempSync(join(tmpdir(),'jaco-test-')),file=join(dir,'link.json');
  writeFileSync(file,JSON.stringify({deviceId,hostToken:'fixture'}),{mode:0o600});
  const lists=[],socket=Object.assign(new EventEmitter(),{readyState:1,close(){},send(raw){
    const msg=JSON.parse(raw);if(msg.type==='owner_screen_candidates')lists.push(msg);
  }});
  const ownerScreen={candidates:async()=>({verify:async w=>w,authorize:()=>true,candidates:[{name:'Test',processName:'chrome'}]}),approve:()=> 'fixture',revoke(){}};
  const host=createJacoLinkHost({file,websocketFactory:()=>socket,ownerScreen});
  t.after(()=>{host.stop();rmSync(dir,{recursive:true,force:true});});
  host.resume();
  const send=m=>socket.emit('message',JSON.stringify(m));
  send(intent);
  return {lists,send,ownerScreen};
}
test('renew expired choices once per minute and stop on selection',async t=>{
  const {lists,send,ownerScreen}=fixture(t);
  let approvals=0;
  ownerScreen.approve=()=>{approvals++;return 'fixture';};
  await flush();
  assert.equal(lists.length,1);
  t.mock.timers.tick(59999);await flush();assert.equal(lists.length,1);
  t.mock.timers.tick(1);await flush();assert.equal(lists.length,2);
  assert.notEqual(lists[0].candidates[0].token,lists[1].candidates[0].token);
  for(const [i,m] of lists.entries()){
    send({type:'owner_screen_select',deviceId,revision,expiresAtMs:m.expiresAtMs,token:m.candidates[0].token});
    await flush();assert.equal(approvals,i);
  }
  t.mock.timers.tick(61000);await flush();assert.equal(lists.length,2);
});
test('withdrawal cancels a pending refresh in flight',async t=>{
  const {lists,send,ownerScreen}=fixture(t);await flush();
  const {promise,resolve}=Promise.withResolvers(),original=ownerScreen.candidates;
  let calls=0;ownerScreen.candidates=()=>{calls++;return promise;};
  t.mock.timers.tick(60000);await flush();assert.equal(calls,1);
  send({type:'owner_screen_intent_revoke',revision,deviceId,expiresAtMs:intent.expiresAtMs});
  resolve(await original());await flush();t.mock.timers.tick(61000);await flush();
  assert.equal(lists.length,1);assert.equal(calls,1);
});
test('no refresh beyond original request expiry',async t=>{
  const {lists}=fixture(t);await flush();
  for(let i=0;i<16;i++){t.mock.timers.tick(60000);await flush();}
  assert.equal(lists.length,15);assert.equal(lists.at(-1).expiresAtMs,intent.expiresAtMs);
});
test('store replaces only expired choices, never reserved selections',async t=>{
  t.mock.timers.enable({apis:['Date'],now:start});
  const id='i'.repeat(22),ownerBinding='b'.repeat(43),hostSessionId='host_session';
  const db=new Map([['oauth:v2:grant:'+id,{expiresAt:start/1000+3600,idleUntil:start/1000+3600,refresh:['x'],codeUsed:true,exempt:true,
    scopes:['jaco.read','jaco.tools'],screenViewIntent:{...intent,ownerBinding,delivery:{hostSessionId,state:'HOST_RECEIVED_PENDING_UI'}}}]]);
  const store=createGrantStore({transaction:fn=>fn({list:()=>db,get:k=>db.get(k),put:(k,v)=>db.set(k,v)})});
  const args={id,ownerBinding,hostSessionId,deviceId,revision};
  const record=token=>store.recordScreenViewCandidates({...args,message:{type:'owner_screen_candidates',deviceId,revision,expiresAtMs:Date.now()+60000,candidates:[{token,label:'Test',process:'chrome'}]}});
  const old='a'.repeat(32),fresh='b'.repeat(32);
  assert.equal(await record(old),true);assert.equal(await record(fresh),false);
  t.mock.timers.tick(60000);assert.equal(await record(fresh),true);
  const reserve=token=>store.reserveScreenViewSelection({...args,token,expiresAtMs:Date.now()+60000});
  assert.equal(await reserve(old),null);assert.ok(await reserve(fresh));
  t.mock.timers.tick(60000);assert.equal(await record(old),false);
});
test('a window list that arrives before the ack is kept, and only from the session the request was delivered to',async()=>{
  const id='i'.repeat(22),ownerBinding='b'.repeat(43),hostSessionId='host_session',at=Math.floor(Date.now()/1000);
  const fresh={...intent,issuedAtMs:at*1000,expiresAtMs:at*1000+intent.expiresAtMs-intent.issuedAtMs},key='oauth:v2:grant:'+id;
  const db=new Map([[key,{expiresAt:at+3600,idleUntil:at+3600,refresh:['x'],codeUsed:true,exempt:true,
    scopes:['jaco.read','jaco.tools'],screenViewIntent:{...fresh,ownerBinding,delivery:{hostSessionId,state:'DELIVERY_ATTEMPTED'}}}]]);
  const store=createGrantStore({transaction:fn=>fn({list:()=>db,get:k=>db.get(k),put:(k,v)=>db.set(k,v)})});
  const args={ownerBinding,deviceId,revision},message={type:'owner_screen_candidates',deviceId,revision,expiresAtMs:Date.now()+30000,candidates:[{token:'a'.repeat(32),label:'Test',process:'chrome'}]};
  assert.equal(await store.recordScreenViewCandidates({...args,hostSessionId:'other_session',message}),false);
  assert.equal(await store.recordScreenViewCandidates({...args,hostSessionId,message}),true);
  assert.equal(db.get(key).screenViewIntent.delivery.state,'HOST_RECEIVED_PENDING_UI');
  assert.equal(await store.acknowledgeScreenViewIntent({...args,hostSessionId}),false,'the late ack changes nothing');
  assert.equal(db.get(key).screenViewIntent.selection.tokens.length,1);
  // Never delivered to a host: a list proves nothing.
  db.set(key,{...db.get(key),screenViewIntent:{...fresh,ownerBinding}});
  assert.equal(await store.recordScreenViewCandidates({...args,hostSessionId,message}),false);
});

test('stalled discovery retries without accepting stale windows or granting access',async t=>{
  const {lists,ownerScreen}=fixture(t);
  await flush();
  const slow=Promise.withResolvers(),original=ownerScreen.candidates;
  let calls=0,approvals=0;
  ownerScreen.approve=()=>{approvals++;};
  ownerScreen.candidates=()=>++calls===1?slow.promise:original();
  t.mock.timers.tick(60000);await flush();
  t.mock.timers.tick(15000);await flush();
  t.mock.timers.tick(60000);await flush();
  assert.equal(calls,2);
  assert.equal(lists.length,2);
  slow.resolve(await original());await flush();
  assert.equal(lists.length,2);
  assert.equal(approvals,0);
});
