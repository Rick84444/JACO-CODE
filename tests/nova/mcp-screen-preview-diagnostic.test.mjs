import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createMcpOperationDispatcher} from '../../site/jacocode.com/mcp-gateway.mjs';
async function probe(f={}){const now=Date.now(),device='synthetic-device-0001',sub='synthetic-owner',token={sub:f.wrongOwner?'wrong-owner':sub,grant:'synthetic-grant',exempt:f.owner!==false,expiresAt:now+60000,scopes:f.scopes??['jaco.read','jaco.tools','jaco.write']};const task=f.task===true,ownerSelectedView={image:true,grant:token.grant,revision:1,...(task?{task:{actions:['type']}}:{})};
 const reviewerPreviewConfig=f.config===false?null:JSON.stringify({subject:sub,deviceId:device,issuedAtMs:now-1000,expiresAtMs:f.expired?now-1:now+60000,tools:f.tools??(task?['jaco_see','jaco_act']:['jaco_see'])});
 const host={deviceId:device,online:f.online!==false,label:'Synthetic PC'},identity={status:f.identityStatus??200,body:{version:f.version??'0.25.30',capabilities:{screenActiveViewFenced:f.fence!==false,screenActiveTaskFenced:f.taskFence!==false,screenProofFenced:f.fence!==false}}};
 let identityCalls=0;const account={hosts:async()=>f.wrongDevice?[]:[host],call:async(method,path)=>{assert.equal(method,'GET');assert.equal(path,'/api/runtime/identity');identityCalls++;if(f.throwIdentity)throw Error('SIMULATED');return identity;}};
 const d=createMcpOperationDispatcher({origin:'https://synthetic.invalid',link:()=>account,goals:{},changes:{},assistants:null,runtimeCompat:false,reviewerPreviewConfig,reviewerPreviewActive:async()=>f.current!==false,ownerSelectedView,ownerScreenStep:f.ownerScreenStep??null});const p=d.prepare({name:'jaco_account',arguments:{}},token),r=await d.dispatch(p,token,account);return{access:r.result.structuredContent.toolAccess,identityCalls};
}
const rows=[['no configured preview',{config:false},'NO_PRIVATE_PREVIEW',[]],['expired preview',{expired:true},'PREVIEW_NOT_CURRENT',[]],['revoked or wrong active grant',{current:false},'PREVIEW_NOT_CURRENT',[]],['offline exact target',{online:false},'PREVIEW_DEVICE_OFFLINE',[]],['wrong device',{wrongDevice:true},'PREVIEW_DEVICE_OFFLINE',[]],['identity unavailable',{identityStatus:503},'RUNTIME_IDENTITY_UNAVAILABLE',[]],['identity timeout',{throwIdentity:true},'RUNTIME_IDENTITY_UNAVAILABLE',[]],['identity unreadable',{version:'unknown'},'RUNTIME_IDENTITY_UNREADABLE',[]],['screen runtime fence missing',{fence:false},'SCREEN_FENCE_UNVERIFIED',[]],['task fence missing',{task:true,taskFence:false},'SCREEN_FENCE_UNVERIFIED',[]],['read image exact owner scope',{},'SCREEN_PREVIEW_AVAILABLE',['jaco_see']],['task exact owner scope',{task:true},'SCREEN_PREVIEW_AVAILABLE',['jaco_see','jaco_act']],['missing tools scope',{scopes:['jaco.read']},null,[]],['non-owner diagnostic hidden',{owner:false},null,[]],['wrong subject',{wrongOwner:true},'PREVIEW_NOT_CURRENT',[]],['old runtime version',{version:'0.25.1'},'SCREEN_SCOPE_OR_VERSION_UNAVAILABLE',[]],['diagnostic scope not screen',{tools:['jaco_identity']},'NO_SCREEN_PREVIEW_SELECTED',['jaco_identity']]];
for(const [name,args,reason,tools] of rows)test(name,async()=>{const {access,identityCalls}=await probe(args);assert.deepEqual(access.previewTools,tools);assert.equal(access.screenPreviewDiagnostic?.reason??null,reason);assert.equal(Object.keys(access.screenPreviewDiagnostic??{}).length,reason?1:0);assert.ok(identityCalls<=2);assert.equal(access.verifiedTools.length,10);for(const n of ['jaco_see','jaco_act'])assert.equal(access.hiddenTools.some(t=>t.name===n),!tools.includes(n));});
for(const step of ['TERMS_REQUIRED','STATE_UNAVAILABLE','NO_REQUEST','REQUEST_NOT_DELIVERED','HOST_DISCONNECTED','WINDOW_CHOICE_WAITING','HOST_SELECTION_REFUSED'])test('names the missing owner step: '+step,async()=>{
  const {access,identityCalls}=await probe({config:false,ownerScreenStep:async()=>step});
  assert.equal(access.screenPreviewDiagnostic.reason,'NO_PRIVATE_PREVIEW');assert.equal(access.screenPreviewDiagnostic.step,step);
  assert.match(access.screenPreviewDiagnostic.next,/JACO Link/);assert.deepEqual(access.previewTools,[]);assert.equal(identityCalls,0);
});
test('an unknown or failing step is left out and never opens a tool',async()=>{
  for(const ownerScreenStep of [async()=>{throw Error('SIMULATED');},async()=>'<b>made up</b>',async()=>null]){
    const {access}=await probe({config:false,ownerScreenStep});
    assert.deepEqual(access.screenPreviewDiagnostic,{reason:'NO_PRIVATE_PREVIEW'});assert.deepEqual(access.previewTools,[]);
  }
});
test('the step is not read for a non-owner or while a preview is active',async()=>{
  let reads=0;const ownerScreenStep=async()=>{reads++;return 'NO_REQUEST';};
  assert.equal((await probe({config:false,owner:false,ownerScreenStep})).access.screenPreviewDiagnostic,undefined);
  assert.deepEqual((await probe({ownerScreenStep})).access.screenPreviewDiagnostic,{reason:'SCREEN_PREVIEW_AVAILABLE'});
  assert.equal(reads,0);
});
