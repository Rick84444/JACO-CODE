import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createScheduledAgentBoard} from '../../runtime/src/server/connected/scheduledAgentBoard.mjs';
import {DurableMissionBus} from '../../runtime/src/server/connected/durableMissionBus.mjs';
import {NovaMissionControl} from '../../runtime/src/server/connected/novaMissionControl.mjs';
import {createNovaBoardAgent} from '../../runtime/src/server/connected/novaBoardAgent.mjs';
import {boardMissionPlan} from '../../runtime/src/server/connected/auraPlan.mjs';
import {createCodingWorkspace} from '../../agents/lib/coding-workspace.mjs';
import {processMissionTurn} from '../../agents/lib/mission-client.mjs';

test('one verified file change survives lost reply and two durable restarts, then unlocks the next Blueprint',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-e2e-recovery-'));
  const root=path.join(dir,'project');fs.mkdirSync(root);
  let now=Date.now();
  const options={file:path.join(dir,'board.sqlite'),now:()=>Math.floor(now/1000),leaseSeconds:30,abandonSeconds:60};
  let board=createScheduledAgentBoard(options);
  let bus=new DurableMissionBus(path.join(dir,'bus'));
  t.after(()=>{board.close();bus.close();fs.rmSync(dir,{recursive:true,force:true});});
  const controlOpts={allowedTasks:['repo-write','repo-read','repo-test'],now:()=>now};
  let control=new NovaMissionControl(bus,controlOpts);
  let agent=createNovaBoardAgent({board,novaMissions:control});
  const objective='Write a small verified module';
  const content='export const value = 42;\n';
  const expected=createHash('sha256').update(content).digest('hex');
  const goal=board.createMission({id:'goal:fixture-e2e',title:'Fixture delivery',objective:'Deliver a verified result',intuition:'No unverified change',moves:[
    {key:'build',title:'Build',objective,contract:{
      schema:'jaco.coding-contract/v1',objective,scope:{allowed:['src/**']},acceptance:['syntax test passes'],
      required_capabilities:['nova'],allowed_tasks:['repo-write','repo-read','repo-test'],
      execution:{autonomous:true,allow_git_commit:false},verification:{tests_required:true,receipt_required:true,commands:['node --check src/value.mjs']}
    }},
    {key:'review',title:'Review',objective:'Read the exact proof',dependencies:['build'],contract:{required_capabilities:['review']}}
  ]});
  const {started}=await agent.tick();
  const job=control.get(started);
  assert.equal(job.metadata.parent.intuitionStatement,'No unverified change');
  assert.equal(job.metadata.parent.nodeKey,'build');
  const workspace=createCodingWorkspace({root});
  let writes=0;
  let loseFinish=true;
  const client={
    current:async()=>control.get(started),
    claim:async(...a)=>control.claim(...a),
    begin:async(...a)=>control.begin(...a),
    finish:async(...a)=>{const saved=control.finish(...a);if(loseFinish){loseFinish=false;throw Error('FIXTURE_REPLY_LOST');}return saved;},
    release:async(...a)=>control.release(...a)
  };
  const exec=async(task,mission)=>{if(task.type==='repo-write')writes++;return workspace.execute(task,mission.contract,{actor:'fixture'});};
  const turn=task=>processMissionTurn({client,owner:'nova',plan:async()=>({task}),execute:exec});
  await assert.rejects(turn({type:'repo-write',data:{path:'src/value.mjs',content}}),/FIXTURE_REPLY_LOST/);
  assert.equal(writes,1);
  assert.equal(createHash('sha256').update(fs.readFileSync(path.join(root,'src/value.mjs'))).digest('hex'),expected);
  // Both independent durable stores reopen; the old caller never replays the write.
  board.close();bus.close();now+=120000;
  board=createScheduledAgentBoard(options);bus=new DurableMissionBus(path.join(dir,'bus'));
  control=new NovaMissionControl(bus,controlOpts);agent=createNovaBoardAgent({board,novaMissions:control});
  assert.equal((await agent.tick()).waiting,started);
  assert.equal(bus.listMissions(500).length,1);
  assert.equal(control.get(started).receipts.length,1);
  assert.equal((await turn({type:'repo-read',data:{path:'src/value.mjs'}})).receipt.verified,true);
  assert.equal((await turn({type:'repo-test',data:{command:'node --check src/value.mjs',kind:'test'}})).receipt.verified,true);
  assert.equal(writes,1);
  const completed=await processMissionTurn({client,owner:'nova',plan:async()=>({complete:true}),execute:()=>assert.fail('no action at completion')});
  assert.equal(control.get(started).status,'AWAITING_VERIFICATION');
  assert.equal(control.get(started).contractStatus.machineVerified,true);
  control.resolve(started,{decision:'confirm',authority:'aura',note:'auto-fixture verified contract and file hash'},true);
  assert.equal((await agent.tick()).verified,started);
  const refs=control.get(started).verifiedEvidenceRefs;
  assert.equal(refs.length,3);
  assert.deepEqual(boardMissionPlan(board.mission(goal.id)).nodes.find(x=>x.key==='build').evidenceRefs,refs);
  const reviewer=board.activate({agent:'chat:reviewer',capabilities:['review']});
  assert.equal(reviewer.assignment.move.key,'review');
  assert.deepEqual(reviewer.assignment.memory_refs,refs);
  assert.equal(reviewer.intuition,'No unverified change');
});

