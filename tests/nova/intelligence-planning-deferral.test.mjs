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

function fixture(t) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ic-deferral-'));let now=Date.now();
 let bus=new DurableMissionBus(root), board=createScheduledAgentBoard({file:path.join(root,'board.sqlite'),now:()=>Math.floor(now/1000)});
 let control=new NovaMissionControl(bus,{now:()=>now});
 let agent=createNovaBoardAgent({board,novaMissions:control,now:()=>now});
 const reopen=()=>{board.close();bus.close();bus=new DurableMissionBus(root);board=createScheduledAgentBoard({file:path.join(root,'board.sqlite'),now:()=>Math.floor(now/1000)});control=new NovaMissionControl(bus,{now:()=>now});agent=createNovaBoardAgent({board,novaMissions:control,now:()=>now});};
 t.after(()=>{board.close();bus.close();fs.rmSync(root,{recursive:true,force:true});});
 return {get board(){return board},get control(){return control},get bus(){return bus},get agent(){return agent},advance:ms=>{now+=ms},now:()=>now,reopen,
  add:key=>board.createMission({id:'goal:'+key,title:key,objective:'Inspect '+key,moves:[{key:'read',title:'Read',objective:'Inspect '+key,contract:{allowed_tasks:['health-check']}}]}),
  client:()=>({current:()=>control.current('nova'),claim:(id,owner)=>control.claim(id,owner,'nova'),release:(id,input)=>control.release(id,input),begin:(id,input)=>control.begin(id,input),finish:(id,input)=>control.finish(id,input)})};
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


test('provider outage is bounded to three parked board bindings; operator-held work stays held',async t=>{
 const s=fixture(t);
 for(const name of ['one','two','three','four'])s.add(name);
 s.board.createMission({id:'goal:held',title:'Held',objective:'Operator decision',moves:[{key:'pay',title:'Pay',objective:'Pay invoice',contract:{consequence:'FINANCIAL',external_spend:5}}]});
 const ids=[];
 for(let i=0;i<3;i++){
  const id=(await s.agent.tick()).started;assert.ok(id);ids.push(id);
  const lease=s.control.claim(id,'nova','nova');s.control.release(id,{owner:'nova',token:lease.token,deferredCode:'MODEL_TEMPORARILY_LIMITED'});
  assert.equal((await s.agent.tick()).deferred,id);
 }
 assert.equal((await s.agent.tick()).idle,'WAITING_PLANNING_RECOVERY');
 assert.equal(s.bus.listMissions(100).length,3);assert.equal(s.board.mission('goal:held').moves[0].status,'HELD');
 const parked=s.board.view().assignments.filter(a=>a.outcome==='PLANNING_DEFERRED');assert.equal(parked.length,3);
 assert.equal(s.board.view().missions.flatMap(m=>m.moves).filter(m=>m.status==='READY').length,1);
 s.advance(121000);assert.equal((await s.agent.tick()).waiting,ids[0]);
 assert.equal(s.bus.listMissions(100).length,3);assert.equal(s.control.current('nova').id,ids[0]);
});
