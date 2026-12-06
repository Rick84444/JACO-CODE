import test from 'node:test';
import assert from 'node:assert/strict';
import {CHATGPT_PLAN, selectedPlanModel, assertPlanAuthority, isInternalPlanRequest, completeSelectedPlan} from '../../agents/lib/plan-model-authority.mjs';

const model='gpt-test';
const choice={provider:CHATGPT_PLAN,model,by:'operator'};
const status={state:'connected',connected:true,use:{enabled:true,model,backgroundAllowed:true}};
const input={model,system:'Plan one action',user:'Read project'};
const opts={runtimeUrl:'http://127.0.0.1:3000',token:'test-only'};
const okResponse=()=>new Response(JSON.stringify({ok:true,provider:CHATGPT_PLAN,model,text:'{"complete":true}'}));

test('selected ChatGPT plan is the only selected plan model, not an automatic provider',()=>{
  assert.equal(selectedPlanModel({},()=>choice),model);
  assert.equal(selectedPlanModel({},()=>({...choice,by:'auto'})),null);
  assert.equal(selectedPlanModel({},()=>({...choice,provider:'gemini'})),null);
  assert.throws(()=>selectedPlanModel({},()=>({...choice,model:'invalid model'})),/AURA_PLAN_MODEL_INVALID/);
});
test('disabled, disconnected, changed model and missing background consent all fail closed',()=>{
  assert.equal(assertPlanAuthority({status,choice,model}),model);
  assert.throws(()=>assertPlanAuthority({status,choice,model:'different'}),/AURA_PLAN_SELECTION_CHANGED/);
  assert.throws(()=>assertPlanAuthority({status:{...status,connected:false},choice,model}),/SIWC_RECONNECT_REQUIRED/);
  assert.throws(()=>assertPlanAuthority({status:{...status,use:{...status.use,enabled:false}},choice,model}),/AURA_PLAN_SELECTION_CHANGED/);
  const noConsent={...status,use:{...status.use,backgroundAllowed:false}};
  assert.throws(()=>assertPlanAuthority({status:noConsent,choice,model}),/SIWC_BACKGROUND_CONSENT_REQUIRED/);
  assert.equal(assertPlanAuthority({status:noConsent,choice,model,background:false}),model);
});
test('only authenticated-header direct loopback worker requests qualify for the route',()=>{
  const request={socket:{remoteAddress:'127.0.0.1'},headers:{host:'127.0.0.1:3000','x-gateway-token':'test-only'}};
  assert.equal(isInternalPlanRequest(request),true);
  for(const headers of [{origin:'http://127.0.0.1:3000'},{'x-forwarded-for':'127.0.0.1'},{forwarded:'for=127.0.0.1'},{host:'example.test'},{'x-gateway-token':''}])
    assert.equal(isInternalPlanRequest({...request,headers:{...request.headers,...headers}}),false);
  assert.equal(isInternalPlanRequest({...request,socket:{remoteAddress:'10.0.0.2'}}),false);
});
test('selected-plan inference cannot forward tokens or prompts to remote URLs; no fallback call',async()=>{
  let calls=0;
  const fetchImpl=async(url,request)=>{
    calls++;
    assert.equal(url,'http://127.0.0.1:3000/api/connected/nova/selected-plan-inference');
    assert.equal(request.redirect,'error');
    assert.deepEqual(JSON.parse(request.body),input);
    return okResponse();
  };
  assert.equal((await completeSelectedPlan(input,{...opts,fetchImpl})).model,model);
  assert.equal(calls,1);
  for(const runtimeUrl of ['https://example.test','http://127.0.0.1.evil.test','http://user:pass@127.0.0.1:3000'])
    await assert.rejects(completeSelectedPlan(input,{...opts,runtimeUrl,fetchImpl}),/AURA_PLAN_LOCAL_CORE_REQUIRED/);
  await assert.rejects(completeSelectedPlan({...input,image:'data:image/png;base64,xxx'},{...opts,fetchImpl}),/AURA_PLAN_VISION_UNSUPPORTED/);
  assert.equal(calls,1);
  await assert.rejects(completeSelectedPlan(input,{...opts,fetchImpl:async()=>new Response(JSON.stringify({ok:false,error:'SIWC_BACKGROUND_CONSENT_REQUIRED'}),{status:409})}),/SIWC_BACKGROUND_CONSENT_REQUIRED/);
  await assert.rejects(completeSelectedPlan(input,{...opts,fetchImpl:async()=>new Response(JSON.stringify({ok:true,provider:'gemini',model,text:'wrong'}))}),/AURA_PLAN_MODEL_RESULT_MISMATCH/);
});
