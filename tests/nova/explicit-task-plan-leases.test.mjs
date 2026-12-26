import test from 'node:test';
import assert from 'node:assert/strict';
import {createExplicitTaskPlanLeases} from '../../runtime/src/server/connected/explicitTaskPlanLeases.mjs';
function fixture() {
  let clock=1000, reservation=true;
  const authority={enabled:true,connected:true,provider:'chatgpt-plan',model:'test-model',epoch:'core-1'};
  const binding={goalId:'g1',missionId:'goal:g1',workspace:'/approved',model:authority.model,authorityEpoch:authority.epoch};
  const approvals=new Set(['approval-1']);
  const lease=createExplicitTaskPlanLeases({
    now:()=>clock,currentAuthority:()=>authority,
    authorizeIssue:({approvalId,binding:approved})=>approved.goalId==='g1' && approvals.delete(approvalId),
    activeReservation:args=>reservation && args.goalId==='g1' && args.missionId==='goal:g1' && args.workspace==='/approved' && args.reservationId==='r1',
  });
  const issue=opts=>lease.issue({binding,approvalId:'approval-1',ttlMs:1000,maxTurns:2,...opts});
  const turn=(leaseId,opts)=>lease.beginTurn({leaseId,binding,reservationId:'r1',phase:'execution',...opts});
  return {lease,authority,binding,issue,turn,advance:ms=>clock+=ms,loseReservation:()=>reservation=false};
}
test('valid approval, exact identity and active reservation allow bounded turns',()=>{
  const f=fixture(), l=f.issue(), t=f.turn(l.leaseId);
  assert.equal(t.remainingTurns,1);
  assert.deepEqual(f.lease.finishTurn({leaseId:l.leaseId,turnId:t.turnId}),{remainingTurns:1});
  const t2=f.turn(l.leaseId);
  assert.equal(t2.remainingTurns,0);
  f.lease.finishTurn({leaseId:l.leaseId,turnId:t2.turnId});
  assert.throws(()=>f.turn(l.leaseId),/TASK_LEASE_TURN_LIMIT/);
});
test('lease cannot be issued with forged/missing approval or invalid lifetime/budget',()=>{
  const f=fixture();
  assert.throws(()=>f.issue({approvalId:'fake'}),/TASK_LEASE_EXPLICIT_APPROVAL_REQUIRED/);
  assert.throws(()=>f.issue({ttlMs:900001}),/TASK_LEASE_SCOPE_INVALID/);
  assert.throws(()=>f.issue({maxTurns:13}),/TASK_LEASE_SCOPE_INVALID/);
  assert.throws(()=>f.issue({binding:{...f.binding,workspace:''}}),/TASK_LEASE_SCOPE_INVALID/);
});
test('duplicate lease and replayed operator approval are rejected',()=>{
  const f=fixture();f.issue();
  assert.throws(()=>f.issue(),/TASK_LEASE_ACTIVE_OR_LIMIT/);
  f.lease.revokeGoal('g1');
  assert.throws(()=>f.issue(),/TASK_LEASE_EXPLICIT_APPROVAL_REQUIRED/);
});
test('forged goal, mission, workspace, model and authority epoch do not enter a lease',()=>{
  const f=fixture(), l=f.issue();
  for(const key of Object.keys(f.binding)) {
    assert.throws(()=>f.turn(l.leaseId,{binding:{...f.binding,[key]:'bad'}}),/TASK_LEASE_BINDING_MISMATCH/);
  }
  assert.throws(()=>f.turn('forged-id'),/TASK_LEASE_NOT_ACTIVE/);
});
test('unreserved/invalid phases cannot charge or start turns',()=>{
  const f=fixture(), l=f.issue();
  assert.throws(()=>f.turn(l.leaseId,{reservationId:'fake'}),/TASK_LEASE_RESERVATION_INVALID/);
  assert.throws(()=>f.turn(l.leaseId,{phase:'scheduled'}),/TASK_LEASE_RESERVATION_INVALID/);
  assert.equal(f.turn(l.leaseId).remainingTurns,1);
});
test('concurrency and duplicate result receipts never reuse a turn',()=>{
  const f=fixture(), l=f.issue(), t=f.turn(l.leaseId);
  assert.throws(()=>f.turn(l.leaseId),/TASK_LEASE_TURN_LIMIT/);
  assert.throws(()=>f.lease.finishTurn({leaseId:l.leaseId,turnId:'fake'}),/TASK_LEASE_TURN_INVALID/);
  f.lease.finishTurn({leaseId:l.leaseId,turnId:t.turnId});
  assert.throws(()=>f.lease.finishTurn({leaseId:l.leaseId,turnId:t.turnId}),/TASK_LEASE_TURN_INVALID/);
});
test('expiry and lost reservation reject a result while it is in flight',()=>{
  const f=fixture(), l=f.issue(), t=f.turn(l.leaseId); f.advance(1000);
  assert.throws(()=>f.lease.finishTurn({leaseId:l.leaseId,turnId:t.turnId}),/TASK_LEASE_NOT_ACTIVE/);
  assert.throws(()=>f.turn(l.leaseId),/TASK_LEASE_NOT_ACTIVE/);
  const g=fixture(), m=g.issue(), u=g.turn(m.leaseId);g.loseReservation();
  assert.throws(()=>g.lease.finishTurn({leaseId:m.leaseId,turnId:u.turnId}),/TASK_LEASE_RESERVATION_INVALID/);
  assert.throws(()=>g.turn(m.leaseId),/TASK_LEASE_RESERVATION_INVALID/);
});
test('revocation and provider authority changes reject in-flight result and next dispatch',()=>{
  for (const change of [f=>{f.authority.enabled=false;},f=>{f.authority.connected=false;},
    f=>{f.authority.model='different';},f=>{f.authority.epoch='new-generation';},f=>{f.authority.provider='other';}]) {
    const f=fixture(), l=f.issue(), t=f.turn(l.leaseId);change(f);
    assert.throws(()=>f.lease.finishTurn({leaseId:l.leaseId,turnId:t.turnId}),/TASK_LEASE_AUTHORITY_CHANGED/);
    assert.throws(()=>f.turn(l.leaseId),/TASK_LEASE_NOT_ACTIVE/);
  }
  for(const revoke of [f=>f.lease.revokeGoal('g1'),f=>f.lease.revokeAll()]){
    const f=fixture(), l=f.issue(), t=f.turn(l.leaseId);revoke(f);
    assert.throws(()=>f.lease.finishTurn({leaseId:l.leaseId,turnId:t.turnId}),/TASK_LEASE_NOT_ACTIVE/);
  }
});
test('missing trusted validators fail closed',()=>{
  assert.throws(()=>createExplicitTaskPlanLeases(),/TASK_LEASE_CORE_VALIDATION_REQUIRED/);
});

test('worker cannot mint a lease from a boolean assertion or an absent approval',()=>{
  const f=fixture();
  assert.throws(()=>f.lease.issue({binding:f.binding,approvalId:'untrusted-model',operatorApproved:true,ttlMs:1000,maxTurns:2}),/TASK_LEASE_EXPLICIT_APPROVAL_REQUIRED/);
  assert.throws(()=>f.lease.issue({binding:f.binding,operatorApproved:true,ttlMs:1000,maxTurns:2}),/TASK_LEASE_SCOPE_INVALID/);
});
