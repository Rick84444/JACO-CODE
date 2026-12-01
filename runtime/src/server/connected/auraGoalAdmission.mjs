// One admission adapter for chat and the existing workbench. Goal admission records
// the operator's intent; it does not grant tool permissions or bypass policy.
import path from 'node:path';

export async function admitAuraGoal({goal, projectRoot, workspaceRoot, lite, createLite, callStrategy, initGit=false, horizon='medium', toolHint=null, observationOnly=false, requestId=null}) {
  const text=typeof goal==='string' ? goal.trim() : '';
  if (!text || text.length>12000) throw Object.assign(new Error('GOAL_REQUIRED_OR_TOO_LONG'),{preDispatch:true});
  if (!projectRoot || !path.isAbsolute(projectRoot)) throw Object.assign(new Error('PROJECT_ROOT_INVALID'),{preDispatch:true});
  if (lite) {
    const created=await createLite({goal:text,projectRoot,initGit,...(requestId?{idempotencyKey:requestId}:{})});
    if (!created?.ok) throw Object.assign(new Error(created?.code || 'LITE_GOAL_REJECTED'),{preDispatch:true,detail:created?.message});
    if (!created.mission?.id) throw new Error('AURA_MISSION_REGISTRATION_UNCONFIRMED');
    return {lite:true,goalId:String(created.mission.id),created};
  }
  const result=await callStrategy({
    goal:text,priority:1,horizon,
    ...(observationOnly?{invariants:['observation_only']}:{}),
    tool_hint:toolHint?.toolName ? toolHint : null,
    project_root:path.resolve(projectRoot)===path.resolve(workspaceRoot)?null:projectRoot,
    ...(requestId?{request_id:requestId}:{}),
  });
  if(result?.schema!=='jaco.operator-goal/v1'||!result?.goal?.id) throw new Error('AURA_CANONICAL_GOAL_REJECTED');
  return {lite:false,goalId:String(result.goal.id),result};
}
