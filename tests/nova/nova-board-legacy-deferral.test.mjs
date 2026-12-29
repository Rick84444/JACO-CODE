// Reproduce a durable legacy Nova takeover without changing a real user's board.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createScheduledAgentBoard } from '../../runtime/src/server/connected/scheduledAgentBoard.mjs';
import { createNovaBoardAgent } from '../../runtime/src/server/connected/novaBoardAgent.mjs';
import { DurableMissionBus } from '../../runtime/src/server/connected/durableMissionBus.mjs';
import { NovaMissionControl } from '../../runtime/src/server/connected/novaMissionControl.mjs';
import { projectNodeContract } from '../../gateway/src/seer-project.mjs';

async function fixture(t,{expired=false}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-legacy-deferral-'));
 const bus=new DurableMissionBus(path.join(root,'bus')),db=new DatabaseSync(':memory:');
 t.after(()=>{db.close();bus.close();fs.rmSync(root,{recursive:true,force:true});});
 let now=Date.now(),seq=0;
 const model={provider:'gemini',model:'fixture',by:'operator'};
 const board=createScheduledAgentBoard({db,now:()=>Math.floor(now/1000),uid:()=>String(++seq).padStart(32,'0')});
 const control=new NovaMissionControl(bus,{now:()=>now,modelChoice:()=>model});
 const move={key:'old',title:'Old',objective:'Inspect safely'};
 if(expired){const coding=projectNodeContract({title:'Old',objective:'Inspect safely',mainGoal:'Inspect safely',projectRoot:root});move.contract={...coding,project_root:root};}
 board.createMission({id:'goal:old',title:'Old',objective:'Inspect safely',moves:[move]});
 const agent=createNovaBoardAgent({board,novaMissions:control,now:()=>now});
 const {started}=await agent.tick();const old=board.view().assignments[0].id, current='agn-legacy-takeover';
 assert.equal(control.findBoardAssignment(old,'goal:old','old'),started);
 // A historical version permitted the same durable Nova move to be taken over
 // with a new lease ID while retaining the original executor_ref.
 if(expired)bus.db.prepare('UPDATE nova_sessions SET budget_started_at=? WHERE mission_id=?').run(now,started);
 now+=expired?control.get(started).remainingBudget.max_duration_ms+10000:180000;
 bus.event('NOVA_PLANNING_DEFERRED',{missionId:started,payload:{code:'RUNTIME_PREFLIGHT_UNAVAILABLE',attempt:1,retryAt:now-1000}});
 db.prepare("UPDATE board_assignments SET state='TAKEN_OVER',outcome=?,updated_at=? WHERE id=?").run('TAKEN_OVER_BY:'+current,Math.floor(now/1000),old);
 db.prepare("INSERT INTO board_assignments(id,mission_id,move_key,agent,run_id,trigger,state,token_hash,lease_expires_at,heartbeat_at,handoff,resumed_from,created_at,updated_at) SELECT ?,mission_id,move_key,agent,run_id,trigger,'ACTIVE',token_hash,?,?,handoff,id,?,? FROM board_assignments WHERE id=?")
  .run(current,Math.floor(now/1000)+1800,Math.floor(now/1000),Math.floor(now/1000),Math.floor(now/1000),old);
 db.prepare("UPDATE board_moves SET assignment_id=? WHERE mission_id='goal:old' AND key='old'").run(current);
 board.createMission({id:'goal:new',title:'New',objective:'Independent safe work',moves:[{key:'next',title:'Next',objective:'Inspect next'}]});
 assert.equal(control.findBoardAssignment(current,'goal:old','old'),null);
 assert.equal(control.get(started).planningDeferral.waiting,true);
 assert.equal(control.get(started).executionLeaseActive,false);
 assert.equal(control.get(started).activeTask,null);
 return {board,control,agent,db,bus,started,old,current,now:()=>now};
}

test('legacy recoverable deferral uses verified ancestry, not a new mission or a forever heartbeat',async t=>{
 const f=await fixture(t);
 assert.deepEqual(await f.agent.tick(),{waiting:f.started});
 assert.equal(f.control.get(f.started).planningDeferral,null);
 assert.equal(f.control.current('nova').id,f.started);
 assert.equal(f.bus.listMissions(10).length,1);
});

