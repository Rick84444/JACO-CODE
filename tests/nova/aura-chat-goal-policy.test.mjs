import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {admitAuraGoal,auraGoalReceipt} from '../../runtime/src/server/connected/auraGoalAdmission.mjs';
import {buildAuraSeerPrompts} from '../../agents/lib/aura-seer-chat.mjs';
import {standingPolicySnapshot} from '../../agents/lib/standing-tool-authority.mjs';
import {parseAuraMissionCommand} from '../../runtime/src/lib/auraChatCommands.mjs';

const root=path.resolve('workspace'), project=path.resolve('selected-project');
test('full chat admission preserves selected project and stable request identity',async()=>{
  let called;
  const result=await admitAuraGoal({goal:'Build test',projectRoot:project,workspaceRoot:root,lite:false,requestId:'chat-42',callStrategy:async payload=>{called=payload;return {schema:'jaco.operator-goal/v1',goal:{id:'g1'}}},createLite:()=>assert.fail('wrong route')});
  assert.equal(called.project_root,project);assert.equal(called.request_id,'chat-42');assert.equal(result.goalId,'g1');
});
test('Lite admission uses durable local mission engine without strategy service',async()=>{
  const result=await admitAuraGoal({goal:'Build test',projectRoot:project,workspaceRoot:root,lite:true,requestId:'chat-42',createLite:args=>{assert.equal(args.projectRoot,project);assert.equal(args.idempotencyKey,'chat-42');assert.equal(args.initGit,false);return {ok:true,mission:{id:'m1'}}},callStrategy:()=>assert.fail('wrong route')});
  assert.equal(result.goalId,'m1');assert.equal(result.lite,true);
});
test('admission fails explicitly on a missing project or refused registration',async()=>{
  await assert.rejects(admitAuraGoal({goal:'x',projectRoot:'relative',workspaceRoot:root,lite:true}),/PROJECT_ROOT_INVALID/);
  await assert.rejects(admitAuraGoal({goal:'x',projectRoot:project,workspaceRoot:root,lite:true,createLite:()=>({ok:false,code:'PROJECT_NOT_GIT'})}),/PROJECT_NOT_GIT/);
  await assert.rejects(admitAuraGoal({goal:'x',projectRoot:project,workspaceRoot:root,lite:false,callStrategy:async()=>({ok:true})}),/AURA_CANONICAL_GOAL_REJECTED/);
});
test('the signed policy remains authoritative across model prompt construction and live edits',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aura-policy-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'.jaco','state','autonomy','mandates.json');fs.mkdirSync(path.dirname(file),{recursive:true});
  const record={id:'operator-level5-default',enabled:true,signedByOperator:true,validity:'STANDING',expiresAt:null,revision:7,decisions:{READ:'ALLOW',LOCAL_MUTATION:'ALLOW',PUBLISH:'ALLOW',EXTERNAL_MUTATION:'DENY',FINANCIAL:'ALLOW',AUTH:'REVIEW',SECURITY:'DENY',DESTRUCTIVE:'DENY'}};
  fs.writeFileSync(file,JSON.stringify([record]));
  for(const compactRules of [true,false]){
    const {system}=buildAuraSeerPrompts({message:'Starta uppdrag: verifiera bygget',chatMode:'action',compactRules,workspaceRoot:dir});
    assert.match(system,/PUBLISH=ALLOW@7/);assert.match(system,/FINANCIAL=REVIEW@7/);assert.match(system,/EXTERNAL_MUTATION=DENY@7/);assert.match(system,/ALLOW needs no repeat confirmation/);
  }
  record.revision=8;record.decisions.PUBLISH='DENY';fs.writeFileSync(file,JSON.stringify([record]));
  assert.equal(standingPolicySnapshot(dir).PUBLISH.status,'DENY');
  assert.match(buildAuraSeerPrompts({message:'Publicera',chatMode:'action',workspaceRoot:dir}).system,/PUBLISH=DENY@8/);
});
test('explicit start is not confused with an ordinary question',()=>{
  assert.deepEqual(parseAuraMissionCommand('Aura, starta ett uppdrag: verifiera bygget'),{kind:'start',goal:'verifiera bygget'});
  assert.equal(parseAuraMissionCommand('Kan du starta ett uppdrag?'),null);
});

