import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DurableMissionBus} from '../../runtime/src/server/connected/durableMissionBus.mjs';
import {NovaMissionControl} from '../../runtime/src/server/connected/novaMissionControl.mjs';
import {assertPlanAuthority,completeSelectedPlan,isInternalPlanRequest,selectedPlanReservationForMission} from '../../agents/lib/plan-model-authority.mjs';
import {parseSelectedPlanInferenceInput,verifyDirectNovaPlanReservation,runReservationBoundSelectedPlan} from '../../runtime/src/server/connected/selectedPlanInference.mjs';

const contract={schema:'jaco.coding-contract/v1',objective:'Inspect fixture',scope:{allowed:['src/**']},acceptance:['inspection evidence exists'],execution:{autonomous:true,allow_git_commit:false},verification:{tests_required:false,receipt_required:true,commands:[]}};
function setup(t,{backgroundAllowed=true}={}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'selected-plan-core-'));
  const bus=new DurableMissionBus(dir);
  t.after(()=>{bus.close();fs.rmSync(dir,{recursive:true,force:true});});
  const choice={by:'operator',provider:'chatgpt-plan',model:'test-model'};
  const status={connected:true,state:'connected',use:{enabled:true,model:choice.model,backgroundAllowed}};
  const control=new NovaMissionControl(bus,{allowedTasks:['repo-read'],modelChoice:()=>choice});
  const mission=control.create({goal:'Inspect fixture',source:'lite-goal',idempotencyKey:'task',contract,projectRoot:dir,allowedTasks:['repo-read']});
  const {token}=control.claim(mission.id,'worker-one');
  const reservation=selectedPlanReservationForMission(mission,{owner:'worker-one',token});
  const input={model:choice.model,system:'Plan one action',user:'Read fixture'};
  const route=async(body,complete,headers={},remoteAddress='127.0.0.1')=>{
    const req={socket:{remoteAddress},headers:{host:'127.0.0.1:3000','x-gateway-token':'internal-test',...headers}};
    if (!isInternalPlanRequest(req)||req.headers['x-gateway-token']!=='internal-test') return new Response(JSON.stringify({ok:false,error:'AURA_PLAN_LOCAL_CORE_REQUIRED'}),{status:403});
    try {
      const parsed=parseSelectedPlanInferenceInput(body);
      const result=await runReservationBoundSelectedPlan(parsed,{
        authorize:()=>assertPlanAuthority({status,choice,model:parsed.model,background:true}),
        verifyReservation:(model,claim)=>verifyDirectNovaPlanReservation(control,model,claim),
        complete,
      });
      return new Response(JSON.stringify({ok:true,provider:'chatgpt-plan',model:result.model,text:result.content}));
    }catch(error){return new Response(JSON.stringify({ok:false,error:error.message}),{status:409});}
  };
  return {control,mission,choice,status,reservation,input,route};
}
const opts={runtimeUrl:'http://127.0.0.1:3000',token:'internal-test'};
test('real local worker claim crosses only Core, fake model receives no bearer fields, receipt has no credentials',async t=>{
  const f=setup(t);let calls=0;
  const result=await completeSelectedPlan(f.input,{...opts,reservation:f.reservation,fetchImpl:async(url,request)=>{
    assert.equal(url,opts.runtimeUrl+'/api/connected/nova/selected-plan-inference');
    assert.equal(request.redirect,'error');
    const body=JSON.parse(request.body);
    assert.deepEqual(body.reservation,f.reservation);
    assert.equal(body.system,f.input.system);
    assert.equal(body.user,f.input.user);
    return f.route(body,async args=>{
      calls++;assert.deepEqual(args,f.input);
      assert.ok(!JSON.stringify(args).includes(f.reservation.token));
      return {model:f.choice.model,content:'fixture plan'};
    });
  }});
  assert.equal(calls,1);
  assert.equal(result.text,'fixture plan');
  assert.ok(!JSON.stringify(result).includes(f.reservation.token));
});
test('a real live claim alone cannot bypass standing background consent',async t=>{
  const f=setup(t,{backgroundAllowed:false});
  await assert.rejects(completeSelectedPlan(f.input,{...opts,reservation:f.reservation,fetchImpl:async(_url,req)=>f.route(JSON.parse(req.body),()=>assert.fail('provider called'))}),/SIWC_BACKGROUND_CONSENT_REQUIRED/);
});
test('wrong claim, revoked claim and late response fail before/after fake provider',async t=>{
  const f=setup(t);
  const fake={...f.reservation,owner:'worker-two'};
  await assert.rejects(completeSelectedPlan(f.input,{...opts,reservation:fake,fetchImpl:async(_url,req)=>f.route(JSON.parse(req.body),()=>assert.fail('provider called'))}),/AURA_PLAN_RESERVATION_INVALID/);
  const result=await f.route({...f.input,reservation:f.reservation},async args=>{
    assert.deepEqual(args,f.input);
    f.control.release(f.mission.id,{owner:f.reservation.owner,token:f.reservation.token});
    return {model:f.choice.model,content:'late result'};
  });
  assert.deepEqual(await result.json(),{ok:false,error:'AURA_PLAN_RESERVATION_INVALID'});
});
test('a model switch or consent revocation while the fake provider runs rejects the result',async t=>{
  for(const revoke of [f=>{f.status.use.backgroundAllowed=false;},f=>{f.choice.model='other';}]){
    const f=setup(t);
    const result=await f.route({...f.input,reservation:f.reservation},async args=>{
      assert.deepEqual(args,f.input);revoke(f);
      return {model:f.input.model,content:'not accepted'};
    });
    assert.equal(result.ok,false);assert.match((await result.json()).error,/SIWC_BACKGROUND_CONSENT_REQUIRED|AURA_PLAN_SELECTION_CHANGED/);
  }
});
test('remote, proxied and forged-auth requests cannot reach provider; worker cannot send reservation remotely',async t=>{
  const f=setup(t);
  for(const [headers,ip] of [[{'x-forwarded-for':'127.0.0.1'},'127.0.0.1'],[{},'192.0.2.5'],[{'x-gateway-token':'wrong'},'127.0.0.1']]){
    const response=await f.route({...f.input,reservation:f.reservation},()=>assert.fail('provider called'),headers,ip);
    assert.equal(response.status,403);
  }
  await assert.rejects(completeSelectedPlan(f.input,{...opts,runtimeUrl:'https://remote.test',reservation:f.reservation,fetchImpl:()=>assert.fail('credential forwarded')}),/AURA_PLAN_LOCAL_CORE_REQUIRED/);
});
test('ordinary standing-authorized SEER/background route remains compatible; malformed claim fields rejected',async t=>{
  const f=setup(t);
  assert.equal(selectedPlanReservationForMission({...f.mission,source:'seer-mission-graph'},{owner:'worker-one',token:f.reservation.token}),null);
  const response=await f.route(f.input,async args=>{assert.deepEqual(args,f.input);return {model:f.input.model,content:'general plan'};});
  assert.equal((await response.json()).ok,true);
  for(const body of [{...f.input,background:false},{...f.input,reservation:null},{...f.input,reservation:{...f.reservation,workspace:'fake'}},{...f.input,reservation:{...f.reservation,token:'bad'}}]){
    const rejected=await f.route(body,()=>assert.fail('provider called'));
    assert.equal(rejected.ok,false);
  }
});
