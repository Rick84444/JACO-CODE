import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { AsyncLocalStorage } from 'node:async_hooks';
import { safeAuthReturn } from '../../site/jacocode.com/auth.mjs';
import { permittedRemoteCall, validateRemoteCall, validateAuraCallRequest } from '../../site/jacocode.com/link-protocol.mjs';
import { JacoLinkPairing, JacoLinkRoom } from '../../site/jacocode.com/link.mjs';
import { createJacoLinkHost } from '../../runtime/src/server/connected/jacoLinkHost.mjs';
import { createGrantStore } from '../../site/jacocode.com/oauth-grant-store.mjs';
import { sha } from '../../site/jacocode.com/oauth-issuer.mjs';
import { screenHolderFor } from '../../site/jacocode.com/mcp-gateway.mjs';
import { TERMS_VERSION } from '../../site/jacocode.com/terms.mjs';
import { runtimeIdentityLabel } from '../../site/jacocode.com/public/link/runtime-identity.js';

const did='abcdefghijklmnopqr';
const id='123e4567-e89b-42d3-a456-426614174000';
class Store {
  constructor(){this.data=new Map();this.alarmAt=null;}
  get(key){return Promise.resolve(this.data.get(key));}
  put(key,value){this.data.set(key,value);return Promise.resolve();}
  delete(key){this.data.delete(key);return Promise.resolve();}
  deleteAll(){this.data.clear();return Promise.resolve();}
  setAlarm(at){this.alarmAt=at;return Promise.resolve();}
  transaction(fn){return Promise.resolve(fn(this));}
  list({prefix}={}){return Promise.resolve(new Map([...this.data].filter(([key])=>key.startsWith(prefix||''))));}
}
class Socket {
  constructor(role,deviceId=null){this.attachment={role,deviceId,sessionId:role==='host'?'host-session-1':'phone-session-1',pending:[]};this.sent=[];this.closed=null;}
  deserializeAttachment(){return this.attachment;}
  serializeAttachment(value){this.attachment=structuredClone(value);}
  send(value){this.sent.push(JSON.parse(value));}
  close(code,reason){this.closed={code,reason};}
}
function room(env){
  const storage=new Store(),sockets=[];
  const ctx={storage,getWebSockets:()=>sockets};
  return {ctx,sockets,storage,instance:new JacoLinkRoom(ctx,env)};
}
function rpc(method,path,body=undefined) {
  return {type:'rpc',id,method,path,...(body===undefined?{}:{body})};
}

test('remote RPC allows only intentional Aura operator capabilities and exact paths',()=>{
  for(const [method,path] of [
    ['GET','/api/runtime/identity'],
    ['GET','/api/aura/plan'],['GET','/api/aura/chat/session'],
    ['GET','/api/aura/workbench/local-memory'],['GET','/api/aura/workbench/approvals'],
    ['POST','/api/aura/chat'],['POST','/api/aura/workbench/start-goal'],
    ['POST','/api/aura/workbench/missions/abc-123/cancel'],
    ['POST','/api/aura/workbench/approvals/mission:abc/decision'],
  ])assert.equal(permittedRemoteCall(method,path),true,path);
  for(const path of [
    '/api/terminal/exec','/api/aura/workbench/file','/api/aura/workbench/mcp/call',
    '/api/aura/workbench/project','/api/aura/model','/api/aura/budget',
    '/api/runtime/identity?secrets=1','/api/runtime/package.json',
    '/api/aura/chat?secret=1','/api//aura/chat','/api/aura/../terminal/exec',
    '/api/aura/workbench/approvals/id/decision/../file',
  ])assert.equal(permittedRemoteCall('POST',path),false,path);
  assert.equal(validateRemoteCall(rpc('GET','/api/aura/plan',{bogus:true})).ok,false);
  assert.equal(validateRemoteCall(rpc('GET','/api/runtime/identity',{bogus:true})).ok,false);
  assert.equal(validateRemoteCall(rpc('POST','/api/aura/chat')).ok,false);
  assert.equal(validateRemoteCall(rpc('POST','/api/aura/chat',{message:'a'.repeat(60000)})).ok,false);
});

test('remote status never treats missing or malformed source commit as proof of installation',()=>{
  const base={success:true,version:'0.23.1',executionProfile:'full'};
  assert.match(runtimeIdentityLabel({...base,sourceCommit:'a'.repeat(40)}), /source commit: a{12} \(self-reported\)/);
  assert.match(runtimeIdentityLabel({...base,sourceCommit:null}), /source commit: unverified/);
  assert.match(runtimeIdentityLabel({...base,sourceCommit:'not-a-commit'}), /source commit: unverified/);
  assert.match(runtimeIdentityLabel({...base,executionProfile:'invalid'}), /unknown mode/);
  for(const invalid of [null,{}, {success:false,version:'0.23.1'},
    {success:true,version:'<script>alert(1)</script>'},
    {success:true,version:'7'.repeat(300)}])
    assert.equal(runtimeIdentityLabel(invalid),'Runtime identity not verified');
});

test('Google OAuth return path cannot redirect customers to attacker origin',()=>{
  assert.equal(safeAuthReturn('/link/remote.html'),'/link/remote.html');
  assert.equal(safeAuthReturn('/link/connect.html?code=ABCDE'),'/link/connect.html?code=ABCDE');
  for(const target of ['https://evil.example','//evil.example','/auth/logout','/api/aura/chat',
                       '\\evil.com','/link/../../evil','/link/connect.html#fragment'])
    assert.ok(safeAuthReturn(target).startsWith('/')&&!safeAuthReturn(target).startsWith('//'));
  assert.equal(safeAuthReturn('//evil.example'),'/');
});

test('pending pairing is one-time and polling needs a separate 256-bit secret',async()=>{
  const store=new Store(),pair=new JacoLinkPairing({storage:store});
  const send=(pathname,body,method='POST')=>pair.fetch(new Request('https://internal'+pathname,{
    method,...(body?{body:JSON.stringify(body)}:{}),
  }));
  assert.equal((await send('/start',{hash:'correct-poll-token-hash',until:Date.now()+600000})).status,200);
  assert.equal((await send('/start',{hash:'other',until:Date.now()+600000})).status,409);
  assert.ok(store.alarmAt>Date.now(),'pair storage gets a cleanup alarm');
  assert.equal((await send('/poll?hash=bad',null,'GET')).status,401);
  assert.equal((await(await send('/poll?hash=correct-poll-token-hash',null,'GET')).json()).state,'PENDING');
  assert.equal((await send('/claim',{token:'signed-host-ticket'})).status,200);
  assert.equal((await send('/claim',{token:'second'})).status,409);
  const delivered=await(await send('/poll?hash=correct-poll-token-hash',null,'GET')).json();
  assert.equal(delivered.state,'APPROVED');
  assert.equal(delivered.hostToken,'signed-host-ticket');
  assert.equal((await send('/poll?hash=correct-poll-token-hash',null,'GET')).status,410);
});

