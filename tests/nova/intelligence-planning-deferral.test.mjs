import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createScheduledAgentBoard } from '../../runtime/src/server/connected/scheduledAgentBoard.mjs';
import { createNovaBoardAgent } from '../../runtime/src/server/connected/novaBoardAgent.mjs';
import { NovaMissionControl } from '../../runtime/src/server/connected/novaMissionControl.mjs';
import { DurableMissionBus } from '../../runtime/src/server/connected/durableMissionBus.mjs';
import { withObservedBoardExecutors,boardMissionPlan } from '../../runtime/src/server/connected/auraPlan.mjs';
import { processMissionTurn } from '../../agents/lib/mission-client.mjs';
import { createCodingWorkspace } from '../../agents/lib/coding-workspace.mjs';
import { projectNodeContract } from '../../gateway/src/seer-project.mjs';

function fixture(t) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ic-deferral-'));let now=Date.now();
 let bus=new DurableMissionBus(root), board=createScheduledAgentBoard({file:path.join(root,'board.sqlite'),now:()=>Math.floor(now/1000)});
 let control=new NovaMissionControl(bus,{now:()=>now});
 let agent=createNovaBoardAgent({board,novaMissions:control,now:()=>now});
 const reopen=()=>{board.close();bus.close();bus=new DurableMissionBus(root);board=createScheduledAgentBoard({file:path.join(root,'board.sqlite'),now:()=>Math.floor(now/1000)});control=new NovaMissionControl(bus,{now:()=>now});agent=createNovaBoardAgent({board,novaMissions:control,now:()=>now});};
 t.after(()=>{board.close();bus.close();fs.rmSync(root,{recursive:true,force:true});});
 return {get board(){return board},get control(){return control},get bus(){return bus},get agent(){return agent},advance:ms=>{now+=ms},now:()=>now,reopen,
  add:key=>board.createMission({id:'goal:'+key,title:key,objective:'Inspect '+key,moves:[{key:'read',title:'Read',objective:'Inspect '+key,contract:{allowed_tasks:['health-check']}}]}),
  client:()=>({current:async()=>control.current('nova'),claim:async(id,owner)=>control.claim(id,owner,'nova'),release:async(id,input)=>control.release(id,input),begin:async(id,input)=>control.begin(id,input),finish:async(id,input)=>control.finish(id,input)})};
}

test('lost planner yields one exact board binding; independent move runs; restart resumes original only after cooldown',async t=>{
 const s=fixture(t);s.add('first');const first=(await s.agent.tick()).started;
 const assignment=s.board.view().assignments[0].id;
 const deferred=await processMissionTurn({client:s.client(),owner:'nova-fixture',plan:async()=>({deferred:true,reason:'NO_PLANNER_AVAILABLE secret-marker'}),execute:async()=>assert.fail('no dispatch')});
 assert.equal(deferred.deferred,true); const m=s.control.get(first);
 assert.equal(m.planningDeferral.code,'NO_PLANNER_AVAILABLE');assert.equal(m.planningDeferral.retryAt,s.now()+120000);
 assert.equal(m.failures,0);assert.equal(m.turn,0);assert.equal(m.receipts.length,0);assert.equal(m.executionLeaseActive,false);
 assert.equal(JSON.stringify(s.bus.lastMissionEvent(first,'NOVA_PLANNING_DEFERRED')).includes('secret-marker'),false);
 assert.equal(s.control.current('nova'),null);assert.throws(()=>s.control.claim(first,'nova','nova'),/MISSION_NOT_CURRENT/);
 assert.equal(boardMissionPlan(withObservedBoardExecutors(s.board.view(),id=>s.control.get(id))[0]).pickup.cause,'WAITING_PLANNING_RECOVERY');
 assert.equal((await s.agent.tick()).deferred,first);assert.equal(s.board.assignment(assignment).state,'INTERRUPTED');
 s.add('second'); const second=(await s.agent.tick()).started;assert.ok(second&&second!==first);
 assert.equal(s.control.current('nova').id,second);
 // No real tool; the second planning lease is released after a known transient refusal.
 const c=s.control.claim(second,'nova','nova');s.control.release(second,{owner:'nova',token:c.token,deferredCode:'MODEL_TEMPORARILY_LIMITED'});
 assert.equal((await s.agent.tick()).deferred,second);
 s.reopen();assert.equal(s.control.current('nova'),null);assert.equal((await s.agent.tick()).idle,'NO_EXECUTABLE_MOVE');
 s.advance(121000);assert.equal(s.control.current('nova'),null,'board binding must resume before even an expired wait is claimable');
 assert.equal(s.control.resumePlanningDeferral(first,{sequence:m.planningDeferral.sequence,assignmentId:'wrong',graphId:'goal:first',moveKey:'read'}),false);
 const resumed=await s.agent.tick();assert.equal(resumed.waiting,first);
 assert.equal(s.board.assignment(assignment).state,'ACTIVE');assert.equal(s.control.current('nova').id,first);
 assert.equal(s.bus.listMissions(100).length,2,'no new mission created on recovery');
 assert.equal(s.control.get(first).planningDeferral,null);
 const again=s.control.claim(first,'nova','nova');s.control.release(first,{owner:'nova',token:again.token,deferredCode:'NO_PLANNER_AVAILABLE'});
 assert.equal(s.control.get(first).planningDeferral.attempt,2);assert.equal(s.control.get(first).planningDeferral.retryAt,s.now()+240000);
});

