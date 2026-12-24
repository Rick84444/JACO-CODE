import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planEvidence, latestPlanEvidence, workspaceReceiptText } from '../../site/jacocode.com/public/link/gameboard-evidence.mjs';
const read = file => readFileSync(new URL('../../site/jacocode.com/public/link/'+file, import.meta.url), 'utf8');
const js = read('remote.js'), html = read('remote.html');

test('only an operator decision dispatches an approval; no blanket browser grant survives a tab', () => {
  assert.doesNotMatch(js, /autoApprove|autoOn\(|opts\.auto/);
  assert.doesNotMatch(html, /auto-approve|Approve everything/i);
  assert.match(js, /run:async\(\)=>decision\(a,action\)/);
  assert.match(js, /if\(!confirm\('Decision: '/);
  // Busy guard stays, but a repeated press is never silent.
  assert.match(js, /if\(decisionBusy\.has\(key\)\)\{status\('Decision already being applied/);
});

test('idle polling checks account presence, not quota-bearing runtime data', () => {
  const timers = js.match(/setInterval/g);
  assert.equal(timers.length,2);
  // The second timer counts seconds on screen while Aura answers. It must never reach the network.
  const counter=js.split('function workingLine(){')[1].split('async function refreshChat(){')[0];
  assert.match(counter,/setInterval\(draw,1000\)/);
  assert.match(counter,/clearInterval\(timer\)/);
  assert.doesNotMatch(counter,/wsSend|api\(|fetch\(|getHosts|refresh/);
  assert.match(js,/setInterval\(\(\)=>\{if\(document\.visibilityState==='visible'&&online\)\{void getHosts\(\);void loadChats\(\);\}\},30000\)/);
  const getHosts=js.split('async function getHosts(){')[1].split('async function refreshIdentity(){')[0];
  assert.match(getHosts,/api\('\/hosts'\)/);
  assert.doesNotMatch(getHosts,/refreshIdentity\(|refreshCore\(|refresh\(activeView\)|wsSend\(/);
  for (const id of ['refresh-dashboard','refresh-plan','refresh-approvals']) {
    assert.match(html,new RegExp('id="'+id+'"'));
    assert.match(js,new RegExp("manualButton\\('"+id+"'"));
  }
});

test('only VERIFIED with a real evidence reference receives a verified badge', () => {
  assert.equal(planEvidence({status:'VERIFIED',evidenceRefs:[' ',null,{}]}).label,'Reported complete · not verified');
  assert.equal(planEvidence({status:'DONE',statusText:'Verified',evidenceRefs:['action-fake']}).verified,false);
  assert.equal(planEvidence({status:'NOT_VERIFIED'}).verified,false);
  assert.deepEqual(planEvidence({status:'VERIFIED',evidenceRefs:[' proof-1 ']}),{verified:true,refs:['proof-1'],label:'Verified'});
  assert.equal(latestPlanEvidence([
    {title:'new',status:'VERIFIED',evidenceRefs:['ref-new'],updatedAt:'2026-12-17T17:00:00Z'},
    {title:'old',status:'VERIFIED',evidenceRefs:['ref-old'],updatedAt:'2026-12-17T16:00:00Z'},
    {title:'no proof',status:'VERIFIED',evidenceRefs:[],updatedAt:'2026-12-17T18:00:00Z'},
  ]).node.title,'new');
});

test('receipt lookup projects the scoped canonical proof rather than arbitrary output', () => {
  const id='action-1797385334688-df08fcec', sha='a'.repeat(64);
  assert.match(js,/wsSend\('POST','\/api\/aura\/workbench\/link\/workspace\/status',\{actionId:id\}/);
  const verified=workspaceReceiptText(id,{type:'write',status:'DONE',verified:true,afterHash:sha,mandateId:'mandate-id',output:'not for Link'});
  assert.match(verified,new RegExp('Status: DONE · verified\\nMandate: mandate-id\\nSHA-256: '+sha));
  assert.doesNotMatch(verified,/not for Link/);
  assert.match(workspaceReceiptText(id,{type:'write',status:'DONE',verified:true,afterHash:'not a hash'}),/not verified/);
  assert.doesNotMatch(workspaceReceiptText(id,{type:'write',status:'FAILED',verified:true,afterHash:sha}),new RegExp(sha));
});