test('legacy exhausted deferral ends the step for replanning, never resets its budget, and lets independent work proceed',async t=>{
 const f=await fixture(t,{expired:true});
 assert.equal(f.control.get(f.started).remainingBudget.max_duration_ms,0);
 const result=await f.agent.tick();
 assert.match(result.failed,/^NOVA_BUDGET_EXHAUSTED/);
 assert.equal(f.board.assignment(f.current).state,'FAILED');
 assert.equal(f.board.mission('goal:old').moves[0].status,'FAILED');
 assert.equal(f.control.get(f.started).status,'CANCELLED');
 assert.equal(f.control.get(f.started).turn,0);
 assert.equal(f.control.get(f.started).receipts.length,0);
 assert.equal(f.control.current('nova'),null);
 const next=(await f.agent.tick()).started;
 assert.ok(next&&next!==f.started);
 assert.equal(f.control.current('nova').id,next);
 assert.equal(f.bus.listMissions(10).length,2);
});

test('historical lineage denies wrong graph, move, agent, reference, outcome and token',async t=>{
 const f=await fixture(t);const lease=f.board.activate({agent:'computer:nova',capabilities:['nova']});
 const ref='nova:'+f.started,read=()=>f.board.novaBindingLineage(f.current,{token:lease.lease.token,executorRef:ref});
 assert.deepEqual(read(),[f.current,f.old]);
 assert.deepEqual(f.board.novaBindingLineage(f.current,{token:lease.lease.token,executorRef:'nova:mission-unrelated'}),[]);
 assert.throws(()=>f.board.novaBindingLineage(f.current,{token:'wrong',executorRef:ref}),/LEASE_TOKEN_INVALID/);
 const fields={mission_id:'goal:unrelated',move_key:'unrelated',agent:'chat:other',handoff:JSON.stringify({executor_ref:'nova:mission-unrelated'}),outcome:'TAKEN_OVER_BY:agn-other',state:'CLOSED'};
 for(const [field,value] of Object.entries(fields)){
  const previous=f.db.prepare('SELECT '+field+' AS v FROM board_assignments WHERE id=?').get(f.old).v;
  f.db.prepare('UPDATE board_assignments SET '+field+'=? WHERE id=?').run(value,f.old);
  assert.deepEqual(read(),[],field+' cannot broaden binding authority');
  f.db.prepare('UPDATE board_assignments SET '+field+'=? WHERE id=?').run(previous,f.old);
 }
 f.db.prepare('UPDATE board_assignments SET resumed_from=? WHERE id=?').run('agn-unrelated',f.current);
 assert.deepEqual(read(),[],'unrelated creation ID is not a trusted predecessor');
});

test('unproven ancestry keeps original deferral and safely parks without another creation',async t=>{
 const f=await fixture(t);
 f.db.prepare('UPDATE board_assignments SET outcome=? WHERE id=?').run('TAKEN_OVER_BY:agn-unrelated',f.old);
 assert.equal((await f.agent.tick()).deferred,f.started);
 assert.equal(f.control.get(f.started).planningDeferral.waiting,true);
 assert.equal(f.control.current('nova'),null);
 assert.equal(f.bus.listMissions(10).length,1);
 assert.equal(f.board.assignment(f.current).state,'INTERRUPTED');
 assert.equal(f.board.mission('goal:old').moves[0].status,'RESERVED');
 assert.equal(f.board.assignment(f.current).handoff.planning_deferred_code,'WAITING_OPERATOR','it is not counted as a provider outage');
 assert.ok((await f.agent.tick()).started,'independent work starts');
});

test('outstanding execution lease and unknown outcome cannot be parked as recoverable planning',async t=>{
 const f=await fixture(t);
 // Synthetic persisted lease, not a local model or tool call.
 f.bus.db.prepare("UPDATE nova_sessions SET phase='PLANNING',owner='nova',token='fixture-execution',lease_until=? WHERE mission_id=?").run(f.now()+120000,f.started);
 assert.equal(f.control.get(f.started).executionLeaseActive,true);
 assert.equal((await f.agent.tick()).deferred,undefined);
 assert.equal(f.board.assignment(f.current).state,'ACTIVE');
 assert.equal(f.bus.listMissions(10).length,1);
 f.bus.db.prepare("UPDATE nova_sessions SET phase='INTERRUPTED',owner=NULL,token=NULL,lease_until=NULL WHERE mission_id=?").run(f.started);
 assert.equal(f.control.get(f.started).hasUncertainOutcome,true);
 const result=await f.agent.tick();
 assert.equal(result.deferred,undefined);
 assert.equal(result.failed,'NOVA_OUTCOME_UNKNOWN_NOT_RETRIED');
 assert.equal(f.board.mission('goal:old').status,'NEEDS_REPLAN');
 assert.equal(f.bus.listMissions(10).length,1);
});
