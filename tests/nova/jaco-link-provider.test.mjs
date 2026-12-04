import test from 'node:test';
import assert from 'node:assert/strict';
import { publicLinkProviderState, linkProviderSelection } from '../../runtime/src/server/connected/jacoLinkProvider.mjs';
import { permittedRemoteCall, validateRemoteCall } from '../../site/jacocode.com/link-protocol.mjs';

const route='/api/aura/workbench/link/provider';
const base={
  choice:{provider:'ollama',model:'qwen:2b',by:'operator',key:'not exposed'},
  choices:[
    {provider:'deepseek',usable:true,paid:true,models:['deepseek-chat'],keyEnv:'SECRET',url:'http://internal'},
    {provider:'ollama',usable:true,paid:false,models:['qwen:2b','https://invalid/path']},
    {provider:'missing',usable:false,paid:false,models:['abc']},
  ],
};
test('provider projection keeps only the configured usable choices and never sends URLs or credentials',()=>{
  const result=publicLinkProviderState(base);
  assert.deepEqual(result,{success:true,locked:false,choice:{provider:'ollama',model:'qwen:2b'},choices:[
    {provider:'ollama',paid:false,models:['qwen:2b']},{provider:'deepseek',paid:true,models:['deepseek-chat']},
  ]});
  assert.doesNotMatch(JSON.stringify(result),/key|SECRET|internal|missing|https/i);
});
test('a provider selection neither bypasses the existing model probe nor accepts extra or missing choices',async()=>{
  let state=structuredClone(base),calls=0;
  const service=linkProviderSelection({read:async()=>state,activate:async choice=>{calls++;state.choice=choice;}});
  assert.equal((await service.change({provider:'missing',model:'abc'})).status,403);
  assert.equal((await service.change({provider:'ollama',model:'qwen:2b',url:'http://other'})).status,400);
  assert.equal((await service.change({provider:'ollama',model:'qwen:2b'})).body.unchanged,true);
  assert.equal(calls,0);
  assert.equal((await service.change({provider:'deepseek',model:'deepseek-chat'})).status,200);
  assert.deepEqual((await service.state()).choice,{provider:'deepseek',model:'deepseek-chat'});
  state.choice.by='environment';
  assert.equal((await service.change({provider:'ollama',model:'qwen:2b'})).status,409);
  assert.equal(calls,1);
});
test('a concurrent or failed model probe cannot expose its raw error',async()=>{
  let release;
  const service=linkProviderSelection({read:async()=>base,activate:async()=>{await new Promise(r=>{release=r;});throw Error('PLANNER_MODEL_TEXT_PROBE_FAILED: provider private diagnostic');}});
  const req={provider:'deepseek',model:'deepseek-chat'};
  const a=service.change(req);
  await Promise.resolve();
  assert.equal((await service.change(req)).body.error,'LINK_PROVIDER_CHANGE_IN_FLIGHT');
  release();
  assert.deepEqual(await a,{status:422,body:{success:false,error:'LINK_PROVIDER_PROBE_FAILED'}});
});
test('paired Link can use only its exact provider route, never generic settings or auth',()=>{
  for(const method of ['GET','POST'])assert.ok(permittedRemoteCall(method,route));
  for(const path of ['/api/aura/model','/api/nova/planner','/api/aura/workbench/providers',route+'/test',route+'?provider=other'])assert.ok(!permittedRemoteCall('POST',path));
  assert.ok(validateRemoteCall({type:'rpc',id:'request-01',method:'POST',path:route,body:{provider:'ollama',model:'qwen:2b'}}).ok);
});