test('deferral cannot hide in-flight uncertain actions or serve as a completion',async t=>{
 const s=fixture(t);s.add('guard');const id=(await s.agent.tick()).started;
 const lease=s.control.claim(id,'nova','nova');
 assert.throws(()=>s.control.release(id,{owner:'nova',token:lease.token,deferredCode:'FAKE_SECRET'}),/PLANNING_DEFERRAL_INVALID/);
 assert.throws(()=>s.control.release(id,{owner:'nova',token:lease.token,deferredCode:'NO_PLANNER_AVAILABLE',completionProposed:true}),/PLANNING_DEFERRAL_INVALID/);
 s.control.begin(id,{owner:'nova',token:lease.token,task:{type:'health-check',data:{}}});
 assert.throws(()=>s.control.release(id,{owner:'nova',token:lease.token,deferredCode:'NO_PLANNER_AVAILABLE'}),/EXECUTION_REQUIRES_RECEIPT/);
 assert.equal(s.control.get(id).phase,'EXECUTING'); assert.equal(s.control.get(id).planningDeferral,null);
 assert.equal((await s.agent.tick()).waiting,id);assert.equal(s.board.view().assignments[0].state,'ACTIVE');
});


test('parked steps never close the lane for ready goals; operator-held work stays held',async t=>{
 const s=fixture(t);
 for(const name of ['one','two','three','four'])s.add(name);
 s.board.createMission({id:'goal:held',title:'Held',objective:'Operator decision',moves:[{key:'pay',title:'Pay',objective:'Pay invoice',contract:{consequence:'FINANCIAL',external_spend:5}}]});
 const ids=[];
 for(let i=0;i<3;i++){
  const id=(await s.agent.tick()).started;assert.ok(id);ids.push(id);
  const lease=s.control.claim(id,'nova','nova');s.control.release(id,{owner:'nova',token:lease.token,deferredCode:'MODEL_TEMPORARILY_LIMITED'});
  assert.equal((await s.agent.tick()).deferred,id);
 }
 const waiting=withObservedBoardExecutors(s.board.view(),id=>s.control.get(id),{now:s.now()}).find(m=>m.moves[0].status==='READY');
 assert.equal(boardMissionPlan(waiting,{now:s.now()}).pickup.cause,'QUEUED_FOR_EXECUTOR','the board shows it as next in turn');
 const fourth=(await s.agent.tick()).started;assert.ok(fourth,'a fourth goal starts while three are parked');
 assert.equal(s.bus.listMissions(100).length,4);assert.equal(s.board.mission('goal:held').moves[0].status,'HELD');
 const parked=s.board.view().assignments.filter(a=>a.outcome==='PLANNING_DEFERRED');assert.equal(parked.length,3);
 const lease=s.control.claim(fourth,'nova','nova');s.control.release(fourth,{owner:'nova',token:lease.token,deferredCode:'MODEL_TEMPORARILY_LIMITED'});
 assert.equal((await s.agent.tick()).deferred,fourth);
 s.advance(121000);assert.equal((await s.agent.tick()).waiting,ids[0],'the parked steps are still resumed in order');
 assert.equal(s.bus.listMissions(100).length,4);assert.equal(s.control.current('nova').id,ids[0]);
});


test('crash between controller deferral and board parking recovers without new mission or dispatch',async t=>{
 const s=fixture(t);s.add('crash-first');const id=(await s.agent.tick()).started;
 const assignment=s.board.view().assignments[0].id;
 const lease=s.control.claim(id,'nova','nova');s.control.release(id,{owner:'nova',token:lease.token,deferredCode:'NO_PLANNER_AVAILABLE'});
 // No scheduler tick after durable controller release; the board still says ACTIVE.
 assert.equal(s.board.assignment(assignment).state,'ACTIVE');s.reopen();assert.equal(s.control.current('nova'),null);
 assert.equal((await s.agent.tick()).deferred,id);assert.equal(s.board.assignment(assignment).state,'INTERRUPTED');
 s.advance(121000);assert.equal((await s.agent.tick()).waiting,id);assert.equal(s.board.assignment(assignment).state,'ACTIVE');
 assert.equal(s.bus.listMissions(100).length,1);assert.equal(s.control.get(id).turn,0);
});

