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
  const gate=ownerChatConsent({store,pinnedOwnerKey:publicKey,now:()=>time});
  return {x,store,gate,expire:()=>time+=60000,approve:()=>sign(null,Buffer.from(gate.request(x)),privateKey)};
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