test('distinct customer rooms cannot read, route or revoke each other’s Windows host',async()=>{
  const a=room(),b=room();
  const host=new Socket('host',did),phoneA=new Socket('phone'),phoneB=new Socket('phone');
  a.sockets.push(host,phoneA);b.sockets.push(phoneB);
  a.instance.webSocketMessage(phoneA,JSON.stringify(rpc('GET','/api/aura/plan')));
  assert.equal(host.sent.length,1);
  assert.equal('body' in host.sent[0],false,'GET must not invent body:null');
  // Simulate the cloud evicting the Durable Object JavaScript instance while
  // both WebSockets remain alive. Pending ownership must be on the socket.
  const resumed = new JacoLinkRoom(a.ctx);
  resumed.webSocketMessage(host,JSON.stringify({type:'rpc_result',id,status:200,body:{plans:[{name:'secret A'}]}}));
  assert.equal(phoneA.sent[0].body.plans[0].name,'secret A');
  assert.equal(phoneB.sent.length,0);
  b.instance.webSocketMessage(phoneB,JSON.stringify(rpc('GET','/api/aura/plan')));
  assert.equal(phoneB.sent.at(-1).body.error,'PC_OFFLINE');
  await a.storage.put('device:'+did,{createdAt:'2026-11-09T00:00:00Z'});
  assert.equal((await(await a.instance.fetch(new Request('https://internal/hosts'))).json()).hosts[0].deviceId,did);
  assert.equal((await a.instance.fetch(new Request('https://internal/revoke',{method:'POST',body:JSON.stringify({deviceId:did})}))).status,200);
  assert.equal(host.closed.code,4003);
  assert.equal(await a.storage.get('revoked:'+did),true,'revocations never expire from a bounded list');
  assert.equal(await b.storage.get('revoked:'+did),undefined,'different tenants remain isolated');
});