test('actual file changed but no receipt committed: board never retries or unlocks dependent work',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-e2e-unknown-'));
  const root=path.join(dir,'project');fs.mkdirSync(root);
  let now=Date.now();
  const options={file:path.join(dir,'board.sqlite'),now:()=>Math.floor(now/1000),leaseSeconds:30};
  let board=createScheduledAgentBoard(options);
  let bus=new DurableMissionBus(path.join(dir,'bus'));
  t.after(()=>{board.close();bus.close();fs.rmSync(dir,{recursive:true,force:true});});
  const controlOpts={allowedTasks:['repo-write','repo-read'],now:()=>now};
  let control=new NovaMissionControl(bus,controlOpts);
  const goal=board.createMission({id:'goal:fixture-unknown',title:'Unknown',objective:'Do not guess',intuition:'Verified evidence only',moves:[
    {key:'build',title:'Build',objective:'Write a small module',contract:{
      schema:'jaco.coding-contract/v1',objective:'Write a small module',scope:{allowed:['src/**']},acceptance:['receipt required'],
      required_capabilities:['nova'],allowed_tasks:['repo-write'],verification:{tests_required:false,receipt_required:true}
    }},
    {key:'review',title:'Review',objective:'Read the exact proof',dependencies:['build'],contract:{required_capabilities:['review']}}
  ]});
  let agent=createNovaBoardAgent({board,novaMissions:control});
  const {started}=await agent.tick();
  const workspace=createCodingWorkspace({root});
  const content='export const uncertain = 1;\n';
  let writes=0;
  const client={current:async()=>control.get(started),claim:async(...a)=>control.claim(...a),begin:async(...a)=>control.begin(...a),
    finish:async()=>{throw Error('FIXTURE_NOT_COMMITTED');},release:async(...a)=>control.release(...a)};
  await assert.rejects(processMissionTurn({client,owner:'nova',plan:async()=>({task:{type:'repo-write',data:{path:'src/value.mjs',content}}}),
    execute:async(task,mission)=>{writes++;return workspace.execute(task,mission.contract,{actor:'fixture'});}}),/FIXTURE_NOT_COMMITTED/);
  assert.equal(fs.readFileSync(path.join(root,'src/value.mjs'),'utf8'),content);
  board.close();bus.close();now+=300001;
  board=createScheduledAgentBoard(options);bus=new DurableMissionBus(path.join(dir,'bus'));
  control=new NovaMissionControl(bus,controlOpts);control.current();agent=createNovaBoardAgent({board,novaMissions:control});
  assert.equal(control.get(started).phase,'INTERRUPTED');
  assert.equal(control.get(started).verifiedEvidenceRefs.length,0);
  assert.equal((await agent.tick()).failed,'NOVA_OUTCOME_UNKNOWN_NOT_RETRIED');
  assert.equal(board.mission(goal.id).status,'NEEDS_REPLAN');
  assert.equal(board.activate({agent:'chat:reviewer',capabilities:['review']}).assignment.mode,'idle');
  assert.equal(writes,1);
  assert.equal(bus.listMissions(500).length,1);
});

