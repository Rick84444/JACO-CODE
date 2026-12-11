import test from 'node:test';
import assert from 'node:assert/strict';
import {validateRemoteCall,validateHostResponse,MAX_REQUEST_BYTES} from '../../site/jacocode.com/link-protocol.mjs';
const request={type:'rpc',id:'request-123',method:'POST',path:'/api/aura/chat',body:{message:'hello'}};
test('canonical chat accepted and arbitrary route rejected',()=>{
 assert.equal(validateRemoteCall(request).ok,true);
 for(const path of ['/api/shell','/api/aura/chat?x=1','/api/aura/%63hat']) assert.equal(validateRemoteCall({...request,path}).ok,false);
});
test('GET with body and ASCII oversize rejected',()=>{
 assert.equal(validateRemoteCall({...request,method:'GET',path:'/api/aura/plan'}).ok,false);
 assert.equal(validateRemoteCall({...request,body:{message:'a'.repeat(MAX_REQUEST_BYTES)}}).ok,false);
});
test('wire identifiers must be strings',{todo:'Protocol owner: reject coercible non-string identifiers'},()=>{
 assert.equal(validateRemoteCall({...request,id:12345678}).ok,false);
 assert.equal(validateRemoteCall({...request,target:['device-123']}).ok,false);
 assert.equal(validateHostResponse({type:'rpc_result',id:12345678,status:200}),false);
});
test('UTF-8 request byte budget is enforced',{todo:'Protocol owner: count UTF-8 bytes, not UTF-16 code units'},()=>{
 const value={...request,body:{message:'界'.repeat(20000)}};
 assert.ok(Buffer.byteLength(JSON.stringify(value),'utf8')>MAX_REQUEST_BYTES);
 assert.equal(validateRemoteCall(value).ok,false);
});