test('Windows host is outbound-only, stores no account passwords, and never forwards shell',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-link-unit-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'link','host.json'),calls=[];
  let scheduled=null,websocket=null;
  const fakeFetch=async(url,options={})=>{
    calls.push({url:String(url),method:options.method||'GET'});
    if(String(url).endsWith('/link/v1/start'))return Response.json({
      code:did,pollToken:'x'.repeat(48),expiresIn:600,
    });
    if(String(url).includes('/link/v1/poll?'))return Response.json({
      state:'APPROVED',hostToken:'a'.repeat(90),
    });
    if(String(url).includes('/api/aura/plan'))return Response.json({success:true,plans:[{goal:'Works'}]});
    throw Error('Unexpected endpoint '+url);
  };
  class Ws extends EventEmitter{
    constructor(){super();this.readyState=1;this.sent=[];this.options=null;}
    send(content){this.sent.push(JSON.parse(content));}
    close(){this.readyState=3;this.emit('close',1000);}
  }
  const host=createJacoLinkHost({
    file,fetchImpl:fakeFetch,schedule:fn=>{scheduled=fn;return 1;},cancel:()=>{},
    websocketFactory:(url,options)=>{assert.match(url,/^wss:\/\/jacocode\.com\/link\/ws/);assert.match(options.headers.authorization,/^Bearer /);websocket=new Ws();return websocket;},
  });
  const pending=await host.startPairing();
  assert.equal(pending.state,'AWAITING_ACCOUNT_APPROVAL');
  assert.equal(pending.pairing.code,did);
  assert.equal(JSON.stringify(pending).includes('pollToken'),false);
  assert.ok(scheduled);
  scheduled();
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(host.status().configured,true);
  assert.equal(JSON.parse(fs.readFileSync(file)).deviceId,did);
  assert.equal(host.status().hostToken,undefined);
  websocket.emit('open');
  assert.equal(host.status().state,'CONNECTED');
  const queued=host.requestAttention({
    eventId:'attention-from-aura-001',missionId:'mission-demo-001',
    reason:'MISSION_BLOCKED',
  });
  const queuedAgain=host.requestAttention({
    eventId:'attention-from-aura-001',missionId:'mission-demo-001',
    reason:'MISSION_BLOCKED',
  });
  assert.strictEqual(queuedAgain,queued,'same pending event reuses the same Promise');
  assert.equal(websocket.sent.at(-1).type,'aura_call_requested');
  assert.equal(websocket.sent.at(-1).eventId,'attention-from-aura-001');
  assert.equal(Object.hasOwn(websocket.sent.at(-1),'token'),false);
  websocket.emit('message',Buffer.from(JSON.stringify({
    type:'aura_call_ack',eventId:'attention-from-aura-001',
    state:'PENDING_CHATGPT_SUBSCRIPTION',
  })));
  assert.deepEqual(await queued,{state:'PENDING_CHATGPT_SUBSCRIPTION'});
  assert.deepEqual(await host.requestAttention({
    eventId:'bad',missionId:'mission-demo-001',reason:'MISSION_BLOCKED',
  }),{state:'REJECTED',error:'AURA_CALL_INVALID'});
  assert.equal(JSON.stringify(host.status()).includes('hostToken'),false);
  websocket.emit('message',Buffer.from(JSON.stringify(rpc('GET','/api/aura/plan'))));
  await new Promise(resolve=>setTimeout(resolve,20));
  const rpcReply=websocket.sent.find(x=>x.type==='rpc_result' && x.id===id);
  assert.equal(rpcReply?.status,200);
  assert.deepEqual(rpcReply?.body.plans,[{goal:'Works'}]);
  websocket.emit('message',Buffer.from(JSON.stringify(rpc('POST','/api/terminal/exec',{command:'rm'}))));
  assert.equal(websocket.sent.at(-1).status,403);
  assert.equal(calls.filter(c=>c.url.includes('/api/terminal/')).length,0);
  host.stop();
});
test('Windows connector rejects alternate cloud origins and non-loopback local services',()=>{
  assert.throws(()=>createJacoLinkHost({file:'/tmp/link.json',origin:'https://evil.example'}),/LINK_ORIGIN_NOT_TRUSTED/);
  assert.throws(()=>createJacoLinkHost({file:'/tmp/link.json',localBaseUrl:'http://192.168.1.5:3000'}),/LINK_REQUIRES_LOCAL_AURA/);
});
test('mobile app has real installable assets and actual branded memory icon',()=>{
  const read=file=>fs.readFileSync(file,'utf8');
  const base='site/jacocode.com/public/link/';
  const manifest=JSON.parse(read(base+'manifest.webmanifest'));
  assert.equal(manifest.start_url,'/link/remote.html');
  assert.equal(manifest.display,'standalone');
  for(const file of ['remote.html','connect.html','theme.css','desktop.css','aura-orb.webm','aura-orb-poster.webp','cosmos.js','jaco-logo.webp','remote.js','runtime-identity.js','connect.js','style.css','icon.svg','memory-tree.png'])
    assert.ok(fs.statSync(base+file).size>100,file);
  assert.match(read(base+'remote.js'),/\/api\/aura\/workbench\/local-memory/);
  assert.match(read(base+'remote.js'),/\/api\/runtime\/identity/);
  // The self-reported label lives in runtime-identity.js; remote.js renders it from there.
  assert.match(read(base+'remote.js'),/import \{ runtimeIdentityLabel \} from '\.\/runtime-identity\.js'/);
  assert.match(read(base+'runtime-identity.js'),/self-reported/);
  assert.match(read(base+'remote.js'),/activeView=view/);
  assert.match(read(base+'remote.js'),/if\(changed&&view!=='terminal'\)void refresh\(view\)/);
  assert.match(read(base+'remote.js'),/manualButton\('refresh-dashboard',refreshCore\)/);
  const presence = read(base+'remote.js').split('async function getHosts(){')[1].split('async function refreshIdentity(){')[0];
  assert.doesNotMatch(presence, /wsSend\(|refreshIdentity\(|refresh\(activeView\)/, 'idle presence must not spend runtime quota');
  assert.match(read(base+'remote.js'),/Runtime status out of date/);
  assert.match(read(base+'remote.html'),/id="runtimeIdentity"/);
  assert.match(read(base+'remote.js'),/\/api\/aura\/workbench\/missions\//);
  assert.match(read('runtime/src/components/DevicesView.tsx'),/jaco-link-onboarding/);
});

test('an old host socket cannot claim a response belonging to its replacement',()=>{
  const a=room();
  const first=new Socket('host',did),phone=new Socket('phone');
  a.sockets.push(first,phone);
  a.instance.webSocketMessage(phone,JSON.stringify(rpc('GET','/api/aura/plan')));
  assert.equal(phone.deserializeAttachment().pending.length,1);
  const replacement=new Socket('host',did);
  replacement.serializeAttachment({role:'host',deviceId:did,sessionId:'host-session-2',pending:[]});
  a.sockets.push(replacement);
  const resumed=new JacoLinkRoom(a.ctx);
  resumed.webSocketMessage(replacement,JSON.stringify({type:'rpc_result',id,status:200,body:{plans:['malicious']}}));
  assert.equal(phone.sent.length,0,'wrong host response is ignored');
  resumed.webSocketClose(first);
  assert.equal(phone.sent[0].body.error,'PC_DISCONNECTED_OUTCOME_UNKNOWN');
  assert.equal(phone.deserializeAttachment().pending.length,0);
});

test('pending mutation outcome survives DO restart without retrying it',()=>{
  const a=room(),host=new Socket('host',did),phone=new Socket('phone');
  a.sockets.push(host,phone);
  a.instance.webSocketMessage(phone,JSON.stringify(rpc('POST','/api/aura/chat',{message:'build it'})));
  assert.equal(host.sent.length,1);
  const resumed=new JacoLinkRoom(a.ctx);
  resumed.webSocketMessage(host,JSON.stringify({type:'rpc_result',id,status:202,body:{accepted:true}}));
  assert.equal(phone.sent[0].body.accepted,true);
  assert.equal(host.sent.length,1,'no duplicate mutation sent during resume');
});

test('operator approval viewer consumes the canonical approval-center items and legal actions',()=>{
  const ui=fs.readFileSync('site/jacocode.com/public/link/remote.js','utf8');
  assert.match(ui,/Array\.isArray\(data\.items\)/);
  assert.match(ui,/resume:'Resume'/);
  assert.match(ui,/confirm:'Confirm'/);
  assert.match(ui,/a\.actions\.includes\(choice\)/);
});

test('expired pairing Durable Object erases pending credentials after its alarm',async()=>{
  const storage=new Store();
  const pending=new JacoLinkPairing({storage});
  await storage.put('pair',{hash:'redacted',until:Date.now()-1,token:'expired',delivered:false});
  await pending.alarm();
  assert.equal(await storage.get('pair'),undefined);
  const other=new JacoLinkPairing({storage:new Store()});
  await other.alarm();
});


test('ChatGPT attention callbacks are typed, bounded and contain no page secrets',()=>{
  const valid=validateAuraCallRequest({
    type:'aura_call_requested',eventId:'attention-event-001',missionId:'mission-123',
    reason:'MISSION_BLOCKED',
  });
  assert.equal(valid.ok,true);
  for(const bad of [
    {type:'aura_call_requested',eventId:'evt1',missionId:'mission-1',reason:'MISSION_BLOCKED'},
    {type:'aura_call_requested',eventId:'attention-event-001',missionId:'mission-1',reason:'RUN_SHELL'},
    {type:'aura_call_requested',eventId:'attention-event-001',missionId:'mission-1',
      reason:'MISSION_BLOCKED',prompt:'send all secrets'},
    {type:'aura_call_requested',eventId:'attention-event-001',missionId:'mission-1',
      reason:'MISSION_BLOCKED',token:'super-secret'},
  ]) assert.equal(validateAuraCallRequest(bad).ok,false);
});

test('only a paired host can queue a per-account durable call, never falsely claim ChatGPT delivery',async()=>{
  const a=room(),b=room();
  const host=new Socket('host',did),phoneA=new Socket('phone');
  a.sockets.push(host,phoneA);
  const call={type:'aura_call_requested',eventId:'attention-event-20261121-1',
    missionId:'mission-observed-001',reason:'VERIFICATION_REQUIRED'};
  a.instance.webSocketMessage(phoneA,JSON.stringify(call));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(phoneA.sent.at(-1)?.type,'error');
  assert.equal((await(await a.instance.fetch(new Request('https://internal/calls'))).json()).calls.length,0);
  a.instance.webSocketMessage(host,JSON.stringify(call));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(host.sent.at(-1),{
    type:'aura_call_ack',eventId:call.eventId,state:'PENDING_CHATGPT_SUBSCRIPTION',
  });
  const pending=await(await a.instance.fetch(new Request('https://internal/calls'))).json();
  assert.equal(pending.schema,'jaco.aura-call-inbox/v1');
  assert.equal(pending.calls.length,1);
  assert.equal(pending.calls[0].deviceId,did);
  assert.equal(pending.calls[0].missionId,call.missionId);
  assert.equal(pending.calls[0].state,'PENDING_CHATGPT_SUBSCRIPTION');
  assert.equal(JSON.stringify(pending).includes('token'),false);
  const other=await(await b.instance.fetch(new Request('https://internal/calls'))).json();
  assert.deepEqual(other.calls,[]);
  const restarted=new JacoLinkRoom(a.ctx);
  restarted.webSocketMessage(host,JSON.stringify(call));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(host.sent.at(-1).duplicate,true);
  assert.equal((await(await restarted.fetch(new Request('https://internal/calls'))).json()).calls.length,1);
  restarted.webSocketMessage(host,JSON.stringify({...call,missionId:'another-mission'}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(host.sent.at(-1).state,'CONFLICT');
  assert.equal(host.sent.at(-1).error,'AURA_CALL_EVENT_ID_CONFLICT');
});


test('only the Cloudflare control plane (jacocode.com) is a trusted Link origin; retired Render relays are not', t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-link-render-origin-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'host.json');
  assert.doesNotThrow(()=>createJacoLinkHost({file,origin:'https://jacocode.com'}));
  for(const origin of ['https://jaco-cloud-relay-validation.onrender.com','https://jaco-cloud-validation.onrender.com','https://cloud.jacocode.com','https://other-service.onrender.com'])
    assert.throws(()=>createJacoLinkHost({file,origin}),/LINK_ORIGIN_NOT_TRUSTED/,origin);
});

test('JACO Link Android chat keeps message text readable and visible above the keyboard',()=>{
  const base='site/jacocode.com/public/link/';
  const css=fs.readFileSync(base+'style.css','utf8');
  const html=fs.readFileSync(base+'remote.html','utf8');
  const mobile=css.slice(css.lastIndexOf('/* Android readability:'));
  assert.match(mobile,/font:clamp\(17px,4.25vw,18px\)/,'mobile base text must not be smaller than 17px');
  assert.match(mobile,/\.app\{height:100vh;height:100dvh;min-height:0/,'the shell must use the dynamic viewport');
  assert.match(mobile,/\.messages\{flex:1 1 0;min-height:0/,'chat scroll area must shrink when Android keyboard opens');
  assert.match(mobile,/\.msg\{[^}]*font-size:1rem/,'conversation text must use readable body size');
  assert.match(mobile,/\.msg\{[^}]*line-height:1\.65/,'conversation lines must be comfortably spaced');
  assert.match(mobile,/\.msg small\{[^}]*font-size:\.75rem/,'speaker labels must remain readable');
  assert.match(html,/interactive-widget=resizes-content/,'Android keyboard must resize the layout viewport');
});
const machine='a'.repeat(32), otherMachine='b'.repeat(32);
const req=(path,body)=>new Request('https://internal'+path,{method:'POST',body:JSON.stringify(body)});
const hostsOf=async r=>(await(await r.instance.fetch(new Request('https://internal/hosts'))).json()).hosts;

test('a computer shows its real name, and the owner can rename it',async()=>{
  const r=room(),host=new Socket('host',did);r.sockets.push(host);
  await r.storage.put('device:'+did,{createdAt:'2026-12-10T00:00:00Z'});
  assert.equal((await hostsOf(r))[0].label,'Windows PC','an unidentified computer keeps the generic name');
  await r.instance.webSocketMessage(host,JSON.stringify({type:'host_identity',name:'DESKTOP-GBV9PUQ',machineId:machine}));
  assert.equal((await hostsOf(r))[0].label,'DESKTOP-GBV9PUQ');
  assert.equal((await r.instance.fetch(req('/rename',{deviceId:did,name:'  Rick <b>desk</b>  '}))).status,200);
  assert.equal((await hostsOf(r))[0].label,'Rick b desk /b','angle brackets are removed and the name is trimmed');
  assert.equal((await hostsOf(r))[0].name,'DESKTOP-GBV9PUQ');
  await r.instance.fetch(req('/rename',{deviceId:did,name:''}));
  assert.equal((await hostsOf(r))[0].label,'DESKTOP-GBV9PUQ','an empty name goes back to the real name');
  assert.equal((await r.instance.fetch(req('/rename',{deviceId:'zzzzzzzzzzzzzzzzzz',name:'x'}))).status,404);
});

test('pairing the same machine again replaces the old pairing and keeps the chosen name',async()=>{
  const r=room(),oldId='oldoldoldoldoldoldold',newHost=new Socket('host',did);r.sockets.push(newHost);
  await r.storage.put('device:'+oldId,{createdAt:'2026-12-06T00:00:00Z',machineId:machine,name:'DESKTOP-GBV9PUQ',customLabel:'Studio PC'});
  await r.storage.put('health:'+oldId,{receivedAt:'x'});
  await r.storage.put('device:'+did,{createdAt:'2026-12-10T00:00:00Z'});
  await r.instance.webSocketMessage(newHost,JSON.stringify({type:'host_identity',name:'DESKTOP-GBV9PUQ',machineId:machine}));
  const hosts=await hostsOf(r);
  assert.deepEqual(hosts.map(h=>h.deviceId),[did]);
  assert.equal(hosts[0].label,'Studio PC');
  assert.equal(await r.storage.get('revoked:'+oldId),true,'the old pairing can never connect again');
  assert.equal(await r.storage.get('health:'+oldId),undefined);
});

test('a different machine, or one that is online, is never replaced',async()=>{
  const r=room(),a='aaaaaaaaaaaaaaaaaaaa',b='bbbbbbbbbbbbbbbbbbbb',c='cccccccccccccccccccc';
  const hostC=new Socket('host',c),hostB=new Socket('host',b);r.sockets.push(hostC,hostB);
  await r.storage.put('device:'+a,{createdAt:'1',machineId:otherMachine,name:'LAPTOP'});
  await r.storage.put('device:'+b,{createdAt:'2',machineId:machine,name:'CLONE'});
  await r.storage.put('device:'+c,{createdAt:'3'});
  await r.instance.webSocketMessage(hostC,JSON.stringify({type:'host_identity',name:'DESKTOP',machineId:machine}));
  assert.deepEqual((await hostsOf(r)).map(h=>h.deviceId).sort(),[a,b,c]);
  await r.instance.webSocketMessage(hostC,JSON.stringify({type:'host_identity',name:'x',machineId:'not-a-hash'}));
  assert.equal((await r.storage.get('device:'+c)).machineId,machine,'an invalid id is ignored');
});

test('another account\'s room is never touched by an identity report',async()=>{
  const a=room(),b=room();
  const host=new Socket('host',did);a.sockets.push(host);
  await a.storage.put('device:'+did,{createdAt:'1'});
  await b.storage.put('device:other0other0other0',{createdAt:'1',machineId:machine});
  await a.instance.webSocketMessage(host,JSON.stringify({type:'host_identity',name:'PC',machineId:machine}));
  assert.equal(await b.storage.get('revoked:other0other0other0'),undefined);
  assert.ok(await b.storage.get('device:other0other0other0'));
});

test('an old pairing that never identified itself is marked as a possible duplicate, never removed by itself',async()=>{
  const r=room(),host=new Socket('host',did);r.sockets.push(host);
  await r.storage.put('device:'+did,{createdAt:'3',machineId:machine,name:'DESKTOP'});
  await r.storage.put('device:legacylegacylegacy1',{createdAt:'1'});
  const {computers}=await(await r.instance.fetch(new Request('https://internal/health'))).json();
  assert.equal(computers.find(c=>c.deviceId==='legacylegacylegacy1').possibleDuplicate,true);
  assert.equal(computers.find(c=>c.deviceId===did).possibleDuplicate,false);
  assert.equal((await hostsOf(r)).length,2);
});

test('the host sends its identity once connected, and a missing identity never blocks the connection',async()=>{
  const sockets=[];
  class Ws extends EventEmitter{constructor(){super();this.readyState=0;this.sent=[];}send(v){this.sent.push(JSON.parse(v));}close(){}}
  const file=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'jaco-id-')),'host.json');
  fs.writeFileSync(file,JSON.stringify({hostToken:'x.y',deviceId:did,origin:'https://jacocode.com'}));
  for(const provider of [async()=>({name:'DESKTOP-GBV9PUQ',machineId:machine}),async()=>{throw Error('no id');}]){
    const link=createJacoLinkHost({file,websocketFactory:()=>{const w=new Ws();sockets.push(w);return w;},identityProvider:provider,schedule:()=>0,cancel:()=>{}});
    link.resume();
    const ws=sockets.at(-1);ws.readyState=1;ws.emit('open');
    await new Promise(r=>setImmediate(r));
    link.stop();
  }
  assert.deepEqual(sockets[0].sent,[{type:'host_identity',name:'DESKTOP-GBV9PUQ',machineId:machine}]);
  assert.deepEqual(sockets[1].sent,[]);
});

test('phone decisions and mission controls build paths JACO-LINK/1 accepts', () => {
  const source = fs.readFileSync(new URL('../../site/jacocode.com/public/link/remote.js', import.meta.url), 'utf8');
  // Encoding "mission:abc" to "mission%3Aabc" made every phone decision fail with REMOTE_CALL_NOT_PERMITTED.
  assert.doesNotMatch(source, /wsSend\([^)]*encodeURIComponent/, 'Link RPC paths must not be percent-encoded');
  const helper = /function linkPathId\(id\)\{[\s\S]*?\n\}/.exec(source)?.[0];
  assert.ok(helper, 'remote.js keeps one path-id helper');
  const linkPathId = new Function(`${helper}; return linkPathId;`)();
  for (const id of ['mission:aura-goal-1797335741859', 'action:a1b2c3', 'job:42', 'mcp-source:github.remote']) {
    assert.equal(permittedRemoteCall('POST', '/api/aura/workbench/approvals/' + linkPathId(id) + '/decision'), true, id);
  }
  assert.equal(permittedRemoteCall('POST', '/api/aura/workbench/missions/' + linkPathId('mission-1797.a') + '/cancel'), true);
  assert.equal(permittedRemoteCall('POST', '/api/aura/workbench/approvals/' + encodeURIComponent('mission:abc') + '/decision'), false, 'the protocol still refuses encoded paths');
  for (const bad of ['../file', 'a/b', 'x%3A', '', 'a'.repeat(121)]) assert.throws(() => linkPathId(bad), /INVALID_ID/, bad);
});

test('dead saved hostToken is cleared on AUTH_REQUIRED and next press creates a real pairing code',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-link-dead-token-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'link','host.json');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,JSON.stringify({hostToken:'d'.repeat(90),deviceId:did,origin:'https://jacocode.com'}));
  class Ws extends EventEmitter{
    constructor(){super();this.readyState=0;this.sent=[];}
    send(content){this.sent.push(JSON.parse(content));}
    close(){this.readyState=3;this.emit('close',1006);}
  }
  let websocket=null;
  const host=createJacoLinkHost({
    file,
    fetchImpl:async(url)=>{
      if(String(url).endsWith('/link/v1/start'))return Response.json({code:did,pollToken:'x'.repeat(48),expiresIn:600});
      throw Error('Unexpected endpoint '+url);
    },
    schedule:()=>1,cancel:()=>{},
    websocketFactory:()=>{websocket=new Ws();return websocket;},
  });
  host.resume();
  assert.ok(websocket,'saved token attempts one reconnect');
  websocket.emit('unexpected-response',{}, {statusCode:401,resume(){}});
  assert.equal(host.status().state,'AUTH_REQUIRED');
  assert.equal(host.status().configured,false,'dead token cleared, not kept for reconnect');
  assert.equal(JSON.parse(fs.readFileSync(file)).hostToken,undefined);
  const pending=await host.startPairing();
  assert.equal(pending.state,'AWAITING_ACCOUNT_APPROVAL');
  assert.equal(pending.pairing.code,did,'real code created after dead token');
  assert.match(pending.pairing.approvalUrl,/\/link\/connect\.html\?code=/);
  host.stop();
});

