import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DurableMissionBus} from '../../runtime/src/server/connected/durableMissionBus.mjs';
import {NovaMissionControl} from '../../runtime/src/server/connected/novaMissionControl.mjs';
import {createExplicitTaskPlanLeases} from '../../runtime/src/server/connected/explicitTaskPlanLeases.mjs';

const contract={schema:'jaco.coding-contract/v1',objective:'Inspect fixture',scope:{allowed:['src/**']},acceptance:['inspection evidence exists'],execution:{autonomous:true,allow_git_commit:false},verification:{tests_required:false,receipt_required:true,commands:[]}};
function setup(t, overrides={}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'task-plan-real-'));
  const bus=new DurableMissionBus(dir);
  t.after(()=>{bus.close();fs.rmSync(dir,{recursive:true,force:true});});
  let now=Date.now();
  const choice={by:'operator',provider:'chatgpt-plan',model:'test-model'};
  const control=new NovaMissionControl(bus,{allowedTasks:['health-check','repo-read'],now:()=>now,modelChoice:()=>choice,knownExecutor:()=>true});
  const m=control.create({goal:'Inspect fixture',source:'lite-goal',idempotencyKey:'direct-1',contract,projectRoot:dir,allowedTasks:['repo-read'],...overrides});
  const binding={goalId:m.id,missionId:m.id,workspace:dir,model:choice.model,authorityEpoch:'fixture-1'};
  const claim=control.claim(m.id,'worker-one',m.metadata.executor);
  const credentials={owner:'worker-one',token:claim.token,steerVersion:0};
  const check=(b=binding,c=credentials)=>control.assertDirectPlanInferenceReservation(b,c);
  let approved=true;
  const registry=createExplicitTaskPlanLeases({
    now:()=>now,currentAuthority:()=>({enabled:true,connected:true,provider:choice.provider,model:choice.model,epoch:'fixture-1'}),
    authorizeIssue:()=>{const was=approved;approved=false;return was;},
    activeReservation:args=>{try {const result=check(args);return result.reservationId===args.reservationId && result.phase===args.phase;}catch{return false;}},
  });
  const taskLease=registry.issue({binding,approvalId:'core-operator-fixture',ttlMs:1000,maxTurns:2});
  const turn=()=>registry.beginTurn({leaseId:taskLease.leaseId,binding,reservationId:check().reservationId,phase:'execution'});
  const finish=turnId=>registry.finishTurn({leaseId:taskLease.leaseId,turnId});
  return {control,m,binding,choice,credentials,check,turn,finish,advance:ms=>now+=ms};
}
test('real durable SQLite claim is verified without exposing bearer or changing mission state',t=>{
  const f=setup(t);
  const before=f.control.get(f.m.id);
  const identity=f.check();
  assert.match(identity.reservationId,/^[0-9a-f]{64}$/);
  assert.notEqual(identity.reservationId,f.credentials.token);
  assert.equal(identity.missionId,f.m.id);
  assert.equal(identity.phase,'execution');
  const turn=f.turn();
  assert.equal(turn.remainingTurns,1);
  assert.equal(f.finish(turn.turnId).remainingTurns,1);
  assert.deepEqual(f.control.get(f.m.id),before);
});
test('real Core reservation rejects wrong owner, token, goal, workspace and pinned model',t=>{
  const f=setup(t);
  assert.throws(()=>f.check(f.binding,{...f.credentials,owner:'worker-two'}),/NOVA_LEASE_INVALID/);
  assert.throws(()=>f.check(f.binding,{...f.credentials,token:'fake'}),/NOVA_LEASE_INVALID/);
  assert.throws(()=>f.check({...f.binding,goalId:'other'}),/TASK_PLAN_RESERVATION_BINDING_INVALID/);
  assert.throws(()=>f.check({...f.binding,workspace:path.join(f.binding.workspace,'other')}),/TASK_PLAN_RESERVATION_BINDING_INVALID/);
  assert.throws(()=>f.check({...f.binding,model:'other'}),/TASK_PLAN_RESERVATION_MODEL_MISMATCH/);
  f.choice.model='other';
  assert.throws(()=>f.check(),/AURA_MISSION_MODEL_CHANGED/);
});
test('lost or replaced actual Nova claim rejects a late provider result',t=>{
  const f=setup(t), turn=f.turn();
  f.control.release(f.m.id,{owner:f.credentials.owner,token:f.credentials.token});
  assert.throws(()=>f.check(),/NOVA_LEASE_INVALID/);
  assert.throws(()=>f.finish(turn.turnId),/TASK_LEASE_RESERVATION_INVALID/);
  const fresh=f.control.claim(f.m.id,'worker-two');
  assert.notEqual(fresh.token,f.credentials.token);
  assert.throws(()=>f.check(),/NOVA_LEASE_INVALID/);
});
test('actual Nova pause or cancellation rejects continued inference',t=>{
  const f=setup(t), turn=f.turn();
  f.control.pause(f.m.id);
  assert.throws(()=>f.check(),/TASK_PLAN_RESERVATION_INACTIVE/);
  assert.throws(()=>f.finish(turn.turnId),/TASK_LEASE_RESERVATION_INVALID/);
  f.control.resumePaused(f.m.id);
  f.control.requestCancel(f.m.id);
  assert.throws(()=>f.check(),/TASK_PLAN_RESERVATION_INACTIVE/);
});
test('scheduled and remote-executor missions cannot enter this direct-task lane',t=>{
  const scheduled=setup(t,{source:'routine'});
  assert.throws(()=>scheduled.check(),/TASK_PLAN_RESERVATION_BINDING_INVALID/);
  const remote=setup(t,{executor:'nova@remote'});
  assert.throws(()=>remote.check(),/TASK_PLAN_RESERVATION_BINDING_INVALID/);
});
test('expired actual claim fails closed independently of the task lease',t=>{
  const f=setup(t);
  f.advance(3000000);
  assert.throws(()=>f.check(),/NOVA_LEASE_INVALID/);
});
test('a later steering revision cannot silently expand the original direct task',t=>{
  const f=setup(t);
  f.control.steer(f.m.id,{instruction:'Change the original task',requestId:'12345678-1234-1234-1234-123456789012'});
  assert.throws(()=>f.check(),/TASK_PLAN_RESERVATION_STEERED/);
  assert.throws(()=>f.check(f.binding,{...f.credentials,steerVersion:1}),/TASK_PLAN_RESERVATION_STEERED/);
});
