import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {inspectCodingPreflightEndpoints,sanitizePreflightEndpointDiagnostics} from '../../agents/lib/coding-preflight-endpoints.mjs';
import {isTransientPreflightBlockers} from '../../agents/lib/mission-health-policy.mjs';
import {planningDeferralCode,planningRetryDelay} from '../../agents/lib/planning-deferral.mjs';
const identity=()=>new Response(JSON.stringify({success:true,product:'JACO',version:'0.25.28'}));
const context=()=>new Response(JSON.stringify({success:true,context:{outcomes:[]}}));
const timeout=()=>{throw new DOMException('secret URL and auth token','TimeoutError');};
test('healthy independent endpoints retain both observed responses; remote device skips context',async()=>{
 const result=await inspectCodingPreflightEndpoints({identityRequest:identity,contextRequest:context});
 assert.deepEqual(result.blockers,[]);assert.equal(result.identity.version,'0.25.28');assert.deepEqual(result.knowledge.context,{outcomes:[]});
 assert.deepEqual(result.endpointDiagnostics,[{role:'RUNTIME_IDENTITY',kind:'OK',status:200},{role:'MISSION_CONTEXT',kind:'OK',status:200}]);
 const remote=await inspectCodingPreflightEndpoints({identityRequest:identity});
 assert.equal(remote.knowledge,null);assert.equal(remote.endpointDiagnostics.length,1);
});
test('context timeout preserves identity and exact transient/backoff code',async()=>{
 const r=await inspectCodingPreflightEndpoints({identityRequest:identity,contextRequest:timeout});
 assert.equal(r.identity.version,'0.25.28');assert.equal(r.knowledge,null);
 assert.deepEqual(r.endpointDiagnostics[1],{role:'MISSION_CONTEXT',kind:'TIMEOUT'});
 assert.deepEqual(r.blockers,['RUNTIME_PREFLIGHT_UNAVAILABLE']);assert.ok(isTransientPreflightBlockers(r.blockers));
 assert.equal(planningDeferralCode(r.blockers.join(', ')),'RUNTIME_PREFLIGHT_UNAVAILABLE');assert.equal(planningRetryDelay(1),120000);
 assert.ok(!JSON.stringify(r.endpointDiagnostics).includes('secret'));
});
test('identity transport failure preserves the successful mission context',async()=>{
 const r=await inspectCodingPreflightEndpoints({identityRequest:()=>{throw Error('http://private/token');},contextRequest:context});
 assert.equal(r.identity,null);assert.ok(r.knowledge.context);
 assert.deepEqual(r.endpointDiagnostics[0],{role:'RUNTIME_IDENTITY',kind:'TRANSPORT'});
 assert.ok(isTransientPreflightBlockers(r.blockers));assert.ok(!JSON.stringify(r.endpointDiagnostics).includes('private'));
});
test('hard identity failure cannot be hidden behind context timeout, and hard context auth cannot be hidden by identity timeout',async()=>{
 for(const [identityRequest,contextRequest,code,role] of [
  [()=>new Response(JSON.stringify({success:false,error:'secret'}),{status:403}),timeout,'RUNTIME_IDENTITY_UNVERIFIED','RUNTIME_IDENTITY'],
  [timeout,()=>new Response(JSON.stringify({success:true,context:{}}),{status:401}),'MISSION_CONTEXT_UNAVAILABLE','MISSION_CONTEXT'],
 ]){
  const r=await inspectCodingPreflightEndpoints({identityRequest,contextRequest});
  assert.ok(r.blockers.includes(code));assert.ok(r.blockers.includes('RUNTIME_PREFLIGHT_UNAVAILABLE'));
  assert.equal(isTransientPreflightBlockers(r.blockers),false);
  assert.equal(r.endpointDiagnostics.find(i=>i.role===role).kind,'HTTP_ERROR');
 }
});
test('HTTP temporary outage and malformed JSON preserve deferred recovery but invalid valid-JSON body blocks',async()=>{
 const a=await inspectCodingPreflightEndpoints({identityRequest:()=>new Response('proxy',{status:503}),contextRequest:()=>new Response('not json')});
 assert.ok(isTransientPreflightBlockers(a.blockers));
 assert.deepEqual(a.endpointDiagnostics.map(x=>x.kind),['HTTP_ERROR','INVALID_JSON']);
 const b=await inspectCodingPreflightEndpoints({identityRequest:()=>new Response('{"success":true}'),contextRequest:()=>new Response('{"success":true,"context":null}')});
 assert.deepEqual(b.blockers,['RUNTIME_IDENTITY_UNVERIFIED','MISSION_CONTEXT_UNAVAILABLE']);assert.ok(!isTransientPreflightBlockers(b.blockers));
});
test('persistable diagnostics never retain arbitrary roles, messages, URLs, credentials or payloads',()=>{
 assert.deepEqual(sanitizePreflightEndpointDiagnostics([
  {role:'RUNTIME_IDENTITY',kind:'HTTP_ERROR',status:401,url:'secret',token:'secret',message:'secret'},
  {role:'MISSION_CONTEXT',kind:'TRANSPORT',status:'secret'},
  {role:'secret',kind:'TRANSPORT',status:500},
  {role:'MISSION_CONTEXT',kind:'secret',status:500}
 ]),[{role:'RUNTIME_IDENTITY',kind:'HTTP_ERROR',status:401},{role:'MISSION_CONTEXT',kind:'TRANSPORT'}]);
});

test('worker uses both independent probes and durable report, and server projects only sanitized diagnostics',()=>{
 const worker=fs.readFileSync(new URL('../../agents/hands-off-agent.mjs',import.meta.url),'utf8');
 const start=worker.slice(worker.indexOf('async function runCodingPreflight'),worker.indexOf('async function planWithContinuity'));
 assert.match(start,/await inspectCodingPreflightEndpoints/);
 assert.match(start,/await missionClient.preflight/);
 assert.match(start,/isTransientPreflightBlockers\(blockers\)/);
 const core=fs.readFileSync(new URL('../../runtime/src/server/connected/novaMissionControl.mjs',import.meta.url),'utf8');
 assert.match(core,/endpointDiagnostics:sanitizePreflightEndpointDiagnostics\(report.endpointDiagnostics\)/);
});