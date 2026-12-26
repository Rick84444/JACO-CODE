// Internal bookkeeping for future explicit-task SIWC authority. This is NOT a
// provider grant, tool mandate or API endpoint. Only trusted Core code may
// create instances; workers and model output must not issue or renew leases.
import { randomUUID } from 'node:crypto';

const valid = value => typeof value === 'string' && value.length > 0 && value.length <= 512;
const bindingFields = ['goalId','missionId','workspace','model','authorityEpoch'];
const sameBinding = (a,b) => bindingFields.every(key=>a[key]===b?.[key]);
const reject = code => { throw Error(code); };

export function createExplicitTaskPlanLeases({authorizeIssue, currentAuthority, activeReservation, now=Date.now}={}) {
  if (![authorizeIssue,currentAuthority,activeReservation,now].every(fn=>typeof fn==='function')) reject('TASK_LEASE_CORE_VALIDATION_REQUIRED');
  const leases=new Map();
  const activeByGoal=new Map();
  const cleanup = () => {
    for (const [leaseId,lease] of leases) {
      if (now() >= lease.expiresAt) {
        leases.delete(leaseId);
        if (activeByGoal.get(lease.binding.goalId) === leaseId) activeByGoal.delete(lease.binding.goalId);
      }
    }
  };
  const authorized = binding => {
    const current=currentAuthority();
    return current?.enabled===true && current.connected===true && current.provider==='chatgpt-plan'
      && current.model===binding.model && current.epoch===binding.authorityEpoch;
  };
  const reservationValid = (lease,turn) => activeReservation({...lease.binding,phase:turn.phase,reservationId:turn.reservationId})===true;
  const get = leaseId => {
    cleanup();
    const lease=leases.get(leaseId);
    if (!lease) reject('TASK_LEASE_NOT_ACTIVE');
    if (!authorized(lease.binding)) { leases.delete(leaseId); activeByGoal.delete(lease.binding.goalId); reject('TASK_LEASE_AUTHORITY_CHANGED'); }
    return lease;
  };
  const issue = ({binding,approvalId,ttlMs,maxTurns}={}) => {
    cleanup();
    if (!binding || !bindingFields.every(key=>valid(binding[key])) || !valid(approvalId)
      || !Number.isSafeInteger(ttlMs) || ttlMs<1000 || ttlMs>15*60*1000
      || !Number.isSafeInteger(maxTurns) || maxTurns<1 || maxTurns>12) reject('TASK_LEASE_SCOPE_INVALID');
    if (activeByGoal.has(binding.goalId) || leases.size>=64) reject('TASK_LEASE_ACTIVE_OR_LIMIT');
    // The callback must consume a server-owned, single-use explicit operator
    // approval bound to this exact admission. A caller-supplied boolean does
    // not constitute authority. No permission is acquired from this module.
    const normalized=Object.fromEntries(bindingFields.map(key=>[key,binding[key]]));
    if (!authorized(normalized) || authorizeIssue({binding:{...normalized},approvalId,ttlMs,maxTurns})!==true)
      reject('TASK_LEASE_EXPLICIT_APPROVAL_REQUIRED');
    const leaseId=randomUUID();
    const expiresAt=now()+ttlMs;
    leases.set(leaseId,{binding:normalized,expiresAt,maxTurns,usedTurns:0,inflight:null});
    activeByGoal.set(normalized.goalId,leaseId);
    return {leaseId,expiresAt,maxTurns};
  };
  const beginTurn = ({leaseId,binding,reservationId,phase}={}) => {
    const lease=get(leaseId);
    if (!sameBinding(lease.binding,binding)) reject('TASK_LEASE_BINDING_MISMATCH');
    if (!['planning','execution'].includes(phase) || !valid(reservationId)) reject('TASK_LEASE_RESERVATION_INVALID');
    if (lease.inflight || lease.usedTurns>=lease.maxTurns) reject('TASK_LEASE_TURN_LIMIT');
    const turn={turnId:randomUUID(),reservationId,phase};
    if (!reservationValid(lease,turn)) reject('TASK_LEASE_RESERVATION_INVALID');
    // Charge before dispatch; an uncertain provider outcome is never retried
    // using the same ticket or silently credited back.
    lease.usedTurns++;
    lease.inflight=turn;
    return {turnId:turn.turnId,remainingTurns:lease.maxTurns-lease.usedTurns,expiresAt:lease.expiresAt};
  };
  const finishTurn = ({leaseId,turnId}={}) => {
    const lease=get(leaseId);
    const turn=lease.inflight;
    if (!turn || turn.turnId!==turnId) reject('TASK_LEASE_TURN_INVALID');
    lease.inflight=null;
    if (!reservationValid(lease,turn)) reject('TASK_LEASE_RESERVATION_INVALID');
    return {remainingTurns:lease.maxTurns-lease.usedTurns};
  };
  const revokeGoal = goalId => {
    const id=activeByGoal.get(goalId);
    if (!id) return false;
    activeByGoal.delete(goalId);
    leases.delete(id);
    return true;
  };
  const revokeAll = () => {activeByGoal.clear();leases.clear();};
  return {issue,beginTurn,finishTurn,revokeGoal,revokeAll};
}
