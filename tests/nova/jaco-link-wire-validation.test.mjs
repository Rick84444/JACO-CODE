import test from 'node:test';
import assert from 'node:assert/strict';
import {validateRemoteCall,validateHostResponse,validateAuraCallRequest,MAX_REQUEST_BYTES,MAX_MESSAGE_BYTES} from '../../site/jacocode.com/link-protocol.mjs';
const request={type:'rpc',id:'request-123',method:'POST',path:'/api/aura/chat',body:{message:'hello'}};
const response={type:'rpc_result',id:'request-123',status:200,body:{message:''}};
const attention={type:'aura_call_requested',eventId:'event-123',missionId:'mission-1',reason:'MISSION_BLOCKED'};
test('canonical chat accepted and arbitrary route rejected',()=>{
 assert.equal(validateRemoteCall(request).ok,true);
 for(const path of ['/api/shell','/api/aura/chat?x=1','/api/aura/%63hat']) assert.equal(validateRemoteCall({...request,path}).ok,false);
});
test('GET with body and ASCII oversize rejected',()=>{
 assert.equal(validateRemoteCall({...request,method:'GET',path:'/api/aura/plan'}).ok,false);
 assert.equal(validateRemoteCall({...request,body:{message:'a'.repeat(MAX_REQUEST_BYTES)}}).ok,false);
});
test('wire identifiers must be strings',()=>{
 for(const value of [12345678,['device-123'],null]){
  assert.equal(validateRemoteCall({...request,id:value}).ok,false);
  assert.equal(validateRemoteCall({...request,target:value}).ok,false);
  assert.equal(validateHostResponse({...response,id:value}),false);
  assert.equal(validateAuraCallRequest({...attention,eventId:value}).ok,false);
 }
 assert.equal(validateRemoteCall({...request,target:'device-123'}).ok,true);
 assert.equal(validateHostResponse(response),true);
 assert.equal(validateAuraCallRequest(attention).ok,true);
});
function sized(value,limit){
 const empty={...value,body:{message:''}};
 const remaining=limit-Buffer.byteLength(JSON.stringify(empty),'utf8');
 return {...empty,body:{message:'界'.repeat(Math.floor(remaining/3))+'a'.repeat(remaining%3)}};
}
test('UTF-8 request byte budget is enforced at the exact boundary',()=>{
 const value=sized(request,MAX_REQUEST_BYTES);
 assert.equal(Buffer.byteLength(JSON.stringify(value),'utf8'),MAX_REQUEST_BYTES);
 assert.equal(validateRemoteCall(value).ok,true);
 const over={...value,body:{message:value.body.message+'a'}};
 assert.equal(validateRemoteCall(over).error,'REMOTE_CALL_TOO_LARGE');
});
test('UTF-8 response envelope byte budget is enforced at the exact boundary',()=>{
 const value=sized(response,MAX_MESSAGE_BYTES);
 assert.equal(Buffer.byteLength(JSON.stringify(value),'utf8'),MAX_MESSAGE_BYTES);
 assert.equal(validateHostResponse(value),true);
 const over={...value,body:{message:value.body.message+'a'}};
 assert.equal(validateHostResponse(over),false);
});
test('unserializable envelopes fail closed',()=>{
 const body={}; body.self=body;
 assert.equal(validateRemoteCall({...request,body}).ok,false);
 assert.equal(validateHostResponse({...response,body}),false);
});
