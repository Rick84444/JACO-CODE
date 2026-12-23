// Look only at trusted admission events, never tool payloads or similar text.
export function findAdmission(events, requestId) {
  if(typeof requestId !== 'string' || !/^[A-Za-z0-9._:-]{8,100}$/.test(requestId)) return null;
  let found=null;
  for(const event of events){
    const r=event?.receipt;
    if(event?.actor!=='Aura Workbench'||event.verified!==true||r?.requestId!==requestId)continue;
    if(!['nova.mission.created','strategy.operator_goal.activated'].includes(event.type))continue;
    const engine=event.type==='nova.mission.created'?'nova':'seer';
    if(r.engine!==engine || typeof r.goalId!=='string'||!r.goalId.trim()||r.execution!=='NOT_VERIFIED')continue;
    if(found && (found.goalId!==r.goalId || found.engine!==engine))return null;
    found={requestId,goalId:r.goalId,engine,execution:'NOT_VERIFIED',blocked:r.blocked===true};
  }
  return found;
}

// Both the explicit plan route and background admission call the same planner.
export function shareGoalPlanning(plan) {
  const running=new Map();
  return goalId=>{
    if(!running.has(goalId)){
      const pending=Promise.resolve().then(()=>plan(goalId)).finally(()=>running.delete(goalId));
      running.set(goalId,pending);
    }
    return running.get(goalId);
  };
}

// Browsers may retry a POST on a reused socket before receiving any headers.
// Opt-in clients reconcile by GET, including when the first POST is still running.
export function createGoalRequestGuard(limit = 512) {
  const recent = new Set();
  return body => {
    const id = body?.requestId;
    if (body?.receiptRecovery !== true || typeof id !== 'string' || !/^[A-Za-z0-9._:-]{8,100}$/.test(id)) return true;
    if (recent.has(id)) return false;
    recent.add(id);
    if (recent.size > limit) recent.delete(recent.values().next().value);
    return true;
  };
}
