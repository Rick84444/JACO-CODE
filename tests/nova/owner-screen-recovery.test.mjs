import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createJacoLinkHost} from '../../runtime/src/server/connected/jacoLinkHost.mjs';
export const entry='createJacoLinkHost';
const start=1800000000000, deviceId='D'.repeat(22), revision='12345678-1234-1234-1234-123456789abc';
const intent={type:'owner_screen_intent',revision,deviceId,holder:'a'.repeat(32),scope:'read-image',issuedAtMs:start,expiresAtMs:start+900000};
const good=()=>({candidates:[{name:'Notepad fixture',processName:'notepad'}],verify:async w=>w,authorize:()=>true});
const flush=()=>new Promise(r=>setImmediate(r));
async function fixture(mod,options,exercise){
  const dir=mkdtempSync(join(tmpdir(),'jaco-native-recovery-test-'));const file=join(dir,'link.json');writeFileSync(file,JSON.stringify({deviceId,hostToken:'fixture'}),{mode:0o600});
  const original=Date.now;let time=start,seq=0;Date.now=()=>time;
  const timers=new Map();const schedule=(fn,ms)=>{const id={seq:++seq,unref(){}};timers.set(id,{fn,at:time+ms});return id;};const cancel=id=>timers.delete(id);
  const tick=async ms=>{const end=time+ms;while(true){const next=[...timers.entries()].sort((a,b)=>a[1].at-b[1].at||a[0].seq-b[0].seq)[0];if(!next||next[1].at>end)break;time=next[1].at;timers.delete(next[0]);next[1].fn();await flush();}time=end;await flush();};
  const lists=[],attempts=[],messages=[];let approvals=0,calls=0,revoke=0;
  let provider=options.provider||(()=>good());let sendThrows=options.sendThrows||0;
  const socket=Object.assign(new EventEmitter(),{readyState:1,close(){this.readyState=3;},send(raw){const m=JSON.parse(raw);messages.push(m.type);if(m.type==='owner_screen_candidates'){attempts.push(m);if(sendThrows>0){sendThrows--;throw Error('private title and token must not escape');}lists.push(m);}}});
  const ownerScreen={approve(){approvals++;return 'fixture-scope';},revoke(){revoke++;}};
  const setProvider=fn=>{provider=fn;ownerScreen.candidates=(...args)=>{calls++;return provider(...args);};};if(!options.missing)setProvider(provider);
  const host=mod.createJacoLinkHost({file,schedule,cancel,websocketFactory:()=>socket,fetchImpl:()=>{throw Error('LAB_NETWORK_DISABLED');},ownerScreen});
  const send=m=>socket.emit('message',JSON.stringify(m));
  const select=(m,token=m.candidates[0]?.token)=>send({type:'owner_screen_select',deviceId,revision,expiresAtMs:m.expiresAtMs,token});
  const state=()=>host.status().candidateRecovery||{};
  try{host.resume();send(intent);if(options.beforeFlush)options.beforeFlush({send,socket,advance:ms=>{time+=ms;}});await flush();return await exercise({lists,attempts,messages,tick,send,select,state,host,setProvider,advance:ms=>{time+=ms;},counts:()=>({calls,approvals,revoke})});}
  finally{host.stop();Date.now=original;rmSync(dir,{recursive:true,force:true});}
}
const caseOf=(name,options,run)=>({name,run:mod=>fixture(mod,options,run)});
export const cases=[
caseOf('valid candidate never implies consent; explicit fresh selection only',{},async f=>{assert.equal(f.lists.length,1);assert.equal(f.counts().approvals,0);f.select(f.lists[0]);await flush();assert.equal(f.counts().approvals,1);await f.tick(61000);assert.equal(f.lists.length,1);return true;}),
caseOf('ordinary refresh 60s invalidates old token',{},async f=>{const old=f.lists[0];await f.tick(59999);assert.equal(f.lists.length,1);await f.tick(1);assert.equal(f.lists.length,2);f.select(old);await flush();assert.equal(f.counts().approvals,0);f.select(f.lists[1]);await flush();assert.equal(f.counts().approvals,1);return true;}),
caseOf('initial provider unavailable recovers after wiring', {missing:true},async f=>{assert.equal(f.lists.length,0);f.setProvider(good);await f.tick(5000);assert.equal(f.lists.length,1);assert.equal(f.counts().approvals,0);return true;}),
caseOf('startup rejection recovers without new owner request',{provider:()=>{throw Error('SCREEN_PROVIDER_NOT_READY')}},async f=>{assert.equal(f.lists.length,0);f.setProvider(good);await f.tick(5000);assert.equal(f.lists.length,1);return true;}),
caseOf('malformed provider response recovers', {provider:()=>({candidates:[],authorize:()=>true})},async f=>{f.setProvider(good);await f.tick(5000);assert.equal(f.lists.length,1);return true;}),
caseOf('invalid descriptors do not poison a valid sibling',{provider:()=>({...good(),candidates:[{name:'',processName:'notepad'},...good().candidates,{name:'bad\u0000title',processName:'notepad'},{name:'x'.repeat(301),processName:'x'}]})},async f=>{assert.equal(f.lists.length,1);assert.equal(f.lists[0].candidates.length,1);assert.equal(f.lists[0].candidates[0].label,'Notepad fixture');return true;}),
caseOf('all invalid descriptors give empty not grant',{provider:()=>({...good(),candidates:[{name:'',processName:'notepad'}]})},async f=>{assert.equal(f.lists.length,1);assert.deepEqual(f.lists[0].candidates,[]);assert.equal(f.counts().approvals,0);return true;}),
caseOf('hanging provider bounded and never overlapping', {provider:()=>new Promise(()=>{})},async f=>{await f.tick(30000);assert.equal(f.state().CANDIDATE_TIMEOUT,1);await f.tick(120000);assert.equal(f.counts().calls,1);assert.equal(f.lists.length,0);return true;}),
caseOf('late completion discarded then recovered with fresh enumeration',{provider:()=>new Promise(()=>{})},async f=>{return true;}), // replaced by fresh fixture below
caseOf('uncertain send invalidates the token and waits original expiry',{sendThrows:1},async f=>{assert.equal(f.attempts.length,1);f.select(f.attempts[0]);await flush();assert.equal(f.counts().approvals,0);await f.tick(59999);assert.equal(f.attempts.length,1);await f.tick(1);assert.equal(f.lists.length,1);assert.equal(f.counts().approvals,0);return true;}),
caseOf('revocation cancels future retry',{provider:()=>{throw Error('fixture refusal')}},async f=>{f.send({type:'owner_screen_intent_revoke',revision,deviceId,expiresAtMs:intent.expiresAtMs});f.setProvider(good);await f.tick(90000);assert.equal(f.lists.length,0);return true;}),
caseOf('wrong revision cannot authorize',{},{ async run(){} }), // replaced below
caseOf('status contains only bounded codes, not raw errors',{provider:()=>{throw Error('PRIVATE_TITLE_TOKEN_123')}},async f=>{const raw=JSON.stringify(f.state());assert.equal(f.state().PROVIDER_REJECTED,1);assert.ok(!raw.includes('PRIVATE_TITLE_TOKEN_123'));return true;}),
caseOf('mandate rejection remains closed',{provider:()=>{throw Error('MANDATE_REQUIRED')}},async f=>{assert.equal(f.lists.length,0);assert.equal(f.state().MANDATE_REQUIRED,1);await f.tick(5000);assert.equal(f.lists.length,0);assert.equal(f.counts().approvals,0);return true;})
];
cases[8]={name:'late completion discarded then recovered with fresh enumeration',run:mod=>{let resolve;const hanging=new Promise(r=>resolve=r);return fixture(mod,{provider:()=>hanging},async f=>{await f.tick(30000);assert.equal(f.state().CANDIDATE_TIMEOUT,1);f.setProvider(good);resolve(good());await flush();assert.equal(f.lists.length,0);await f.tick(5000);assert.equal(f.lists.length,1);assert.equal(f.counts().calls,2);return true;});}};
cases[11]=caseOf('wrong revision cannot authorize',{},async f=>{const m=f.lists[0];f.send({type:'owner_screen_select',deviceId,revision:'87654321-1234-1234-1234-123456789abc',expiresAtMs:m.expiresAtMs,token:m.candidates[0].token});await flush();assert.equal(f.counts().approvals,0);return true;});
cases.push({name:'revocation while timed-out enumeration is unresolved prevents eventual retry',run:mod=>{let resolve;const hanging=new Promise(r=>resolve=r);return fixture(mod,{provider:()=>hanging},async f=>{await f.tick(30000);f.send({type:'owner_screen_intent_revoke',revision,deviceId,expiresAtMs:intent.expiresAtMs});f.setProvider(good);resolve(good());await flush();await f.tick(60000);assert.equal(f.lists.length,0);assert.equal(f.counts().calls,1);return true;});}});
cases.push({name:'expiry during unresolved enumeration prevents late catalog',run:mod=>{let resolve;const hanging=new Promise(r=>resolve=r);return fixture(mod,{provider:()=>hanging},async f=>{await f.tick(900000);resolve(good());await flush();await f.tick(60000);assert.equal(f.lists.length,0);assert.equal(f.counts().calls,1);return true;});}});

