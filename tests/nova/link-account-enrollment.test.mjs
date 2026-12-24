import test from 'node:test';
import assert from 'node:assert/strict';
import { handleLink, JacoLinkPairing, JacoLinkRoom } from '../../site/jacocode.com/link.mjs';
import { TERMS_VERSION } from '../../site/jacocode.com/terms.mjs';
const origin='https://link-fixture.example.invalid';
const accountSecret='test-session-secret-not-used-outside-tests';
const enc=new TextEncoder();
const fakeA='google-fixture-a', fakeB='google-fixture-b';
class Store{
  constructor(){this.data=new Map();this.tail=Promise.resolve();}
  async get(k){return this.data.get(k);}
  async put(k,v){this.data.set(k,v);}
  async setAlarm(){}
  async list({prefix=''}={}){return new Map([...this.data].filter(([key])=>key.startsWith(prefix)));}
  transaction(fn){const next=this.tail.then(()=>fn(this));this.tail=next.catch(()=>{});return next;}
}
const namespace=(build)=>{const entries=new Map();return {entries,idFromName:n=>n,get(n){if(!entries.has(n)){const storage=new Store();entries.set(n,{storage,instance:build(storage)});}return {fetch:(r,i)=>entries.get(n).instance.fetch(r instanceof Request?r:new Request(r,i))};}};};
async function signed(sub){
  const body=Buffer.from(JSON.stringify({sub,email:sub+'@example.invalid',exp:Math.floor(Date.now()/1000)+3600})).toString('base64url');
  const key=await crypto.subtle.importKey('raw',enc.encode(accountSecret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return body+'.'+Buffer.from(await crypto.subtle.sign('HMAC',key,enc.encode(body))).toString('base64url');
}
async function fixture(){
  const env={PUBLIC_ORIGIN:origin,LINK_ENABLED:'1',LINK_ACCOUNT_PAIRING:'1',SESSION_SECRET:accountSecret,LINK_SIGNING_KEY:'test-link-signing-key'};
  env.LINK_PAIRINGS=namespace(storage=>new JacoLinkPairing({storage}));
  env.LINK_ROOMS=namespace(storage=>new JacoLinkRoom({storage,getWebSockets:()=>[]},env));
  const A=await signed(fakeA),B=await signed(fakeB);
  const api=(segment,session,body,extra={})=>{
    const url=new URL('/link/v1/'+segment,origin);
    return handleLink(new Request(url,{method:body===undefined?'GET':'POST',
      headers:{...(session?{cookie:'jaco_session='+session}:{}),origin,'content-type':'application/json',...extra},body:body===undefined?undefined:JSON.stringify(body)}),env,url);
  };
  const terms={version:TERMS_VERSION,fullAccess:true,read:true};
  return {env,A,B,api,terms};
}
test('new enrollment starts only in same-origin signed account; mobile list omits secrets',async()=>{
  const {env,A,B,api}=await fixture(),device={name:'RTX',version:'0.25.1',account:fakeB};
  assert.equal((await api('enrollment/start',null,device)).status,401);
  assert.equal((await api('enrollment/start',A,device,{origin:'https://example.invalid'})).status,403);
  env.LINK_ACCOUNT_PAIRING='0';
  assert.equal((await api('enrollment/start',A,device)).status,404);
  env.LINK_ACCOUNT_PAIRING='1';
  const start=await api('enrollment/start',A,device);
  assert.equal(start.status,201);
  const {requestId,pollToken}=await start.json();
  const owner=await (await api('enrollment/pending',A)).json();
  assert.equal(owner.pending[0].name,'RTX');assert.equal(owner.pending[0].version,'0.25.1');
  assert.equal(owner.pending[0].requestId,requestId);
  assert.ok(!JSON.stringify(owner).includes(pollToken));
  assert.deepEqual((await (await api('enrollment/pending',B)).json()).pending,[]);
});
test('wrong account and legacy claim denied; same account approval and delivery each happen once',async()=>{
  const {A,B,api,terms}=await fixture();
  for(const session of [A,B])assert.equal((await api('terms',session,terms)).status,200);
  const {requestId,pollToken}=await (await api('enrollment/start',A,{name:'RTX',version:'0.25.1'})).json();
  assert.equal((await api('enrollment/approve',B,{requestId})).status,404);
  assert.equal((await api('claim',B,{code:requestId})).status,409);
  const poll=(token=pollToken)=>api('enrollment/poll',null,{requestId},{authorization:'Bearer '+token});
  assert.equal((await poll('x'.repeat(43))).status,401);
  assert.equal((await (await poll()).json()).state,'PENDING');
  const approvals=await Promise.all([api('enrollment/approve',A,{requestId}),api('enrollment/approve',A,{requestId})]);
  assert.deepEqual(approvals.map(r=>r.status).sort(),[200,409]);
  assert.deepEqual((await (await api('enrollment/pending',A)).json()).pending,[]);
  const deliveries=await Promise.all([poll(),poll()]);
  assert.deepEqual(deliveries.map(r=>r.status).sort(),[200,410]);
  const delivered=await deliveries.find(r=>r.ok).json();
  const claims=JSON.parse(Buffer.from(delivered.hostToken.split('.')[0],'base64url').toString());
  assert.equal(claims.sub,fakeA);assert.equal(claims.did,requestId);
});
test('expiry and missing terms fail closed',async()=>{
  const {env,A,api,terms}=await fixture();
  const {requestId,pollToken}=await (await api('enrollment/start',A,{name:'RTX',version:'0.25.1'})).json();
  assert.equal((await api('enrollment/approve',A,{requestId})).status,403);
  await api('terms',A,terms);
  const storage=env.LINK_PAIRINGS.entries.get('pair:'+requestId).storage;
  const state=await storage.get('pair');
  await storage.put('pair',{...state,until:Date.now()-1});
  assert.equal((await api('enrollment/approve',A,{requestId})).status,410);
  assert.equal((await api('enrollment/poll',null,{requestId},{authorization:'Bearer '+pollToken})).status,410);
});

async function registeredOldHost(env,sub,deviceId){
  env.LINK_ROOMS.get('account:'+sub);
  const localStore=env.LINK_ROOMS.entries.get('account:'+sub).storage;
  await localStore.put('device:'+deviceId,{name:'RTX fixture',version:'0.23.1'});
  const t=Math.floor(Date.now()/1000);
  const body=Buffer.from(JSON.stringify({aud:'jaco-link',role:'host',sub,did:deviceId,iat:t,exp:t+600})).toString('base64url');
  const key=await crypto.subtle.importKey('raw',enc.encode(env.LINK_SIGNING_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return {localStore, ticket:body+'.'+Buffer.from(await crypto.subtle.sign('HMAC',key,enc.encode(body))).toString('base64url')};
}

test('attested upgrade uses old ticket account, requires mobile approval, rejects replay and hands off only new ticket',async()=>{
  const {env,A,B,api,terms}=await fixture();
  for(const session of [A,B])await api('terms',session,terms);
  const old='old_Windows_fixture_123';
  const {ticket,localStore}=await registeredOldHost(env,fakeA,old);
  const clientSecret='a'.repeat(43);
  const pollHash=Buffer.from(await crypto.subtle.digest('SHA-256',enc.encode(clientSecret))).toString('base64url');
  const body={nonce:'nonce_upgrade_fixture_01',issuedAt:Date.now(),version:'0.25.1',name:'spoofed name',account:fakeB,pollHash};
  const attest=(header=ticket,data=body)=>api('enrollment/attest',null,data,{authorization:'Bearer '+header});
  assert.equal((await attest()).status,404);
  env.LINK_UPGRADE_ATTESTATION='1';
  assert.equal((await attest('tampered')).status,401);
  const start=await attest();
  assert.equal(start.status,201);
  const {requestId}=await start.json();
  assert.equal((await attest()).status,409);
  assert.equal((await attest(ticket,{...body,nonce:'nonce_upgrade_fixture_02',issuedAt:Date.now()-65_000})).status,400);
  const queue=await (await api('enrollment/pending',A)).json();
  assert.equal(queue.pending[0].name,'RTX fixture');
  assert.equal(queue.pending[0].upgrade,true);
  assert.deepEqual((await (await api('enrollment/pending',B)).json()).pending,[]);
  assert.equal((await api('enrollment/approve',B,{requestId})).status,404);
  assert.equal((await api('enrollment/approve',A,{requestId})).status,200);
  const receipt=await (await api('enrollment/poll',null,{requestId},{authorization:'Bearer '+clientSecret})).json();
  assert.equal(receipt.state,'APPROVED');assert.notEqual(receipt.hostToken,ticket);
  assert.equal(await localStore.get('revoked:'+old),undefined,'no revocation before live cutover');
  assert.equal((await api('enrollment/poll',null,{requestId},{authorization:'Bearer '+clientSecret})).status,410);
});

test('revoked old identity can neither create nor finish an attested upgrade',async()=>{
  const {env,A,api,terms}=await fixture();env.LINK_UPGRADE_ATTESTATION='1';await api('terms',A,terms);
  const old='old_Windows_fixture_456';
  const {ticket,localStore}=await registeredOldHost(env,fakeA,old);
  const body={nonce:'nonce_upgrade_fixture_03',issuedAt:Date.now(),version:'0.25.1',pollHash:'a'.repeat(43)};
  const attest=data=>api('enrollment/attest',null,data,{authorization:'Bearer '+ticket});
  const r=await attest(body);assert.equal(r.status,201);
  const {requestId}=await r.json();
  await localStore.put('revoked:'+old,true);
  assert.equal((await attest({...body,nonce:'nonce_upgrade_fixture_04'})).status,403);
  assert.equal((await api('enrollment/approve',A,{requestId})).status,403);
});

test('Windows compatibility connector bridges distinct local states without exposing old ticket',async t=>{
  const {env,A,B,api,terms}=await fixture();env.LINK_UPGRADE_ATTESTATION='1';
  await api('terms',A,terms);await api('terms',B,terms);
  const old='old_Windows_fixture_789';
  const {ticket,localStore}=await registeredOldHost(env,fakeA,old);
  const fs=await import('node:fs/promises'),os=await import('node:os'),path=await import('node:path');
  const {createJacoLinkHost}=await import('../../runtime/src/server/connected/jacoLinkHost.mjs');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jaco-link-bridge-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const oldFile=path.join(dir,'old','host.json'),newFile=path.join(dir,'new','host.json');
  await fs.mkdir(path.dirname(oldFile));
  const baseline=JSON.stringify({hostToken:ticket,deviceId:old,origin:'https://jacocode.com'});
  await fs.writeFile(oldFile,baseline);
  const requests=[], jobs=[];
  const fetchImpl=(url,init)=>{
    assert.equal(new URL(url).origin,'https://jacocode.com');assert.equal(new URL(url).search,'');
    assert.equal(init.redirect,'error');
    requests.push({url,init});
    return handleLink(new Request(url,init),env,new URL(url));
  };
  class FakeSocket{on(){} close(){}}
  const opts={fetchImpl,websocketFactory:()=>new FakeSocket(),schedule:fn=>{jobs.push(fn);return jobs.length;},cancel:()=>{}};
  const source=createJacoLinkHost({...opts,file:oldFile});
  const alias=createJacoLinkHost({...opts,file:oldFile});
  await assert.rejects(alias.beginUpgradeFrom(source,'0.25.1'),/UPGRADE_TARGET_ALREADY_CONFIGURED/);
  const target=createJacoLinkHost({...opts,file:newFile});
  const status=await target.beginUpgradeFrom(source,'0.25.1');
  assert.equal(status.state,'AWAITING_ACCOUNT_APPROVAL');assert.equal(status.pairing,null);
  assert.ok(status.upgradeApproval.expiresAt);
  assert.doesNotMatch(JSON.stringify(status),/pollToken|hostToken/);
  assert.equal(await fs.readFile(oldFile,'utf8'),baseline);
  const pending=JSON.parse(await fs.readFile(newFile,'utf8')).pending;
  const attest=JSON.parse(requests[0].init.body);
  assert.notEqual(attest.pollHash,pending.pollToken);
  assert.ok(!JSON.stringify(attest).includes(ticket));
  assert.equal((await api('enrollment/approve',B,{requestId:pending.code})).status,404);
  assert.equal((await api('enrollment/approve',A,{requestId:pending.code})).status,200);
  jobs.shift()();
  for(let n=0;n<40&&!target.status().configured;n++)await new Promise(r=>setTimeout(r,5));
  assert.equal(target.status().configured,true);
  const result=JSON.parse(await fs.readFile(newFile,'utf8'));
  assert.notEqual(result.hostToken,ticket);
  assert.equal(await fs.readFile(oldFile,'utf8'),baseline);
  assert.equal(await localStore.get('revoked:'+old),undefined);
  assert.ok(requests.filter(q=>q.init.headers.authorization==='Bearer '+ticket).length===1);
  source.stop();target.stop();
});

test('attested candidate and old runtime do not auto-retire each other on reconnect',async()=>{
  const storage=new Store();
  const room=new JacoLinkRoom({storage,getWebSockets:()=>[]},{});
  const old='owner_old_machine_123',next='owner_new_machine_123',machineId='a'.repeat(32);
  await storage.put('device:'+old,{name:'RTX',machineId});
  await storage.put('device:'+next,{name:'RTX',upgradePending:true});
  await room.saveIdentity({deviceId:next},{name:'RTX',machineId});
  assert.equal(await storage.get('revoked:'+old),undefined);
  await room.saveIdentity({deviceId:old},{name:'RTX',machineId});
  assert.equal(await storage.get('revoked:'+next),undefined);
  assert.equal((await storage.get('device:'+next)).upgradePending,true);
});

test('production refuses preview when Link is open to all Google accounts',async()=>{
  const {env,A,api}=await fixture();
  env.PUBLIC_ORIGIN='https://jacocode.com';
  env.LINK_UPGRADE_ATTESTATION='1';
  assert.equal((await api('enrollment/pending',A)).status,404);
  assert.equal((await api('enrollment/poll',null,{requestId:'valid_enrollment_id_123'})).status,404);
});
