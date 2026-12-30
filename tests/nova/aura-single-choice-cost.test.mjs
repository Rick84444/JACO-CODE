import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { exactFreeRoute, fixedFreePin, assertFixedFreePin, assertFixedFreeReply, fixedFreeBlock, inferWithReserves } from '../../agents/lib/aura-reserves.mjs';
const choice={by:'operator',provider:'openrouter',model:'example/model:free'};
const pin=fixedFreePin(choice), primary={providerId:choice.provider,model:choice.model};
const catalog=[{id:'deepseek',credentialReady:true,defaultModel:'paid-example'},{id:'gemini',credentialReady:true,defaultModel:'another-paid-example'}];
const options={catalog,approved:()=>['openrouter','deepseek','gemini'],current:()=>true};
for(const error of ['PROVIDER_HTTP_429: limit','PROVIDER_HTTP_503: unavailable','OUTCOME_UNKNOWN','ABORTED']){
  test('fixed free route never dispatches reserve after '+error,async()=>{
    const calls=[];
    await assert.rejects(inferWithReserves(primary,{...options,complete:async route=>{calls.push(route);throw Error(error)}}));
    assert.deepEqual(calls,[primary]);
  });
}
test('fixed free route returns actual exact reply',async()=>{
  const calls=[];const result=await inferWithReserves(primary,{...options,complete:async route=>{calls.push(route);return {text:'verified answer'}}});
  assert.equal(result.text,'verified answer');assert.deepEqual(calls,[primary]);
});
test('empty fixed free reply does not rotate',async()=>{
  let calls=0;await assert.rejects(inferWithReserves(primary,{...options,complete:async()=>{calls++;return {text:' '}}}),/AURA_EMPTY_REPLY/);assert.equal(calls,1);
});
test('revoked or changed selection stops before and after transport',async()=>{
  let calls=0;await assert.rejects(inferWithReserves(primary,{...options,current:()=>false,complete:async()=>{calls++;return {text:'answer'}}}),/AURA_MODEL_SELECTION_CHANGED/);assert.equal(calls,0);
  let current=true;await assert.rejects(inferWithReserves(primary,{...options,current:()=>current,complete:async()=>{calls++;current=false;return {text:'answer'}}}),/AURA_MODEL_SELECTION_CHANGED/);assert.equal(calls,1);
});
test('only an exact OpenRouter free variant is classified free',()=>{
  assert(exactFreeRoute('openrouter','example/model:free'));assert(!exactFreeRoute('openrouter','example/model'));assert(!exactFreeRoute('openrouter','example/model:free:other'));assert(!exactFreeRoute('deepseek','example/model:free'));
  const source=fs.readFileSync(new URL('../../agents/hands-off-agent.mjs',import.meta.url),'utf8');const declaration=source.match(/const isPaidProvider = ([^;]+);/);assert(declaration);
  const classify=new Function('exactFreeRoute','return ('+declaration[1]+')')(exactFreeRoute);
  assert.equal(classify({name:'openrouter',envKey:'FIXTURE',free:true,model:'paid/model'}),true);
  assert.equal(classify({name:'openrouter',envKey:'FIXTURE',free:false,model:'free/model:free'}),false);
  assert.equal(classify({name:'deepseek',envKey:'FIXTURE',free:false,model:'paid/model'}),true);
});
test('mission pin rejects another provider and model and unknown native reply',()=>{
  assertFixedFreePin(pin,choice,{name:'openrouter',model:choice.model});
  assert.throws(()=>assertFixedFreePin(pin,{...choice,model:'other:free'}),/AURA_MISSION_MODEL_CHANGED/);
  assert.throws(()=>assertFixedFreePin(pin,choice,{name:'deepseek',model:'paid-model'}),/AURA_MISSION_MODEL_CHANGED/);
  assert.throws(()=>assertFixedFreeReply(pin,{content:' '}),/FIXED_FREE_ROUTE_OUTCOME_UNKNOWN/);
  assertFixedFreeReply(pin,{tool_calls:[{id:'fixture'}]});assert.match(fixedFreeBlock('LIMIT_REACHED').message,/FIXED_FREE_ROUTE_LIMIT_REACHED/);
});
test('legacy saved consent is never silently expanded; one explicit model action covers chat and missions',()=>{
  const ui=fs.readFileSync(new URL('../../runtime/src/components/BrainLogin.tsx',import.meta.url),'utf8');
  assert(!ui.includes('type="checkbox"'));assert(ui.includes('Selecting the model covers chat and missions'));
  const expr=ui.match(/const usesChatAndMissions = ([^;]+);/);const payload=ui.match(/onClick=\{\(\)=>void action\('use',\{(enabled:!usesChatAndMissions[^}]+)\}\)\}/);assert(expr&&payload);
  const calc=new Function('status','chosen','const inUse=Boolean(status?.use?.enabled);const usesChatAndMissions='+expr[1]+';return {'+payload[1]+'}');
  assert.deepEqual(calc({use:{enabled:true,backgroundAllowed:false}},'m'),{enabled:true,model:'m',backgroundAllowed:true});
  assert.deepEqual(calc({use:{enabled:true,backgroundAllowed:true}},'m'),{enabled:false,model:'m',backgroundAllowed:false});
  assert(ui.includes('if(usesChatAndMissions)void action'));assert(ui.includes('inUse && !usesChatAndMissions && <button'));
  const aid=fs.readFileSync(new URL('../../agents/lib/plan-model-authority.mjs',import.meta.url),'utf8');assert(aid.includes("if (background && status.use.backgroundAllowed !== true) throw Error('SIWC_BACKGROUND_CONSENT_REQUIRED')"));
});