test('operator pause of a parked binding must not resume it or block independent next moves',async t=>{
 const s=fixture(t);s.add('paused-first');const id=(await s.agent.tick()).started;
 const assignment=s.board.view().assignments[0].id;
 const lease=s.control.claim(id,'nova','nova');s.control.release(id,{owner:'nova',token:lease.token,deferredCode:'NO_PLANNER_AVAILABLE'});
 await s.agent.tick();s.control.pause(id,'fixture operator pause');s.advance(121000);
 const parked=await s.agent.tick();assert.equal(parked.deferred,id);assert.ok(s.control.get(id).paused);
 assert.equal(s.board.assignment(assignment).state,'INTERRUPTED');assert.equal(s.control.current('nova'),null);
 assert.throws(()=>s.control.claim(id,'nova','nova'),/MISSION_PAUSED/);
 s.add('other');const next=(await s.agent.tick()).started;assert.ok(next&&next!==id);assert.equal(s.control.current('nova').id,next);
 s.control.resumePaused(id);assert.equal(s.control.get(id).planningDeferral.waiting,true,'explicit unpause does not skip board binding');
 assert.equal(s.control.current('nova').id,next);assert.equal(s.control.get(id).turn,0);
});


test('two independent board moves: one actually reads and verifies while first is parked, then original proves once',async t=>{
 const s=fixture(t),project=fs.mkdtempSync(path.join(os.tmpdir(),'ic-two-real-receipts-'));
 t.after(()=>fs.rmSync(project,{recursive:true,force:true}));
 fs.writeFileSync(path.join(project,'fixture.txt'),'synthetic-IC-verified-42');
 const objective='Read fixture.txt and report its contents without modifying files';
 const contract=projectNodeContract({title:'Read fixture',objective,mainGoal:objective,projectRoot:project});
 const add=key=>s.board.createMission({id:'goal:'+key,title:key,objective,moves:[{key:'read',title:'Read',objective,contract:{...contract,project_root:project,allowed_tasks:['repo-read']}}]});
 add('real-a');const a=(await s.agent.tick()).started;
 const assignment=s.board.view().assignments[0].id;
 const miss=await processMissionTurn({client:s.client(),owner:'nova-fixture',plan:async()=>({deferred:true,reason:'NO_PLANNER_AVAILABLE'}),execute:async()=>assert.fail('A did not dispatch')});assert.equal(miss.deferred,true);
 await s.agent.tick();add('real-b');const b=(await s.agent.tick()).started;assert.ok(b&&b!==a,'independent B must get a new binding while A waits');
 const workspace=createCodingWorkspace({root:project});let reads=0;
 const finish=async id=>{
  const run=await processMissionTurn({client:s.client(),owner:'nova-fixture',plan:async({mission})=>{assert.equal(mission.id,id);return {task:{type:'repo-read',data:{path:'fixture.txt'}}}},execute:async(task,mission)=>{reads++;return workspace.execute(task,mission.contract,{actor:'test-fixture',receipts:mission.receipts})}});
  assert.equal(run.executed,true);const m=s.control.get(id);assert.equal(m.receipts.length,1);assert.equal(m.receipts[0].verified,true);assert.match(JSON.stringify(m.receipts[0].result),/synthetic-IC-verified-42/);
  assert.equal(m.contractStatus.machineVerified,true);const lease=s.control.claim(id,'nova','nova');s.control.release(id,{owner:'nova',token:lease.token,completionProposed:true,completionReason:'Read exact fixture [#1]'});
  s.control.resolveAutomatic(id,{decision:'confirm',note:'auto-fixture verified-read'});
  assert.equal((await s.agent.tick()).verified,id);
  return m.verifiedEvidenceRefs[0];
 };
 const refB=await finish(b);assert.ok(refB);assert.equal(s.board.mission('goal:real-b').moves[0].evidence_refs[0],refB);
 assert.equal(s.control.get(a).turn,0);assert.equal(s.board.assignment(assignment).state,'INTERRUPTED');
 s.advance(121000);assert.equal((await s.agent.tick()).waiting,a);assert.equal(s.board.assignment(assignment).state,'ACTIVE');
 const refA=await finish(a);assert.ok(refA&&refA!==refB);assert.equal(s.board.mission('goal:real-a').moves[0].evidence_refs[0],refA);
 assert.equal(reads,2);assert.equal(s.bus.listMissions(100).length,2);assert.equal(s.control.get(a).turn,1);assert.equal(s.control.get(b).turn,1);
 assert.equal(fs.readFileSync(path.join(project,'fixture.txt'),'utf8'),'synthetic-IC-verified-42');
});