test('fresh conflicting file read prevents completion despite green syntax and the original write receipt',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-e2e-diverged-'));
  const root=path.join(dir,'project');fs.mkdirSync(root);
  const bus=new DurableMissionBus(path.join(dir,'bus'));
  t.after(()=>{bus.close();fs.rmSync(dir,{recursive:true,force:true});});
  const control=new NovaMissionControl(bus,{allowedTasks:['repo-write','repo-read','repo-test']});
  const mission=control.create({goal:'Write the expected module',idempotencyKey:'diverged-proof',contract:{
    schema:'jaco.coding-contract/v1',objective:'Write the expected module',scope:{allowed:['src/**']},acceptance:['syntax test passes'],
    allowed_tasks:['repo-write','repo-read','repo-test'],verification:{tests_required:true,receipt_required:true,commands:['node --check src/value.mjs']}
  }});
  const workspace=createCodingWorkspace({root});
  const run=async(type,data)=>{
    const lease=control.claim(mission.id,'nova'),task={type,data};
    const action=control.begin(mission.id,{owner:'nova',token:lease.token,task});
    const result=await workspace.execute(task,control.get(mission.id).contract,{actor:'fixture'});
    assert.equal(result.verified,true);
    control.finish(mission.id,{owner:'nova',token:lease.token,actionId:action.id,receipt:{ok:true,verified:true,result}});
    return result;
  };
  const expected='export const value = 42;\n';
  const write=await run('repo-write',{path:'src/value.mjs',content:expected});
  fs.writeFileSync(path.join(root,'src/value.mjs'),'export const value = 13;\n');
  const read=await run('repo-read',{path:'src/value.mjs'});
  assert.notEqual(read.sha256,write.afterSha256);
  await run('repo-test',{command:'node --check src/value.mjs',kind:'test'});
  assert.equal(control.get(mission.id).contractStatus.machineVerified,false,'green syntax must not hide a known conflicting file read');
  assert.ok(control.get(mission.id).contractStatus.missing.includes('file_changed_since_write'));
  const lease=control.claim(mission.id,'nova');
  assert.throws(()=>control.release(mission.id,{owner:'nova',token:lease.token,completionProposed:true}),/CONTRACT_VERIFICATION_INCOMPLETE:file_changed_since_write/);
  control.release(mission.id,{owner:'nova',token:lease.token,error:'fixture stops for replan'});
  assert.equal(fs.readFileSync(path.join(root,'src/value.mjs'),'utf8'),'export const value = 13;\n','no blind overwrite');
});
test('durable Nova admission carries the exact previously observed digest into execution',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-e2e-stale-write-'));
  const root=path.join(dir,'project');fs.mkdirSync(path.join(root,'src'),{recursive:true});
  const file=path.join(root,'src','value.mjs');fs.writeFileSync(file,'export const value = 1;\n');
  const bus=new DurableMissionBus(path.join(dir,'bus'));t.after(()=>{bus.close();fs.rmSync(dir,{recursive:true,force:true});});
  const control=new NovaMissionControl(bus,{allowedTasks:['repo-read','repo-write']});
  const mission=control.create({goal:'Update observed file',idempotencyKey:'stale-file-proof',contract:{
    schema:'jaco.coding-contract/v1',objective:'Update observed file',scope:{allowed:['src/**']},acceptance:['verified file'],allowed_tasks:['repo-read','repo-write'],verification:{tests_required:false,receipt_required:true}
  }});
  const workspace=createCodingWorkspace({root});
  let lease=control.claim(mission.id,'nova');
  const readTask=control.begin(mission.id,{owner:'nova',token:lease.token,task:{type:'repo-read',data:{path:'src/value.mjs'}}});
  const read=await workspace.execute(readTask,control.get(mission.id).contract);
  control.finish(mission.id,{owner:'nova',token:lease.token,actionId:readTask.id,receipt:{ok:true,verified:true,result:read}});
  fs.writeFileSync(file,'export const value = 2;\n');
  lease=control.claim(mission.id,'nova');
  const write=control.begin(mission.id,{owner:'nova',token:lease.token,task:{type:'repo-write',data:{path:'src/value.mjs',content:'export const value = 3;\n'}}});
  assert.equal(write.data.expectedSha256,read.sha256);
  await assert.rejects(workspace.execute(write,control.get(mission.id).contract),/CODING_FILE_CHANGED/);
  assert.equal(fs.readFileSync(file,'utf8'),'export const value = 2;\n');
  assert.equal(control.get(mission.id).verifiedEvidenceRefs.length,1,'no successful write receipt can be invented');
});