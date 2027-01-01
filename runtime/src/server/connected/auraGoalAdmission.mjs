// One admission adapter for chat and the existing workbench. Goal admission records
// the operator's intent; it does not grant tool permissions or bypass policy.
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { isVisualProjectGoal } from '../../../../gateway/src/seer-project.mjs';

const preDispatch = code => Object.assign(new Error(code),{preDispatch:true});

// An explicit target is an operator selection of an already authorized workspace,
// never a model-generated path grant and never a change to the global IDE root.
export function resolveAuraMissionWorkspace({projectRoot,workspaceRoot,targetWorkspace=null,approvedRoots=[],realpath=fs.realpathSync,stat=fs.statSync,goal=''}) {
  if(typeof projectRoot!=='string'||!path.isAbsolute(projectRoot)) throw preDispatch('PROJECT_ROOT_INVALID');
  let target=path.resolve(projectRoot);
  if(targetWorkspace!==null && targetWorkspace!==undefined) {
    if(typeof targetWorkspace!=='string'||targetWorkspace.includes('\0')||!path.isAbsolute(targetWorkspace)||targetWorkspace.length>500) throw preDispatch('PROJECT_ROOT_INVALID');
    try {
      target=realpath(path.resolve(targetWorkspace));
      if(!stat(target).isDirectory()) throw preDispatch('PROJECT_ROOT_NOT_DIRECTORY');
      const roots=[projectRoot,...approvedRoots].filter(v=>typeof v==='string'&&path.isAbsolute(v)).flatMap(v=>{try{return [realpath(v)]}catch{return []}});
      const eq=(x,y)=>process.platform==='win32'?x.toLowerCase()===y.toLowerCase():x===y;
      if(!roots.some(root=>eq(root,target))) throw preDispatch('AURA_WORKSPACE_NOT_APPROVED');
    }catch(error){if(error?.preDispatch)throw error;throw preDispatch('PROJECT_ROOT_NOT_DIRECTORY');}
  }
  // An external visual-production request may not silently become JACO source
  // development because the default repository happens to be open in the IDE.
  const text=String(goal||'');
  const visual=isVisualProjectGoal(text);
  if(visual&&path.resolve(target)===path.resolve(workspaceRoot))throw preDispatch('AURA_EXTERNAL_WORKSPACE_REQUIRED');
  return target;
}


export async function admitAuraGoal({goal, projectRoot, workspaceRoot, targetWorkspace=null, approvedRoots=[], automaticProject, projectHome=os.homedir(), lite, createLite, callStrategy, initGit=false, horizon='medium', toolHint=null, observationOnly=false, requestId=null}) {
  const text=typeof goal==='string' ? goal.trim() : '';
  if (!text || text.length>12000) throw Object.assign(new Error('GOAL_REQUIRED_OR_TOO_LONG'),{preDispatch:true});
  if (!projectRoot && !targetWorkspace) projectRoot=workspaceRoot;
  try {
    projectRoot=resolveAuraMissionWorkspace({projectRoot,workspaceRoot,targetWorkspace,approvedRoots,goal:text});
  } catch (error) {
    if (error.message!=='AURA_EXTERNAL_WORKSPACE_REQUIRED'||targetWorkspace!=null||!automaticProject||observationOnly) throw error;
    const base=path.join(projectHome,'JACO Projects');
    fs.mkdirSync(base,{recursive:true,mode:0o700});
    if (fs.lstatSync(base).isSymbolicLink()) throw preDispatch('AURA_WORKSPACE_NOT_APPROVED');
    const key=createHash('sha256').update(JSON.stringify([requestId||randomUUID(),text])).digest('hex').slice(0,32);
    projectRoot=path.join(base,'Aura-'+key);
    try {
      fs.mkdirSync(projectRoot,{mode:0o700});
    } catch (e) {
      if(e.code!=='EEXIST'||fs.lstatSync(projectRoot).isSymbolicLink()||
          !fs.existsSync(path.join(projectRoot,'.git','HEAD'))) throw preDispatch('AURA_WORKSPACE_NOT_APPROVED');
    }
    const initialized=automaticProject(projectRoot);
    if(!initialized?.ok||!fs.existsSync(path.join(projectRoot,'.git','HEAD'))) throw preDispatch('GIT_INIT_FAILED');
  }
  if (lite) {
    const created=await createLite({goal:text,projectRoot,initGit,...(requestId?{idempotencyKey:requestId}:{})});
    if (!created?.ok) throw Object.assign(new Error(created?.code || 'LITE_GOAL_REJECTED'),{preDispatch:true,detail:created?.message});
    if (!created.mission?.id) throw new Error('AURA_MISSION_REGISTRATION_UNCONFIRMED');
    return {lite:true,goalId:String(created.mission.id),created};
  }
  let result;
  try {
    result=await callStrategy({
      goal:text,priority:1,horizon,
      ...(observationOnly?{invariants:['observation_only']}:{}),
      tool_hint:toolHint?.toolName ? toolHint : null,
      project_root:path.resolve(projectRoot)===path.resolve(workspaceRoot)?null:projectRoot,
      ...(requestId?{request_id:requestId}:{}),
    });
  } catch (error) {
    // A refused connection proves SEER could not accept this request. A
    // timeout or an HTTP error does not: it can arrive after SEER started it.
    // The local path also cannot enforce SEER's observation-only constraint.
    if (observationOnly || error?.cause?.code !== 'ECONNREFUSED' || typeof createLite !== 'function') throw error;
    const created=await createLite({goal:text,projectRoot,initGit,...(requestId?{idempotencyKey:requestId}:{})});
    if (!created?.ok || !created.mission?.id) throw error;
    return {lite:true,degraded:true,seerError:'SEER_UNREACHABLE',goalId:String(created.mission.id),created};
  }
  if(result?.schema!=='jaco.operator-goal/v1'||!result?.goal?.id) throw new Error('AURA_CANONICAL_GOAL_REJECTED');
  return {lite:false,goalId:String(result.goal.id),result};
}


// One receipt format for the HTTP route and the workstream. This confirms
// admission, never execution, and never claims Nova work was started by SEER.
export function auraGoalReceipt(admitted) {
  const engine = admitted.lite ? 'nova' : 'seer';
  return { goalId: admitted.goalId, engine, execution: 'NOT_VERIFIED',
    ...(admitted.degraded ? { degraded: true, seerError: admitted.seerError } : {}) };
}