cases.push(caseOf('revocation before deferred provider starts prevents any observation',{beforeFlush:f=>f.send({type:'owner_screen_intent_revoke',revision,deviceId,expiresAtMs:intent.expiresAtMs})},async f=>{assert.equal(f.counts().calls,0);assert.equal(f.lists.length,0);return true;}));
cases.push(caseOf('disconnect before deferred provider starts prevents any observation',{beforeFlush:f=>f.socket.emit('close',1000)},async f=>{assert.equal(f.counts().calls,0);assert.equal(f.lists.length,0);return true;}));
cases.push(caseOf('expiry before deferred provider starts prevents any observation',{beforeFlush:f=>f.advance(900000)},async f=>{assert.equal(f.counts().calls,0);assert.equal(f.lists.length,0);return true;}));
cases.push(caseOf('explicit mandate denial does not poll rapidly',{provider:()=>{throw Error('MANDATE_REQUIRED')}},async f=>{await f.tick(59999);assert.equal(f.counts().calls,1);await f.tick(1);assert.equal(f.counts().calls,2);assert.equal(f.lists.length,0);return true;}));
cases.push(caseOf('explicit screen denial does not poll rapidly',{provider:()=>{throw Error('SCREEN_ACTIVE_VIEW_NOT_GRANTED')}},async f=>{await f.tick(59999);assert.equal(f.counts().calls,1);await f.tick(1);assert.equal(f.counts().calls,2);assert.equal(f.lists.length,0);return true;}));
cases.push(caseOf('transient retries capped before slow backoff',{provider:()=>{throw Error('TEMPORARY_FIXTURE')}},async f=>{await f.tick(10000);assert.equal(f.counts().calls,3);await f.tick(59999);assert.equal(f.counts().calls,3);await f.tick(1);assert.equal(f.counts().calls,4);return true;}));

cases.push({name:'late provider cannot beat deadline when timer is delayed',run:mod=>{let resolve;const hanging=new Promise(r=>resolve=r);return fixture(mod,{provider:()=>hanging},async f=>{f.advance(31000);f.setProvider(good);resolve(good());await flush();assert.equal(f.lists.length,0);assert.equal(f.state().CANDIDATE_TIMEOUT,1);await f.tick(5000);assert.equal(f.lists.length,1);return true;});}});

for(const c of cases)test(c.name,async()=>assert.equal(await c.run({createJacoLinkHost}),true));