test('mission workspace can be selected independently of the current IDE project, only from approved roots',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aura-admission-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const workspace=path.join(dir,'jaco'), external=path.join(dir,'blender'), unknown=path.join(dir,'unknown');
  for(const root of [workspace,external,unknown])fs.mkdirSync(root);
  let dispatches=0;
  const args={goal:'Blender-modellering och visuell verifiering enligt operativ plan',projectRoot:workspace,workspaceRoot:workspace,approvedRoots:[external],lite:false,callStrategy:async payload=>{dispatches++;assert.equal(payload.project_root,fs.realpathSync(external));return {schema:'jaco.operator-goal/v1',goal:{id:'external-mission'}}}};
  await assert.rejects(admitAuraGoal(args),/AURA_EXTERNAL_WORKSPACE_REQUIRED/);
  await assert.rejects(admitAuraGoal({...args,targetWorkspace:unknown}),/AURA_WORKSPACE_NOT_APPROVED/);
  assert.equal(dispatches,0);
  const accepted=await admitAuraGoal({...args,targetWorkspace:external});
  assert.equal(accepted.goalId,'external-mission');
  assert.equal(dispatches,1);
  assert.equal(args.projectRoot,workspace);
});
test('legacy workbench entry cannot bypass the canonical model/workspace admission',()=>{
  const server=fs.readFileSync(new URL('../../runtime/server.ts',import.meta.url),'utf8');
  assert.match(server,/app\.post\('\/api\/aura\/workbench\/missions', requireLocalUi, \(_req, res\) => \{[\s\S]*?res\.redirect\(307, '\/api\/aura\/workbench\/start-goal'\)/);
  assert.match(server,/targetWorkspace:req\.body\?\.targetWorkspace,requestId:chatGoalRequestId/);
  assert.match(server,/approvedRoots: projectRoot\.history\(\)/);
});

test('dead SEER intake falls back to durable local mission, never loses the goal',async()=>{
  const result=await admitAuraGoal({goal:'Build test',projectRoot:project,workspaceRoot:root,lite:false,requestId:'chat-99',
    callStrategy:async()=>{throw new Error('fetch failed',{cause:{code:'ECONNREFUSED'}})},
    createLite:args=>{assert.equal(args.idempotencyKey,'chat-99');return {ok:true,mission:{id:'m-fallback'}}}});
  assert.deepEqual(auraGoalReceipt(result),{goalId:'m-fallback',engine:'nova',execution:'NOT_VERIFIED',degraded:true,seerError:'SEER_UNREACHABLE'});
});
test('ambiguous delivery never starts a second mission, and observation-only never becomes a local mutation',async()=>{
  for (const [error, observationOnly] of [[new Error('TimeoutError'),false],[new Error('SEER_HTTP_503'),false],[new Error('fetch failed',{cause:{code:'ECONNREFUSED'}}),true]]) {
    await assert.rejects(admitAuraGoal({goal:'inspect test',projectRoot:project,workspaceRoot:root,lite:false,observationOnly,
      callStrategy:async()=>{throw error},createLite:()=>assert.fail('never dispatch local mutation')}), actual=>actual===error);
  }
  const offline = new Error('fetch failed',{cause:{code:'ECONNREFUSED'}});
  await assert.rejects(admitAuraGoal({goal:'x',projectRoot:project,workspaceRoot:root,lite:false,
    callStrategy:async()=>{throw offline},
    createLite:()=>({ok:false,code:'PROJECT_NOT_GIT'})}), actual=>actual===offline);
});
test('plan read degrades with graphError instead of 503 when SEER is dead',()=>{
  const server=fs.readFileSync(new URL('../../runtime/server.ts',import.meta.url),'utf8');
  const plan=server.slice(server.indexOf("app.get('/api/aura/plan'"),server.indexOf("app.post('/api/aura/plan/notes'"));
  assert.match(plan,/degraded: true, graphError/);
  assert.doesNotMatch(plan,/res\.status\(503\)/);
});
test('nova brain falls back to direct providers when SEER completion fails',()=>{
  const agent=fs.readFileSync(new URL('../../agents/hands-off-agent.mjs',import.meta.url),'utf8');
  assert.match(agent,/SEER brain unavailable, direct provider fallback/);
  assert.match(agent,/SEER chat unavailable, direct provider fallback/);
  // SEER answering all_providers_failed already tried the providers: no direct retry.
  assert.equal((agent.match(/all_providers_failed\\b/g)||[]).length,2);
});
