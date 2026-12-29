import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {inferWithReserves,approvedProviders} from '../../agents/lib/aura-reserves.mjs';
import {admitAuraGoal} from '../../runtime/src/server/connected/auraGoalAdmission.mjs';
const primary={providerId:'gemini',model:'test'};
const catalog=['unknown','deepseek','huggingface'].map(id=>({id,credentialReady:true,defaultModel:'text'}));
const opts={catalog,approved:()=>['gemini','deepseek','huggingface'],current:()=>true};
test('resume the pending inference with the same receipt and no repeated action',async()=>{
  const history=[{role:'tool',content:'step 1 committed'}],calls=[];
  const complete=async route=>{
    calls.push(route.providerId);
    if(route.providerId==='gemini')throw Error('PROVIDER_HTTP_503: unavailable');
    assert.equal(history.length,1);
    return {text:'step 2',provider:route.providerId};
  };
  const result=await inferWithReserves(primary,{...opts,complete,now:()=>1});
  assert.equal(result.text,'step 2');
  await inferWithReserves(primary,{...opts,complete,now:()=>1000});
  assert.deepEqual(calls,['gemini','deepseek','deepseek']);
});
test('policy, budget, cancellation and uncertain outcomes do not trigger failover',async()=>{
  for(const code of ['AURA_CLOUD_DENIED:DAILY_BUDGET_LIMIT','ABORTED','OUTCOME_UNKNOWN','SIWC_BACKGROUND_CONSENT_REQUIRED']){
    let calls=0;
    await assert.rejects(inferWithReserves(primary,{...opts,complete:async()=>{calls++;throw Error(code)}}),new RegExp(code));
    assert.equal(calls,1);
  }
  assert.deepEqual(approvedProviders({}),[]);
});
test('no workspace selection for chat goals, automatic isolated visual project, stable retry',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'auto-project-'));
  t.after(()=>fs.rmSync(home,{force:true,recursive:true}));
  const seen=[];
  const args={projectHome:home,workspaceRoot:home,requestId:'one',goal:'Blender-modellering och visuell verifiering enligt operativ plan',
    automaticProject:folder=>{execFileSync('git',['init','-q',folder]);return {ok:true}},
    callStrategy:async payload=>{seen.push(payload.project_root);return {schema:'jaco.operator-goal/v1',goal:{id:'test'}}}};
  await admitAuraGoal(args);await admitAuraGoal(args);
  assert.equal(seen[0],seen[1]);assert.equal(path.dirname(seen[0]),path.join(home,'JACO Projects'));
  await admitAuraGoal({...args,goal:'Summarize status'});assert.equal(seen[2],null);
  await assert.rejects(admitAuraGoal({...args,projectRoot:home,targetWorkspace:os.tmpdir()}),/NOT_APPROVED/);
});
test('native Nova retries only inference after HTTP 429 with same completed tool receipt',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'reserves-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  process.env.NOVA_STATE_DIR=dir;
  process.env.NOVA_BRAIN_MODE='direct';
  const {agentChat}=await import('../../agents/hands-off-agent.mjs');
  const pref=path.join(dir,'choice.json');
  const env={LOCALAPPDATA:dir,JACO_PLANNER_CHOICE_FILE:pref};
  fs.mkdirSync(path.join(dir,'JACO'));
  fs.writeFileSync(path.join(dir,'JACO','aura-reserves.json'),JSON.stringify({version:1,providers:['ollama','ollama-local']}));
  const modelPin={provider:'ollama',model:'first'};
  fs.writeFileSync(pref,JSON.stringify({...modelPin,by:'operator'}));
  const calls=[];
  const mission={id:'fixture',metadata:{modelPin},allowedTasks:['health-check']};
  const messages=[{role:'tool',tool_call_id:'step-1',content:'completed'}];
  const result=await agentChat({mission,messages,tools:[]},async(url,request)=>{
    const body=JSON.parse(request.body);
    calls.push(body);
    if(calls.length===1)return new Response('rate limited',{status:429});
    return Response.json({choices:[{message:{content:'next step'}}]});
  },env);
  assert.equal(result.content,'next step');
  assert.equal(calls.length,2);
  assert.notEqual(calls[0].model,calls[1].model);
  assert.deepEqual(calls[1].messages,messages);
  assert.equal(mission.metadata.modelPin.model,'first');
});