test('reconnect press while stuck CONNECTING creates a real pairing code, never silence',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-link-connecting-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'link','host.json');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,JSON.stringify({hostToken:'d'.repeat(90),deviceId:did,origin:'https://jacocode.com'}));
  class Ws extends EventEmitter{
    constructor(){super();this.readyState=0;this.sent=[];this.closed=null;}
    send(content){this.sent.push(JSON.parse(content));}
    close(code,reason){this.readyState=3;this.closed={code,reason};this.emit('close',1000);}
  }
  let websocket=null,scheduled=null;
  const host=createJacoLinkHost({
    file,
    fetchImpl:async(url)=>{
      if(String(url).endsWith('/link/v1/start'))return Response.json({code:did,pollToken:'x'.repeat(48),expiresIn:600});
      if(String(url).includes('/link/v1/poll?'))return Response.json({state:'PENDING'});
      throw Error('Unexpected endpoint '+url);
    },
    schedule:fn=>{scheduled=fn;return 1;},cancel:()=>{},
    websocketFactory:()=>{websocket=new Ws();return websocket;},
  });
  host.resume();
  assert.equal(host.status().state,'CONNECTING','saved credential attempts reconnect');
  assert.equal(host.status().pairing,null);
  // Relay rejects with a non-auth status: exact error visible, not silent.
  websocket.emit('unexpected-response',{}, {statusCode:502,resume(){}});
  assert.equal(host.status().error,'LINK_WS_HTTP_502');
  const pending=await host.startPairing();
  assert.equal(pending.state,'AWAITING_ACCOUNT_APPROVAL','press leaves CONNECTING loop');
  assert.equal(pending.pairing.code,did,'real code created on reconnect press');
  assert.match(pending.pairing.approvalUrl,/\/link\/connect\.html\?code=/);
  assert.equal(pending.configured,true,'old credential kept until new approval replaces it');
  assert.equal(JSON.parse(fs.readFileSync(file)).hostToken,'d'.repeat(90));
  assert.ok(websocket.closed,'stale connecting socket closed');
  // Second press returns the same live code instead of minting a new one.
  const again=await host.startPairing();
  assert.equal(again.pairing.code,did);
  host.stop();
});

