import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {admitAuraGoal} from '../../runtime/src/server/connected/auraGoalAdmission.mjs';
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
