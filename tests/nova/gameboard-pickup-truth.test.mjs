import test from 'node:test';
import assert from 'node:assert/strict';
import {boardMissionPlan} from '../../runtime/src/server/connected/auraPlan.mjs';
import {projectPlan} from '../../site/jacocode.com/mcp-gateway.mjs';
import {boundPlanResponse} from '../../site/jacocode.com/link-protocol.mjs';
const now=Date.parse('2026-12-24T21:45:00Z');
const at=seconds=>now/1000-seconds;
const mission=(moves)=>({id:'goal:fixture',status:'ACTIVE',title:'Fixture',objective:'Fixture',moves:moves.map((m,i)=>({key:'s'+i,title:'Step',objective:'Step',dependencies:[],evidence_refs:[],...m}))});
test('ready queue age is measured from the oldest observed ready move, not the current read',()=>{
  const plan=boardMissionPlan(mission([{status:'READY',updated_at:at(1200)},{status:'READY',updated_at:at(4)},{status:'VERIFIED',updated_at:at(5000)}]),{now});
  assert.equal(plan.pickup.cause,'QUEUED_FOR_EXECUTOR');
  assert.equal(plan.pickup.ageSeconds,1200);
  assert.equal(plan.pickup.stale,true);
  assert.equal(plan.progress.done,1);
});
test('unknown or future timestamps never fabricate zero age or a fresh state',()=>{
  const plan=boardMissionPlan(mission([{status:'READY',updated_at:now/1000+60}]),{now});
  assert.equal(plan.pickup.ageSeconds,null);
  assert.equal(plan.pickup.stale,null);
  const oldHost={id:'legacy',status:'ACTIVE',objective:'x'.repeat(8000),nodes:[],pickup:{cause:'QUEUED_FOR_EXECUTOR',state:'AURA_PICKUP_PENDING'}};
  assert.equal(projectPlan(oldHost).pickup.ageSeconds,null);
  assert.equal(projectPlan(oldHost).pickup.stale,null);
  const b=boundPlanResponse({success:true,plans:[oldHost]},1800);
  assert.equal(b.plans[0].pickup.ageSeconds,null);
  assert.equal(b.plans[0].pickup.stale,null);
});
test('reserved age is not a stale lease or an execution receipt, and approvals are not executor delays',()=>{
  const reserved=boardMissionPlan(mission([{status:'RESERVED',updated_at:at(3600)}]),{now});
  assert.equal(reserved.pickup.ageSeconds,3600);
  assert.equal(reserved.pickup.stale,null);
  assert.equal(reserved.progress.done,0);
  const held=boardMissionPlan(mission([{status:'HELD',updated_at:at(3600)}]),{now});
  assert.equal(held.pickup.cause,'WAITING_OPERATOR_APPROVAL');
  assert.equal(held.pickup.stale,null);
});
test('a blocked graph with no ready move is not incorrectly queued for an executor',()=>{
  const plan=boardMissionPlan(mission([{status:'BLOCKED',updated_at:at(900)}]),{now});
  assert.equal(plan.pickup.cause,'NO_READY_MOVE');
  assert.equal(plan.pickup.ageSeconds,null);
});

test('real zero and real old age retain their meaning through both views',()=>{
  for(const [ageSeconds,stale] of [[0,false],[7200,true]]){
    const plan={id:'known',status:'ACTIVE',objective:'x'.repeat(8000),nodes:[],pickup:{cause:'QUEUED_FOR_EXECUTOR',state:'AURA_PICKUP_PENDING',ageSeconds,stale}};
    assert.deepEqual([projectPlan(plan).pickup.ageSeconds,projectPlan(plan).pickup.stale],[ageSeconds,stale]);
    const b=boundPlanResponse({success:true,plans:[plan]},1800);
    assert.deepEqual([b.plans[0].pickup.ageSeconds,b.plans[0].pickup.stale],[ageSeconds,stale]);
  }
});

test('a reserved but model-blocked executor is not presented as running',()=>{
  const plan=boardMissionPlan(mission([{status:'RESERVED',updated_at:at(3600),executorObservation:{kind:'MODEL',code:'AURA_MISSION_MODEL_CHANGED'}}]),{now});
  assert.equal(plan.nodes[0].status,'BLOCKED');
  assert.equal(plan.nodes[0].blocker,'AURA_MISSION_MODEL_CHANGED');
  assert.equal(plan.pickup.cause,'WAITING_MODEL');
  assert.match(plan.pickup.next,/AURA_MISSION_MODEL_CHANGED/);
  assert.equal(plan.progress.done,0);
});