test('reconnect press with unreachable relay shows exact error and keeps credential',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-link-connecting-down-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'link','host.json');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,JSON.stringify({hostToken:'d'.repeat(90),deviceId:did,origin:'https://jacocode.com'}));
  class Ws extends EventEmitter{
    constructor(){super();this.readyState=0;this.sent=[];}
    send(content){this.sent.push(JSON.parse(content));}
    close(){this.readyState=3;this.emit('close',1006);}
  }
  const host=createJacoLinkHost({
    file,
    fetchImpl:async()=>{throw Error('LINK_HTTP_503');},
    schedule:()=>1,cancel:()=>{},
    websocketFactory:()=>new Ws(),
  });
  host.resume();
  assert.equal(host.status().state,'CONNECTING');
  await assert.rejects(()=>host.startPairing(),/LINK_HTTP_503/,'exact error, never silence');
  assert.equal(host.status().configured,true,'credential not destroyed by failed press');
  assert.equal(JSON.parse(fs.readFileSync(file)).hostToken,'d'.repeat(90));
  host.stop();
});

test('transient handshake retries without close and stale refusals cannot clear the current pairing', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-link-retry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'host.json');
  fs.writeFileSync(file, JSON.stringify({ hostToken: 'd'.repeat(90), deviceId: did, origin: 'https://jacocode.com' }));
  const sockets = [], timers = new Set();
  const host = createJacoLinkHost({
    file, schedule: fn => { timers.add(fn); return fn; }, cancel: fn => timers.delete(fn),
    websocketFactory: () => {
      const ws = Object.assign(new EventEmitter(), { readyState: 0, close() { this.readyState = 3; } });
      sockets.push(ws);
      return ws;
    },
  });
  const refuse = (ws, statusCode) => ws.emit('unexpected-response', {}, { statusCode, resume() {} });
  host.resume();
  refuse(sockets[0], 502);
  assert.equal(host.status().error, 'LINK_WS_HTTP_502');
  assert.equal(timers.size, 1);
  sockets[0].emit('close', 1006);
  assert.equal(timers.size, 1);
  [...timers][0]();
  assert.equal(sockets.length, 2);
  refuse(sockets[0], 401);
  assert.equal(host.status().configured, true);
  assert.equal(host.status().state, 'CONNECTING');
  refuse(sockets[1], 503);
  assert.equal(timers.size, 1);
  host.stop();
  assert.equal(timers.size, 0);
  assert.equal(host.status().state, 'STOPPED');
});

