import test from 'node:test';
import assert from 'node:assert/strict';
import {CHATGPT_PLAN, selectedPlanModel, assertPlanAuthority, isInternalPlanRequest, completeSelectedPlan, explicitModelPin, assertMissionModelPin, resolveAuraChatChoice} from '../../agents/lib/plan-model-authority.mjs';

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

test('mission model pin is persisted in the existing mission ledger and fences a changed selection',async t=>{
  const {default:fs}=await import('node:fs');
  const {default:os}=await import('node:os');
  const {default:path}=await import('node:path');
  const {DurableMissionBus}=await import('../../runtime/src/server/connected/durableMissionBus.mjs');
  const {NovaMissionControl}=await import('../../runtime/src/server/connected/novaMissionControl.mjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aura-model-pin-'));
  let current=choice;
  const bus=new DurableMissionBus(dir);
  t.after(()=>{bus.close();fs.rmSync(dir,{recursive:true,force:true})});
  const control=new NovaMissionControl(bus,{allowedTasks:['health-check'],modelChoice:()=>current});
  const mission=control.create({goal:'Inspect runtime',idempotencyKey:'model-pin',allowedTasks:['health-check']});
  assert.deepEqual(mission.metadata.modelPin,{provider:CHATGPT_PLAN,model});
  assert.deepEqual(bus.getMission(mission.id).metadata.modelPin,{provider:CHATGPT_PLAN,model});
  assertMissionModelPin(mission,current);
  const {token}=control.claim(mission.id,'nova');
  current={provider:'gemini',model:'gemini-test',by:'operator'};
  assert.throws(()=>assertMissionModelPin(mission,current),/AURA_MISSION_MODEL_CHANGED/);
  assert.throws(()=>control.begin(mission.id,{owner:'nova',token,task:{type:'health-check',data:{}}}),/AURA_MISSION_MODEL_CHANGED/);
  assert.throws(()=>control.release(mission.id,{owner:'nova',token,completionProposed:true,completionReason:'not verified'}),/AURA_MISSION_MODEL_CHANGED/);
  control.release(mission.id,{owner:'nova',token});
  assert.equal(control.get(mission.id).turn,0);
  assert.deepEqual(control.get(mission.id).metadata.modelPin,{provider:CHATGPT_PLAN,model});
  assert.equal(explicitModelPin({...choice,by:'auto'}),null);
});

test('mission model pin survives ledger restart and rejects a different selection', async () => {
  const {default:fs}=await import('node:fs');
  const {default:os}=await import('node:os');
  const {default:path}=await import('node:path');
  const {DurableMissionBus}=await import('../../runtime/src/server/connected/durableMissionBus.mjs');
  const {NovaMissionControl}=await import('../../runtime/src/server/connected/novaMissionControl.mjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aura-model-pin-restart-'));
  let current=choice;
  let bus;
  try {
    bus=new DurableMissionBus(dir);
    let control=new NovaMissionControl(bus,{allowedTasks:['health-check'],modelChoice:()=>current});
    const mission=control.create({goal:'Inspect runtime',idempotencyKey:'restart-pin',allowedTasks:['health-check']});
    bus.close();
    bus=null;

    current={provider:'gemini',model:'other-test',by:'operator'};
    bus=new DurableMissionBus(dir);
    control=new NovaMissionControl(bus,{allowedTasks:['health-check'],modelChoice:()=>current});
    const restored=control.get(mission.id);
    assert.deepEqual(restored.metadata.modelPin,{provider:CHATGPT_PLAN,model});
    assert.throws(()=>assertMissionModelPin(restored,current),/AURA_MISSION_MODEL_CHANGED/);
    const {token}=control.claim(mission.id,'nova');
    assert.throws(()=>control.begin(mission.id,{owner:'nova',token,task:{type:'health-check',data:{}}}),/AURA_MISSION_MODEL_CHANGED/);
    assert.throws(()=>control.release(mission.id,{owner:'nova',token,completionProposed:true,completionReason:'unverified'}),/AURA_MISSION_MODEL_CHANGED/);
    control.release(mission.id,{owner:'nova',token});
    assert.equal(control.get(mission.id).turn,0);
    assert.equal(control.get(mission.id).executionLeaseActive,false);
    current=choice;
    assert.doesNotThrow(()=>assertMissionModelPin(control.get(mission.id),current));
  } finally {
    bus?.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('desktop route ignores stale plan status when canonical selection changed; rejects stale explicit requests',()=>{
  const selected={provider:'gemini',model:'models/gemma-4-26b-a4b-it',by:'operator'};
  assert.deepEqual(resolveAuraChatChoice({canonical:selected,planStatus:status}),{providerId:'gemini',model:selected.model});
  assert.throws(()=>resolveAuraChatChoice({canonical:selected,requested:{providerId:CHATGPT_PLAN,model},planStatus:status}),/AURA_MODEL_SELECTION_CHANGED/);
  assert.throws(()=>resolveAuraChatChoice({canonical:null,requested:{providerId:CHATGPT_PLAN,model},planStatus:status}),/AURA_PLAN_SELECTION_CHANGED/);
  assert.throws(()=>resolveAuraChatChoice({canonical:choice,planStatus:{...status,use:{...status.use,enabled:false}}}),/AURA_PLAN_SELECTION_CHANGED/);
  assert.deepEqual(resolveAuraChatChoice({canonical:choice,planStatus:status}),{providerId:CHATGPT_PLAN,model});
});