test('three legacy bindings parked for days resume after an upgrade; a budget spent on real work stays spent',async t=>{
 const s=fixture(t),project=fs.mkdtempSync(path.join(os.tmpdir(),'ic-legacy-budget-'));
 t.after(()=>fs.rmSync(project,{recursive:true,force:true}));
 const objective='Read fixture.txt and report its contents without modifying files';
 const contract=projectNodeContract({title:'Read fixture',objective,mainGoal:objective,projectRoot:project});
 const ids=[];
 for(const key of ['one','two','three']){
  s.board.createMission({id:'goal:'+key,title:key,objective,moves:[{key:'read',title:'Read',objective,contract:{...contract,project_root:project,allowed_tasks:['repo-read']}}]});
  const id=(await s.agent.tick()).started;assert.ok(id);ids.push(id);
  const lease=s.control.claim(id,'nova','nova');s.control.release(id,{owner:'nova',token:lease.token,deferredCode:'RUNTIME_PREFLIGHT_UNAVAILABLE'});
  assert.equal((await s.agent.tick()).deferred,id);
 }
 // Rows as an older runtime left them: a wall-clock window without measured working time.
 const limit=s.control.get(ids[0]).contract.budget.max_duration_ms;
 const legacy=(id,startedAt)=>s.bus.db.prepare('UPDATE nova_sessions SET budget_started_at=?,budget_active_ms=NULL,budget_touched_at=NULL WHERE mission_id=?').run(startedAt,id);
 legacy(ids[0],s.now()-60_000);legacy(ids[1],s.now()-60_000);legacy(ids[2],s.now()-limit-60_000);
 s.advance(3*24*3600_000);s.reopen();
 assert.ok(s.control.get(ids[0]).remainingBudget.max_duration_ms>limit-120_000,'three parked days are not work');
 assert.equal(s.control.get(ids[2]).remainingBudget.max_duration_ms,0,'work before the wait still counts');
 s.reopen();assert.equal(s.control.get(ids[2]).remainingBudget.max_duration_ms,0,'a second start does not hand out time');
 assert.equal((await s.agent.tick()).waiting,ids[0]);
 assert.equal(s.control.current('nova').id,ids[0]);
 assert.equal(s.bus.lastMissionEvent(ids[0],'NOVA_PLANNING_DEFERRAL_RESUMED').payload.sequence>0,true);
 assert.equal(s.bus.listMissions(100).length,3,'the original missions continue');
});

test('a paused goal is never picked up, not even when parked or failed; other goals go on and resume restores it',async t=>{
 const s=fixture(t);s.add('risky');s.board.setMissionPaused('goal:risky',true);
 assert.equal((await s.agent.tick()).idle,'NO_EXECUTABLE_MOVE');
 s.add('safe');const safe=(await s.agent.tick()).started;assert.ok(safe);
 assert.equal(s.control.get(safe).metadata.parent.graphId,'goal:safe');
 const lease=s.control.claim(safe,'nova','nova');s.control.release(safe,{owner:'nova',token:lease.token,deferredCode:'NO_PLANNER_AVAILABLE'});
 assert.equal((await s.agent.tick()).deferred,safe);
 s.board.setMissionPaused('goal:safe',true);s.advance(121000);s.reopen();
 assert.equal((await s.agent.tick()).idle,'NO_EXECUTABLE_MOVE','a parked step of a paused goal is not resumed, also after a restart');
 const plan=boardMissionPlan(s.board.mission('goal:risky'));
 assert.equal(plan.pickup.cause,'OPERATOR_PAUSED');assert.ok(plan.pausedAt);
 s.board.setMissionPaused('goal:safe',false);assert.equal((await s.agent.tick()).waiting,safe);
 s.board.fail(s.board.view().assignments[0].id,{token:s.board.activate({agent:'computer:nova',capabilities:['nova']}).lease.token,reason:'FIXTURE'});
 assert.equal(s.board.pursuitQueue().length,1);
 s.board.setMissionPaused('goal:safe',true);assert.equal(s.board.pursuitQueue().length,0,'no new plan for a paused goal');
 s.board.setMissionPaused('goal:risky',false);assert.ok((await s.agent.tick()).started);
 assert.throws(()=>s.board.setMissionPaused('goal:none',true),/MISSION_NOT_FOUND/);
});
