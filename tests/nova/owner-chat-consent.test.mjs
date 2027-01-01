import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AutonomyMandateStore} from '../../runtime/src/server/autonomy/autonomyMandate.ts';
import {ownerChatConsent} from '../../runtime/src/server/autonomy/ownerChatConsent.mjs';

function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'jaco-consent-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=new AutonomyMandateStore(dir);
  const m=store.create({mission:'Inspect demo portal',browserScope:'ORIGINS',
    allowedOrigins:['https://example.test'],allowedDesktopProcesses:['chrome']});
  store.sign(m.id);
  const x={mandateId:m.id,owner:'owner',client:'client',device:'device',hostSession:'session',
    windowToken:'win',url:'https://example.test/demo',processName:'chrome',action:'click',
    authenticated:true,windowVerified:true,sensitive:false,killSwitch:false};
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  let time=100;
  const native={hwnd:12,processId:34,processBirth:'2026-12-30T00:00:00.000Z',
    windowRuntimeId:'42,12',processName:'chrome',className:'Chrome_WidgetWin_1',name:'Portal',
    rect:{x:1,y:2,width:800,height:600}};
  const tab={hwnd:12,processId:34,processBirth:native.processBirth,windowRuntimeId:'42,12',
    active:true,documentId:'doc1',tabId:'tab1',url:x.url,sensitive:false,account:x.owner};
  const gate=ownerChatConsent({store,pinnedOwnerKey:publicKey,now:()=>time,
    observeWindow:token=>token==='win'?{native,tab}:null});
  return {x,store,gate,native,tab,expire:()=>time+=60000,approve:()=>sign(null,Buffer.from(gate.request(x)),privateKey)};
}
test('same verified context across two simulated chats, then revoked',t=>{
  const {x,store,gate,approve}=setup(t);
  assert.equal(gate.covers(x),false);
  assert.equal(gate.confirm(x,approve()),true);
  assert.equal(gate.covers({...x,chat:1}),true);
  assert.equal(gate.covers({...x,chat:2}),true);
  store.revoke(x.mandateId);
  assert.equal(gate.covers(x),false);
});
test('reject replay, expired challenges and untrusted signatures',t=>{
  const {x,gate,approve,expire}=setup(t);
  const sig=approve();expire();
  assert.equal(gate.confirm(x,sig),false);
  const valid=approve();
  assert.equal(gate.confirm(x,Buffer.alloc(64)),false);
  assert.equal(gate.confirm(x,valid),false);
  const accepted=approve();assert.equal(gate.confirm(x,accepted),true);
  gate.clear();assert.equal(gate.confirm(x,accepted),false);
  assert.equal(gate.covers(x),false);
});
test('reject changed targets, disabled controls and sensitive surfaces',t=>{
  const {x,gate,approve}=setup(t);
  assert.equal(gate.confirm(x,approve()),true);
  for(const [key,value] of Object.entries({owner:'other',device:'other',client:'other',hostSession:'other',
    windowToken:'other',url:'https://example.test/other',processName:'other',action:'type',
    authenticated:false,windowVerified:false,sensitive:true,killSwitch:true}))
    assert.equal(gate.covers({...x,[key]:value}),false,key);
});

import {createMcpOperationDispatcher} from '../../site/jacocode.com/mcp-gateway.mjs';
test('gateway rechecks owner decision and active selection on every request',t=>{
  const {x,store,gate,approve}=setup(t);
  const now=Date.now(),deviceId='d'.repeat(22),token={exempt:true,sub:'owner',grant:'current',expiresAt:now+60000};
  const config={origin:'https://example.test',reviewerPreviewConfig:JSON.stringify({
    subject:token.sub,deviceId,issuedAtMs:now-10,expiresAtMs:now+30000,tools:['jaco_see','jaco_act']
  }),reviewerPreviewActive:async()=>true,ownerSelectedView:{grant:'current',revision:'r1',consentSource:'chat'}};
  const check=opts=>createMcpOperationDispatcher({...config,...opts}).previewCurrent(token);
  const active={ownerChatConsentActive:async ctx=>ctx.deviceId===deviceId&&ctx.revision==='r1'&&gate.covers(x)};
  return (async()=>{
    assert.equal(await check({}),false);
    assert.equal(await check(active),false);
    assert.equal(gate.confirm(x,approve()),true);
    assert.equal(await check(active),true);
    assert.equal(await check({...active,reviewerPreviewActive:null}),false);
    assert.equal(await check({...active,reviewerPreviewActive:async()=>false}),false);
    assert.equal(await check({...active,ownerSelectedView:{...config.ownerSelectedView,grant:'different'}}),false);
    assert.equal(await check({ownerChatConsentActive:async()=>{throw Error('offline');}}),false);
    store.revoke(x.mandateId);
    assert.equal(await check(active),false);
  })();
});

test('resolve exactly one previously signed portal from host observations',t=>{
  const {x,store,gate,approve}=setup(t);
  const {windowToken,url,processName,windowVerified,sensitive,...binding}=x;
  const w={windowToken,url,processName,windowVerified,sensitive};
  const resolve=(windows,ctx=binding)=>gate.resolveWindow(ctx,windows);
  assert.equal(resolve([w]),null);
  assert.ok(gate.confirm(x,approve()));
  assert.equal(resolve([{...w,windowToken:'other'},w]),windowToken);
  assert.equal(resolve([w,w]),null);
  assert.equal(resolve([{...w,url:'https://example.test/other'}]),null);
  assert.equal(resolve([{...w,url:'https://example.test.evil.invalid/demo'}]),null);
  for(const field of ['owner','client','device','hostSession','action','mandateId'])
    assert.equal(resolve([{...w,[field]:x[field]}],{...binding,[field]:'other'}),null);
  assert.equal(resolve([{...w,sensitive:true}]),null);
  assert.equal(resolve([{...w,windowVerified:false}]),null);
  assert.equal(resolve([w],{...binding,killSwitch:true}),null);
  assert.equal(resolve([w],{...binding,authenticated:false}),null);
  assert.equal(resolve([w,{...w,url:'https://example.test/other'}]),null);
  store.revoke(x.mandateId);
  assert.equal(resolve([w]),null);
});

test('native window, account and active document must still match at use',t=>{
  const {gate,x,native,tab,approve}=setup(t);
  assert.ok(gate.confirm(x,approve()));
  for (const [k,v] of Object.entries({hwnd:22,processId:42,processBirth:'2026-12-31T00:00:00.000Z',
    windowRuntimeId:'42,22',account:'foreign',active:false,url:'https://example.test/other',
    sensitive:true,documentId:'doc2',tabId:'tab2'})){
    const prev=tab[k];tab[k]=v;
    assert.equal(gate.covers(x),false,k);
    tab[k]=prev;
  }
  native.hwnd=tab.hwnd=33;
  assert.equal(gate.covers(x),false);
});
test('no independent host observation cannot sign a window',t=>{
  const {store,x}=setup(t);
  const gate=ownerChatConsent({store,pinnedOwnerKey:generateKeyPairSync('ed25519').publicKey});
  assert.throws(()=>gate.request(x),/SCOPE_DENIED/);
});