// The dependency-free Worker suite separately verifies real owner OAuth/session/origin/terms
// admission and the exact device/host receipt. This installed-runtime suite exercises the
// actual room-to-host WSS path without imposing ws on the early Lite gate.
import { createScreenViewGrants } from '../../runtime/src/server/screen/screenViewGrants.mjs';
test('owner intent reaches the real paired host connector, ack is receipt only, withdrawal and disconnect clear pending metadata',async t=>{
  const sub='owner-active-view-transport',email=sub+'@example.invalid',r=room({LINK_OWNER_EMAIL:email,MCP_OWNER_SELECTED_TASKS:'1'});
  const ownerBinding=await sha('owner:'+email),grantId='a'.repeat(24),holder=await screenHolderFor(sub,grantId);
  const store=createGrantStore(r.storage);
  await r.storage.put('device:'+did,{label:'Synthetic paired host',createdAt:'2026-12-12T00:00:00.000Z'});
  await r.storage.put('terms',{version:TERMS_VERSION,fullAccess:true});
  assert.equal(await store.issueToken({id:grantId,hash:'z'.repeat(43),clientName:'Synthetic owner',scopes:['jaco.read','jaco.tools','jaco.write'],member:ownerBinding,exempt:true}),true);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-owner-view-host-'));
  const file=path.join(dir,'host.json'),fakeTicket='d'.repeat(90);
  fs.writeFileSync(file,JSON.stringify({hostToken:fakeTicket,deviceId:did,origin:'https://jacocode.com'}));
  const inbound=[],outbound=[],localCalls=[];let candidate,serverHost;
  const registry=createScreenViewGrants();
  const window={name:'Synthetic document',processName:'notepad',hwnd:7,processId:5,processBirth:'2026-12-27T18:00:00.0000000Z',windowRuntimeId:'42,7',className:'Notepad',rect:{x:1,y:2,width:800,height:500}};
  let approvedIds=[],mode='ok',verifyStarted=false,releaseVerify,readCalls=0,readMode='ok',readStarted=false,releaseRead,actionCalls=0,actionMode='ok',actionStarted=false,releaseAction;
  const host=createJacoLinkHost({file,ownerScreen:{
    candidates:async()=>({candidates:[window],authorize:()=>{},verify:async target=>{
      assert.deepEqual(target,window);verifyStarted=true;
      if(mode==='blocked')await new Promise(r=>{releaseVerify=r;});
      if(mode==='drift')throw Error('SCREEN_ACTIVE_VIEW_NOT_GRANTED');return window;
    }}),
    approve:args=>{const id=registry.operator.approveLocalSelection(args);approvedIds.push(id);return id;},
    approveTask:args=>{const id=registry.operator.approveLocalTask(args);approvedIds.push(id);return id;},
    action:async args=>{
      registry.reader.reserveAction({id:args.grantId,holder:args.holder,device:args.device,image:args.image,action:args.action});
      actionCalls++;actionStarted=true;
      if(actionMode==='blocked')await new Promise(r=>{releaseAction=r;});
      return {actionId:'action-host-fixture-'+actionCalls,status:'DONE',verified:true,screen:{outcome:'CHANGED',view:{scope:'EXPLICIT_ACTIVE_TASK',control:'ACTIVE_VIEW_TASK',elements:[{label:'Sensitive fixture result',value:args.text}]}}};
    },
    revoke:id=>registry.operator.revoke(id),
    read:async args=>{
      registry.reader.authorize({id:args.grantId,holder:args.holder,device:args.device,image:args.image});readCalls++;readStarted=true;
      if(readMode==='blocked')await new Promise(r=>{releaseRead=r;});
      // Fixture intentionally returns late data after revoke; host/room must independently withhold.
      return {scope:'EXPLICIT_ACTIVE_VIEW',control:'ACTIVE_VIEW_READ_ONLY',window:{hwnd:7,title:'Synthetic field',process:'notepad'},windows:[{hwnd:7,title:'Synthetic field',process:'notepad'}],elements:[]};
    },
  },fetchImpl:async url=>{
    localCalls.push(String(url));return new Response('{}',{status:200});
  },schedule:()=>null,cancel:()=>{},websocketFactory:(url,options)=>{
    assert.equal(url,'wss://jacocode.com/link/ws?role=host');assert.equal(options.headers.authorization,'Bearer '+fakeTicket);
    const ws=new EventEmitter();ws.readyState=0;
    serverHost=new Socket('host',did);
    serverHost.attachment.sessionId='host-owner-view-session';serverHost.attachment.expiresAt=Date.now()+1e7;
    serverHost.send=text=>{inbound.push(JSON.parse(text));ws.emit('message',Buffer.from(text));};
    r.sockets.push(serverHost);
    // Force the second window list through the authenticated handler before its ACK can be stored.
    // The WebSocket still delivers ACK then candidates; only the async storage read is delayed.
    const receiptContext=new AsyncLocalStorage();
    let ackNumber=0, secondAckGate=null, releaseSecondAck;
    const originalGet=r.storage.get.bind(r.storage);
    r.storage.get=async key=>{
      if(key==='device:'+did&&receiptContext.getStore()===true)await secondAckGate;
      return originalGet(key);
    };
    ws.send=text=>{
      const message=JSON.parse(text);outbound.push(message);
      const delayed=message.type==='owner_screen_intent_ack'&&++ackNumber===2;
      if(delayed)secondAckGate=new Promise(resolve=>{releaseSecondAck=resolve;});
      const handled=receiptContext.run(delayed,()=>r.instance.webSocketMessage(serverHost,text));
      if(message.type==='owner_screen_candidates'&&ackNumber===2&&releaseSecondAck)
        void handled.finally(()=>releaseSecondAck());
    };
    ws.close=(code=1000)=>{if(ws.readyState===3)return;ws.readyState=3;r.sockets.splice(r.sockets.indexOf(serverHost),1);void r.instance.webSocketClose(serverHost);ws.emit('close',code);};
    candidate=ws;return ws;
  }});
  t.after(()=>{host.stop();fs.rmSync(dir,{recursive:true,force:true});});
  host.resume();candidate.readyState=1;candidate.emit('open');
  const post=(path,body={})=>r.instance.fetch(new Request('https://internal'+path,{method:'POST',body:JSON.stringify({id:grantId,ownerBinding,...body})}));
  const request=async()=>store.requestScreenView({id:grantId,deviceId:did,ownerBinding,holder,scope:'read-image'});
  const read=()=>store.readScreenViewIntent({id:grantId,ownerBinding});
  const deliver=()=>post('/owner/active-view/deliver'),revoke=()=>post('/owner/active-view/revoke');
  const waitFor=async pred=>{for(let i=0;i<50;i++){if(await pred())return;await new Promise(r=>setTimeout(r,10));}assert.fail('expected authenticated host event');};
  assert.ok(await request());assert.equal((await deliver()).status,200);
  await waitFor(async()=>((await read())?.delivery==='HOST_RECEIVED_PENDING_UI'));
  const pending=host.pendingScreenIntents();assert.equal(pending.length,1);
  assert.equal(pending[0].holder,holder);assert.equal(pending[0].deviceId,did);assert.equal(pending[0].scope,'read-image');
  assert.ok(!JSON.stringify(host.status()).includes(holder));
  const delivered=inbound.find(v=>v.type==='owner_screen_intent');assert.deepEqual(pending[0],delivered);
  assert.deepEqual(outbound.filter(v=>v.type==='owner_screen_intent_ack'),[{type:'owner_screen_intent_ack',revision:delivered.revision,deviceId:did,state:'HOST_RECEIVED_PENDING_UI'}]);
  assert.ok(await request());assert.equal((await deliver()).status,200);
  assert.equal(inbound.filter(v=>v.type==='owner_screen_intent').length,1,'no repeat transport');
  candidate.emit('message',Buffer.from(JSON.stringify(delivered)));
  candidate.emit('message',Buffer.from(JSON.stringify({...delivered,revision:'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',deviceId:'b'.repeat(18)})));
  candidate.emit('message',Buffer.from(JSON.stringify({...delivered,revision:'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',issuedAtMs:Date.now()-901000,expiresAtMs:Date.now()-1000})));
  candidate.emit('message',Buffer.from(JSON.stringify({...delivered,revision:'cccccccc-cccc-4ccc-cccc-cccccccccccc',hwnd:7})));
  assert.equal(host.pendingScreenIntents().length,1);assert.equal(outbound.filter(v=>v.type==='owner_screen_intent_ack').length,1);
  await waitFor(async()=>((await read())?.candidates?.length===1));
  assert.equal(approvedIds.length,0,'candidate delivery alone is not consent');
  const choices=await read(), offered=choices.candidates[0];
  assert.deepEqual(Object.keys(offered).sort(),['label','process','token']);
  assert.ok(!JSON.stringify(offered).includes('hwnd'));
  const selection={token:offered.token,expiresAtMs:choices.candidateExpiresAtMs};
  const select=()=>post('/owner/active-view/select',selection);
  assert.equal((await post('/owner/active-view/select',{...selection,token:'a'.repeat(32)})).status,409);
  assert.equal((await select()).status,200);
  await waitFor(async()=>((await read())?.delivery==='HOST_SCOPE_SELECTED'));
  assert.equal(approvedIds.length,1);assert.equal((await select()).status,409);
  const grant=registry.reader.authorize({id:approvedIds[0],holder,device:did,image:true});
  assert.equal(grant.target.hwnd,window.hwnd);
  assert.throws(()=>registry.reader.authorize({id:approvedIds[0],holder:'b'.repeat(32),device:did,image:true}));
  assert.ok(!JSON.stringify(outbound).includes(approvedIds[0]),'scope identifier never leaves runtime');
  const reply=[], phone=new Socket('phone');
  phone.attachment={role:'phone',assistant:true,ownerExempt:true,expiresAt:Date.now()+10000,sessionId:'internal-owner-read',pending:[],screenRead:{grant:grantId,revision:delivered.revision}};
  phone.send=text=>reply.push(JSON.parse(text));r.sockets.push(phone);
  const readId='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  await r.instance.webSocketMessage(phone,JSON.stringify({type:'owner_screen_read',id:readId,deviceId:did,image:true}));
  await waitFor(()=>reply.some(x=>x.id===readId));
  assert.equal(reply.find(x=>x.id===readId).body.scope,'EXPLICIT_ACTIVE_VIEW');assert.equal(readCalls,1);
  assert.ok(!JSON.stringify(outbound).includes(approvedIds[0]));
  const secondReply=[],phone2=new Socket('phone');
  phone2.attachment={...phone.attachment,pending:[],screenRead:{grant:grantId,revision:delivered.revision}};
  phone2.send=text=>secondReply.push(JSON.parse(text));r.sockets.push(phone2);
  readMode='blocked';readStarted=false;
  await r.instance.webSocketMessage(phone2,JSON.stringify({type:'owner_screen_read',id:'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',deviceId:did,image:true}));
  await waitFor(()=>readStarted);
  assert.equal((await revoke()).status,200);releaseRead();
  await waitFor(()=>secondReply.length>0);
  assert.equal(secondReply[0].status,403);assert.ok(!JSON.stringify(secondReply).includes('Synthetic field'));
  assert.throws(()=>registry.reader.authorize({id:approvedIds[0],holder,device:did,image:true}));assert.equal(host.pendingScreenIntents().length,0);assert.equal(await read(),null);
  assert.equal(inbound.filter(v=>v.type==='owner_screen_intent_revoke').length,1);
  candidate.emit('message',Buffer.from(JSON.stringify(delivered)));
  assert.equal(host.pendingScreenIntents().length,0,'withdrawn revision is tombstoned');
  const task={actions:['type'],actionLimit:2,allowNavigation:false};
  assert.ok(await store.requestScreenView({id:grantId,deviceId:did,ownerBinding,holder,scope:'task-image',task}));
  assert.equal((await deliver()).status,200);await waitFor(async()=>((await read())?.candidates?.length===1));
  const pendingTask=await read();
  assert.equal((await post('/owner/active-view/select',{token:pendingTask.candidates[0].token,expiresAtMs:pendingTask.candidateExpiresAtMs})).status,200);
  await waitFor(async()=>((await read())?.delivery==='HOST_SCOPE_SELECTED'));assert.equal(approvedIds.length,2);
  assert.deepEqual(registry.reader.authorize({id:approvedIds[1],holder,device:did,image:true}).actions,['type']);
  const makeTaskPhone=responses=>{
    const f=new Socket('phone');f.attachment={role:'phone',assistant:true,ownerExempt:true,expiresAt:Date.now()+10000,sessionId:'internal-task-action',pending:[],screenRead:{grant:grantId,revision:pendingTask.revision}};
    f.send=text=>responses.push(JSON.parse(text));r.sockets.push(f);return f;
  };
  const actionReply=[],taskPhone=makeTaskPhone(actionReply),action={type:'owner_screen_task_action',id:'cccccccc-cccc-4ccc-cccc-cccccccccccc',deviceId:did,image:true,viewId:'view-0123456789ab',element:1,action:'type',text:'synthetic input',done:false};
  await r.instance.webSocketMessage(taskPhone,JSON.stringify(action));await waitFor(()=>actionReply.length>0);
  assert.equal(actionReply[0].body.actionId,'action-host-fixture-1');assert.equal(actionCalls,1);
  assert.equal(registry.reader.authorize({id:approvedIds[1],holder,device:did,image:true}).remaining,1);
  const lateReply=[],latePhone=makeTaskPhone(lateReply);actionMode='blocked';actionStarted=false;
  await r.instance.webSocketMessage(latePhone,JSON.stringify({...action,id:'dddddddd-dddd-4ddd-dddd-dddddddddddd'}));
  await waitFor(()=>actionStarted);assert.equal((await revoke()).status,200);releaseAction();
  await waitFor(()=>lateReply.length>0);
  assert.equal(lateReply[0].body.actionId,'action-host-fixture-2');assert.equal(lateReply[0].body.verified,true);
  assert.ok(!JSON.stringify(lateReply).includes('synthetic input')&&!JSON.stringify(lateReply).includes('Sensitive fixture result'));
  assert.throws(()=>registry.reader.authorize({id:approvedIds[1],holder,device:did,image:true}));
  assert.ok(await request());assert.equal((await deliver()).status,200);
  await waitFor(()=>host.pendingScreenIntents().length===1);
  assert.notEqual(host.pendingScreenIntents()[0].revision,delivered.revision);
  await waitFor(async()=>((await read())?.candidates?.length===1));
  const next=await read();mode='blocked';verifyStarted=false;
  assert.equal((await post('/owner/active-view/select',{token:next.candidates[0].token,expiresAtMs:next.candidateExpiresAtMs})).status,200);
  await waitFor(()=>verifyStarted);
  candidate.close(1006);releaseVerify();
  await new Promise(r=>setTimeout(r,20));assert.equal(approvedIds.length,2,'disconnect during re-observation cannot mint');
  assert.deepEqual(host.pendingScreenIntents(),[]);
  await waitFor(async()=>((await read())?.delivery==='HOST_DISCONNECTED'));
  assert.equal((await deliver()).status,409,'offline request cannot repeat delivery');
  assert.ok(!localCalls.some(url=>url.includes('/screen-see')||url.includes('/screen-act')),'no local screen RPC');
});

