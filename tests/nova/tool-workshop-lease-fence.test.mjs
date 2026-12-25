import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createAssignments, LEASE_MS } from '../../runtime/src/server/connected/toolWorkshopAssignments.mjs';
const sha=s=>createHash('sha256').update(s).digest('hex');
const pause=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const SPEC='Export one function returning a fixed fixture value.';
const REVIEW_A='export const entry="fixture"; export const cases=[]; // A';
const REVIEW_B='export const entry="fixture"; export const cases=[]; // B';
const CODE_A='export const fixture=()=>1;';
const CODE_B='export const fixture=()=>2;';
function fixture(t,overrides={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-lease-fixture-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let time=Date.parse('2026-12-25T10:00:00Z');
 const api=createAssignments({dir,now:()=>new Date(time),checkTests:async()=>({accepted:true,total:4}),testCode:async({reviewHash},code)=>({accepted:true,passed:4,total:4,reviewHash,codeHash:sha(code)}),...overrides});
 const a=api.create({requestId:'fixture-request-01',taskId:'fixture',spec:SPEC});
 return {api,a,dir,advance:()=>{time+=LEASE_MS+1;}};
}
const result=(accepted=true)=>({accepted,total:4});

test('an expired review cannot overwrite the next writer or its accepted review',async t=>{
 const gate=pause();const {api,a,advance}=fixture(t,{checkTests:review=>review===REVIEW_A?gate.promise:Promise.resolve(result())});
 const first=api.next({agent:'chat:A'});const old=api.submit({claimId:first.claimId,agent:'chat:A',review:REVIEW_A});
 advance();const second=api.next({agent:'chat:B'});assert.notEqual(first.claimId,second.claimId);
 assert.equal((await api.submit({claimId:second.claimId,agent:'chat:B',review:REVIEW_B})).stage,'CODE');
 gate.resolve(result());await assert.rejects(old,/CLAIM_NOT_HELD/);
 assert.equal(api.get(a.id).testsBy,'chat:B');assert.equal(fs.readFileSync(api.files(a.id).review,'utf8'),REVIEW_B);
});

test('released code review cannot overwrite the new code owner or final artifact',async t=>{
 const gate=pause();let expected;
 const {api,a}=fixture(t,{testCode:({reviewHash},code)=>{const report={accepted:true,passed:4,total:4,reviewHash,codeHash:sha(code)};if(code===CODE_A){expected=report;return gate.promise;}return Promise.resolve(report);}});
 const tRole=api.next({agent:'chat:Tests'});await api.submit({claimId:tRole.claimId,agent:'chat:Tests',review:REVIEW_A});
 const first=api.next({agent:'chat:A'});const old=api.submit({claimId:first.claimId,agent:'chat:A',code:CODE_A});
 api.release({claimId:first.claimId,agent:'chat:A'});const second=api.next({agent:'chat:B'});
 assert.equal((await api.submit({claimId:second.claimId,agent:'chat:B',code:CODE_B})).stage,'DONE');
 gate.resolve(expected);await assert.rejects(old,/CLAIM_NOT_HELD/);
 assert.equal(api.get(a.id).codeBy,'chat:B');assert.equal(api.get(a.id).tool,CODE_B);
});

test('two simultaneous submissions on one claim run only one review',async t=>{
 const gate=pause();let calls=0;
 const {api,a}=fixture(t,{checkTests:()=>++calls===1?gate.promise:Promise.resolve(result())});
 const role=api.next({agent:'chat:A'});const input={claimId:role.claimId,agent:'chat:A',review:REVIEW_A};
 const first=api.submit(input);
 try{await assert.rejects(api.submit(input),/ASSIGNMENT_SUBMIT_IN_PROGRESS/);assert.equal(calls,1);}finally{gate.resolve(result());await first;}
 assert.equal(api.get(a.id).stage,'CODE');
});

test('cost recorded while a review is running survives acceptance',async t=>{
 const gate=pause();const {api,a}=fixture(t,{checkTests:()=>gate.promise});
 const role=api.next({agent:'chat:A'});const pending=api.submit({claimId:role.claimId,agent:'chat:A',review:REVIEW_A});
 api.recordCost(a.id,'chat:A',0,true);gate.resolve(result());await pending;
 assert.ok(api.get(a.id).history.some(e=>e.type==='computer.cost'&&e.spentUsd===0));
});

test('a passing report must bind exact code, review and case count',async t=>{
 let which=0;
 const {api,a}=fixture(t,{testCode:async({reviewHash},code)=>{
  const report={accepted:true,passed:4,total:4,reviewHash,codeHash:sha(code)};
  if(which===0)return {...report,codeHash:sha(CODE_B)};
  if(which===1)return {...report,reviewHash:sha(REVIEW_B)};
  if(which===2)return {...report,passed:1,total:1};
  if(which===3)return {...report,accepted:'true'};
  return report;
 }});
 const tRole=api.next({agent:'chat:Tests'});await api.submit({claimId:tRole.claimId,agent:'chat:Tests',review:REVIEW_A});
 const c=api.next({agent:'chat:C'});const input={claimId:c.claimId,agent:'chat:C',code:CODE_A};
 for(which=0;which<4;which++){
  await assert.rejects(api.submit(input),/ASSIGNMENT_REVIEW_PROOF_MISMATCH/);
  assert.equal(api.get(a.id).stage,'CODE');assert.equal(fs.existsSync(api.files(a.id).tool),false);
 }
 assert.equal((await api.submit(input)).stage,'DONE');
});

test('a DONE artifact changed on disk cannot be returned as verified code',async t=>{
 const {api,a}=fixture(t);
 const tRole=api.next({agent:'chat:Tests'});await api.submit({claimId:tRole.claimId,agent:'chat:Tests',review:REVIEW_A});
 const c=api.next({agent:'chat:C'});await api.submit({claimId:c.claimId,agent:'chat:C',code:CODE_A});
 assert.equal(api.get(a.id).tool,CODE_A);
 fs.writeFileSync(api.files(a.id).tool,CODE_B);
 const after=api.get(a.id);assert.equal(after.tool,undefined);assert.equal(after.verificationError,'ASSIGNMENT_TOOL_PROOF_UNAVAILABLE');
});

test('holdout: real Cognitive Lab results cannot resurrect a released CODE claim after restart',async t=>{
 const {checkTests,reviewCandidate,loadTask}=await import('../../agents/lib/cognitive-tool-loop.mjs');
 const review=`export const entry='clamp'; export const cases=[
 {name:'inside',run:m=>m.clamp(5,0,10)===5},
 {name:'below',run:m=>m.clamp(-2,0,10)===0},
 {name:'above',run:m=>m.clamp(42,0,10)===10},
 {name:'invalid',run:m=>{try{m.clamp(1,5,0);return false;}catch(e){return e instanceof RangeError;}}}];`;
 const sourceA='export function clamp(n,lo,hi){if(lo>hi)throw new RangeError();return Math.max(lo,Math.min(hi,n));}';
 const sourceB='export function clamp(n,lo,hi){if(lo>hi)throw new RangeError();return n<lo?lo:n>hi?hi:n;}';
 const gate=pause(),reviewed=pause();let seq=0;
 const {api,a,dir}=fixture(t,{checkTests,testCode:async({review:reviewPath,reviewHash,taskId},code)=>{
  const trial=fs.mkdtempSync(path.join(dir,'trial-'));const tasksDir=path.join(trial,'tasks');const taskDir=path.join(tasksDir,taskId);fs.mkdirSync(taskDir,{recursive:true});
  fs.copyFileSync(reviewPath,path.join(taskDir,'review.mjs'));fs.writeFileSync(path.join(taskDir,'TASK.md'),SPEC);
  const candidate=path.join(trial,'candidate.mjs');fs.writeFileSync(candidate,code);
  const task=loadTask(taskId,tasksDir);assert.equal(task.reviewHash,reviewHash);
  const report=await reviewCandidate(task,candidate);assert.equal(report.accepted,true);
  if(++seq===1){reviewed.resolve();await gate.promise;}return report;
 }});
 const tRole=api.next({agent:'chat:Tests'});await api.submit({claimId:tRole.claimId,agent:'chat:Tests',review});
 const c=api.next({agent:'chat:A'});const pending=api.submit({claimId:c.claimId,agent:'chat:A',code:sourceA});
 await reviewed.promise;api.release({claimId:c.claimId,agent:'chat:A'});
 const next=api.next({agent:'chat:B'});assert.equal((await api.submit({claimId:next.claimId,agent:'chat:B',code:sourceB})).stage,'DONE');
 gate.resolve();await assert.rejects(pending,/CLAIM_NOT_HELD/);
 const reopened=createAssignments({dir,checkTests,testCode:async()=>{throw Error('must not run');}});
 const done=reopened.get(a.id);assert.equal(done.tool,sourceB);assert.equal(done.codeHash,sha(sourceB));assert.equal(done.reviewHash,sha(review));
 fs.appendFileSync(reopened.files(a.id).review,'\n// changed');
 assert.equal(reopened.get(a.id).verificationError,'ASSIGNMENT_TOOL_PROOF_UNAVAILABLE');assert.equal(reopened.get(a.id).tool,undefined);
});

test('review exception releases only in-flight guard, allowing same valid claim to recover',async t=>{
 let attempts=0; const {api}=fixture(t,{checkTests:async()=>{if(++attempts===1)throw Error('REVIEW_FAILED');return result();}});
 const role=api.next({agent:'chat:A'});const input={claimId:role.claimId,agent:'chat:A',review:REVIEW_A};
 await assert.rejects(api.submit(input),/REVIEW_FAILED/);assert.equal((await api.submit(input)).stage,'CODE');assert.equal(attempts,2);
});

test('review-only assignments share storage but cannot consume ordinary roles or launch a paid model',async t=>{
 const {createToolWorkshop}=await import('../../runtime/src/server/connected/toolWorkshop.mjs');
 const {fileURLToPath}=await import('node:url');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-review-only-isolated-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let allowed=false, starts=0;
 const api=createToolWorkshop({stateDir:dir,agentsRoot:fileURLToPath(new URL('../../agents',import.meta.url)),allowModels:()=>allowed,spawnImpl:()=>{starts++;throw Error('MODEL_START_NOT_ALLOWED');}}).assignments;
 const actor='chat:mcp-'+'A'.repeat(32), other='chat:mcp-'+'B'.repeat(32);
 const old=api.create({requestId:'old-workshop-001',taskId:'legacy',spec:SPEC});
 const input={requestId:'review-only-001',taskId:'fixture',spec:SPEC,origin:actor,reviewOnly:true};
 assert.throws(()=>api.create({...input,auto:{tests:'claude-cli'}}),/REVIEW_ONLY_ASSIGNMENT_REQUIRED/);
 assert.equal(api.next({agent:actor,reviewOnly:true}),null);
 const a=api.create(input);assert.equal(a.reviewOnly,true);
 assert.throws(()=>api.create({...input,origin:other}),/REQUEST_CONFLICT/);
 const role=api.next({agent:actor,reviewOnly:true});assert.equal(role.assignmentId,a.id);
 assert.throws(()=>api.release({claimId:role.claimId,agent:actor}),/CLAIM_NOT_HELD/);
 await assert.rejects(api.submit({claimId:role.claimId,agent:other,reviewOnly:true,review:REVIEW_A}),/CLAIM_NOT_HELD/);
 allowed=true;
 assert.throws(()=>api.next({agent:actor,reviewOnly:true}),/WORKSHOP_REVIEW_ONLY_REQUIRED/);
 assert.throws(()=>api.create({...input,requestId:'review-only-002'}),/WORKSHOP_REVIEW_ONLY_REQUIRED/);
 await assert.rejects(api.submit({claimId:role.claimId,agent:actor,reviewOnly:true,review:REVIEW_A}),/WORKSHOP_REVIEW_ONLY_REQUIRED/);
 allowed=false;api.release({claimId:role.claimId,agent:actor,reviewOnly:true});
 assert.equal(api.next({agent:'chat:ordinary'}).assignmentId,old.id);assert.equal(starts,0);
});