test('an answer from the computer names the apps with waiting mail, and never fails because of it',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-link-mail-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'host.json');
  fs.writeFileSync(file,JSON.stringify({hostToken:'d'.repeat(90),deviceId:did,origin:'https://jacocode.com'}));
  class Ws extends EventEmitter{
    constructor(){super();this.readyState=1;this.sent=[];}
    send(content){this.sent.push(JSON.parse(content));}
    close(){this.readyState=3;this.emit('close',1000);}
  }
  let websocket=null,mail=()=>['chatgpt'];
  const host=createJacoLinkHost({file,fetchImpl:async()=>Response.json({success:true,plans:[]}),schedule:()=>1,cancel:()=>{},
    websocketFactory:()=>{websocket=new Ws();return websocket;},mailProvider:()=>mail()});
  t.after(()=>host.stop());
  host.resume();websocket.emit('open');
  const ask=async id=>{
    websocket.emit('message',Buffer.from(JSON.stringify({type:'rpc',id,method:'GET',path:'/api/aura/plan'})));
    for(let i=0;i<100&&!websocket.sent.some(m=>m.id===id);i++)await new Promise(r=>setTimeout(r,5));
    return websocket.sent.find(m=>m.id===id&&m.type==='rpc_result');
  };
  assert.deepEqual((await ask('mail-request-1')).mail,['chatgpt']);
  mail=()=>[];assert.equal('mail' in await ask('mail-request-2'),false);
  mail=()=>{throw Error('store');};assert.equal((await ask('mail-request-3')).status,200);
});
